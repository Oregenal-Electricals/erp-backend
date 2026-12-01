import { Controller, Get, Query, UseGuards, Request } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiQuery } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { Permission } from '../common/permissions/permissions.enum';
import { AuditLogService } from './audit-log.service';

@ApiTags('Audit Log')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('audit-log')
export class AuditLogController {
  constructor(private service: AuditLogService) {}

  @Get()
  @RequirePermissions(Permission.AUDIT_VIEW)
  @ApiOperation({ summary: 'Search/filter the full system audit trail - who changed what, when, from what to what' })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @ApiQuery({ name: 'tableName', required: false, description: 'Module/table, e.g. grn_headers, boms' })
  @ApiQuery({ name: 'action', required: false, description: 'CREATE | UPDATE | DELETE | VIEW | ACTIVATE | DEACTIVATE' })
  @ApiQuery({ name: 'changedBy', required: false, description: 'User id' })
  @ApiQuery({ name: 'recordId', required: false })
  @ApiQuery({ name: 'from', required: false, description: 'ISO date, inclusive' })
  @ApiQuery({ name: 'to', required: false, description: 'ISO date, inclusive' })
  @ApiQuery({ name: 'search', required: false, description: 'Matches table/record id/reason and the stored before/after values' })
  findAll(@Request() req: any, @Query() query: any) {
    return this.service.findAll(req.user, query);
  }

  @Get('tables')
  @RequirePermissions(Permission.AUDIT_VIEW)
  @ApiOperation({ summary: 'Distinct list of tables/modules that have audit entries, for the filter dropdown' })
  tables() {
    return this.service.tables();
  }
}
