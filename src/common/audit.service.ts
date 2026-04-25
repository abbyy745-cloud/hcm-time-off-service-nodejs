import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { AuditLog } from '../entities/audit-log.entity';

@Injectable()
export class AuditService {
  constructor(
    @InjectRepository(AuditLog)
    private readonly auditLogRepository: Repository<AuditLog>,
  ) {}

  async record(
    entry: {
      entityType: string;
      entityId: string;
      action: string;
      actorId?: string | null;
      metadata?: Record<string, unknown>;
    },
    manager?: EntityManager,
  ): Promise<AuditLog> {
    const repository = manager ? manager.getRepository(AuditLog) : this.auditLogRepository;
    return repository.save({
      entityType: entry.entityType,
      entityId: entry.entityId,
      action: entry.action,
      actorId: entry.actorId ?? null,
      metadata: entry.metadata ? JSON.stringify(entry.metadata) : null,
    });
  }
}
