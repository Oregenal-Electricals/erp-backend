import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class AuditLogService {
  constructor(private prisma: PrismaService) {}

  async findAll(user: any, query: any) {
    const { page = 1, limit = 50, tableName, action, changedBy, recordId, from, to, search } = query;
    const take = Math.min(Number(limit) || 50, 200);
    const skip = (Number(page) - 1) * take;

    const where: any = {};
    if (tableName) where.tableName = tableName;
    if (action) where.action = action;
    if (changedBy) where.changedBy = changedBy;
    if (recordId) where.recordId = recordId;
    if (from || to) {
      where.changedAt = {};
      if (from) where.changedAt.gte = new Date(from);
      if (to) {
        const end = new Date(to);
        end.setDate(end.getDate() + 1);
        where.changedAt.lt = end;
      }
    }

    if (search) {
      const like = `%${search}%`;
      // Most of what someone searches for (a GRN/BOM/PO number, say) lives
      // inside the stored before/after snapshot, not in recordId (always a
      // UUID) - Prisma has no portable "JSON cast to text contains" filter,
      // so that half runs as raw SQL ($queryRawUnsafe with a bound $1
      // placeholder, same pattern as delete-request.service.ts) and the
      // matching ids feed back into the same `where` as an OR. Columns are
      // Prisma's default camelCase mapping (quoted), not snake_case - see
      // schema.prisma for AuditLog.
      const jsonMatches = (await this.prisma.$queryRawUnsafe(
        `SELECT id FROM audit_logs WHERE "oldValues"::text ILIKE $1 OR "newValues"::text ILIKE $1 LIMIT 500`,
        like,
      )) as { id: string }[];
      where.OR = [
        { tableName: { contains: search, mode: 'insensitive' } },
        { recordId: { contains: search, mode: 'insensitive' } },
        { reason: { contains: search, mode: 'insensitive' } },
        ...(jsonMatches.length > 0 ? [{ id: { in: jsonMatches.map(m => m.id) } }] : []),
      ];
    }

    const [data, total] = await Promise.all([
      this.prisma.auditLog.findMany({ where, orderBy: { changedAt: 'desc' }, skip, take }),
      this.prisma.auditLog.count({ where }),
    ]);

    const userIds = Array.from(new Set(data.map(d => d.changedBy).filter(Boolean)));
    const users = userIds.length > 0
      ? await this.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, firstName: true, lastName: true, email: true, role: true } })
      : [];
    const userMap: Record<string, any> = {};
    for (const u of users) userMap[u.id] = u;

    return {
      data: data.map(d => ({ ...d, changedByUser: userMap[d.changedBy] || null })),
      total,
      page: Number(page),
      limit: take,
      totalPages: Math.ceil(total / take) || 1,
    };
  }

  // Distinct table names actually present, for the filter dropdown - a
  // hardcoded list would drift the moment a new module starts logging
  // (there are 190+ services writing to this table today).
  async tables() {
    const rows = await this.prisma.auditLog.findMany({
      distinct: ['tableName'],
      select: { tableName: true },
      orderBy: { tableName: 'asc' },
    });
    return rows.map(r => r.tableName);
  }
}
