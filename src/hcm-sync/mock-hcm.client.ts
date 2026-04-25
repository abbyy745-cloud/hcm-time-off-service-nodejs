import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { HcmScenarioType } from '../common/enums/hcm-scenario-type.enum';
import { HcmBusinessException, HcmTransientException } from '../common/exceptions/hcm.exception';
import { HcmApplyTimeOffResult, HcmBalanceSnapshot, HcmClient } from './hcm-client.interface';

interface MockScenarioConfig {
  type: HcmScenarioType;
  delayMs?: number;
  reportedBalanceDays?: number;
}

interface MockBalanceRecord {
  balanceDays: number;
  sourceTimestamp: Date;
}

@Injectable()
export class MockHcmClient implements HcmClient {
  private readonly balances = new Map<string, MockBalanceRecord>();
  private readonly scenarios = new Map<string, MockScenarioConfig>();

  async fetchBalance(employeeId: string, locationId: string): Promise<HcmBalanceSnapshot> {
    const key = this.buildKey(employeeId, locationId);
    const scenario = this.scenarios.get(key);

    await this.simulateScenarioDelay(scenario);
    this.ensureScenarioDoesNotFail(scenario);

    const balanceRecord = this.getOrCreateBalanceRecord(key);
    return {
      employeeId,
      locationId,
      balanceDays: scenario?.type === HcmScenarioType.INCONSISTENT_BALANCE
        ? scenario.reportedBalanceDays ?? balanceRecord.balanceDays + 3
        : balanceRecord.balanceDays,
      sourceTimestamp: new Date(),
    };
  }

  async applyTimeOff(
    employeeId: string,
    locationId: string,
    days: number,
  ): Promise<HcmApplyTimeOffResult> {
    const key = this.buildKey(employeeId, locationId);
    const scenario = this.scenarios.get(key);

    await this.simulateScenarioDelay(scenario);
    this.ensureScenarioDoesNotFail(scenario);

    const balanceRecord = this.getOrCreateBalanceRecord(key);
    if (scenario?.type === HcmScenarioType.INSUFFICIENT_BALANCE || balanceRecord.balanceDays < days) {
      throw new HcmBusinessException('HCM rejected the request because balance is insufficient.', 'INSUFFICIENT_BALANCE');
    }

    balanceRecord.balanceDays -= days;
    balanceRecord.sourceTimestamp = new Date();
    this.balances.set(key, balanceRecord);

    return {
      correlationId: randomUUID(),
      remainingBalanceDays: balanceRecord.balanceDays,
    };
  }

  seedBalance(employeeId: string, locationId: string, balanceDays: number): void {
    this.balances.set(this.buildKey(employeeId, locationId), {
      balanceDays,
      sourceTimestamp: new Date(),
    });
  }

  setScenario(employeeId: string, locationId: string, config: MockScenarioConfig): void {
    this.scenarios.set(this.buildKey(employeeId, locationId), config);
  }

  clearScenario(employeeId: string, locationId: string): void {
    this.scenarios.delete(this.buildKey(employeeId, locationId));
  }

  reset(): void {
    this.scenarios.clear();
    this.balances.clear();
  }

  private buildKey(employeeId: string, locationId: string): string {
    return `${employeeId}:${locationId}`;
  }

  private getOrCreateBalanceRecord(key: string): MockBalanceRecord {
    const existing = this.balances.get(key);
    if (existing) {
      return existing;
    }

    const created = {
      balanceDays: 20,
      sourceTimestamp: new Date(),
    };
    this.balances.set(key, created);
    return created;
  }

  private async simulateScenarioDelay(scenario?: MockScenarioConfig): Promise<void> {
    if (!scenario?.delayMs) {
      return;
    }

    await new Promise((resolve) => setTimeout(resolve, scenario.delayMs));
  }

  private ensureScenarioDoesNotFail(scenario?: MockScenarioConfig): void {
    switch (scenario?.type) {
      case HcmScenarioType.INVALID_DIMENSION:
        throw new HcmBusinessException('HCM rejected the employee and location combination.', 'INVALID_DIMENSION');
      case HcmScenarioType.TIMEOUT:
        throw new HcmTransientException('HCM request timed out.', 'HCM_TIMEOUT');
      case HcmScenarioType.SERVER_ERROR:
        throw new HcmTransientException('HCM returned a server error.', 'HCM_5XX');
      default:
        return;
    }
  }
}
