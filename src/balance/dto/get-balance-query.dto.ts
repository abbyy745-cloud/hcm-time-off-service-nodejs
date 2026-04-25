import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional, IsString } from 'class-validator';

export class GetBalanceQueryDto {
  @IsString()
  employeeId!: string;

  @IsString()
  locationId!: string;

  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  fresh?: boolean;
}
