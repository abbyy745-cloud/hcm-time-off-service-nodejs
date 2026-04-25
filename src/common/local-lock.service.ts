import { Injectable } from '@nestjs/common';

@Injectable()
export class LocalLockService {
  private readonly activeLocks = new Set<string>();
  private readonly waiters = new Map<string, Array<() => void>>();

  async runExclusive<T>(key: string, operation: () => Promise<T>): Promise<T> {
    await this.acquire(key);

    try {
      return await operation();
    } finally {
      this.release(key);
    }
  }

  private async acquire(key: string): Promise<void> {
    if (!this.activeLocks.has(key)) {
      this.activeLocks.add(key);
      return;
    }

    await new Promise<void>((resolve) => {
      const queue = this.waiters.get(key) ?? [];
      queue.push(resolve);
      this.waiters.set(key, queue);
    });
  }

  private release(key: string): void {
    const queue = this.waiters.get(key);
    if (queue && queue.length > 0) {
      const next = queue.shift();
      if (!queue.length) {
        this.waiters.delete(key);
      }
      next?.();
      return;
    }

    this.activeLocks.delete(key);
  }
}
