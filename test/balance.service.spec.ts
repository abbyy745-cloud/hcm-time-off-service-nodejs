import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { BalanceService } from '../src/balance/balance.service';
import { HcmScenarioType } from '../src/common/enums/hcm-scenario-type.enum';
import { BalanceSyncState } from '../src/common/enums/balance-sync-state.enum';
import { createTestApp, TestAppContext } from './test-app.factory';

describe('BalanceService', () => {
  let context: TestAppContext;
  let balanceService: BalanceService;
  let dataSource: DataSource;

  beforeEach(async () => {
    context = await createTestApp();
    balanceService = context.app.get(BalanceService);
    dataSource = context.app.get(DataSource);
  });

  afterEach(async () => {
    await context.app.close();
  });

  it('reserves and releases balance correctly', async () => {
    context.mockHcm.seedBalance('emp-1', 'loc-1', 10);
    await balanceService.ensureLocalBalanceSnapshot('emp-1', 'loc-1', 'UTC');

    let reservedBalanceId = '';
    await dataSource.transaction(async (manager) => {
      const reserved = await balanceService.reserveBalance(manager, 'emp-1', 'loc-1', 4);
      reservedBalanceId = reserved.id;
      expect(reserved.reservedDays).toBe(4);
      expect(reserved.hcmBalanceDays - reserved.reservedDays).toBe(6);
    });

    await dataSource.transaction(async (manager) => {
      const released = await balanceService.releaseReservedDays(manager, reservedBalanceId, 4);
      expect(released.reservedDays).toBe(0);
      expect(released.syncState).toBe(BalanceSyncState.HEALTHY);
    });
  });

  it('falls back to local cached data when fresh HCM reads time out', async () => {
    context.mockHcm.seedBalance('emp-2', 'loc-1', 12);
    await balanceService.ensureLocalBalanceSnapshot('emp-2', 'loc-1', 'UTC');
    context.mockHcm.setScenario('emp-2', 'loc-1', {
      type: HcmScenarioType.TIMEOUT,
      delayMs: 1,
    });

    const balance = await balanceService.getBalanceView('emp-2', 'loc-1', true);

    expect(balance.source).toBe('LOCAL_CACHE');
    expect(balance.isStale).toBe(true);
    expect(balance.hcmBalanceDays).toBe(12);
  });

  it('stores idempotent responses for replay', async () => {
    const id = randomUUID();
    await context.idempotencyRepository.save({
      key: id,
      scope: 'scope',
      requestHash: 'hash',
      statusCode: 201,
      responseBody: JSON.stringify({ ok: true }),
      resourceId: null,
      expiresAt: new Date(Date.now() + 60_000),
    });

    const record = await context.idempotencyRepository.findOneByOrFail({ key: id, scope: 'scope' });
    expect(record.statusCode).toBe(201);
    expect(JSON.parse(record.responseBody ?? '{}')).toEqual({ ok: true });
  });
});
