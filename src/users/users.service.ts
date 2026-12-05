import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../common/services/audit.service';
import {
  CreateUserDto,
  UpdateUserDto,
  ResetPasswordDto,
  ChangePasswordDto,
} from './dto/user.dto';
import { UserRole } from '@prisma/client';
import * as bcrypt from 'bcryptjs';

@Injectable()
export class UsersService {
  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
  ) {}

  // SECURITY: shared scoped lookup used by update/toggle-status/unlock/
  // reset-password so a non-SUPER_ADMIN caller gets a 404 (not another
  // company's user) for an id outside their own tenant - see the
  // 2026-12-05 security audit's "cross-company account takeover" finding.
  private async getUserScopedOrThrow(id: string, requestingUser: any) {
    const where: any = { id };
    if (requestingUser.role !== UserRole.SUPER_ADMIN) {
      where.companyId = requestingUser.companyId;
    }
    const user = await this.prisma.user.findFirst({ where });
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  // ─────────────────────────────────────────────
  // CREATE USER
  // ─────────────────────────────────────────────
  async createUser(dto: CreateUserDto, requestingUser: any) {
    // SECURITY: companyId is caller-supplied on the DTO, but only
    // SUPER_ADMIN is allowed to create a user in a company other than
    // their own - everyone else gets their own companyId forced onto the
    // record regardless of what they sent, closing the cross-tenant
    // account-creation gap found in the 2026-12-05 security audit.
    const companyId =
      requestingUser.role === UserRole.SUPER_ADMIN
        ? dto.companyId
        : requestingUser.companyId;

    // Only SUPER_ADMIN can create SUPER_ADMIN
    if (
      dto.role === UserRole.SUPER_ADMIN &&
      requestingUser.role !== UserRole.SUPER_ADMIN
    ) {
      throw new ForbiddenException(
        'Only SUPER_ADMIN can assign SUPER_ADMIN role',
      );
    }

    // Check company exists
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
    });
    if (!company) throw new NotFoundException('Company not found');

    const rolesToCheck = [dto.role, ...(dto.additionalRoles || [])];
    const existingRoles = await this.prisma.role.findMany({
      where: { name: { in: rolesToCheck }, companyId, isActive: true },
      select: { name: true },
    });
    const existingRoleNames = new Set(existingRoles.map((r) => r.name));
    const unknownRoles = rolesToCheck.filter((r) => !existingRoleNames.has(r));
    if (unknownRoles.length > 0) {
      throw new BadRequestException(
        `Unknown role(s): ${unknownRoles.join(', ')} - check Roles & Permissions for the exact role name`,
      );
    }

    // Check email unique
    const emailExists = await this.prisma.user.findUnique({
      where: { email: dto.email },
    });
    if (emailExists) throw new ConflictException('Email already in use');

    // Check employee code unique
    if (dto.employeeCode) {
      const codeExists = await this.prisma.user.findUnique({
        where: { employeeCode: dto.employeeCode },
      });
      if (codeExists)
        throw new ConflictException('Employee code already in use');
    }

    const passwordHash = await bcrypt.hash(dto.password, 12);

    const user = await this.prisma.user.create({
      data: {
        employeeCode: dto.employeeCode,
        firstName: dto.firstName,
        lastName: dto.lastName,
        email: dto.email,
        phone: dto.phone,
        passwordHash,
        role: dto.role,
        additionalRoles: dto.additionalRoles || [],
        companyId,
        plantId: dto.plantId,
        mustChangePwd: dto.mustChangePwd ?? true,
        assignedStage: dto.assignedStage,
        isTestUser: dto.isTestUser ?? false,
        createdBy: requestingUser.id,
        updatedBy: requestingUser.id,
      },
      select: {
        id: true,
        employeeCode: true,
        firstName: true,
        additionalRoles: true,
        lastName: true,
        email: true,
        phone: true,
        role: true,
        companyId: true,
        plantId: true,
        mustChangePwd: true,
        isActive: true,
        isLocked: true,
        isTestUser: true,
        createdAt: true,
        company: { select: { id: true, name: true, code: true } },
        plant: { select: { id: true, name: true, code: true } },
      },
    });

    await this.audit.log({
      tableName: 'users',
      recordId: user.id,
      action: 'CREATE',
      newValues: { ...user, passwordHash: '[REDACTED]' },
      changedBy: requestingUser.id,
    });

    return user;
  }

  // ─────────────────────────────────────────────
  // LIST USERS
  // ─────────────────────────────────────────────
  async findAllUsers(
    filters: {
      companyId?: string;
      role?: UserRole;
      isActive?: boolean;
      search?: string;
    },
    requestingUser: any,
  ) {
    const where: any = {};

    // SECURITY: a non-SUPER_ADMIN caller is always scoped to their own
    // company - the companyId filter below is only ever a refinement for
    // SUPER_ADMIN, never a way for anyone else to see another company's
    // users (closes the "?companyId omitted -> all companies" / "any
    // companyId passed -> other company's users" gap from the audit).
    if (requestingUser.role !== UserRole.SUPER_ADMIN) {
      where.companyId = requestingUser.companyId;
    } else if (filters.companyId) {
      where.companyId = filters.companyId;
    }
    if (filters.role) where.role = filters.role;
    if (filters.isActive !== undefined) where.isActive = filters.isActive;
    if (filters.search) {
      where.OR = [
        { firstName: { contains: filters.search, mode: 'insensitive' } },
        { lastName: { contains: filters.search, mode: 'insensitive' } },
        { email: { contains: filters.search, mode: 'insensitive' } },
        { employeeCode: { contains: filters.search, mode: 'insensitive' } },
      ];
    }

    return this.prisma.user.findMany({
      where,
      select: {
        id: true,
        employeeCode: true,
        firstName: true,
        lastName: true,
        email: true,
        phone: true,
        role: true,
        companyId: true,
        plantId: true,
        mustChangePwd: true,
        isActive: true,
        isLocked: true,
        isTestUser: true,
        lastLoginAt: true,
        createdAt: true,
        company: { select: { id: true, name: true, code: true } },
        plant: { select: { id: true, name: true, code: true } },
      },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
    });
  }

  // ─────────────────────────────────────────────
  // GET ONE USER
  // ─────────────────────────────────────────────
  async findOneUser(id: string, requestingUser: any) {
    // SECURITY: findFirst with an explicit companyId filter (instead of
    // findUnique by bare id) so a non-SUPER_ADMIN caller gets a 404, not
    // another company's user record, for an id outside their own tenant.
    const where: any = { id };
    if (requestingUser.role !== UserRole.SUPER_ADMIN) {
      where.companyId = requestingUser.companyId;
    }
    const user = await this.prisma.user.findFirst({
      where,
      select: {
        id: true,
        employeeCode: true,
        firstName: true,
        lastName: true,
        email: true,
        phone: true,
        role: true,
        assignedStage: true,
        companyId: true,
        plantId: true,
        mustChangePwd: true,
        isActive: true,
        isLocked: true,
        isTestUser: true,
        loginAttempts: true,
        lastLoginAt: true,
        createdAt: true,
        updatedAt: true,
        createdBy: true,
        company: { select: { id: true, name: true, code: true } },
        plant: { select: { id: true, name: true, code: true } },
      },
    });
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  // ─────────────────────────────────────────────
  // UPDATE USER
  // ─────────────────────────────────────────────
  async updateUser(id: string, dto: UpdateUserDto, requestingUser: any) {
    const user = await this.getUserScopedOrThrow(id, requestingUser);

    // Only SUPER_ADMIN can assign SUPER_ADMIN role
    if (
      dto.role === UserRole.SUPER_ADMIN &&
      requestingUser.role !== UserRole.SUPER_ADMIN
    ) {
      throw new ForbiddenException(
        'Only SUPER_ADMIN can assign SUPER_ADMIN role',
      );
    }

    if (dto.role) {
      const roleExists = await this.prisma.role.findFirst({
        where: { name: dto.role, companyId: user.companyId, isActive: true },
      });
      if (!roleExists) {
        throw new BadRequestException(
          `Unknown role: ${dto.role} - check Roles & Permissions for the exact role name`,
        );
      }
    }

    // Check employee code unique
    if (dto.employeeCode && dto.employeeCode !== user.employeeCode) {
      const codeExists = await this.prisma.user.findUnique({
        where: { employeeCode: dto.employeeCode },
      });
      if (codeExists)
        throw new ConflictException('Employee code already in use');
    }

    const updated = await this.prisma.user.update({
      where: { id },
      data: { ...dto, updatedBy: requestingUser.id },
      select: {
        id: true,
        employeeCode: true,
        firstName: true,
        lastName: true,
        email: true,
        phone: true,
        role: true,
        assignedStage: true,
        plantId: true,
        isActive: true,
        isTestUser: true,
        company: { select: { id: true, name: true } },
        plant: { select: { id: true, name: true, code: true } },
      },
    });

    await this.audit.log({
      tableName: 'users',
      recordId: id,
      action: 'UPDATE',
      oldValues: {
        role: user.role,
        firstName: user.firstName,
        lastName: user.lastName,
      },
      newValues: dto,
      changedBy: requestingUser.id,
    });

    return updated;
  }

  // ─────────────────────────────────────────────
  // TOGGLE STATUS
  // ─────────────────────────────────────────────
  async toggleUserStatus(id: string, requestingUser: any) {
    const user = await this.getUserScopedOrThrow(id, requestingUser);

    // Cannot deactivate yourself
    if (id === requestingUser.id) {
      throw new BadRequestException('You cannot deactivate your own account');
    }

    const updated = await this.prisma.user.update({
      where: { id },
      data: { isActive: !user.isActive, updatedBy: requestingUser.id },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        isActive: true,
        role: true,
      },
    });

    await this.audit.log({
      tableName: 'users',
      recordId: id,
      action: updated.isActive ? 'ACTIVATE' : 'DEACTIVATE',
      oldValues: { isActive: user.isActive },
      newValues: { isActive: updated.isActive },
      changedBy: requestingUser.id,
    });

    return updated;
  }

  // ─────────────────────────────────────────────
  // UNLOCK USER
  // ─────────────────────────────────────────────
  async unlockUser(id: string, requestingUser: any) {
    const user = await this.getUserScopedOrThrow(id, requestingUser);

    const updated = await this.prisma.user.update({
      where: { id },
      data: { isLocked: false, loginAttempts: 0, updatedBy: requestingUser.id },
      select: { id: true, email: true, isLocked: true, loginAttempts: true },
    });

    await this.audit.log({
      tableName: 'users',
      recordId: id,
      action: 'UPDATE',
      oldValues: { isLocked: true },
      newValues: { isLocked: false },
      changedBy: requestingUser.id,
      reason: 'Account unlocked by admin',
    });

    return updated;
  }

  // ─────────────────────────────────────────────
  // RESET PASSWORD (Admin)
  // ─────────────────────────────────────────────
  async resetPassword(id: string, dto: ResetPasswordDto, requestingUser: any) {
    const user = await this.getUserScopedOrThrow(id, requestingUser);

    const passwordHash = await bcrypt.hash(dto.newPassword, 12);

    await this.prisma.user.update({
      where: { id },
      data: {
        passwordHash,
        mustChangePwd: true,
        loginAttempts: 0,
        isLocked: false,
        updatedBy: requestingUser.id,
      },
    });

    await this.audit.log({
      tableName: 'users',
      recordId: id,
      action: 'UPDATE',
      newValues: { passwordReset: true, mustChangePwd: true },
      changedBy: requestingUser.id,
      reason: 'Password reset by admin',
    });

    return {
      message:
        'Password reset successfully. User must change password on next login.',
    };
  }

  // ─────────────────────────────────────────────
  // CHANGE PASSWORD (Self)
  // ─────────────────────────────────────────────
  async changePassword(userId: string, dto: ChangePasswordDto) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');

    const currentValid = await bcrypt.compare(
      dto.currentPassword,
      user.passwordHash,
    );
    if (!currentValid)
      throw new BadRequestException('Current password is incorrect');

    if (dto.currentPassword === dto.newPassword) {
      throw new BadRequestException(
        'New password must be different from current password',
      );
    }

    const passwordHash = await bcrypt.hash(dto.newPassword, 12);

    await this.prisma.user.update({
      where: { id: userId },
      data: {
        passwordHash,
        mustChangePwd: false,
        updatedBy: userId,
      },
    });

    await this.audit.log({
      tableName: 'users',
      recordId: userId,
      action: 'UPDATE',
      newValues: { passwordChanged: true, mustChangePwd: false },
      changedBy: userId,
      reason: 'Password changed by user',
    });

    return { message: 'Password changed successfully' };
  }
}
