export interface HcmBalanceSnapshot {
  employeeId: string;
  locationId: string;
  balanceDays: number;
  sourceTimestamp: Date;
}

export interface HcmApplyTimeOffResult {
  correlationId: string;
  remainingBalanceDays: number;
}

export interface HcmClient {
  fetchBalance(employeeId: string, locationId: string): Promise<HcmBalanceSnapshot>;
  applyTimeOff(
    employeeId: string,
    locationId: string,
    days: number,
  ): Promise<HcmApplyTimeOffResult>;
}
