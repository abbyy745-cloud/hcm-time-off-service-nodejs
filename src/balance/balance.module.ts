import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CommonModule } from '../common/common.module';
import { Balance } from '../entities/balance.entity';
import { Employee } from '../entities/employee.entity';
import { HcmSyncModule } from '../hcm-sync/hcm-sync.module';
import { BalanceController } from './balance.controller';
import { BalanceService } from './balance.service';

@Module({
  imports: [TypeOrmModule.forFeature([Balance, Employee]), CommonModule, HcmSyncModule],
  controllers: [BalanceController],
  providers: [BalanceService],
  exports: [BalanceService],
})
export class BalanceModule {}
