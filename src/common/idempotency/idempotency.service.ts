import {
  ConflictException,
  HttpException,
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { IdempotencyRecord } from '../../entities/idempotency-record.entity';
import { hashPayload } from '../utils/hash.util';

export interface IdempotentExecutionResult<T> {
  statusCode: number;
  body: T;
  replayed: boolean;
}

interface IdempotencyOptions<T> {
  key: string;
  scope: string;
  payload: unknown;
  execute: () => Promise<{ statusCode: number; body: T; resourceId?: string }>;
}

@Injectable()
export class IdempotencyService {
  constructor(
    @InjectRepository(IdempotencyRecord)
    private readonly idempotencyRepository: Repository<IdempotencyRecord>,
  ) {}

  async execute<T>(options: IdempotencyOptions<T>): Promise<IdempotentExecutionResult<T>> {
    const requestHash = hashPayload(options.payload);
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

    try {
      await this.idempotencyRepository.insert({
        key: options.key,
        scope: options.scope,
        requestHash,
        statusCode: null,
        responseBody: null,
        resourceId: null,
        expiresAt,
      });
    } catch (error) {
      const existingRecord = await this.idempotencyRepository.findOne({
        where: { key: options.key, scope: options.scope },
      });

      if (!existingRecord) {
        throw new InternalServerErrorException('Unable to resolve idempotency conflict.');
      }

      if (existingRecord.requestHash !== requestHash) {
        throw new ConflictException('Idempotency-Key was already used with a different payload.');
      }

      if (existingRecord.statusCode === null || existingRecord.responseBody === null) {
        throw new ConflictException('Duplicate request is still in progress.');
      }

      return {
        statusCode: existingRecord.statusCode,
        body: JSON.parse(existingRecord.responseBody) as T,
        replayed: true,
      };
    }

    try {
      const result = await options.execute();
      await this.idempotencyRepository.update(
        { key: options.key, scope: options.scope },
        {
          statusCode: result.statusCode,
          responseBody: JSON.stringify(result.body),
          resourceId: result.resourceId ?? null,
        },
      );

      return {
        statusCode: result.statusCode,
        body: result.body,
        replayed: false,
      };
    } catch (error) {
      if (error instanceof HttpException) {
        const responseBody = error.getResponse();
        const body =
          typeof responseBody === 'string'
            ? { message: responseBody, statusCode: error.getStatus() }
            : responseBody;

        await this.idempotencyRepository.update(
          { key: options.key, scope: options.scope },
          {
            statusCode: error.getStatus(),
            responseBody: JSON.stringify(body),
          },
        );

        return {
          statusCode: error.getStatus(),
          body: body as T,
          replayed: false,
        };
      }

      await this.idempotencyRepository.delete({
        key: options.key,
        scope: options.scope,
      });
      throw error;
    }
  }

  @Cron(CronExpression.EVERY_HOUR)
  async cleanupExpiredRecords(): Promise<void> {
    await this.idempotencyRepository
      .createQueryBuilder()
      .delete()
      .from(IdempotencyRecord)
      .where('expiresAt <= :now', { now: new Date().toISOString() })
      .execute();
  }
}
