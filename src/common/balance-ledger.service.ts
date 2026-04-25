import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { BalanceTransaction } from '../entities/balance-transaction.entity';
import { BalanceTransactionType } from './enums/balance-transaction-type.enum';

@Injectable()
export class BalanceLedgerService {
  constructor(
    @InjectRepository(BalanceTransaction)
    private readonly balanceTransactionRepository: Repository<BalanceTransaction>,
  ) {}

  async record(
    entry: {
      balanceId: string;
      requestId?: string | null;
      employeeId: string;
      locationId: string;
      type: BalanceTransactionType;
      deltaHcmBalanceDays?: number;
      deltaReservedDays?: number;
      reason: string;
      metadata?: Record<string, unknown>;
    },
    manager?: EntityManager,
  ): Promise<BalanceTransaction> {
    const repository = manager
      ? manager.getRepository(BalanceTransaction)
      : this.balanceTransactionRepository;

    return repository.save({
      balanceId: entry.balanceId,
      requestId: entry.requestId ?? null,
      employeeId: entry.employeeId,
      locationId: entry.locationId,
      type: entry.type,
      deltaHcmBalanceDays: entry.deltaHcmBalanceDays ?? 0,
      deltaReservedDays: entry.deltaReservedDays ?? 0,
      reason: entry.reason,
      metadata: entry.metadata ? JSON.stringify(entry.metadata) : null,
    });
  }
}
