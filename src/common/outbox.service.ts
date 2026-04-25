import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { OutboxEvent } from '../entities/outbox-event.entity';
import { OutboxState } from './enums/outbox-state.enum';

@Injectable()
export class OutboxService {
  constructor(
    @InjectRepository(OutboxEvent)
    private readonly outboxRepository: Repository<OutboxEvent>,
  ) {}

  async enqueue(
    eventType: string,
    payload: Record<string, unknown>,
    nextAttemptAt: Date,
    manager?: EntityManager,
  ): Promise<OutboxEvent> {
    const repository = manager ? manager.getRepository(OutboxEvent) : this.outboxRepository;
    return repository.save({
      eventType,
      payload: JSON.stringify(payload),
      state: OutboxState.PENDING,
      attemptCount: 0,
      nextAttemptAt,
      lastError: null,
      deadLetteredAt: null,
    });
  }
}
