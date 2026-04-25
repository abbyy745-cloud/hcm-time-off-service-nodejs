import { Injectable, Logger } from '@nestjs/common';

@Injectable()
export class AlertService {
  private readonly logger = new Logger(AlertService.name);

  notify(summary: string, metadata?: Record<string, unknown>): void {
    this.logger.error(JSON.stringify({ event: 'alert', summary, metadata }));
  }
}
