import { IsString } from 'class-validator';

export class RejectTimeOffRequestDto {
  @IsString()
  requestId!: string;

  @IsString()
  approverId!: string;

  @IsString()
  reason!: string;
}
