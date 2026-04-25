import { IsString } from 'class-validator';

export class ApproveTimeOffRequestDto {
  @IsString()
  requestId!: string;

  @IsString()
  approverId!: string;
}
