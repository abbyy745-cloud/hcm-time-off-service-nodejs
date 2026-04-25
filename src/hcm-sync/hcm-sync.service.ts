import { Cron, CronExpression } from '@nestjs/schedule';
import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { AuditService } from '../common/audit.service';
import { BalanceLedgerService } from '../common/balance-ledger.service';
import { AuditAction } from '../common/enums/audit-action.enum';
import { BalanceSyncState } from '../common/enums/balance-sync-state.enum';
import { BalanceTransactionType } from '../common/enums/balance-transaction-type.enum';
import { OutboxState } from '../common/enums/outbox-state.enum';
import { RequestStatus } from '../common/enums/request-status.enum';
import { HcmException } from '../common/exceptions/hcm.exception';
import { AlertService } from '../common/observability/alert.service';
import { MetricsService } from '../common/observability/metrics.service';
import { computeRetryDelayMs, maxRetryAttempts } from '../common/utils/retry.util';
import { isUniqueConstraintError } from '../common/utils/database.util';
import { Balance } from '../entities/balance.entity';
import { Employee } from '../entities/employee.entity';
import { OutboxEvent } from '../entities/outbox-event.entity';
import { TimeOffRequest } from '../entities/time-off-request.entity';
import { HcmBatchSyncDto } from './dto/hcm-batch-sync.dto';
import { HCM_CLIENT, SYNC_TIME_OFF_EVENT } from './hcm.constants';
import { HcmClient } from './hcm-client.interface';

interface SyncResponse {
  requestId: string;
  status: RequestStatus;
  failureReason: string | null;
}

