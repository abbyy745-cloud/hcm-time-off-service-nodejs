import { BadRequestException, Body, Controller, Headers, HttpStatus, Post, Res } from '@nestjs/common';
import { Response } from 'express';
import { IdempotencyService } from '../common/idempotency/idempotency.service';
import { HcmBatchSyncDto } from './dto/hcm-batch-sync.dto';
import { HcmSyncService } from './hcm-sync.service';

@Controller('hcm-sync')
export class HcmSyncController {
  constructor(
    private readonly hcmSyncService: HcmSyncService,
    private readonly idempotencyService: IdempotencyService,
  ) {}

  @Post('batch')
  async batchSync(
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() dto: HcmBatchSyncDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    if (!idempotencyKey) {
      throw new BadRequestException('Idempotency-Key header is required.');
    }

    const result = await this.idempotencyService.execute({
      key: idempotencyKey,
      scope: 'POST:/hcm-sync/batch:system',
      payload: dto,
      execute: async () => ({
        statusCode: HttpStatus.ACCEPTED,
        body: await this.hcmSyncService.applyBatchSync(dto),
      }),
    });

    response.status(result.statusCode);
    return result.body;
  }
}
