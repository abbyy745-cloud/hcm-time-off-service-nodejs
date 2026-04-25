import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { BalanceService } from '../balance/balance.service';
import { AuditService } from '../common/audit.service';
import { BalanceLedgerService } from '../common/balance-ledger.service';
import { AuditAction } from '../common/enums/audit-action.enum';
import { BalanceTransactionType } from '../common/enums/balance-transaction-type.enum';
import { OutboxState } from '../common/enums/outbox-state.enum';
import { RequestStatus } from '../common/enums/request-status.enum';
import { LocalLockService } from '../common/local-lock.service';
import { normalizeDateRange } from '../common/utils/date.util';
import { Balance } from '../entities/balance.entity';
import { OutboxEvent } from '../entities/outbox-event.entity';
import { TimeOffRequest } from '../entities/time-off-request.entity';
import { HcmSyncService } from '../hcm-sync/hcm-sync.service';
import { ApproveTimeOffRequestDto } from './dto/approve-time-off-request.dto';
import { CreateTimeOffRequestDto } from './dto/create-time-off-request.dto';
import { RejectTimeOffRequestDto } from './dto/reject-time-off-request.dto';

const OPEN_REQUEST_STATUSES = [
  RequestStatus.PENDING,
  RequestStatus.APPROVED,
  RequestStatus.RETRYING,
  RequestStatus.SYNCED,
];