@Injectable()
export class HcmSyncService {
  private readonly logger = new Logger(HcmSyncService.name);

  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Balance)
    private readonly balanceRepository: Repository<Balance>,
    @InjectRepository(Employee)
    private readonly employeeRepository: Repository<Employee>,
    @InjectRepository(TimeOffRequest)
    private readonly timeOffRequestRepository: Repository<TimeOffRequest>,
    @InjectRepository(OutboxEvent)
    private readonly outboxRepository: Repository<OutboxEvent>,
    @Inject(HCM_CLIENT)
    private readonly hcmClient: HcmClient,
    private readonly auditService: AuditService,
    private readonly balanceLedgerService: BalanceLedgerService,
    private readonly alertService: AlertService,
    private readonly metricsService: MetricsService,
  ) {}

  async syncApprovedRequest(requestId: string): Promise<SyncResponse> {
    const request = await this.timeOffRequestRepository.findOne({ where: { id: requestId } });
    if (!request) {
      throw new NotFoundException(`Time-off request "${requestId}" was not found.`);
    }

    return this.attemptRealtimeSync(request);
  }

  async applyBatchSync(dto: HcmBatchSyncDto): Promise<{
    applied: number;
    ignored: number;
    conflicts: number;
    manualReview: number;
  }> {
    const sourceTimestamp = new Date(dto.sourceTimestamp);
    const summary = {
      applied: 0,
      ignored: 0,
      conflicts: 0,
      manualReview: 0,
    };

    for (const item of dto.balances) {
      const result = await this.applyBatchBalance(
        item.employeeId,
        item.locationId,
        item.balanceDays,
        sourceTimestamp,
        item.timezone ?? 'UTC',
      );

      summary.applied += result.applied ? 1 : 0;
      summary.ignored += result.ignored ? 1 : 0;
      summary.conflicts += result.conflict ? 1 : 0;
      summary.manualReview += result.manualReview ? 1 : 0;
    }

    return summary;
  }

  @Cron(CronExpression.EVERY_10_SECONDS)
  async processDueEvents(): Promise<void> {
    const now = new Date();
    const dueEvents = await this.outboxRepository.find({
      where: { state: OutboxState.PENDING },
      order: { createdAt: 'ASC' },
      take: 25,
    });

    for (const event of dueEvents) {
      if (event.nextAttemptAt > now || event.eventType !== SYNC_TIME_OFF_EVENT) {
        continue;
      }

      await this.processEvent(event);
    }
  }

  private async processEvent(event: OutboxEvent): Promise<void> {
    const payload = JSON.parse(event.payload) as { requestId: string };
    const request = await this.timeOffRequestRepository.findOne({
      where: { id: payload.requestId },
    });

    if (!request) {
      event.state = OutboxState.DEAD_LETTERED;
      event.deadLetteredAt = new Date();
      event.lastError = 'Associated time-off request was not found.';
      await this.outboxRepository.save(event);
      return;
    }

    if (request.status === RequestStatus.SYNCED || request.status === RequestStatus.REJECTED) {
      event.state = OutboxState.COMPLETED;
      await this.outboxRepository.save(event);
      return;
    }

    await this.attemptRealtimeSync(request, event);
  }

  private async attemptRealtimeSync(
    request: TimeOffRequest,
    outboxEvent?: OutboxEvent,
  ): Promise<SyncResponse> {
    try {
      const result = await this.hcmClient.applyTimeOff(request.employeeId, request.locationId, request.days);
      await this.dataSource.transaction(async (manager) => {
        const requestRepository = manager.getRepository(TimeOffRequest);
        const balanceRepository = manager.getRepository(Balance);
        const currentRequest = await requestRepository.findOneByOrFail({ id: request.id });
        const balance = await balanceRepository.findOneByOrFail({
          employeeId: currentRequest.employeeId,
          locationId: currentRequest.locationId,
        });

        currentRequest.status = RequestStatus.SYNCED;
        currentRequest.hcmCorrelationId = result.correlationId;
        currentRequest.failureReason = null;
        await requestRepository.save(currentRequest);

        const previousHcmBalance = balance.hcmBalanceDays;
        const previousReservedDays = balance.reservedDays;
        balance.hcmBalanceDays = result.remainingBalanceDays;
        balance.reservedDays = Math.max(0, balance.reservedDays - currentRequest.days);
        balance.syncState =
          balance.hcmBalanceDays - balance.reservedDays >= 0
            ? BalanceSyncState.HEALTHY
            : BalanceSyncState.CONFLICT;
        balance.lastSyncedAt = new Date();
        balance.lastAppliedSourceTimestamp = new Date();
        balance.version += 1;
        const savedBalance = await balanceRepository.save(balance);

        await this.auditService.record(
          {
            entityType: 'TimeOffRequest',
            entityId: currentRequest.id,
            action: AuditAction.REQUEST_SYNCED,
            actorId: currentRequest.approvedBy,
            metadata: {
              correlationId: result.correlationId,
            },
          },
          manager,
        );

        await this.balanceLedgerService.record(
          {
            balanceId: savedBalance.id,
            requestId: currentRequest.id,
            employeeId: currentRequest.employeeId,
            locationId: currentRequest.locationId,
            type: BalanceTransactionType.HCM_SYNC_APPLIED,
            deltaHcmBalanceDays: result.remainingBalanceDays - previousHcmBalance,
            deltaReservedDays: savedBalance.reservedDays - previousReservedDays,
            reason: 'HCM sync succeeded.',
            metadata: {
              correlationId: result.correlationId,
            },
          },
          manager,
        );

        if (outboxEvent) {
          outboxEvent.state = OutboxState.COMPLETED;
          outboxEvent.lastError = null;
          await manager.getRepository(OutboxEvent).save(outboxEvent);
        }
      });

      this.metricsService.increment('hcm_sync_success');
      return {
        requestId: request.id,
        status: RequestStatus.SYNCED,
        failureReason: null,
      };
    } catch (error) {
      if (error instanceof HcmException && error.retryable) {
        return this.handleTransientFailure(request, error, outboxEvent);
      }

      if (error instanceof HcmException) {
        return this.handleTerminalFailure(request, error, outboxEvent);
      }

      throw error;
    }
  }

  private async handleTransientFailure(
    request: TimeOffRequest,
    error: HcmException,
    outboxEvent?: OutboxEvent,
  ): Promise<SyncResponse> {
    const nextAttemptNumber = (outboxEvent?.attemptCount ?? request.retryCount) + 1;

    await this.dataSource.transaction(async (manager) => {
      const requestRepository = manager.getRepository(TimeOffRequest);
      const currentRequest = await requestRepository.findOneByOrFail({ id: request.id });
      currentRequest.status = RequestStatus.RETRYING;
      currentRequest.retryCount = nextAttemptNumber;
      currentRequest.failureReason = error.message;
      await requestRepository.save(currentRequest);

      let event = outboxEvent;
      if (!event) {
        event = manager.getRepository(OutboxEvent).create({
          eventType: SYNC_TIME_OFF_EVENT,
          payload: JSON.stringify({ requestId: request.id }),
          state: OutboxState.PENDING,
          attemptCount: nextAttemptNumber,
          nextAttemptAt: new Date(Date.now() + computeRetryDelayMs(nextAttemptNumber - 1)),
          lastError: error.message,
          deadLetteredAt: null,
        });
      } else {
        event.attemptCount = nextAttemptNumber;
        event.lastError = error.message;
        event.nextAttemptAt = new Date(Date.now() + computeRetryDelayMs(nextAttemptNumber - 1));
      }

      if (nextAttemptNumber > maxRetryAttempts()) {
        currentRequest.status = RequestStatus.FAILED;
        await requestRepository.save(currentRequest);
        event.state = OutboxState.DEAD_LETTERED;
        event.deadLetteredAt = new Date();
        await manager.getRepository(OutboxEvent).save(event);

        await this.auditService.record(
          {
            entityType: 'TimeOffRequest',
            entityId: currentRequest.id,
            action: AuditAction.REQUEST_FAILED,
            actorId: currentRequest.approvedBy,
            metadata: {
              error: error.message,
            },
          },
          manager,
        );
      } else {
        await manager.getRepository(OutboxEvent).save(event);
        await this.auditService.record(
          {
            entityType: 'TimeOffRequest',
            entityId: currentRequest.id,
            action: AuditAction.REQUEST_RETRY_SCHEDULED,
            actorId: currentRequest.approvedBy,
            metadata: {
              attempt: nextAttemptNumber,
              nextAttemptAt: event.nextAttemptAt.toISOString(),
              error: error.message,
            },
          },
          manager,
        );
      }
    });

    if (nextAttemptNumber > maxRetryAttempts()) {
      this.metricsService.increment('hcm_sync_dead_lettered');
      this.alertService.notify('Time-off sync moved to dead-letter handling.', {
        requestId: request.id,
        error: error.message,
      });

      return {
        requestId: request.id,
        status: RequestStatus.FAILED,
        failureReason: error.message,
      };
    }

    this.metricsService.increment('hcm_sync_retry_scheduled');
    this.logger.warn(
      JSON.stringify({
        event: 'hcm_sync_retry_scheduled',
        requestId: request.id,
        error: error.message,
        retryCount: nextAttemptNumber,
      }),
    );

    return {
      requestId: request.id,
      status: RequestStatus.RETRYING,
      failureReason: error.message,
    };
  }

  private async handleTerminalFailure(
    request: TimeOffRequest,
    error: HcmException,
    outboxEvent?: OutboxEvent,
  ): Promise<SyncResponse> {
    await this.dataSource.transaction(async (manager) => {
      const requestRepository = manager.getRepository(TimeOffRequest);
      const balanceRepository = manager.getRepository(Balance);
      const currentRequest = await requestRepository.findOneByOrFail({ id: request.id });
      const balance = await balanceRepository.findOneByOrFail({
        employeeId: currentRequest.employeeId,
        locationId: currentRequest.locationId,
      });

      const previousReservedDays = balance.reservedDays;
      currentRequest.status = RequestStatus.REJECTED;
      currentRequest.failureReason = error.message;
      currentRequest.hcmCorrelationId = error.correlationId ?? null;
      await requestRepository.save(currentRequest);

      balance.reservedDays = Math.max(0, balance.reservedDays - currentRequest.days);
      balance.syncState =
        balance.hcmBalanceDays - balance.reservedDays >= 0
          ? BalanceSyncState.HEALTHY
          : BalanceSyncState.CONFLICT;
      balance.version += 1;
      const savedBalance = await balanceRepository.save(balance);

      await this.auditService.record(
        {
          entityType: 'TimeOffRequest',
          entityId: currentRequest.id,
          action: AuditAction.REQUEST_REJECTED,
          actorId: currentRequest.approvedBy,
          metadata: {
            error: error.message,
            code: error.code,
          },
        },
        manager,
      );

      await this.balanceLedgerService.record(
        {
          balanceId: savedBalance.id,
          requestId: currentRequest.id,
          employeeId: currentRequest.employeeId,
          locationId: currentRequest.locationId,
          type: BalanceTransactionType.RESERVATION_RELEASED,
          deltaReservedDays: savedBalance.reservedDays - previousReservedDays,
          reason: 'Reservation released after terminal HCM rejection.',
          metadata: {
            code: error.code,
          },
        },
        manager,
      );

      if (outboxEvent) {
        outboxEvent.state = OutboxState.COMPLETED;
        outboxEvent.lastError = error.message;
        await manager.getRepository(OutboxEvent).save(outboxEvent);
      }
    });

    this.metricsService.increment('hcm_sync_terminal_failure');
    return {
      requestId: request.id,
      status: RequestStatus.REJECTED,
      failureReason: error.message,
    };
  }

  private async applyBatchBalance(
    employeeId: string,
    locationId: string,
    balanceDays: number,
    sourceTimestamp: Date,
    timezone: string,
  ): Promise<{
    applied: boolean;
    ignored: boolean;
    conflict: boolean;
    manualReview: boolean;
  }> {
    await this.ensureEmployee(employeeId, locationId, timezone);

    const { balance, ignored } = await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(Balance);
      let current = await repository.findOne({
        where: { employeeId, locationId },
      });

      if (!current) {
        current = repository.create({
          employeeId,
          locationId,
          hcmBalanceDays: balanceDays,
          reservedDays: 0,
          syncState: BalanceSyncState.HEALTHY,
          version: 1,
          lastSyncedAt: new Date(),
          lastAppliedSourceTimestamp: sourceTimestamp,
          reconciliationAttempts: 0,
        });
      } else if (
        current.lastAppliedSourceTimestamp &&
        sourceTimestamp <= current.lastAppliedSourceTimestamp
      ) {
        return { balance: current, ignored: true };
      } else {
        const previousBalance = current.hcmBalanceDays;
        current.hcmBalanceDays = balanceDays;
        current.lastSyncedAt = new Date();
        current.lastAppliedSourceTimestamp = sourceTimestamp;
        current.version += 1;

        await this.balanceLedgerService.record(
          {
            balanceId: current.id,
            employeeId,
            locationId,
            type: BalanceTransactionType.BATCH_RECONCILED,
            deltaHcmBalanceDays: balanceDays - previousBalance,
            reason: 'Applied batch HCM snapshot.',
            metadata: {
              sourceTimestamp: sourceTimestamp.toISOString(),
            },
          },
          manager,
        );
      }

      current.syncState =
        current.hcmBalanceDays - current.reservedDays >= 0
          ? BalanceSyncState.HEALTHY
          : BalanceSyncState.CONFLICT;
      const saved = await repository.save(current);

      await this.auditService.record(
        {
          entityType: 'Balance',
          entityId: saved.id,
          action: AuditAction.BATCH_APPLIED,
          metadata: {
            employeeId,
            locationId,
            balanceDays,
            sourceTimestamp: sourceTimestamp.toISOString(),
          },
        },
        manager,
      );

      return { balance: saved, ignored: false };
    });

    if (ignored) {
      return {
        applied: false,
        ignored: true,
        conflict: false,
        manualReview: false,
      };
    }

    if (balance.hcmBalanceDays - balance.reservedDays < 0) {
      const resolvedBalance = await this.resolveConflict(balance.id);
      return {
        applied: true,
        ignored: false,
        conflict: true,
        manualReview: resolvedBalance.syncState === BalanceSyncState.MANUAL_REVIEW,
      };
    }

    return {
      applied: true,
      ignored: false,
      conflict: false,
      manualReview: false,
    };
  }

  private async resolveConflict(balanceId: string): Promise<Balance> {
    let balance = await this.balanceRepository.findOneByOrFail({ id: balanceId });
    this.metricsService.increment('balance_conflict_detected');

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

          current.syncState =
            current.hcmBalanceDays - current.reservedDays >= 0
              ? BalanceSyncState.HEALTHY
              : BalanceSyncState.CONFLICT;
          const saved = await repository.save(current);

          await this.auditService.record(
            {
              entityType: 'Balance',
              entityId: saved.id,
              action:
                saved.syncState === BalanceSyncState.HEALTHY
                  ? AuditAction.CONFLICT_RESOLVED
                  : AuditAction.CONFLICT_DETECTED,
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
          return balance;
        }
      } catch (error) {
        if (!(error instanceof HcmException)) {
          throw error;
        }
      }
    }

    balance = await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(Balance);
      const current = await repository.findOneByOrFail({ id: balanceId });
      current.syncState = BalanceSyncState.MANUAL_REVIEW;
      current.reconciliationAttempts = 3;
      const saved = await repository.save(current);

      await this.auditService.record(
        {
          entityType: 'Balance',
          entityId: saved.id,
          action: AuditAction.MANUAL_REVIEW_REQUIRED,
          metadata: {
            employeeId: saved.employeeId,
            locationId: saved.locationId,
          },
        },
        manager,
      );

      return saved;
    });

    this.alertService.notify('Balance moved to manual review after unresolved conflict.', {
      balanceId,
    });

    return balance;
  }

  private async ensureEmployee(
    employeeId: string,
    locationId: string,
    timezone: string,
  ): Promise<void> {
    const existing = await this.employeeRepository.findOne({
      where: { externalEmployeeId: employeeId },
    });

    if (!existing) {
      try {
        await this.employeeRepository.save({
          externalEmployeeId: employeeId,
          defaultLocationId: locationId,
          timezone,
        });
      } catch (error) {
        if (!isUniqueConstraintError(error)) {
          throw error;
        }
      }
      return;
    }

    if (existing.defaultLocationId !== locationId || existing.timezone !== timezone) {
      existing.defaultLocationId = locationId;
      existing.timezone = timezone;
      await this.employeeRepository.save(existing);
    }
  }
}
