import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BalanceModule } from '../balance/balance.module';
import { CommonModule } from '../common/common.module';
import { OutboxEvent } from '../entities/outbox-event.entity';
import { TimeOffRequest } from '../entities/time-off-request.entity';
import { HcmSyncModule } from '../hcm-sync/hcm-sync.module';
import { TimeOffController } from './time-off.controller';
import { TimeOffService } from './time-off.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([TimeOffRequest, OutboxEvent]),
    CommonModule,
    BalanceModule,
    HcmSyncModule,
  ],
  controllers: [TimeOffController],
  providers: [TimeOffService],
})
export class TimeOffModule {}