@Injectable()
export class TimeOffService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(TimeOffRequest)
    private readonly timeOffRequestRepository: Repository<TimeOffRequest>,
    @InjectRepository(OutboxEvent)
    private readonly outboxRepository: Repository<OutboxEvent>,
    private readonly balanceService: BalanceService,
    private readonly hcmSyncService: HcmSyncService,
    private readonly auditService: AuditService,
    private readonly balanceLedgerService: BalanceLedgerService,
    private readonly localLockService: LocalLockService,
  ) {}

  async createRequest(dto: CreateTimeOffRequestDto, idempotencyKey: string) {
    const timezone = dto.timezone ?? 'UTC';
    const dateRange = normalizeDateRange(dto.startDate, dto.endDate, timezone);

    return this.localLockService.runExclusive(
      `request:${dto.employeeId}:${dto.locationId}`,
      async () => {
        await this.balanceService.ensureLocalBalanceSnapshot(dto.employeeId, dto.locationId, timezone);

        let created:
          | {
              request: TimeOffRequest;
              balance: Balance;
            }
          | undefined;

        for (let attempt = 0; attempt < 3; attempt += 1) {
          try {
            created = await this.dataSource.transaction(async (manager) => {
              await this.ensureNoOverlap(
                manager.getRepository(TimeOffRequest),
                dto.employeeId,
                dto.locationId,
                dateRange.startDate,
                dateRange.endDate,
              );

              const balance = await this.balanceService.reserveBalance(
                manager,
                dto.employeeId,
                dto.locationId,
                dto.days,
              );

              const request = await manager.getRepository(TimeOffRequest).save({
                employeeId: dto.employeeId,
                locationId: dto.locationId,
                startDate: dateRange.startDate,
                endDate: dateRange.endDate,
                days: dto.days,
                status: RequestStatus.PENDING,
                idempotencyKey,
                hcmCorrelationId: null,
                retryCount: 0,
                failureReason: null,
                approvedBy: null,
                rejectedBy: null,
                timezone,
              });

              await this.auditService.record(
                {
                  entityType: 'TimeOffRequest',
                  entityId: request.id,
                  action: AuditAction.REQUEST_CREATED,
                  actorId: dto.employeeId,
                  metadata: {
                    employeeId: dto.employeeId,
                    locationId: dto.locationId,
                    startDate: request.startDate,
                    endDate: request.endDate,
                    days: request.days,
                  },
                },
                manager,
              );

              await this.balanceLedgerService.record(
                {
                  balanceId: balance.id,
                  requestId: request.id,
                  employeeId: dto.employeeId,
                  locationId: dto.locationId,
                  type: BalanceTransactionType.RESERVATION_CREATED,
                  deltaReservedDays: dto.days,
                  reason: 'Reserved balance for new time-off request.',
                },
                manager,
              );

              return { request, balance };
            });
            break;
          } catch (error) {
            if (!this.isRetriableCreateRetry(error) || attempt === 2) {
              throw error;
            }

            await new Promise((resolve) => setTimeout(resolve, 25));
          }
        }

        if (!created) {
          throw new ConflictException(
            'Unable to create the time-off request after concurrency retries.',
          );
        }

        return {
          requestId: created.request.id,
          status: created.request.status,
          balance: {
            hcmBalanceDays: created.balance.hcmBalanceDays,
            reservedDays: created.balance.reservedDays,
            effectiveAvailableDays: Number(
              (created.balance.hcmBalanceDays - created.balance.reservedDays).toFixed(2),
            ),
          },
        };
      },
    );
  }

  private isRetriableCreateRetry(error: unknown): boolean {
    if (
      error instanceof ConflictException &&
      typeof error.message === 'string' &&
      error.message.includes('Concurrent balance update detected')
    ) {
      return true;
    }

    if (error instanceof Error) {
      return (
        error.message.includes('cannot start a transaction within a transaction') ||
        error.message.includes('Transaction is not started yet') ||
        error.message.includes('SQLITE_BUSY')
      );
    }

    return false;
  }

  async approveRequest(dto: ApproveTimeOffRequestDto) {
    const request = await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(TimeOffRequest);
      const currentRequest = await repository.findOne({
        where: { id: dto.requestId },
      });

      if (!currentRequest) {
        throw new NotFoundException(`Time-off request "${dto.requestId}" was not found.`);
      }

      if (currentRequest.status !== RequestStatus.PENDING) {
        throw new ConflictException(
          `Time-off request "${dto.requestId}" is in status "${currentRequest.status}" and cannot be approved.`,
        );
      }

      currentRequest.status = RequestStatus.APPROVED;
      currentRequest.approvedBy = dto.approverId;
      currentRequest.failureReason = null;
      await repository.save(currentRequest);

      await this.auditService.record(
        {
          entityType: 'TimeOffRequest',
          entityId: currentRequest.id,
          action: AuditAction.REQUEST_APPROVED,
          actorId: dto.approverId,
        },
        manager,
      );

      return currentRequest;
    });

    const syncResult = await this.hcmSyncService.syncApprovedRequest(request.id);
    const balance = await this.balanceService.getBalanceView(request.employeeId, request.locationId);

    return {
      requestId: request.id,
      status: syncResult.status,
      failureReason: syncResult.failureReason,
      balance,
    };
  }

  async rejectRequest(dto: RejectTimeOffRequestDto) {
    const result = await this.dataSource.transaction(async (manager) => {
      const requestRepository = manager.getRepository(TimeOffRequest);
      const currentRequest = await requestRepository.findOne({
        where: { id: dto.requestId },
      });

      if (!currentRequest) {
        throw new NotFoundException(`Time-off request "${dto.requestId}" was not found.`);
      }

      if (
        currentRequest.status === RequestStatus.REJECTED ||
        currentRequest.status === RequestStatus.CANCELLED ||
        currentRequest.status === RequestStatus.FAILED ||
        currentRequest.status === RequestStatus.SYNCED
      ) {
        throw new ConflictException(
          `Time-off request "${dto.requestId}" is in status "${currentRequest.status}" and cannot be rejected.`,
        );
      }

      const balance = await manager.getRepository(Balance).findOneByOrFail({
        employeeId: currentRequest.employeeId,
        locationId: currentRequest.locationId,
      });
      const previousReservedDays = balance.reservedDays;
      currentRequest.status = RequestStatus.REJECTED;
      currentRequest.rejectedBy = dto.approverId;
      currentRequest.failureReason = dto.reason;
      await requestRepository.save(currentRequest);

      const updatedBalance = await this.balanceService.releaseReservedDays(
        manager,
        balance.id,
        currentRequest.days,
      );

      await manager
        .createQueryBuilder()
        .update(OutboxEvent)
        .set({ state: OutboxState.COMPLETED })
        .where('eventType = :eventType AND payload LIKE :payload', {
          eventType: 'SYNC_TIME_OFF_REQUEST',
          payload: `%${currentRequest.id}%`,
        })
        .execute();

      await this.auditService.record(
        {
          entityType: 'TimeOffRequest',
          entityId: currentRequest.id,
          action: AuditAction.REQUEST_REJECTED,
          actorId: dto.approverId,
          metadata: {
            reason: dto.reason,
          },
        },
        manager,
      );

      await this.balanceLedgerService.record(
        {
          balanceId: updatedBalance.id,
          requestId: currentRequest.id,
          employeeId: currentRequest.employeeId,
          locationId: currentRequest.locationId,
          type: BalanceTransactionType.RESERVATION_RELEASED,
          deltaReservedDays: updatedBalance.reservedDays - previousReservedDays,
          reason: 'Reservation released after request rejection.',
        },
        manager,
      );

      return {
        requestId: currentRequest.id,
        status: currentRequest.status,
        failureReason: currentRequest.failureReason,
        balance: {
          hcmBalanceDays: updatedBalance.hcmBalanceDays,
          reservedDays: updatedBalance.reservedDays,
          effectiveAvailableDays: Number(
            (updatedBalance.hcmBalanceDays - updatedBalance.reservedDays).toFixed(2),
          ),
        },
      };
    });

    return result;
  }

  private async ensureNoOverlap(
    repository: Repository<TimeOffRequest>,
    employeeId: string,
    locationId: string,
    startDate: string,
    endDate: string,
  ): Promise<void> {
    const overlapping = await repository
      .createQueryBuilder('request')
      .where('request.employeeId = :employeeId', { employeeId })
      .andWhere('request.locationId = :locationId', { locationId })
      .andWhere('request.status IN (:...statuses)', { statuses: OPEN_REQUEST_STATUSES })
      .andWhere('request.startDate <= :endDate', { endDate })
      .andWhere('request.endDate >= :startDate', { startDate })
      .getOne();

    if (overlapping) {
      throw new ConflictException('Request overlaps with an existing time-off request.');
    }
  }
}
