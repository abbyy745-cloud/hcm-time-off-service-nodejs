import { randomUUID } from 'crypto';
import request from 'supertest';
import { createTestApp, TestAppContext } from './test-app.factory';

describe('Concurrency protection', () => {
  let context: TestAppContext;

  beforeEach(async () => {
    context = await createTestApp();
  });

  afterEach(async () => {
    await context.app.close();
  });

  it('does not overspend balance under concurrent requests', async () => {
    context.mockHcm.seedBalance('emp-700', 'loc-1', 6);

    const payloads = [1, 2, 3].map((index) =>
      request(context.app.getHttpServer())
        .post('/time-off/request')
        .set('Idempotency-Key', randomUUID())
        .send({
          employeeId: 'emp-700',
          locationId: 'loc-1',
          startDate: `2026-10-0${index}`,
          endDate: `2026-10-0${index}`,
          days: 3,
        }),
    );

    const responses = await Promise.all(payloads);
    const successCount = responses.filter((response) => response.status === 201).length;
    const failureCount = responses.filter((response) => response.status === 409).length;

    expect(successCount).toBe(2);
    expect(failureCount).toBe(1);

    const balance = await context.balanceRepository.findOneByOrFail({
      employeeId: 'emp-700',
      locationId: 'loc-1',
    });
    expect(balance.reservedDays).toBe(6);
  });
});
