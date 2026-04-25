import { randomUUID } from 'crypto';
import request from 'supertest';
import { HcmScenarioType } from '../src/common/enums/hcm-scenario-type.enum';
import { RequestStatus } from '../src/common/enums/request-status.enum';
import { createTestApp, TestAppContext } from './test-app.factory';

describe('Time-off API', () => {
  let context: TestAppContext;

  beforeEach(async () => {
    context = await createTestApp();
  });

  afterEach(async () => {
    await context.app.close();
  });

  it('creates, approves, and syncs a request end-to-end', async () => {
    context.mockHcm.seedBalance('emp-100', 'loc-1', 10);

    const createResponse = await request(context.app.getHttpServer())
      .post('/time-off/request')
      .set('Idempotency-Key', randomUUID())
      .send({
        employeeId: 'emp-100',
        locationId: 'loc-1',
        startDate: '2026-05-01',
        endDate: '2026-05-02',
        days: 2,
      })
      .expect(201);

    expect(createResponse.body.status).toBe(RequestStatus.PENDING);
    expect(createResponse.body.balance.effectiveAvailableDays).toBe(8);

    const approveResponse = await request(context.app.getHttpServer())
      .post('/time-off/approve')
      .set('Idempotency-Key', randomUUID())
      .send({
        requestId: createResponse.body.requestId,
        approverId: 'mgr-1',
      })
      .expect(200);

    expect(approveResponse.body.status).toBe(RequestStatus.SYNCED);
    expect(approveResponse.body.balance.effectiveAvailableDays).toBe(8);

    const balanceResponse = await request(context.app.getHttpServer())
      .get('/balance')
      .query({
        employeeId: 'emp-100',
        locationId: 'loc-1',
      })
      .expect(200);

    expect(balanceResponse.body.hcmBalanceDays).toBe(8);
    expect(balanceResponse.body.reservedDays).toBe(0);
  });

  it('replays duplicate idempotent request responses', async () => {
    const idempotencyKey = randomUUID();

    const firstResponse = await request(context.app.getHttpServer())
      .post('/time-off/request')
      .set('Idempotency-Key', idempotencyKey)
      .send({
        employeeId: 'emp-200',
        locationId: 'loc-1',
        startDate: '2026-06-01',
        endDate: '2026-06-02',
        days: 2,
      })
      .expect(201);

    const secondResponse = await request(context.app.getHttpServer())
      .post('/time-off/request')
      .set('Idempotency-Key', idempotencyKey)
      .send({
        employeeId: 'emp-200',
        locationId: 'loc-1',
        startDate: '2026-06-01',
        endDate: '2026-06-02',
        days: 2,
      })
      .expect(201);

    expect(secondResponse.body).toEqual(firstResponse.body);
  });

  it('rejects overlapping date ranges for the same employee and location', async () => {
    await request(context.app.getHttpServer())
      .post('/time-off/request')
      .set('Idempotency-Key', randomUUID())
      .send({
        employeeId: 'emp-300',
        locationId: 'loc-1',
        startDate: '2026-05-01',
        endDate: '2026-05-05',
        days: 5,
      })
      .expect(201);

    const overlappingResponse = await request(context.app.getHttpServer())
      .post('/time-off/request')
      .set('Idempotency-Key', randomUUID())
      .send({
        employeeId: 'emp-300',
        locationId: 'loc-1',
        startDate: '2026-05-03',
        endDate: '2026-05-06',
        days: 4,
      })
      .expect(409);

    expect(overlappingResponse.body.message).toBe('Request overlaps with an existing time-off request.');
  });

  it('returns terminal HCM failures as rejected and releases the reservation', async () => {
    context.mockHcm.seedBalance('emp-400', 'loc-1', 3);

    const createResponse = await request(context.app.getHttpServer())
      .post('/time-off/request')
      .set('Idempotency-Key', randomUUID())
      .send({
        employeeId: 'emp-400',
        locationId: 'loc-1',
        startDate: '2026-07-01',
        endDate: '2026-07-02',
        days: 2,
      })
      .expect(201);

    context.mockHcm.setScenario('emp-400', 'loc-1', {
      type: HcmScenarioType.INSUFFICIENT_BALANCE,
    });

    const approveResponse = await request(context.app.getHttpServer())
      .post('/time-off/approve')
      .set('Idempotency-Key', randomUUID())
      .send({
        requestId: createResponse.body.requestId,
        approverId: 'mgr-2',
      })
      .expect(200);

    expect(approveResponse.body.status).toBe(RequestStatus.REJECTED);

    const balance = await context.balanceRepository.findOneByOrFail({
      employeeId: 'emp-400',
      locationId: 'loc-1',
    });
    expect(balance.reservedDays).toBe(0);
  });
});
