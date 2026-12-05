import { Global, Module } from '@nestjs/common';
import { AuditService } from './services/audit.service';
import { StockThresholdService } from './services/stock-threshold.service';

@Global()
@Module({
  providers: [AuditService, StockThresholdService],
  exports: [AuditService, StockThresholdService],
})
export class CommonModule {}
