import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AlertsService } from '../alerts/alerts.service';

const MANAGEMENT_ROLES = ['SUPER_ADMIN', 'ADMIN'];
const OVERDUE_RENAG_DAYS = 7; // once expired, re-nag every N days instead of daily

type ExpiringDoc = {
  id: string;
  companyId: string;
  documentNumber: string;
  title: string;
  issuingAuthority: string | null;
  expiryDate: Date;
  reminderDaysBefore: number[];
  remindersSent: number[];
  lastOverdueReminderAt: Date | null;
  responsiblePersonId: string | null;
  version: number;
  parentDocId: string | null;
};

/**
 * Certificates & Licenses expiry reminders (Rahul, 2026-12-08). Runs once a
 * day, finds every document that has an expiryDate set (any category, not
 * just COMPLIANCE - a GST certificate might sit under FINANCE, say) and is
 * within one of its configured reminderDaysBefore thresholds (default
 * 90/60/30/7 days before expiry), and notifies the document's assigned
 * "Responsible Person" plus Super Admin/Admin. Already-expired documents
 * get a repeating "renew immediately" nag every 7 days instead of going
 * silent after the last threshold passes.
 *
 * In-app notification (NotificationsService) is the real, working channel
 * - it actually shows up in the bell icon. This also calls
 * AlertsService.trigger() for a DOCUMENT_EXPIRY_REMINDER template, same as
 * every other business event in this codebase (INVOICE_OVERDUE,
 * PO_APPROVED, etc.) - but exactly like those, AlertsService's "send" is
 * currently simulated: it renders the template and writes an AlertLog
 * row, it does not reach a real inbox or phone. No SMTP/email provider or
 * WhatsApp Business API is wired into this codebase anywhere (confirmed
 * 2026-12-05 for WhatsApp/SMS, same conclusion holds for email - see
 * AlertsService.trigger()'s own comment, "simulated send - SMTP
 * integration point"). Wiring either channel for real needs Rahul's own
 * provider account + credentials; this job is written so adding that
 * later is a small, contained change inside AlertsService, not a rewrite
 * here.
 */
@Injectable()
export class DocumentExpiryReminderService {
  private readonly logger = new Logger(DocumentExpiryReminderService.name);

  constructor(
    private prisma: PrismaService,
    private notifications: NotificationsService,
    private alerts: AlertsService,
  ) {}

  @Cron('0 7 * * *')
  async checkExpiringDocuments() {
    const companies = await this.prisma.company.findMany({ where: { isActive: true }, select: { id: true } });
    for (const company of companies) {
      try {
        await this.checkForCompany(company.id);
      } catch (e) {
        // One company's bad data (or a transient DB hiccup) must never
        // stop every other company's reminders from running - same
        // isolation convention as the per-company loop in
        // rejected-stock.service.ts's flagOverdueVendorReturns().
        this.logger.error(`Document expiry check failed for company ${company.id}`, e as Error);
      }
    }
  }

  private async checkForCompany(companyId: string) {
    const candidates = await this.prisma.document.findMany({
      where: { companyId, isActive: true, expiryDate: { not: null } },
      select: {
        id: true, companyId: true, documentNumber: true, title: true, issuingAuthority: true,
        expiryDate: true, reminderDaysBefore: true, remindersSent: true, lastOverdueReminderAt: true,
        responsiblePersonId: true, version: true, parentDocId: true,
      },
    }) as unknown as ExpiringDoc[];
    if (candidates.length === 0) return;

    // Only the LATEST version in each lineage is "the current certificate"
    // - an old, superseded version's expiryDate is history once renewed.
    const latestPerLineage = new Map<string, ExpiringDoc>();
    for (const doc of candidates) {
      const lineageKey = doc.parentDocId ?? doc.id;
      const current = latestPerLineage.get(lineageKey);
      if (!current || doc.version > current.version) latestPerLineage.set(lineageKey, doc);
    }

    const managementTargets = await this.prisma.user.findMany({
      where: { companyId, isActive: true, role: { in: MANAGEMENT_ROLES } },
      select: { id: true },
    });

    const now = new Date();
    for (const doc of latestPerLineage.values()) {
      const daysRemaining = Math.ceil((doc.expiryDate.getTime() - now.getTime()) / 86400000);

      if (daysRemaining < 0) {
        const dueForRenag = !doc.lastOverdueReminderAt
          || (now.getTime() - doc.lastOverdueReminderAt.getTime()) >= OVERDUE_RENAG_DAYS * 86400000;
        if (!dueForRenag) continue;
        await this.sendReminder(doc, daysRemaining, managementTargets.map(u => u.id), true);
        await this.prisma.document.update({ where: { id: doc.id }, data: { lastOverdueReminderAt: now } });
        continue;
      }

      const thresholds = (doc.reminderDaysBefore?.length ? doc.reminderDaysBefore : [90, 60, 30, 7]).slice().sort((a, b) => a - b);
      const sent = new Set(doc.remindersSent || []);
      const newlyCrossed = thresholds.filter(t => daysRemaining <= t && !sent.has(t));
      if (newlyCrossed.length === 0) continue;

      // Usually exactly one threshold is crossed per day; send one
      // notification per threshold if more than one was missed at once
      // (e.g. the service was down for a few days) rather than silently
      // only marking them sent.
      for (const threshold of newlyCrossed) {
        await this.sendReminder(doc, daysRemaining, managementTargets.map(u => u.id), false, threshold);
      }
      await this.prisma.document.update({
        where: { id: doc.id },
        data: { remindersSent: [...sent, ...newlyCrossed] },
      });
    }
  }

