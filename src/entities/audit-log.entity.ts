import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm';

@Entity({ name: 'audit_logs' })
export class AuditLog {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column()
  entityType!: string;

  @Column()
  entityId!: string;

  @Column()
  action!: string;

  @Column({ type: 'varchar', nullable: true })
  actorId!: string | null;

  @Column({ type: 'text', nullable: true })
  metadata!: string | null;

  @CreateDateColumn()
  createdAt!: Date;
}
