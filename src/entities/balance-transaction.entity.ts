import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { BalanceTransactionType } from '../common/enums/balance-transaction-type.enum';

@Entity({ name: 'balance_transactions' })
export class BalanceTransaction {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column()
  balanceId!: string;

  @Column({ type: 'varchar', nullable: true })
  requestId!: string | null;

  @Column()
  employeeId!: string;

  @Column()
  locationId!: string;

  @Column({ type: 'varchar' })
  type!: BalanceTransactionType;

  @Column('real', { default: 0 })
  deltaHcmBalanceDays!: number;

  @Column('real', { default: 0 })
  deltaReservedDays!: number;

  @Column()
  reason!: string;

  @Column({ type: 'text', nullable: true })
  metadata!: string | null;

  @CreateDateColumn()
  createdAt!: Date;
}
