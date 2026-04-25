import { randomUUID } from 'crypto';
import request from 'supertest';
import { HcmSyncService } from '../src/hcm-sync/hcm-sync.service';
import { HcmScenarioType } from '../src/common/enums/hcm-scenario-type.enum';
import { OutboxState } from '../src/common/enums/outbox-state.enum';
import { RequestStatus } from '../src/common/enums/request-status.enum';
import { createTestApp, TestAppContext } from './test-app.factory';

describe('Retry worker', () => {
  let context: TestAppContext;
  let hcmSyncService: HcmSyncService;

  beforeEach(async () => {
    context = await createTestApp();
    hcmSyncService = context.app.get(HcmSyncService);
  });

  afterEach(async () => {
    await context.app.close();
  });

  it('retries transient HCM failures and eventually dead-letters the request', async () => {
    const alertSpy = jest.spyOn(context.alertService, 'notify');
    context.mockHcm.seedBalance('emp-600', 'loc-1', 10);

    const createResponse = await request(context.app.getHttpServer())
      .post('/time-off/request')
      .set('Idempotency-Key', randomUUID())
      .send({
        employeeId: 'emp-600',
        locationId: 'loc-1',
        startDate: '2026-09-01',
        endDate: '2026-09-02',
        days: 2,
      })
      .expect(201);

    context.mockHcm.setScenario('emp-600', 'loc-1', {
      type: HcmScenarioType.TIMEOUT,
    });

    const approveResponse = await request(context.app.getHttpServer())
      .post('/time-off/approve')
      .set('Idempotency-Key', randomUUID())
      .send({
        requestId: createResponse.body.requestId,
        approverId: 'mgr-6',
      })
      .expect(200);

    expect(approveResponse.body.status).toBe(RequestStatus.RETRYING);

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const outbox = await context.outboxRepository.findOneByOrFail({
        eventType: 'SYNC_TIME_OFF_REQUEST',
      });
      outbox.nextAttemptAt = new Date(0);
      await context.outboxRepository.save(outbox);
      await hcmSyncService.processDueEvents();
    }

    const requestRecord = await context.requestRepository.findOneByOrFail({
      id: createResponse.body.requestId,
    });
    const outboxRecord = await context.outboxRepository.findOneByOrFail({
      eventType: 'SYNC_TIME_OFF_REQUEST',
    });

    expect(requestRecord.status).toBe(RequestStatus.FAILED);
    expect(outboxRecord.state).toBe(OutboxState.DEAD_LETTERED);
    expect(alertSpy).toHaveBeenCalled();
  });
});
