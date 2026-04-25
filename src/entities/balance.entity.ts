import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { BalanceSyncState } from '../common/enums/balance-sync-state.enum';

@Entity({ name: 'balances' })
@Index(['employeeId', 'locationId'], { unique: true })
export class Balance {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column()
  employeeId!: string;

  @Column()
  locationId!: string;

  @Column('real', { default: 0 })
  hcmBalanceDays!: number;

  @Column('real', { default: 0 })
  reservedDays!: number;

  @Column({ type: 'varchar', default: BalanceSyncState.STALE })
  syncState!: BalanceSyncState;

  @Column({ default: 0 })
  version!: number;

  @Column({ type: 'datetime', nullable: true })
  lastSyncedAt!: Date | null;

  @Column({ type: 'datetime', nullable: true })
  lastAppliedSourceTimestamp!: Date | null;

  @Column({ default: 0 })
  reconciliationAttempts!: number;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}
