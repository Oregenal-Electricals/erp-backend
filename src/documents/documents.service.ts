import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../common/services/audit.service';
import { CreateDocumentDto, NewVersionDto, UpdateDocumentDto } from './dto/document.dto';

const RESPONSIBLE_PERSON_SELECT = { responsiblePerson: { select: { id: true, firstName: true, lastName: true, email: true } } };

@Injectable()
export class DocumentsService {
  constructor(private prisma: PrismaService, private audit: AuditService) {}

  private async generateNumber(companyId: string): Promise<string> {
    const count = await this.prisma.document.count({ where: { companyId } });
    const year = new Date().getFullYear();
    return `DOC-${year}-${String(count + 1).padStart(4, '0')}`;
  }

  private detectFileType(mimeType: string): string {
    if (mimeType.includes('pdf')) return 'PDF';
    if (mimeType.includes('image')) return 'IMAGE';
    if (mimeType.includes('excel') || mimeType.includes('spreadsheet')) return 'EXCEL';
    if (mimeType.includes('word') || mimeType.includes('document')) return 'WORD';
    return 'OTHER';
  }

  async create(dto: CreateDocumentDto, user: any) {
    const MAX_SIZE = 10 * 1024 * 1024; // 10MB
    if (dto.fileSize > MAX_SIZE) throw new BadRequestException('File size exceeds 10MB limit');

    const documentNumber = await this.generateNumber(user.companyId);
    const fileType = dto.fileType || this.detectFileType(dto.mimeType);

    if (dto.expiryDate && dto.issueDate && new Date(dto.expiryDate) < new Date(dto.issueDate)) {
      throw new BadRequestException('Expiry date cannot be before the issue date');
    }

    const doc = await this.prisma.document.create({
      data: {
        documentNumber, title: dto.title, category: dto.category || 'GENERAL',
        fileType, fileName: dto.fileName, fileSize: dto.fileSize,
        fileData: dto.fileData, mimeType: dto.mimeType, version: 1,
        referenceType: dto.referenceType, referenceId: dto.referenceId,
        referenceNumber: dto.referenceNumber, tags: dto.tags, description: dto.description,
        issueDate: dto.issueDate ? new Date(dto.issueDate) : undefined,
        expiryDate: dto.expiryDate ? new Date(dto.expiryDate) : undefined,
        issuingAuthority: dto.issuingAuthority,
        responsiblePersonId: dto.responsiblePersonId,
        reminderDaysBefore: dto.reminderDaysBefore,
        companyId: user.companyId, createdBy: user.id, updatedBy: user.id,
      },
      include: RESPONSIBLE_PERSON_SELECT,
    });
    await this.audit.log({ tableName: 'documents', recordId: doc.id, action: 'CREATE', newValues: { ...doc, fileData: '[BASE64]' }, changedBy: user.id });
    return this.sanitize(doc);
  }

  async createVersion(dto: NewVersionDto, user: any) {
    const parent = await this.prisma.document.findFirst({ where: { id: dto.parentDocId, companyId: user.companyId } });
    if (!parent) throw new NotFoundException('Parent document not found');

    // Get latest version number
    const latestVersion = await this.prisma.document.findFirst({
      where: { companyId: user.companyId, OR: [{ id: dto.parentDocId }, { parentDocId: dto.parentDocId }] },
      orderBy: { version: 'desc' },
    });

    const documentNumber = await this.generateNumber(user.companyId);
    const fileType = dto.fileType || this.detectFileType(dto.mimeType);

    // Renewal case: a new version with its own expiryDate/issueDate (e.g.
    // re-uploading a renewed certificate) starts a clean remindersSent: []
    // so its own expiry cycle gets reminded on its own schedule - the old
    // version just falls out of the reminder cron's view once a newer
    // version exists (it only ever looks at each lineage's latest row),
    // so there's nothing to explicitly suppress on the superseded row.
    const expiryDate = dto.expiryDate ? new Date(dto.expiryDate) : (parent as any).expiryDate;
    const issueDate = dto.issueDate ? new Date(dto.issueDate) : (parent as any).issueDate;
    if (expiryDate && issueDate && expiryDate < issueDate) {
      throw new BadRequestException('Expiry date cannot be before the issue date');
    }

    const doc = await this.prisma.document.create({
      data: {
        documentNumber, title: dto.title || parent.title,
        category: parent.category, fileType,
        fileName: dto.fileName, fileSize: dto.fileSize,
        fileData: dto.fileData, mimeType: dto.mimeType,
        version: (latestVersion?.version || 1) + 1,
        parentDocId: dto.parentDocId,
        referenceType: parent.referenceType, referenceId: parent.referenceId,
        referenceNumber: parent.referenceNumber,
        tags: dto.tags || parent.tags, description: dto.description || parent.description,
        issueDate, expiryDate,
        issuingAuthority: dto.issuingAuthority || (parent as any).issuingAuthority,
        responsiblePersonId: dto.responsiblePersonId || (parent as any).responsiblePersonId,
        reminderDaysBefore: dto.reminderDaysBefore || (parent as any).reminderDaysBefore,
        companyId: user.companyId, createdBy: user.id, updatedBy: user.id,
      },
      include: RESPONSIBLE_PERSON_SELECT,
    });
    await this.audit.log({ tableName: 'documents', recordId: doc.id, action: 'CREATE', newValues: { ...doc, fileData: '[BASE64]' }, changedBy: user.id });
    return this.sanitize(doc);
  }

