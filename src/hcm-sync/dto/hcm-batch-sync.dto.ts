import {
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsNumber,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

export class HcmBatchBalanceDto {
  @IsString()
  employeeId!: string;

  @IsString()
  locationId!: string;

  @IsNumber()
  balanceDays!: number;

  @IsOptional()
  @IsString()
  timezone?: string;
}

export class HcmBatchSyncDto {
  @IsDateString()
  sourceTimestamp!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => HcmBatchBalanceDto)
  balances!: HcmBatchBalanceDto[];
}