  private async sendReminder(doc: ExpiringDoc, daysRemaining: number, managementUserIds: string[], expired: boolean, threshold?: number) {
    const recipientIds = Array.from(new Set([...(doc.responsiblePersonId ? [doc.responsiblePersonId] : []), ...managementUserIds]));
    if (recipientIds.length === 0) return;

    const title = expired
      ? `EXPIRED: ${doc.title} (${doc.documentNumber})`
      : `Expiring in ${daysRemaining} day${daysRemaining === 1 ? '' : 's'}: ${doc.title}`;
    const message = expired
      ? `${doc.title} (${doc.documentNumber})${doc.issuingAuthority ? ` issued by ${doc.issuingAuthority}` : ''} expired ${Math.abs(daysRemaining)} day(s) ago. Please renew immediately.`
      : `${doc.title} (${doc.documentNumber})${doc.issuingAuthority ? ` issued by ${doc.issuingAuthority}` : ''} expires on ${doc.expiryDate.toLocaleDateString('en-IN')} - ${daysRemaining} day(s) from now.`;

    try {
      await this.notifications.createBulk(
        recipientIds.map(userId => ({
          userId, type: expired ? 'DOCUMENT_EXPIRED' : 'DOCUMENT_EXPIRY_WARNING',
          title, message,
          referenceType: 'DOCUMENT', referenceId: doc.id, referenceNumber: doc.documentNumber,
          priority: expired || (threshold ?? 999) <= 7 ? 'URGENT' : (threshold ?? 999) <= 30 ? 'HIGH' : 'MEDIUM',
        })),
        doc.companyId, 'system',
      );
    } catch (e) {
      // Never let a notification failure stop the reminder loop for the
      // rest of this company's documents - same convention as every other
      // onXxx notification trigger in this codebase.
      this.logger.error(`Failed to notify for expiring document ${doc.id}`, e as Error);
    }

    try {
      const responsiblePerson = doc.responsiblePersonId
        ? await this.prisma.user.findUnique({ where: { id: doc.responsiblePersonId }, select: { firstName: true, lastName: true } })
        : null;
      await this.alerts.trigger(
        {
          eventType: 'DOCUMENT_EXPIRY_REMINDER',
          referenceType: 'DOCUMENT', referenceId: doc.id, referenceNumber: doc.documentNumber,
          variables: {
            title: doc.title, documentNumber: doc.documentNumber,
            expiryDate: doc.expiryDate.toLocaleDateString('en-IN'),
            daysRemaining: String(daysRemaining),
            issuingAuthorityLine: doc.issuingAuthority ? ` (issued by ${doc.issuingAuthority})` : '',
            responsiblePersonName: responsiblePerson ? `${responsiblePerson.firstName} ${responsiblePerson.lastName}` : 'Not assigned',
          },
        } as any,
        doc.companyId, 'system',
      );
    } catch (e) {
      this.logger.error(`AlertsService.trigger failed for expiring document ${doc.id}`, e as Error);
    }
  }
}
