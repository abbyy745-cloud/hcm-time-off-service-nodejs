import { randomUUID } from 'crypto';
import request from 'supertest';
import { BalanceSyncState } from '../src/common/enums/balance-sync-state.enum';
import { createTestApp, TestAppContext } from './test-app.factory';

describe('HCM sync and reconciliation', () => {
  let context: TestAppContext;

  beforeEach(async () => {
    context = await createTestApp();
  });

  afterEach(async () => {
    await context.app.close();
  });

  it('ignores out-of-order batch snapshots', async () => {
    await request(context.app.getHttpServer())
      .post('/hcm-sync/batch')
      .set('Idempotency-Key', randomUUID())
      .send({
        sourceTimestamp: '2026-04-24T10:00:00.000Z',
        balances: [
          {
            employeeId: 'emp-500',
            locationId: 'loc-1',
            balanceDays: 15,
          },
        ],
      })
      .expect(202);

    const olderBatchResponse = await request(context.app.getHttpServer())
      .post('/hcm-sync/batch')
      .set('Idempotency-Key', randomUUID())
      .send({
        sourceTimestamp: '2026-04-24T09:00:00.000Z',
        balances: [
          {
            employeeId: 'emp-500',
            locationId: 'loc-1',
            balanceDays: 1,
          },
        ],
      })
      .expect(202);

    expect(olderBatchResponse.body.ignored).toBe(1);
    const balance = await context.balanceRepository.findOneByOrFail({
      employeeId: 'emp-500',
      locationId: 'loc-1',
    });
    expect(balance.hcmBalanceDays).toBe(15);
  });

  it('moves unresolved negative balances to manual review', async () => {
    await request(context.app.getHttpServer())
      .post('/time-off/request')
      .set('Idempotency-Key', randomUUID())
      .send({
        employeeId: 'emp-501',
        locationId: 'loc-1',
        startDate: '2026-08-01',
        endDate: '2026-08-03',
        days: 5,
      })
      .expect(201);

    context.mockHcm.seedBalance('emp-501', 'loc-1', 1);

    await request(context.app.getHttpServer())
      .post('/hcm-sync/batch')
      .set('Idempotency-Key', randomUUID())
      .send({
        sourceTimestamp: '2026-04-24T12:00:00.000Z',
        balances: [
          {
            employeeId: 'emp-501',
            locationId: 'loc-1',
            balanceDays: 1,
          },
        ],
      })
      .expect(202);

    const balance = await context.balanceRepository.findOneByOrFail({
      employeeId: 'emp-501',
      locationId: 'loc-1',
    });

    expect(balance.syncState).toBe(BalanceSyncState.MANUAL_REVIEW);
  });
});
