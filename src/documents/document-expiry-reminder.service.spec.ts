import { DocumentExpiryReminderService } from './document-expiry-reminder.service';

// Certificates & Licenses expiry reminders (Rahul, 2026-12-08) - the daily
// cron that is this feature's entire point: nothing else in this module
// actually reminds anyone. Fixed system clock so daysRemaining is
// deterministic (mirrors the mocking convention already used for
// RejectedStockService.flagOverdueVendorReturns in
// rejected-stock.service.spec.ts).
const NOW = new Date('2026-01-01T07:00:00.000Z');
const daysFromNow = (n: number) => new Date(NOW.getTime() + n * 86400000);

describe('DocumentExpiryReminderService.checkExpiringDocuments', () => {
  let service: DocumentExpiryReminderService;
  let prisma: any;
  let notifications: any;
  let alerts: any;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
    prisma = {
      company: { findMany: jest.fn().mockResolvedValue([{ id: 'company-1' }]) },
      document: {
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn().mockResolvedValue({}),
      },
      user: {
        findMany: jest.fn().mockResolvedValue([]), // management targets (SUPER_ADMIN/ADMIN)
        findUnique: jest.fn().mockResolvedValue(null), // responsible person lookup for the alert template
      },
    };
    notifications = { createBulk: jest.fn().mockResolvedValue(undefined) };
    alerts = { trigger: jest.fn().mockResolvedValue({ sent: true }) };
    service = new DocumentExpiryReminderService(prisma, notifications, alerts);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('does nothing when no document has an expiryDate set', async () => {
    await service.checkExpiringDocuments();
    expect(notifications.createBulk).not.toHaveBeenCalled();
    expect(prisma.document.update).not.toHaveBeenCalled();
  });

  it('queries only isActive, expiryDate-set documents for the company', async () => {
    await service.checkExpiringDocuments();
    expect(prisma.document.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { companyId: 'company-1', isActive: true, expiryDate: { not: null } },
    }));
  });

  it('fires the 90-day reminder once a document crosses that threshold, and marks it sent', async () => {
    prisma.document.findMany.mockResolvedValue([{
      id: 'doc-1', companyId: 'company-1', documentNumber: 'CERT-001', title: 'Factory License',
      issuingAuthority: 'DISH', expiryDate: daysFromNow(85),
      reminderDaysBefore: [90, 60, 30, 7], remindersSent: [], lastOverdueReminderAt: null,
      responsiblePersonId: 'user-rp', version: 1, parentDocId: null,
    }]);
    prisma.user.findMany.mockResolvedValue([{ id: 'admin-1' }]);

    await service.checkExpiringDocuments();

    expect(notifications.createBulk).toHaveBeenCalledTimes(1);
    const [notifs] = notifications.createBulk.mock.calls[0];
    expect(notifs.map((n: any) => n.userId).sort()).toEqual(['admin-1', 'user-rp']);
    expect(notifs[0].type).toBe('DOCUMENT_EXPIRY_WARNING');
    expect(notifs[0].message).toContain('CERT-001');

    expect(prisma.document.update).toHaveBeenCalledWith({
      where: { id: 'doc-1' },
      data: { remindersSent: [90] },
    });
    expect(alerts.trigger).toHaveBeenCalledTimes(1);
    expect(alerts.trigger.mock.calls[0][0]).toMatchObject({ eventType: 'DOCUMENT_EXPIRY_REMINDER' });
  });

  it('never re-fires a threshold already recorded in remindersSent', async () => {
    prisma.document.findMany.mockResolvedValue([{
      id: 'doc-1', companyId: 'company-1', documentNumber: 'CERT-001', title: 'Factory License',
      issuingAuthority: null, expiryDate: daysFromNow(85),
      reminderDaysBefore: [90, 60, 30, 7], remindersSent: [90], lastOverdueReminderAt: null,
      responsiblePersonId: null, version: 1, parentDocId: null,
    }]);

    await service.checkExpiringDocuments();

    expect(notifications.createBulk).not.toHaveBeenCalled();
    expect(prisma.document.update).not.toHaveBeenCalled();
  });

  it('fires every newly-crossed threshold at once if the job missed a few days (e.g. 60 and 30 both now due)', async () => {
    prisma.document.findMany.mockResolvedValue([{
      id: 'doc-1', companyId: 'company-1', documentNumber: 'CERT-001', title: 'Factory License',
      issuingAuthority: null, expiryDate: daysFromNow(25),
      reminderDaysBefore: [90, 60, 30, 7], remindersSent: [90], lastOverdueReminderAt: null,
      responsiblePersonId: null, version: 1, parentDocId: null,
    }]);
    prisma.user.findMany.mockResolvedValue([{ id: 'admin-1' }]);

    await service.checkExpiringDocuments();

    expect(notifications.createBulk).toHaveBeenCalledTimes(2); // once per newly-crossed threshold
    expect(prisma.document.update).toHaveBeenCalledWith({
      where: { id: 'doc-1' },
      data: { remindersSent: [90, 30, 60] }, // newlyCrossed is filtered from thresholds in ascending order
    });
  });

  it('dedupes recipients when the responsible person is also a SUPER_ADMIN/ADMIN', async () => {
    prisma.document.findMany.mockResolvedValue([{
      id: 'doc-1', companyId: 'company-1', documentNumber: 'CERT-001', title: 'Factory License',
      issuingAuthority: null, expiryDate: daysFromNow(5),
      reminderDaysBefore: [90, 60, 30, 7], remindersSent: [90, 60, 30], lastOverdueReminderAt: null,
      responsiblePersonId: 'admin-1', version: 1, parentDocId: null,
    }]);
    prisma.user.findMany.mockResolvedValue([{ id: 'admin-1' }]);

    await service.checkExpiringDocuments();

    const [notifs] = notifications.createBulk.mock.calls[0];
    expect(notifs).toHaveLength(1);
    expect(notifs[0].userId).toBe('admin-1');
    expect(notifs[0].priority).toBe('URGENT'); // <= 7-day threshold
  });

  it('only acts on the latest version in a lineage - a superseded version never triggers a reminder', async () => {
    prisma.document.findMany.mockResolvedValue([
      // v1 (superseded) - already expired, would otherwise fire an overdue nag
      {
        id: 'doc-1-v1', companyId: 'company-1', documentNumber: 'CERT-001', title: 'Factory License',
        issuingAuthority: null, expiryDate: daysFromNow(-10),
        reminderDaysBefore: [90, 60, 30, 7], remindersSent: [90, 60, 30, 7], lastOverdueReminderAt: null,
        responsiblePersonId: null, version: 1, parentDocId: null,
      },
      // v2 (current, renewed) - not due for any reminder yet
      {
        id: 'doc-1-v2', companyId: 'company-1', documentNumber: 'CERT-001', title: 'Factory License',
        issuingAuthority: null, expiryDate: daysFromNow(200),
        reminderDaysBefore: [90, 60, 30, 7], remindersSent: [], lastOverdueReminderAt: null,
        responsiblePersonId: null, version: 2, parentDocId: 'doc-1-v1',
      },
    ]);

    await service.checkExpiringDocuments();

    expect(notifications.createBulk).not.toHaveBeenCalled();
    expect(prisma.document.update).not.toHaveBeenCalled();
  });

  it('sends an overdue nag for an already-expired document and stamps lastOverdueReminderAt', async () => {
    prisma.document.findMany.mockResolvedValue([{
      id: 'doc-1', companyId: 'company-1', documentNumber: 'CERT-001', title: 'Factory License',
      issuingAuthority: null, expiryDate: daysFromNow(-3),
      reminderDaysBefore: [90, 60, 30, 7], remindersSent: [90, 60, 30, 7], lastOverdueReminderAt: null,
      responsiblePersonId: null, version: 1, parentDocId: null,
    }]);
    prisma.user.findMany.mockResolvedValue([{ id: 'admin-1' }]);

    await service.checkExpiringDocuments();

    expect(notifications.createBulk).toHaveBeenCalledTimes(1);
    const [notifs] = notifications.createBulk.mock.calls[0];
    expect(notifs[0].type).toBe('DOCUMENT_EXPIRED');
    expect(notifs[0].priority).toBe('URGENT');
    expect(prisma.document.update).toHaveBeenCalledWith({ where: { id: 'doc-1' }, data: { lastOverdueReminderAt: NOW } });
  });

  it('does not re-nag an overdue document before the 7-day cadence is up', async () => {
    prisma.document.findMany.mockResolvedValue([{
      id: 'doc-1', companyId: 'company-1', documentNumber: 'CERT-001', title: 'Factory License',
      issuingAuthority: null, expiryDate: daysFromNow(-3),
      reminderDaysBefore: [90, 60, 30, 7], remindersSent: [90, 60, 30, 7],
      lastOverdueReminderAt: daysFromNow(-2), // nagged 2 days ago, cadence is 7
      responsiblePersonId: null, version: 1, parentDocId: null,
    }]);

    await service.checkExpiringDocuments();

    expect(notifications.createBulk).not.toHaveBeenCalled();
    expect(prisma.document.update).not.toHaveBeenCalled();
  });

  it('isolates one company\'s failure from the rest - other companies still get checked', async () => {
    prisma.company.findMany.mockResolvedValue([{ id: 'company-bad' }, { id: 'company-good' }]);
    prisma.document.findMany
      .mockImplementationOnce(() => { throw new Error('boom'); })
      .mockImplementationOnce(() => Promise.resolve([]));

    await expect(service.checkExpiringDocuments()).resolves.not.toThrow();
    expect(prisma.document.findMany).toHaveBeenCalledTimes(2);
  });
});
