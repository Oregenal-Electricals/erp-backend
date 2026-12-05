import {
  Controller, Get, Post, Put, Patch,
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
import {
  CreateVehicleDto, UpdateVehicleDto,
  LogVehicleEntryDto, LogVehicleExitDto,
} from './dto/vehicle.dto';

@ApiTags('Vehicle Management')
@ApiBearerAuth()
// SECURITY: these routes were gated only by JwtAuthGuard (any logged-in user
// could register/edit vehicles). VEHICLE_LOG_VIEW/VEHICLE_LOG_CREATE already
// existed in the Permission enum but were never actually applied anywhere -
// wiring them up here. (2026-12-05 security audit - Medium)
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('vehicles')
export class VehicleManagementController {
  constructor(private readonly service: VehicleManagementService) {}

  @Post()
  @RequirePermissions(Permission.VEHICLE_LOG_CREATE)
  @ApiOperation({ summary: 'Register a new vehicle' })
  createVehicle(@Body() dto: CreateVehicleDto, @CurrentUser() user: any) {
    return this.service.createVehicle(dto, user);
  }

  @Get()
  @RequirePermissions(Permission.VEHICLE_LOG_VIEW)
  @ApiOperation({ summary: 'List all vehicles' })
  @ApiQuery({ name: 'search', required: false })
  findAllVehicles(@CurrentUser() user: any, @Query('search') search?: string) {
    return this.service.findAllVehicles(user, search);
  }

  @Get('stats')
  @RequirePermissions(Permission.VEHICLE_LOG_VIEW)
  @ApiOperation({ summary: 'Get vehicle statistics' })
  getStats(@CurrentUser() user: any) {
    return this.service.getStats(user);
  }

  @Get(':id')
  @RequirePermissions(Permission.VEHICLE_LOG_VIEW)
  @ApiOperation({ summary: 'Get vehicle by ID with history' })
  findOneVehicle(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.findOneVehicle(id);
  }

  @Put(':id')
  @RequirePermissions(Permission.VEHICLE_LOG_CREATE)
  @ApiOperation({ summary: 'Update vehicle details' })
  updateVehicle(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateVehicleDto,
    @CurrentUser() user: any,
  ) {
    return this.service.updateVehicle(id, dto, user);
  }
}
