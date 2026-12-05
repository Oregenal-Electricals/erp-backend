import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../common/services/audit.service';
import { StockLedgerService } from '../stock-ledger/stock-ledger.service';
import { MrpService } from '../mrp/mrp.service';
import { ProductionMaterialReturnService } from '../production-material-return/production-material-return.service';
import { MaterialIssueOverrideService } from '../material-issue-override/material-issue-override.service';
import { MaterialReservationService } from '../work-orders/material-reservation.service';
import { AdditionalMaterialRequestService } from '../additional-material-request/additional-material-request.service';
import { StockLocationBalanceService } from '../stock-location-balance/stock-location-balance.service';
import { CreateProductionIssueDto } from './dto/production-issue.dto';

@Injectable()
export class ProductionIssueService {
  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
    private stockLedger: StockLedgerService,
    private mrpService: MrpService,
    private materialReturnService: ProductionMaterialReturnService,
    private overrideService: MaterialIssueOverrideService,
    private materialReservation: MaterialReservationService,
    private additionalMaterialRequest: AdditionalMaterialRequestService,
    private locationBalance: StockLocationBalanceService,
  ) {}

  // SECURITY/CORRECTNESS: the old call site here did a plain
  // `stockBatch.update({ data: { availableQty: { decrement } } })` with no
  // floor check and no concurrency guard - two concurrent confirm() calls
  // against the same batch (or a batch whose own qty is thinner than the
  // warehouse-level StockBalance sum already checked above) could drive
  // StockBatch.availableQty negative. This mirrors the optimistic-
  // concurrency retry already proven in StockLocationBalanceService.adjustQty().
  // (2026-12-05 security audit - "no negative stock" bypass #1)
  private async decrementBatchQtyOrThrow(batchId: string, qty: number, userId: string): Promise<void> {
    const MAX_RETRIES = 5;
    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      const batch = await this.prisma.stockBatch.findUnique({ where: { id: batchId } });
      if (!batch) throw new NotFoundException('Batch not found');
      if (batch.availableQty < qty - 0.0001) {
        throw new BadRequestException(`Insufficient batch quantity for batch ${batch.batchNumber || batchId}. Available: ${batch.availableQty}, requested: ${qty}`);
      }
      const result = await this.prisma.stockBatch.updateMany({
        where: { id: batchId, availableQty: batch.availableQty },
        data: { availableQty: batch.availableQty - qty, updatedBy: userId },
      });
      if (result.count === 1) return;
      // Someone else updated this exact batch in between - retry with a fresh read.
    }
    throw new BadRequestException('Could not update batch quantity - too many concurrent updates, please retry.');
  }

  private async generateNumber(companyId: string): Promise<string> {
    const count = await this.prisma.productionIssue.count({ where: { companyId } });
    const year = new Date().getFullYear();
    return `PI-${year}-${String(count + 1).padStart(4, '0')}`;
  }

  private includes() {
    return {
      workOrder: { select: { woNumber: true, productCode: true, productName: true, plannedQty: true } },
      warehouse: { select: { name: true, code: true } },
      items: { where: { isActive: true }, include: { batch: { select: { batchNumber: true, lotNumber: true } } } },
    };
  }

  async createFromMrp(workOrderId: string, user: any) {
    // Auto-create production issue from MRP calculation
    const wo = await this.prisma.workOrder.findFirst({
      where: { id: workOrderId, companyId: user.companyId },
    });
    if (!wo) throw new NotFoundException('Work order not found');
    if (!['RELEASED','IN_PROGRESS'].includes(wo.status)) {
      throw new BadRequestException('Work order must be RELEASED or IN_PROGRESS');
    }

    const mrp = await this.mrpService.calculateMrp(workOrderId, user);
    const items = mrp.requirements.map(r => ({
      itemCode: r.itemCode, itemName: r.itemName, uom: r.uom,
      requiredQty: r.netRequired, issuedQty: Math.min(r.netRequired, r.availableQty),
      batchId: r.batches?.[0] ? undefined : undefined,
      unitCost: 0,
    }));

    return this.create({ workOrderId, warehouseId: wo.warehouseId, items, issueMethod: 'FIFO' }, user);
  }

  async create(dto: CreateProductionIssueDto, user: any) {
    const wo = await this.prisma.workOrder.findFirst({
      where: { id: dto.workOrderId, companyId: user.companyId },
    });
    if (!wo) throw new NotFoundException('Work order not found');
    if (!['RELEASED','IN_PROGRESS'].includes(wo.status)) {
      throw new BadRequestException('Work order must be RELEASED or IN_PROGRESS');
    }

    // Previous material status gate: new material cannot normally be
    // issued while an earlier issue of THAT SPECIFIC MATERIAL on this WO
    // is still unreconciled - scoped per item (STORE-012 section 10), so
    // an unrelated pending material never blocks this one. Backend-
    // enforced (not just a frontend indicator) - this is the actual
    // block, override is a separate, explicit path built on top of it.
    const status = await this.materialReturnService.getPreviousMaterialStatus(dto.workOrderId, user);
    const overridesToConsume: { id: string; qty: number }[] = [];
    const additionalRequestsToConsume: { id: string; qty: number }[] = [];

    for (const item of dto.items) {
      // STORE-013 sections 2-4, 9: only the portion of this issue that
      // exceeds the WO's original BOM requirement (net of everything
      // already issued) counts as "additional" - a plain remaining-qty
      // issue never needs this approval, no matter how large.
      const { originalRemaining } = await this.additionalMaterialRequest.getOriginalRemaining(dto.workOrderId, item.itemCode, user);
      const extraPortion = Math.max(0, item.issuedQty - originalRemaining);
      if (extraPortion > 0.0001) {
        const additionalRequest = await this.additionalMaterialRequest.findActiveApprovedRequest(dto.workOrderId, item.itemCode, user);
        const additionalRemaining = additionalRequest ? (additionalRequest.approvedQty || 0) - additionalRequest.usedQty : 0;
        if (!additionalRequest || additionalRemaining < extraPortion - 0.0001) {
          throw new BadRequestException(`Additional material approval required for ${extraPortion} ${item.uom} of ${item.itemCode} - only ${originalRemaining} remains of the original approved requirement${additionalRequest ? ` (only ${additionalRemaining} remaining of the current additional approval)` : ''}.`);
        }
        additionalRequestsToConsume.push({ id: additionalRequest.id, qty: extraPortion });
      }

      const itemStatus = status.items.find(i => i.itemCode === item.itemCode);
      if (itemStatus && itemStatus.status === 'PENDING') {
        // An approved, still-valid (within its 5-hour window) override
        // with remaining capacity is a one-time exception to this exact
        // block, scoped to this item - it does not clear the outstanding
        // balance itself, and only the qty actually used here is drawn
        // from its remaining approved capacity (it may cover more than
        // one issue as long as capacity remains).
        const override = await this.overrideService.findActiveApprovedOverride(dto.workOrderId, item.itemCode, user);
        const remaining = override ? (override.approvedQty || 0) - override.usedQty : 0;
        if (!override || remaining < item.issuedQty - 0.0001) {
          throw new BadRequestException(`Previous material status pending for ${item.itemCode} - ${itemStatus.outstandingQty} ${itemStatus.uom} unreconciled. Return, consume, or account for the outstanding quantity before issuing new material, or request a management override${override ? ` (only ${remaining} remaining of the current approval, less than the ${item.issuedQty} requested)` : ''}.`);
        }
        overridesToConsume.push({ id: override.id, qty: item.issuedQty });
      }

      // STORE-012 sections 27-30, 56: issue must not exceed this WO's
      // remaining reservation for the item, where one exists - never
      // silently bypass STORE-011's reservation controls. Materials
      // with no reservation at all (e.g. not on this WO's BOM) are left
      // to whatever additional-issue process a later module defines.
      const reservationAgg = await this.prisma.materialReservation.aggregate({
        where: { workOrderId: dto.workOrderId, itemCode: item.itemCode, status: 'ACTIVE' },
        _sum: { reservedQty: true, issuedQty: true },
      });
      const totalReserved = reservationAgg._sum.reservedQty || 0;
      const totalIssuedAgainstReservation = reservationAgg._sum.issuedQty || 0;
      if (totalReserved > 0) {
        const remainingReserved = totalReserved - totalIssuedAgainstReservation;
        if (item.issuedQty > remainingReserved + 0.0001) {
          throw new BadRequestException(`Issue qty for ${item.itemCode} (${item.issuedQty}) exceeds the remaining reserved qty (${remainingReserved}) for this Work Order.`);
        }
      }
    }

    const issueNumber = await this.generateNumber(user.companyId);
    const issue = await this.prisma.productionIssue.create({
      data: {
        issueNumber, workOrderId: dto.workOrderId,
        warehouseId: dto.warehouseId, issueMethod: dto.issueMethod || 'FIFO',
        remarks: dto.remarks, status: 'DRAFT',
        companyId: user.companyId, createdBy: user.id, updatedBy: user.id,
        items: {
          create: dto.items.map(item => ({ ...item, companyId: user.companyId, createdBy: user.id, updatedBy: user.id })),
        },
      },
      include: this.includes(),
    });

    // Auto-start WO if released
    if (wo.status === 'RELEASED') {
      await this.prisma.workOrder.update({
        where: { id: dto.workOrderId },
        data: { status: 'IN_PROGRESS', actualStartDate: new Date(), updatedBy: user.id },
      });
    }

    await this.audit.log({ tableName: 'production_issues', recordId: issue.id, action: 'CREATE', newValues: issue, changedBy: user.id });

    for (const use of overridesToConsume) {
      const claimed = await this.overrideService.consume(use.id, issue.id, use.qty, user);
      if (claimed < use.qty - 0.0001) {
        // Extremely unlikely given the pre-check above, but a concurrent
        // issue could have drawn the same capacity in between - fail loud
        // rather than silently under-covering an exception.
        throw new BadRequestException('Override approval capacity changed concurrently - please retry this issue.');
      }
    }

    for (const use of additionalRequestsToConsume) {
      const claimed = await this.additionalMaterialRequest.consume(use.id, issue.id, use.qty, user);
      if (claimed < use.qty - 0.0001) {
        throw new BadRequestException('Additional material approval capacity changed concurrently - please retry this issue.');
      }
    }

    return issue;
  }

  async confirm(id: string, user: any) {
    const issue = await this.prisma.productionIssue.findFirst({
      where: { id, companyId: user.companyId },
      include: { items: true },
    });
    if (!issue) throw new NotFoundException('Production issue not found');
    if (issue.status !== 'DRAFT') throw new BadRequestException('Only DRAFT issues can be confirmed');

    // Validate stock and deduct
    for (const item of issue.items) {
      const balance = await this.prisma.stockBalance.findFirst({
        where: { companyId: user.companyId, warehouseId: issue.warehouseId, itemCode: item.itemCode },
      });
      if (!balance || balance.availableQty < item.issuedQty) {
        throw new BadRequestException(`Insufficient stock for ${item.itemCode}. Available: ${balance?.availableQty || 0}`);
      }

      // Post stock ledger OUT
      await this.stockLedger.postTransaction({
        companyId: user.companyId,
        itemCode: item.itemCode, itemName: item.itemName,
        warehouseId: issue.warehouseId,
        transactionType: 'ISSUE',
        referenceType: 'PRODUCTION_ISSUE',
        referenceId: issue.id, referenceNumber: issue.issueNumber,
        outQty: item.issuedQty, unitCost: item.unitCost,
        remarks: `Production issue for ${issue.workOrderId}`,
        userId: user.id,
      });

      // Update batch if specified
      if (item.batchId) {
        await this.decrementBatchQtyOrThrow(item.batchId, item.issuedQty, user.id);
      }

      // STORE-015: keep the bin-level location view current too -
      // best-effort, never blocks the issue itself if the location
      // view can't fully cover this qty (StockBalance/StockBatch above
      // remain the authoritative gate on whether this issue was valid).
      const locationCovered = await this.locationBalance.consumeAcrossBins(user.companyId, item.itemCode, item.batchId, item.issuedQty, user.id);
      // STORE-018 follow-up: the location view is best-effort and can
      // legitimately fall short (a batch predating the STORE-015
      // backfill, or a non-batch-tracked item) - never block the issue
      // for that, but the gap should be visible, not silently
      // swallowed, so Store can investigate if it recurs.
      if (locationCovered < item.issuedQty - 0.0001) {
        await this.audit.log({
          tableName: 'stock_location_balances', recordId: item.itemCode, action: 'UPDATE',
          newValues: { note: `Location view could only account for ${locationCovered} of ${item.issuedQty} issued - bin-level location may be stale or incomplete for this item/batch.` },
          changedBy: user.id,
        });
      }

      // STORE-011: this is the actual physical departure - the material
      // was reserved (StockBalance.reservedQty went up, availableQty
      // never moved) and now it's genuinely leaving, so both
      // availableQty (already decremented above via postTransaction)
      // AND reservedQty come down together. Capped at whatever is
      // actually reserved, so an override/unreserved issue never drives
      // reservedQty negative.
      const decrementReserved = Math.min(item.issuedQty, balance.reservedQty);
      if (decrementReserved > 0.0001) {
        await this.prisma.stockBalance.updateMany({
          where: { id: balance.id },
          data: { reservedQty: { decrement: decrementReserved } },
        });
      }
      if (issue.workOrderId) {
        await this.materialReservation.recordIssueAgainstReservations(issue.workOrderId, item.itemCode, item.issuedQty, user);
      }
    }

    const updated = await this.prisma.productionIssue.update({
      where: { id }, data: { status: 'ISSUED', updatedBy: user.id }, include: this.includes(),
    });
    await this.audit.log({ tableName: 'production_issues', recordId: id, action: 'UPDATE', newValues: updated, changedBy: user.id });
    return updated;
  }

  async findAll(user: any, query: any) {
    const { page = 1, limit = 20, search, status, workOrderId } = query;
    const skip = (Number(page) - 1) * Number(limit);
    const where: any = {};
    if (user.role !== 'SUPER_ADMIN') where.companyId = user.companyId;
    if (search) where.OR = [{ issueNumber: { contains: search, mode: 'insensitive' } }];
    if (status) where.status = status;
    if (workOrderId) where.workOrderId = workOrderId;

    const [data, total] = await Promise.all([
      this.prisma.productionIssue.findMany({
        where, skip, take: Number(limit), orderBy: { createdAt: 'desc' },
        include: {
          workOrder: { select: { woNumber: true, productName: true } },
          warehouse: { select: { name: true } },
          _count: { select: { items: true } },
        },
      }),
      this.prisma.productionIssue.count({ where }),
    ]);
    return { data, total, page: Number(page), limit: Number(limit), totalPages: Math.ceil(total / Number(limit)) };
  }

  async findOne(id: string, user: any) {
    const where: any = { id };
    if (user.role !== 'SUPER_ADMIN') where.companyId = user.companyId;
    const issue = await this.prisma.productionIssue.findFirst({ where, include: this.includes() });
    if (!issue) throw new NotFoundException('Production issue not found');
    return issue;
  }

  async getStats(user: any) {
    const where: any = {};
    if (user.role !== 'SUPER_ADMIN') where.companyId = user.companyId;
    const [total, draft, issued] = await Promise.all([
      this.prisma.productionIssue.count({ where }),
      this.prisma.productionIssue.count({ where: { ...where, status: 'DRAFT' } }),
      this.prisma.productionIssue.count({ where: { ...where, status: 'ISSUED' } }),
    ]);
    const totalQty = await this.prisma.productionIssueItem.aggregate({
      where: { companyId: where.companyId }, _sum: { issuedQty: true },
    });
    return { total, draft, issued, totalQtyIssued: totalQty._sum.issuedQty || 0 };
  }
}
