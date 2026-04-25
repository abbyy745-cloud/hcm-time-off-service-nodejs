import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { RequestStatus } from '../common/enums/request-status.enum';

@Entity({ name: 'time_off_requests' })
@Index(['employeeId', 'locationId', 'startDate', 'endDate'])
export class TimeOffRequest {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column()
  employeeId!: string;

  @Column()
  locationId!: string;

  @Column()
  startDate!: string;

  @Column()
  endDate!: string;

  @Column('real')
  days!: number;

  @Column({ type: 'varchar', default: RequestStatus.PENDING })
  status!: RequestStatus;

  @Column({ type: 'varchar', nullable: true })
  idempotencyKey!: string | null;

  @Column({ type: 'varchar', nullable: true })
  hcmCorrelationId!: string | null;

  @Column({ default: 0 })
  retryCount!: number;

  @Column({ type: 'text', nullable: true })
  failureReason!: string | null;

  @Column({ type: 'varchar', nullable: true })
  approvedBy!: string | null;

  @Column({ type: 'varchar', nullable: true })
  rejectedBy!: string | null;

  @Column({ type: 'varchar', nullable: true })
  timezone!: string | null;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}
