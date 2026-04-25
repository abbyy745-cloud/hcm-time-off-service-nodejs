import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CommonModule } from '../common/common.module';
import { Balance } from '../entities/balance.entity';
import { Employee } from '../entities/employee.entity';
import { OutboxEvent } from '../entities/outbox-event.entity';
import { TimeOffRequest } from '../entities/time-off-request.entity';
import { HCM_CLIENT } from './hcm.constants';
import { HcmSyncController } from './hcm-sync.controller';
import { HcmSyncService } from './hcm-sync.service';
import { MockHcmClient } from './mock-hcm.client';

@Module({
  imports: [TypeOrmModule.forFeature([Balance, Employee, OutboxEvent, TimeOffRequest]), CommonModule],
  controllers: [HcmSyncController],
  providers: [
    MockHcmClient,
    {
      provide: HCM_CLIENT,
      useExisting: MockHcmClient,
    },
    HcmSyncService,
  ],
  exports: [HCM_CLIENT, HcmSyncService, MockHcmClient],
})
export class HcmSyncModule {}
