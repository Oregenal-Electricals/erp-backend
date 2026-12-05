import {
  Controller, Get, Post, Patch,
  Body, Param, Query, UseGuards, ParseUUIDPipe,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiQuery } from '@nestjs/swagger';
import { VehicleLogStatus, VehiclePurpose } from '@prisma/client';
import { VehicleManagementService } from './vehicle-management.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { Permission } from '../common/permissions/permissions.enum';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { LogVehicleEntryDto, LogVehicleExitDto } from './dto/vehicle.dto';

@ApiTags('Vehicle Logs')
@ApiBearerAuth()
// SECURITY: these routes were gated only by JwtAuthGuard - any logged-in
// user could log a vehicle entry/exit at the gate. Wiring up the
// already-defined-but-unused VEHICLE_LOG_VIEW/VEHICLE_LOG_CREATE permissions.
// (2026-12-05 security audit - Medium)
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('vehicle-logs')
export class VehicleLogController {
  constructor(private readonly service: VehicleManagementService) {}

  @Post('entry')
  @RequirePermissions(Permission.VEHICLE_LOG_CREATE)
  @ApiOperation({ summary: 'Log vehicle entry' })
  logEntry(@Body() dto: LogVehicleEntryDto, @CurrentUser() user: any) {
    return this.service.logEntry(dto, user);
  }

  @Get()
  @RequirePermissions(Permission.VEHICLE_LOG_VIEW)
  @ApiOperation({ summary: 'List all vehicle logs' })
  @ApiQuery({ name: 'plantId', required: false })
  @ApiQuery({ name: 'status',  required: false, enum: VehicleLogStatus })
  @ApiQuery({ name: 'purpose', required: false, enum: VehiclePurpose })
  @ApiQuery({ name: 'date',    required: false })
  findAllLogs(
    @CurrentUser() user: any,
    @Query('plantId') plantId?: string,
    @Query('status')  status?: VehicleLogStatus,
    @Query('purpose') purpose?: string,
    @Query('date')    date?: string,
  ) {
    return this.service.findAllLogs(user, { plantId, status, purpose, date });
  }

  @Get('active')
  @RequirePermissions(Permission.VEHICLE_LOG_VIEW)
  @ApiOperation({ summary: 'Get vehicles currently inside' })
  getActiveVehicles(@CurrentUser() user: any) {
    return this.service.getActiveVehicles(user);
  }

  @Patch(':id/exit')
  @RequirePermissions(Permission.VEHICLE_LOG_CREATE)
  @ApiOperation({ summary: 'Log vehicle exit with out weight' })
  logExit(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: LogVehicleExitDto,
    @CurrentUser() user: any,
  ) {
    return this.service.logExit(id, dto, user);
  }
}
