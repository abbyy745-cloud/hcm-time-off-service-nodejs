import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { TypeOrmModule } from '@nestjs/typeorm';
import { join } from 'path';
import { BalanceModule } from './balance/balance.module';
import { CommonModule } from './common/common.module';
import { AuditLog } from './entities/audit-log.entity';
import { BalanceTransaction } from './entities/balance-transaction.entity';
import { Balance } from './entities/balance.entity';
import { Employee } from './entities/employee.entity';
import { IdempotencyRecord } from './entities/idempotency-record.entity';
import { OutboxEvent } from './entities/outbox-event.entity';
import { TimeOffRequest } from './entities/time-off-request.entity';
import { HcmSyncModule } from './hcm-sync/hcm-sync.module';
import { TimeOffModule } from './time-off/time-off.module';

@Module({
  imports: [
    TypeOrmModule.forRoot({
      type: 'sqlite',
      database: process.env.DB_PATH ?? join(process.cwd(), 'timeoff.sqlite'),
      synchronize: true,
      dropSchema: process.env.NODE_ENV === 'test',
      entities: [
        AuditLog,
        Balance,
        BalanceTransaction,
        Employee,
        IdempotencyRecord,
        OutboxEvent,
        TimeOffRequest,
      ],
    }),
    ScheduleModule.forRoot(),
    ThrottlerModule.forRoot([
      {
        ttl: 60_000,
        limit: 60,
      },
    ]),
    CommonModule,
    HcmSyncModule,
    BalanceModule,
    TimeOffModule,
  ],
  providers: [
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
})
export class AppModule {}