  async update(id: string, dto: UpdateDocumentDto, user: any) {
    const doc = await this.prisma.document.findFirst({ where: { id, companyId: user.companyId } });
    if (!doc) throw new NotFoundException('Document not found');

    const expiryDate = dto.expiryDate !== undefined ? new Date(dto.expiryDate) : undefined;
    const issueDate = dto.issueDate !== undefined ? new Date(dto.issueDate) : undefined;
    const effectiveExpiry = expiryDate ?? doc.expiryDate;
    const effectiveIssue = issueDate ?? doc.issueDate;
    if (effectiveExpiry && effectiveIssue && effectiveExpiry < effectiveIssue) {
      throw new BadRequestException('Expiry date cannot be before the issue date');
    }

    // Changing the expiry date (a correction, or pushing it out after an
    // extension letter) re-opens reminders that were already sent against
    // the OLD date - otherwise a corrected date could silently never
    // remind again just because the old date's thresholds were marked
    // sent. Only reset remindersSent when expiryDate is actually changing.
    const expiryChanging = expiryDate !== undefined && expiryDate.getTime() !== doc.expiryDate?.getTime();

    const updated = await this.prisma.document.update({
      where: { id },
      data: {
        title: dto.title, category: dto.category, tags: dto.tags, description: dto.description,
        issueDate, expiryDate,
        issuingAuthority: dto.issuingAuthority,
        responsiblePersonId: dto.responsiblePersonId,
        reminderDaysBefore: dto.reminderDaysBefore,
        ...(expiryChanging ? { remindersSent: [], lastOverdueReminderAt: null } : {}),
        updatedBy: user.id,
      },
      include: RESPONSIBLE_PERSON_SELECT,
    });
    await this.audit.log({ tableName: 'documents', recordId: id, action: 'UPDATE', newValues: { ...updated, fileData: '[BASE64]' }, changedBy: user.id });
    return this.sanitize(updated);
  }

  /**
   * Certificates & Licenses view: every active document across every
   * lineage that has an expiryDate set, resolved to each lineage's LATEST
   * version only (an old, superseded version's expiry is no longer
   * relevant once renewed) - sorted soonest-expiring first. Same
   * lineage-resolution logic as the reminder cron
   * (document-expiry-reminder.service.ts), kept in sync deliberately:
   * this is the list a human looks at, that is the one a robot acts on.
   */
  async getExpiring(user: any, query: any = {}) {
    const { withinDays, category } = query;
    const where: any = { companyId: user.companyId, isActive: true, expiryDate: { not: null } };
    if (category) where.category = category;

    const candidates = await this.prisma.document.findMany({
      where,
      select: {
        id: true, documentNumber: true, title: true, category: true, fileName: true,
        version: true, parentDocId: true, issueDate: true, expiryDate: true,
        issuingAuthority: true, reminderDaysBefore: true, remindersSent: true,
        referenceType: true, referenceNumber: true,
        responsiblePerson: { select: { id: true, firstName: true, lastName: true, email: true } },
      },
      orderBy: { expiryDate: 'asc' },
    });

    const latestPerLineage = new Map<string, (typeof candidates)[number]>();
    for (const doc of candidates) {
      const lineageKey = doc.parentDocId ?? doc.id;
      const current = latestPerLineage.get(lineageKey);
      if (!current || doc.version > current.version) latestPerLineage.set(lineageKey, doc);
    }

    const now = new Date();
    let result = Array.from(latestPerLineage.values()).map(doc => {
      const daysRemaining = Math.ceil((doc.expiryDate!.getTime() - now.getTime()) / 86400000);
      const status = daysRemaining < 0 ? 'EXPIRED' : daysRemaining <= 7 ? 'CRITICAL' : daysRemaining <= 30 ? 'WARNING' : daysRemaining <= 90 ? 'UPCOMING' : 'OK';
      return { ...doc, daysRemaining, status };
    }).sort((a, b) => a.daysRemaining - b.daysRemaining);

    if (withinDays) result = result.filter(d => d.daysRemaining <= Number(withinDays));
    return result;
  }

