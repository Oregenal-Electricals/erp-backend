import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../common/services/audit.service';
import { LoginDto } from './dto/login.dto';
import * as bcrypt from 'bcryptjs';

@Injectable()
export class AuthService {
  constructor(
    private prisma: PrismaService,
    private jwt: JwtService,
    // SECURITY: neither normal login (success or failure/lockout) nor the
    // SUPER_ADMIN impersonation actions below were ever audit-logged.
    // (2026-12-05 security audit - rule 7)
    private audit: AuditService,
  ) {}

  async login(dto: LoginDto, ip?: string) {
    const user = await this.prisma.user.findUnique({
      where: { email: dto.email },
      include: {
        company: { select: { id: true, name: true, code: true } },
      },
    });
    if (!user) throw new UnauthorizedException('Invalid email or password');
    if (!user.isActive) throw new UnauthorizedException('Account is deactivated. Contact administrator.');
    if (user.isLocked) throw new UnauthorizedException('Account is locked due to too many failed attempts. Contact administrator.');

    const passwordValid = await bcrypt.compare(dto.password, user.passwordHash);
    if (!passwordValid) {
      const newAttempts = user.loginAttempts + 1;
      const willLock = newAttempts >= 5;
      await this.prisma.user.update({
        where: { id: user.id },
        data: { loginAttempts: newAttempts, isLocked: willLock, updatedBy: 'system' },
      });
      await this.audit.log({
        tableName: 'users', recordId: user.id, action: 'LOGIN_FAILED',
        newValues: { loginAttempts: newAttempts, isLocked: willLock },
        changedBy: user.id, ipAddress: ip,
        reason: willLock ? 'Account locked after 5 failed login attempts' : 'Failed login attempt',
      });
      throw new UnauthorizedException('Invalid email or password');
    }

    await this.prisma.user.update({
      where: { id: user.id },
      data: { loginAttempts: 0, lastLoginAt: new Date(), updatedBy: 'system' },
    });
    await this.audit.log({
      tableName: 'users', recordId: user.id, action: 'LOGIN',
      changedBy: user.id, ipAddress: ip,
    });

    // All roles = primary + additional (deduplicated)
    const allRoles = [user.role, ...(user.additionalRoles || [])].filter((v, i, a) => a.indexOf(v) === i);

    const payload = {
      sub: user.id,
      email: user.email,
      role: user.role,
      additionalRoles: user.additionalRoles || [],
      allRoles,
      companyId: user.companyId,
    };
    const accessToken = this.jwt.sign(payload);

    return {
      accessToken,
      user: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        role: user.role,
        additionalRoles: user.additionalRoles || [],
        allRoles,
        companyId: user.companyId,
        company: user.company,
        mustChangePwd: user.mustChangePwd,
        isTestUser: user.isTestUser,
      },
    };
  }

  async previewLoginAsRole(roleName: string, requestingUser: any) {
    if (requestingUser.role !== 'SUPER_ADMIN') {
      throw new UnauthorizedException('Only SUPER_ADMIN can start a role preview');
    }
    const user = await this.prisma.user.findFirst({
      where: { companyId: requestingUser.companyId, role: roleName as any, isActive: true },
      include: { company: { select: { id: true, name: true, code: true } } },
      orderBy: { createdAt: 'asc' },
    });
    if (!user) {
      throw new UnauthorizedException(`No active user found for role ${roleName} - seed one first via Settings > Users`);
    }

    const allRoles = [user.role, ...(user.additionalRoles || [])].filter((v, i, a) => a.indexOf(v) === i);
    const payload = {
      sub: user.id, email: user.email, role: user.role,
      additionalRoles: user.additionalRoles || [], allRoles, companyId: user.companyId,
      previewMode: true,
    };
    const accessToken = this.jwt.sign(payload);
    await this.audit.log({
      tableName: 'users', recordId: user.id, action: 'LOGIN',
      newValues: { previewMode: true, previewedRole: roleName },
      changedBy: requestingUser.id,
      reason: `SUPER_ADMIN preview-login as role ${roleName} (impersonating user ${user.email})`,
    });
    return {
      accessToken,
      user: {
        id: user.id, email: user.email, firstName: user.firstName, lastName: user.lastName,
        role: user.role, additionalRoles: user.additionalRoles || [], allRoles,
        companyId: user.companyId, company: user.company, mustChangePwd: user.mustChangePwd,
      },
    };
  }

  /**
   * Preview as ONE SPECIFIC named person (not just "the role" generically).
   * Same trust model as previewLoginAsRole - SUPER_ADMIN-only, no password
   * needed since it's a deliberate in-session admin action - but logs in as
   * exactly the chosen user rather than the first seeded user matching a role.
   */
  async previewLoginAsUser(userId: string, requestingUser: any) {
    if (requestingUser.role !== 'SUPER_ADMIN') {
      throw new UnauthorizedException('Only SUPER_ADMIN can start a preview');
    }
    const user = await this.prisma.user.findFirst({
      where: { id: userId, companyId: requestingUser.companyId, isActive: true },
      include: { company: { select: { id: true, name: true, code: true } } },
    });
    if (!user) {
      throw new UnauthorizedException('User not found or not active');
    }
    const allRoles = [user.role, ...(user.additionalRoles || [])].filter((v, i, a) => a.indexOf(v) === i);
    const payload = {
      sub: user.id, email: user.email, role: user.role,
      additionalRoles: user.additionalRoles || [], allRoles, companyId: user.companyId,
      previewMode: true,
    };
    const accessToken = this.jwt.sign(payload);
    await this.audit.log({
      tableName: 'users', recordId: user.id, action: 'LOGIN',
      newValues: { previewMode: true },
      changedBy: requestingUser.id,
      reason: `SUPER_ADMIN preview-login as user ${user.email}`,
    });
    return {
      accessToken,
      user: {
        id: user.id, email: user.email, firstName: user.firstName, lastName: user.lastName,
        role: user.role, additionalRoles: user.additionalRoles || [], allRoles,
        companyId: user.companyId, company: user.company, mustChangePwd: user.mustChangePwd,
      },
    };
  }

  async me(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true, email: true, firstName: true, lastName: true,
        role: true, additionalRoles: true,
        companyId: true, mustChangePwd: true, lastLoginAt: true,
        isTestUser: true,
        plantId: true,
        plant: { select: { id: true, name: true, code: true } },
        company: { select: { id: true, name: true, code: true } },
      },
    });
    if (!user) throw new UnauthorizedException('User not found');
    return {
      ...user,
      allRoles: [user.role, ...(user.additionalRoles || [])].filter((v, i, a) => a.indexOf(v) === i),
    };
  }
}
