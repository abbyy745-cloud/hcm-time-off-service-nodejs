import { IsNumber, IsOptional, IsPositive, IsString, Matches } from 'class-validator';

export class CreateTimeOffRequestDto {
  @IsString()
  employeeId!: string;

  @IsString()
  locationId!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  startDate!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  endDate!: string;

  @IsNumber()
  @IsPositive()
  days!: number;

  @IsOptional()
  @IsString()
  timezone?: string;
}
