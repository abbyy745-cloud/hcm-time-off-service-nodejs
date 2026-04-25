import { BadRequestException } from '@nestjs/common';
import { DateTime } from 'luxon';

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function normalizeBusinessDate(date: string, timezone: string): string {
  if (!ISO_DATE_PATTERN.test(date)) {
    throw new BadRequestException(`Date "${date}" must be in YYYY-MM-DD format.`);
  }

  const parsed = DateTime.fromISO(date, { zone: timezone });
  if (!parsed.isValid) {
    throw new BadRequestException(`Date "${date}" is invalid for timezone "${timezone}".`);
  }

  return parsed.toISODate() ?? date;
}

export function normalizeDateRange(
  startDate: string,
  endDate: string,
  timezone: string,
): { startDate: string; endDate: string } {
  const normalizedStart = normalizeBusinessDate(startDate, timezone);
  const normalizedEnd = normalizeBusinessDate(endDate, timezone);

  if (normalizedEnd < normalizedStart) {
    throw new BadRequestException('endDate must be on or after startDate.');
  }

  return {
    startDate: normalizedStart,
    endDate: normalizedEnd,
  };
}

export function rangesOverlap(
  startA: string,
  endA: string,
  startB: string,
  endB: string,
): boolean {
  return startA <= endB && startB <= endA;
}
