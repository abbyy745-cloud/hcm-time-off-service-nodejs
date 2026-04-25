import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { INestApplication } from '@nestjs/common';
import { Repository } from 'typeorm';
import { AppModule } from '../src/app.module';
import { AlertService } from '../src/common/observability/alert.service';
import { AuditLog } from '../src/entities/audit-log.entity';
import { BalanceTransaction } from '../src/entities/balance-transaction.entity';
import { Balance } from '../src/entities/balance.entity';
import { IdempotencyRecord } from '../src/entities/idempotency-record.entity';
import { OutboxEvent } from '../src/entities/outbox-event.entity';
import { TimeOffRequest } from '../src/entities/time-off-request.entity';
import { MockHcmClient } from '../src/hcm-sync/mock-hcm.client';

export interface TestAppContext {
  app: INestApplication;
  mockHcm: MockHcmClient;
  alertService: AlertService;
  balanceRepository: Repository<Balance>;
  requestRepository: Repository<TimeOffRequest>;
  outboxRepository: Repository<OutboxEvent>;
  auditRepository: Repository<AuditLog>;
  balanceTransactionRepository: Repository<BalanceTransaction>;
  idempotencyRepository: Repository<IdempotencyRecord>;
}

export async function createTestApp(): Promise<TestAppContext> {
  process.env.NODE_ENV = 'test';
  process.env.DB_PATH = ':memory:';

  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  const app = moduleRef.createNestApplication();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );
  await app.init();

  const mockHcm = moduleRef.get(MockHcmClient);
  mockHcm.reset();

  return {
    app,
    mockHcm,
    alertService: moduleRef.get(AlertService),
    balanceRepository: moduleRef.get(getRepositoryToken(Balance)),
    requestRepository: moduleRef.get(getRepositoryToken(TimeOffRequest)),
    outboxRepository: moduleRef.get(getRepositoryToken(OutboxEvent)),
    auditRepository: moduleRef.get(getRepositoryToken(AuditLog)),
    balanceTransactionRepository: moduleRef.get(getRepositoryToken(BalanceTransaction)),
    idempotencyRepository: moduleRef.get(getRepositoryToken(IdempotencyRecord)),
  };
}
