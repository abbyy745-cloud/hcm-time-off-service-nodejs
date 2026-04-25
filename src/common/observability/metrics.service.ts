import { Injectable } from '@nestjs/common';

@Injectable()
export class MetricsService {
  private readonly counters = new Map<string, number>();

  increment(metric: string, tags?: Record<string, string>): void {
    const key = JSON.stringify({ metric, tags: tags ?? {} });
    const current = this.counters.get(key) ?? 0;
    this.counters.set(key, current + 1);
  }

  snapshot(): Record<string, number> {
    return Object.fromEntries(this.counters.entries());
  }
}
