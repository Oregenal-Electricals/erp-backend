import { AuditLogService } from './audit-log.service';

describe('AuditLogService', () => {
  let service: AuditLogService;
  let prisma: any;

  const user = { id: 'user-1', companyId: 'company-1', role: 'SUPER_ADMIN' };

  const entries = [
    { id: 'log-1', tableName: 'grn_headers', recordId: 'grn-1', action: 'CREATE', changedBy: 'user-2', changedAt: new Date('2026-11-20') },
    { id: 'log-2', tableName: 'boms', recordId: 'bom-1', action: 'UPDATE', changedBy: 'user-1', changedAt: new Date('2026-11-21') },
  ];

  beforeEach(() => {
    prisma = {
      auditLog: {
        findMany: jest.fn().mockResolvedValue(entries),
        count: jest.fn().mockResolvedValue(entries.length),
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'user-1', firstName: 'Rahul', lastName: 'Admin', email: 'rahul@example.com', role: 'SUPER_ADMIN' },
          { id: 'user-2', firstName: 'Store', lastName: 'User', email: 'store@example.com', role: 'STORE_MANAGER' },
        ]),
      },
      $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    };
    service = new AuditLogService(prisma);
  });

  it('lists entries newest first and resolves each one\'s changedByUser', async () => {
    const result = await service.findAll(user, {});
    expect(prisma.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { changedAt: 'desc' } }),
    );
    expect(result.data[0].changedByUser).toEqual(expect.objectContaining({ id: 'user-2', firstName: 'Store' }));
    expect(result.total).toBe(2);
  });

  it('filters by tableName, action, changedBy and recordId', async () => {
    await service.findAll(user, { tableName: 'grn_headers', action: 'CREATE', changedBy: 'user-2', recordId: 'grn-1' });
    expect(prisma.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ tableName: 'grn_headers', action: 'CREATE', changedBy: 'user-2', recordId: 'grn-1' }),
      }),
    );
  });

  it('turns a from/to date range into an inclusive changedAt filter', async () => {
    await service.findAll(user, { from: '2026-11-01', to: '2026-11-30' });
    const call = prisma.auditLog.findMany.mock.calls[0][0];
    expect(call.where.changedAt.gte).toEqual(new Date('2026-11-01'));
    // "to" is end-of-day inclusive, not midnight-exclusive, so it is stored
    // as the start of the NEXT day with a `lt` comparison.
    expect(call.where.changedAt.lt).toEqual(new Date('2026-12-01'));
  });

  it('search also reaches inside the stored before/after JSON via a bound raw query, not just tableName/recordId/reason', async () => {
    prisma.$queryRawUnsafe.mockResolvedValue([{ id: 'log-3' }]);
    await service.findAll(user, { search: 'GRN-2026-0001' });
    expect(prisma.$queryRawUnsafe).toHaveBeenCalledWith(expect.stringContaining('ILIKE $1'), '%GRN-2026-0001%');
    const call = prisma.auditLog.findMany.mock.calls[0][0];
    expect(call.where.OR).toEqual(expect.arrayContaining([{ id: { in: ['log-3'] } }]));
  });

  it('caps the page size at 200 even if a larger limit is requested', async () => {
    await service.findAll(user, { limit: 10000 });
    const call = prisma.auditLog.findMany.mock.calls[0][0];
    expect(call.take).toBe(200);
  });

  it('tables() returns the distinct table names present, for the filter dropdown', async () => {
    prisma.auditLog.findMany.mockResolvedValue([{ tableName: 'boms' }, { tableName: 'grn_headers' }]);
    const result = await service.tables();
    expect(prisma.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ distinct: ['tableName'] }),
    );
    expect(result).toEqual(['boms', 'grn_headers']);
  });
});
