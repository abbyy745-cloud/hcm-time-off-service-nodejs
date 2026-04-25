import {
  BadGatewayException,
  ConflictException,
  Inject,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { AuditService } from '../common/audit.service';
import { AuditAction } from '../common/enums/audit-action.enum';
import { BalanceSyncState } from '../common/enums/balance-sync-state.enum';
import { BalanceTransactionType } from '../common/enums/balance-transaction-type.enum';
import { HcmException } from '../common/exceptions/hcm.exception';
import { AlertService } from '../common/observability/alert.service';
import { MetricsService } from '../common/observability/metrics.service';
import { isUniqueConstraintError } from '../common/utils/database.util';
import { Balance } from '../entities/balance.entity';
import { Employee } from '../entities/employee.entity';
import { HCM_CLIENT } from '../hcm-sync/hcm.constants';
import { HcmBalanceSnapshot, HcmClient } from '../hcm-sync/hcm-client.interface';

export interface BalanceView {
  employeeId: string;
  locationId: string;
  hcmBalanceDays: number;
  reservedDays: number;
  effectiveAvailableDays: number;
  syncState: BalanceSyncState;
  lastSyncedAt: Date | null;
  isStale: boolean;
  source: 'HCM' | 'LOCAL_CACHE';
}

@Injectable()
export class BalanceService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Balance)
    private readonly balanceRepository: Repository<Balance>,
    @InjectRepository(Employee)
    private readonly employeeRepository: Repository<Employee>,
    @Inject(HCM_CLIENT)
    private readonly hcmClient: HcmClient,
    private readonly auditService: AuditService,
    private readonly alertService: AlertService,
    private readonly metricsService: MetricsService,
  ) {}

  async getBalanceView(
    employeeId: string,
    locationId: string,
    fresh = false,
    timezone = 'UTC',
  ): Promise<BalanceView> {
    const localBalance = await this.balanceRepository.findOne({
      where: { employeeId, locationId },
    });

    if (fresh || !localBalance) {
      try {
        const refreshed = await this.fetchAndStoreBalance(employeeId, locationId, timezone);
        return this.toBalanceView(refreshed, false, 'HCM');
      } catch (error) {
        if (localBalance && error instanceof HcmException && error.retryable) {
          this.metricsService.increment('balance_refresh_fallback');
          return this.toBalanceView(localBalance, true, 'LOCAL_CACHE');
        }

        if (!localBalance && error instanceof HcmException && error.retryable) {
          throw new ServiceUnavailableException(
            'Realtime HCM balance fetch failed and no local snapshot is available.',
          );
        }

        throw this.mapHcmError(error);
      }
    }

    return this.toBalanceView(localBalance, localBalance.syncState === BalanceSyncState.STALE, 'LOCAL_CACHE');
  }

  async ensureLocalBalanceSnapshot(
    employeeId: string,
    locationId: string,
    timezone = 'UTC',
  ): Promise<Balance> {
    await this.ensureEmployee(employeeId, locationId, timezone);
    const existing = await this.balanceRepository.findOne({
      where: { employeeId, locationId },
    });

    if (existing) {
      return existing;
    }

    return this.fetchAndStoreBalance(employeeId, locationId, timezone);
  }

  async ensureEmployee(
    employeeId: string,
    locationId: string,
    timezone = 'UTC',
    manager?: EntityManager,
  ): Promise<Employee> {
    const repository = manager ? manager.getRepository(Employee) : this.employeeRepository;
    const existing = await repository.findOne({
      where: { externalEmployeeId: employeeId },
    });

    if (existing) {
      if (existing.defaultLocationId !== locationId || existing.timezone !== timezone) {
        existing.defaultLocationId = locationId;
        existing.timezone = timezone;
        return repository.save(existing);
      }

      return existing;
    }

    try {
      return await repository.save({
        externalEmployeeId: employeeId,
        defaultLocationId: locationId,
        timezone,
      });
    } catch (error) {
      if (!isUniqueConstraintError(error)) {
        throw error;
      }

      const concurrentEmployee = await repository.findOne({
        where: { externalEmployeeId: employeeId },
      });

      return (
        concurrentEmployee ??
        repository.create({
          externalEmployeeId: employeeId,
          defaultLocationId: locationId,
          timezone,
        })
      );
    }
  }

  async reserveBalance(
    manager: EntityManager,
    employeeId: string,
    locationId: string,
    days: number,
  ): Promise<Balance> {
    const balance = await manager.getRepository(Balance).findOne({
      where: { employeeId, locationId },
    });

    if (!balance) {
      throw new ServiceUnavailableException('Balance snapshot is unavailable.');
    }

    if (
      balance.syncState === BalanceSyncState.CONFLICT ||
      balance.syncState === BalanceSyncState.MANUAL_REVIEW
    ) {
      throw new ConflictException('Balance is currently under reconciliation.');
    }

    const available = balance.hcmBalanceDays - balance.reservedDays;
    if (available < days) {
      throw new ConflictException('Insufficient balance for this request.');
    }

    const update = await manager
      .createQueryBuilder()
      .update(Balance)
      .set({
        reservedDays: balance.reservedDays + days,
        version: balance.version + 1,
      })
      .where('id = :id AND version = :version', {
        id: balance.id,
        version: balance.version,
      })
      .execute();

    if (update.affected !== 1) {
      throw new ConflictException('Concurrent balance update detected. Please retry.');
    }

    return manager.getRepository(Balance).findOneByOrFail({ id: balance.id });
  }

  async releaseReservedDays(
    manager: EntityManager,
    balanceId: string,
    days: number,
  ): Promise<Balance> {
    const balance = await manager.getRepository(Balance).findOneByOrFail({ id: balanceId });
    balance.reservedDays = Math.max(0, balance.reservedDays - days);

    if (balance.syncState === BalanceSyncState.CONFLICT || balance.syncState === BalanceSyncState.MANUAL_REVIEW) {
      balance.syncState =
        balance.hcmBalanceDays - balance.reservedDays >= 0
          ? BalanceSyncState.HEALTHY
          : balance.syncState;
    }

    balance.version += 1;
    return manager.getRepository(Balance).save(balance);
  }

  async applySuccessfulHcmSync(
    manager: EntityManager,
    employeeId: string,
    locationId: string,
    days: number,
    remainingBalanceDays: number,
  ): Promise<Balance> {
    const balance = await manager.getRepository(Balance).findOneByOrFail({
      employeeId,
      locationId,
    });

    balance.hcmBalanceDays = remainingBalanceDays;
    balance.reservedDays = Math.max(0, balance.reservedDays - days);
    balance.syncState =
      balance.hcmBalanceDays - balance.reservedDays >= 0
        ? BalanceSyncState.HEALTHY
        : BalanceSyncState.CONFLICT;
    balance.lastSyncedAt = new Date();
    balance.lastAppliedSourceTimestamp = new Date();
    balance.version += 1;

    return manager.getRepository(Balance).save(balance);
  }

  async fetchAndStoreBalance(
    employeeId: string,
    locationId: string,
    timezone = 'UTC',
  ): Promise<Balance> {
    await this.ensureEmployee(employeeId, locationId, timezone);
    const snapshot = await this.hcmClient.fetchBalance(employeeId, locationId);

    try {
      return await this.upsertSnapshot(snapshot, true);
    } catch (error) {
      if (!isUniqueConstraintError(error)) {
        throw error;
      }

      return this.waitForBalance(employeeId, locationId);
    }
  }

  private async upsertSnapshot(
    snapshot: HcmBalanceSnapshot,
    triggerConflictResolution: boolean,
  ): Promise<Balance> {
    const updatedBalance = await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(Balance);
      let balance = await repository.findOne({
        where: { employeeId: snapshot.employeeId, locationId: snapshot.locationId },
      });

      if (!balance) {
        balance = repository.create({
          employeeId: snapshot.employeeId,
          locationId: snapshot.locationId,
          hcmBalanceDays: snapshot.balanceDays,
          reservedDays: 0,
          syncState: BalanceSyncState.HEALTHY,
          version: 0,
          lastSyncedAt: new Date(),
          lastAppliedSourceTimestamp: snapshot.sourceTimestamp,
          reconciliationAttempts: 0,
        });
      } else {
        if (
          balance.lastAppliedSourceTimestamp &&
          snapshot.sourceTimestamp <= balance.lastAppliedSourceTimestamp
        ) {
          return balance;
        }

        balance.hcmBalanceDays = snapshot.balanceDays;
        balance.lastSyncedAt = new Date();
        balance.lastAppliedSourceTimestamp = snapshot.sourceTimestamp;
      }

      balance.syncState =
        balance.hcmBalanceDays - balance.reservedDays >= 0
          ? BalanceSyncState.HEALTHY
          : BalanceSyncState.CONFLICT;
      balance.version += 1;

      const savedBalance = await repository.save(balance);
      await this.auditService.record(
        {
          entityType: 'Balance',
          entityId: savedBalance.id,
          action: AuditAction.BALANCE_REFRESHED,
          metadata: {
            employeeId: snapshot.employeeId,
            locationId: snapshot.locationId,
            hcmBalanceDays: snapshot.balanceDays,
            sourceTimestamp: snapshot.sourceTimestamp.toISOString(),
          },
        },
        manager,
      );

      return savedBalance;
    });

    if (
      triggerConflictResolution &&
      updatedBalance.hcmBalanceDays - updatedBalance.reservedDays < 0
    ) {
      await this.markConflictAndResolve(updatedBalance.id);
      return this.balanceRepository.findOneByOrFail({ id: updatedBalance.id });
    }

    return updatedBalance;
  }

  private async markConflictAndResolve(balanceId: string): Promise<void> {
    let balance = await this.balanceRepository.findOneByOrFail({ id: balanceId });
    this.metricsService.increment('balance_conflict_detected');

    await this.auditService.record({
      entityType: 'Balance',
      entityId: balance.id,
      action: AuditAction.CONFLICT_DETECTED,
      metadata: {
        employeeId: balance.employeeId,
        locationId: balance.locationId,
      },
    });

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const snapshot = await this.hcmClient.fetchBalance(balance.employeeId, balance.locationId);
        balance = await this.dataSource.transaction(async (manager) => {
          const repository = manager.getRepository(Balance);
          const current = await repository.findOneByOrFail({ id: balanceId });
          current.syncState = BalanceSyncState.RECONCILING;
          current.reconciliationAttempts = attempt;

          if (
            !current.lastAppliedSourceTimestamp ||
            snapshot.sourceTimestamp > current.lastAppliedSourceTimestamp
          ) {
            current.hcmBalanceDays = snapshot.balanceDays;
            current.lastAppliedSourceTimestamp = snapshot.sourceTimestamp;
            current.lastSyncedAt = new Date();
          }

          const resolved = current.hcmBalanceDays - current.reservedDays >= 0;
          current.syncState = resolved ? BalanceSyncState.HEALTHY : BalanceSyncState.CONFLICT;
          const saved = await repository.save(current);

          await this.auditService.record(
            {
              entityType: 'Balance',
              entityId: saved.id,
              action: resolved ? AuditAction.CONFLICT_RESOLVED : AuditAction.CONFLICT_DETECTED,
              metadata: {
                attempt,
                employeeId: saved.employeeId,
                locationId: saved.locationId,
              },
            },
            manager,
          );

          return saved;
        });

        if (balance.syncState === BalanceSyncState.HEALTHY) {
          return;
        }
      } catch (error) {
        if (!(error instanceof HcmException)) {
          throw error;
        }
      }
    }

    await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(Balance);
      const current = await repository.findOneByOrFail({ id: balanceId });
      current.syncState = BalanceSyncState.MANUAL_REVIEW;
      current.reconciliationAttempts = 3;
      await repository.save(current);
      await this.auditService.record(
        {
          entityType: 'Balance',
          entityId: current.id,
          action: AuditAction.MANUAL_REVIEW_REQUIRED,
          metadata: {
            employeeId: current.employeeId,
            locationId: current.locationId,
          },
        },
        manager,
      );
    });

    this.alertService.notify('Balance moved to manual review after reconciliation failures.', {
      balanceId,
    });
  }

  private toBalanceView(
    balance: Balance,
    isStale: boolean,
    source: 'HCM' | 'LOCAL_CACHE',
  ): BalanceView {
    return {
      employeeId: balance.employeeId,
      locationId: balance.locationId,
      hcmBalanceDays: balance.hcmBalanceDays,
      reservedDays: balance.reservedDays,
      effectiveAvailableDays: Number((balance.hcmBalanceDays - balance.reservedDays).toFixed(2)),
      syncState: balance.syncState,
      lastSyncedAt: balance.lastSyncedAt,
      isStale,
      source,
    };
  }

  private mapHcmError(error: unknown): Error {
    if (error instanceof HcmException) {
      return new BadGatewayException(error.message);
    }

    return error as Error;
  }
  private async waitForBalance(employeeId: string, locationId: string): Promise<Balance> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const existing = await this.balanceRepository.findOne({
        where: { employeeId, locationId },
      });

      if (existing) {
        return existing;
      }

      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    throw new ConflictException('Balance snapshot could not be observed after a concurrent write.');
  }
}
