import { Controller, Get, Query } from '@nestjs/common';
import { GetBalanceQueryDto } from './dto/get-balance-query.dto';
import { BalanceService } from './balance.service';

@Controller('balance')
export class BalanceController {
  constructor(private readonly balanceService: BalanceService) {}

  @Get()
  getBalance(@Query() query: GetBalanceQueryDto) {
    return this.balanceService.getBalanceView(
      query.employeeId,
      query.locationId,
      query.fresh ?? false,
    );
  }
}
