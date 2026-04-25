import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditLog } from '../entities/audit-log.entity';
import { BalanceTransaction } from '../entities/balance-transaction.entity';
import { IdempotencyRecord } from '../entities/idempotency-record.entity';
import { OutboxEvent } from '../entities/outbox-event.entity';
import { AuditService } from './audit.service';
import { BalanceLedgerService } from './balance-ledger.service';
import { IdempotencyService } from './idempotency/idempotency.service';
import { LocalLockService } from './local-lock.service';
import { AlertService } from './observability/alert.service';
import { MetricsService } from './observability/metrics.service';
import { OutboxService } from './outbox.service';

@Module({
  imports: [TypeOrmModule.forFeature([AuditLog, BalanceTransaction, IdempotencyRecord, OutboxEvent])],
  providers: [
    IdempotencyService,
    AuditService,
    BalanceLedgerService,
    OutboxService,
    LocalLockService,
    AlertService,
    MetricsService,
  ],
  exports: [
    IdempotencyService,
    AuditService,
    BalanceLedgerService,
    OutboxService,
    LocalLockService,
    AlertService,
    MetricsService,
  ],
})
export class CommonModule {}