  async findAll(user: any, query: any) {
    const { page = 1, limit = 20, search, category, fileType, referenceType, referenceId } = query;
    const skip = (Number(page) - 1) * Number(limit);
    const where: any = { companyId: user.companyId, isActive: true, parentDocId: null }; // only show root docs
    if (search) where.OR = [
      { title: { contains: search, mode: 'insensitive' } },
      { documentNumber: { contains: search, mode: 'insensitive' } },
      { fileName: { contains: search, mode: 'insensitive' } },
      { tags: { contains: search, mode: 'insensitive' } },
      { referenceNumber: { contains: search, mode: 'insensitive' } },
    ];
    if (category) where.category = category;
    if (fileType) where.fileType = fileType;
    if (referenceType) where.referenceType = referenceType;
    if (referenceId) where.referenceId = referenceId;

    const [data, total] = await Promise.all([
      this.prisma.document.findMany({
        where, skip, take: Number(limit), orderBy: { createdAt: 'desc' },
        select: { id: true, documentNumber: true, title: true, category: true, fileType: true, fileName: true, fileSize: true, mimeType: true, version: true, referenceType: true, referenceNumber: true, tags: true, description: true, createdAt: true, createdBy: true, issueDate: true, expiryDate: true, issuingAuthority: true, responsiblePerson: { select: { id: true, firstName: true, lastName: true } }, _count: { select: { versions: true } } },
      }),
      this.prisma.document.count({ where }),
    ]);
    return { data, total, page: Number(page), totalPages: Math.ceil(total / Number(limit)) };
  }

  async findOne(id: string, user: any) {
    const doc = await this.prisma.document.findFirst({
      where: { id, companyId: user.companyId },
      include: {
        versions: { select: { id: true, documentNumber: true, version: true, fileName: true, fileSize: true, expiryDate: true, createdAt: true, createdBy: true }, orderBy: { version: 'desc' } },
        ...RESPONSIBLE_PERSON_SELECT,
      },
    });
    if (!doc) throw new NotFoundException('Document not found');
    return this.sanitize(doc);
  }

  async download(id: string, user: any) {
    const doc = await this.prisma.document.findFirst({ where: { id, companyId: user.companyId } });
    if (!doc) throw new NotFoundException('Document not found');
    await this.audit.log({ tableName: 'documents', recordId: id, action: 'VIEW', changedBy: user.id });
    return { fileData: doc.fileData, fileName: doc.fileName, mimeType: doc.mimeType };
  }

  async delete(id: string, user: any) {
    const doc = await this.prisma.document.findFirst({ where: { id, companyId: user.companyId } });
    if (!doc) throw new NotFoundException('Document not found');
    await this.prisma.document.update({ where: { id }, data: { isActive: false, updatedBy: user.id } });
    await this.audit.log({ tableName: 'documents', recordId: id, action: 'DELETE', changedBy: user.id });
    return { message: 'Document deleted' };
  }

  async getStats(user: any) {
    const where: any = { companyId: user.companyId, isActive: true };
    const [total, byCategory, totalSize] = await Promise.all([
      this.prisma.document.count({ where }),
      this.prisma.document.groupBy({ by: ['category'], where, _count: { id: true } }),
      this.prisma.document.aggregate({ where, _sum: { fileSize: true } }),
    ]);
    return { total, byCategory, totalSizeBytes: totalSize._sum.fileSize || 0, totalSizeMB: Math.round((totalSize._sum.fileSize || 0) / 1024 / 1024 * 100) / 100 };
  }

  private sanitize(doc: any) {
    const { fileData, ...rest } = doc;
    return rest;
  }
}
