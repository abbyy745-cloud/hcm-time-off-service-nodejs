import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpStatus,
  Post,
  Res,
} from '@nestjs/common';
import { Response } from 'express';
import { IdempotencyService } from '../common/idempotency/idempotency.service';
import { ApproveTimeOffRequestDto } from './dto/approve-time-off-request.dto';
import { CreateTimeOffRequestDto } from './dto/create-time-off-request.dto';
import { RejectTimeOffRequestDto } from './dto/reject-time-off-request.dto';
import { TimeOffService } from './time-off.service';

@Controller('time-off')
export class TimeOffController {
  constructor(
    private readonly timeOffService: TimeOffService,
    private readonly idempotencyService: IdempotencyService,
  ) {}

  @Post('request')
  async createRequest(
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() dto: CreateTimeOffRequestDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    if (!idempotencyKey) {
      throw new BadRequestException('Idempotency-Key header is required.');
    }

    const result = await this.idempotencyService.execute({
      key: idempotencyKey,
      scope: `POST:/time-off/request:${dto.employeeId}`,
      payload: dto,
      execute: async () => ({
        statusCode: HttpStatus.CREATED,
        body: await this.timeOffService.createRequest(dto, idempotencyKey),
      }),
    });

    response.status(result.statusCode);
    return result.body;
  }

  @Post('approve')
  async approveRequest(
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() dto: ApproveTimeOffRequestDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    if (!idempotencyKey) {
      throw new BadRequestException('Idempotency-Key header is required.');
    }

    const result = await this.idempotencyService.execute({
      key: idempotencyKey,
      scope: `POST:/time-off/approve:${dto.approverId}`,
      payload: dto,
      execute: async () => ({
        statusCode: HttpStatus.OK,
        body: await this.timeOffService.approveRequest(dto),
        resourceId: dto.requestId,
      }),
    });

    response.status(result.statusCode);
    return result.body;
  }

  @Post('reject')
  async rejectRequest(
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() dto: RejectTimeOffRequestDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    if (!idempotencyKey) {
      throw new BadRequestException('Idempotency-Key header is required.');
    }

    const result = await this.idempotencyService.execute({
      key: idempotencyKey,
      scope: `POST:/time-off/reject:${dto.approverId}`,
      payload: dto,
      execute: async () => ({
        statusCode: HttpStatus.OK,
        body: await this.timeOffService.rejectRequest(dto),
        resourceId: dto.requestId,
      }),
    });

    response.status(result.statusCode);
    return result.body;
  }
}
