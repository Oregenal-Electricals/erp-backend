import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../common/services/audit.service';
import { AdjustStockDto } from './dto/stock-ledger.dto';
import { CustomerPoService } from '../customer-po/customer-po.service';
import { StockLocationBalanceService } from '../stock-location-balance/stock-location-balance.service';
import { StockThresholdService } from '../common/services/stock-threshold.service';
import { NotificationsService } from '../notifications/notifications.service';

@Injectable()
export class StockLedgerService {
  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
    private customerPoService: CustomerPoService,
    private locationBalance: StockLocationBalanceService,
    private stockThreshold: StockThresholdService,
    private notifications: NotificationsService,
  ) {}

  // Core method: update stock balance and create ledger entry
  async postTransaction(data: {
    companyId: string; itemCode: string; itemName: string;
    warehouseId: string; transactionType: string;
    referenceType?: string; referenceId?: string; referenceNumber?: string;
    inQty?: number; outQty?: number; unitCost?: number; remarks?: string;
    userId: string;
    // STORE-010: which balance bucket this transaction actually moves.
    // Defaults to 'available' - every existing caller before this field
    // existed meant availableQty, and none of them need to change.
    // 'putAwayPending' is for material that has passed IQC (or skipped
    // it) but has not yet been physically binned - it should not count
    // as Available/issueable until StockPutaway.complete() moves it.
    targetField?: 'available' | 'putAwayPending';
  }) {
    const { companyId, itemCode, itemName, warehouseId, transactionType,
      referenceType, referenceId, referenceNumber, inQty = 0, outQty = 0,
      unitCost = 0, remarks, userId, targetField = 'available' } = data;
    const balanceField = targetField === 'putAwayPending' ? 'putAwayPendingQty' : 'availableQty';

    // STORE-010 section 53, 73: the previous version here read the
    // balance, checked it, then wrote it back in a separate statement -
    // classic read-then-write race. Two concurrent debits could both
    // pass the negative-stock check against the same starting balance
    // and both commit, or a concurrent credit could get silently lost
    // (overwritten) by a debit that read stale data. This retries with
    // a fresh read whenever the optimistic-concurrency claim below finds
    // the balance moved out from under it, rather than ever blindly
    // overwriting someone else's change.
    let balance: any;
    let newBalance = 0;
    let newUnitCost = 0;
    let totalCost = 0;
    const MAX_RETRIES = 5;
    let committed = false;

    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      balance = await this.prisma.stockBalance.findFirst({
        where: { companyId, itemCode, warehouseId },
      });

      if (!balance) {
        try {
          balance = await this.prisma.stockBalance.create({
            data: {
              companyId, itemCode, itemName, warehouseId,
              availableQty: 0, unitCost: 0, totalValue: 0,
              createdBy: userId, updatedBy: userId,
            },
          });
        } catch (e) {
          // Another concurrent call created the row first for this exact
          // item/warehouse - re-read and continue this attempt against it.
          balance = await this.prisma.stockBalance.findFirst({ where: { companyId, itemCode, warehouseId } });
          if (!balance) throw e;
        }
      }

      // Check negative stock rule (against whichever bucket this
      // transaction actually targets)
      const currentQty = balance[balanceField];
      if (outQty > 0 && currentQty < outQty) {
        throw new BadRequestException(`Insufficient stock for ${itemCode}. Available: ${currentQty}, Required: ${outQty}`);
      }

      newBalance = currentQty + inQty - outQty;
      totalCost = inQty * unitCost || outQty * balance.unitCost;

      // Weighted average cost for incoming stock - cost is a property of
      // the item overall, not of which bucket it's sitting in, so this
      // still bases itself on availableQty regardless of targetField.
      newUnitCost = balance.unitCost;
      if (inQty > 0 && unitCost > 0) {
        const existingValue = balance.availableQty * balance.unitCost;
        const newValue = inQty * unitCost;
        newUnitCost = (existingValue + newValue) / (balance.availableQty + inQty);
      }

      // Optimistic-concurrency claim: only commits if this bucket is
      // still exactly what we just read. If a concurrent transaction
      // changed it in between, this affects 0 rows and the loop retries
      // from a fresh read instead of overwriting that change.
      const claim = await this.prisma.stockBalance.updateMany({
        where: { id: balance.id, [balanceField]: currentQty },
        data: {
          [balanceField]: newBalance,
          unitCost: newUnitCost,
          totalValue: (balanceField === 'availableQty' ? newBalance : balance.availableQty) * newUnitCost,
          lastUpdated: new Date(),
          updatedBy: userId,
        },
      });

      if (claim.count === 1) { committed = true; break; }
    }

    if (!committed) {
      throw new BadRequestException(`Could not update stock for ${itemCode} - too many concurrent updates, please retry.`);
    }

    // Create ledger entry only after the balance update has actually
    // committed, so a retried attempt never produces two ledger rows.
    const ledgerEntry = await this.prisma.stockLedger.create({
      data: {
        companyId, itemCode, itemName, warehouseId,
        transactionType, referenceType, referenceId, referenceNumber,
        inQty, outQty, balanceQty: newBalance,
        unitCost: inQty > 0 ? unitCost : balance.unitCost,
        totalCost, remarks,
        createdBy: userId, updatedBy: userId,
      },
    });

    // SECURITY/CORRECTNESS: this is the single most important stock-
    // mutating method in the whole system, and it never wrote a generic
    // AuditLog row - a general audit search would never show a stock
    // posting, even though a StockLedger row exists as a domain-specific
    // record. (2026-12-05 security audit - rule 7, missing audit log)
    await this.audit.log({
      tableName: 'stock_ledger',
      recordId: ledgerEntry.id,
      action: 'CREATE',
      newValues: { itemCode, warehouseId, transactionType, referenceType, referenceId, referenceNumber, inQty, outQty, balanceQty: newBalance, targetField },
      changedBy: userId,
    });

    // Stock genuinely increased - re-check every open Customer PO so
    // shortage numbers stay live without needing a manual re-check.
    if (inQty > 0) {
      try {
        await this.customerPoService.recheckAllOpenPos(companyId, userId);
      } catch (e) {
        // swallow - the stock posting itself must still succeed
      }
    }

    // Low-stock notification: only for the availableQty bucket (not
    // putAwayPendingQty, which isn't issueable stock yet) and only on a
    // decrease that actually crosses the configured minStockLevel - i.e.
    // the balance was above threshold before this transaction and is at
    // or below it now. Checking the crossing, not just "is it currently
    // below", is what stops this from firing on every subsequent
    // transaction while an item just sits below threshold. `balance`
    // still holds the pre-update row read earlier in this call (the
    // local object was never mutated, only the DB row was), so
    // balance[balanceField] is the quantity before this transaction.
    if (balanceField === 'availableQty' && outQty > 0) {
      try {
        const previousQty = balance[balanceField];
        const minStockLevel = await this.stockThreshold.getMinStockLevel(companyId, itemCode);
        if (minStockLevel != null && previousQty > minStockLevel && newBalance <= minStockLevel) {
          await this.notifications.onLowStock(
            { itemCode, itemName, availableQty: newBalance, minStockLevel },
            companyId,
          );
        }
      } catch (e) {
        // Alerting must never block the stock posting itself.
      }
    }

    return ledgerEntry;
  }

  // Approved IQCs that don't yet have any stock_ledger entry referencing
  // them - what should actually show as "ready to receive" on this panel.
  // Every approve() call already auto-receives stock, so in normal
  // operation this stays empty; it's a safety net for any historical or
  // edge-case gaps rather than a routine manual step.
  async getPendingReceive(user: any) {
    const where: any = { status: 'APPROVED', isActive: true };
    if (user.role !== 'SUPER_ADMIN') where.companyId = user.companyId;
    const approvedIqcs = await this.prisma.iqcInspection.findMany({
      where,
      include: {
        grn: { select: { grnNumber: true, warehouseId: true, warehouse: { select: { name: true } } } },
        _count: { select: { items: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
    const alreadyReceived = await this.prisma.stockLedger.findMany({
      where: { companyId: user.companyId, referenceType: 'IQC', referenceId: { in: approvedIqcs.map(i => i.id) } },
      select: { referenceId: true },
    });
    const receivedIqcIds = new Set(alreadyReceived.map(r => r.referenceId));
    return approvedIqcs.filter(iqc => !receivedIqcIds.has(iqc.id));
  }

  async receiveFromIqc(iqcId: string, user: any) {
    const iqc = await this.prisma.iqcInspection.findFirst({
      where: { id: iqcId, companyId: user.companyId },
      include: {
        items: { where: { isActive: true } },
        grn: { include: { ipo: true, po: true } },
      },
    });
    if (!iqc) throw new NotFoundException('IQC not found');
    if (iqc.status !== 'APPROVED') throw new BadRequestException('IQC must be APPROVED');

    // Guard against double-crediting: approve() already calls this
    // automatically, so a manual retry (e.g. from a stock page's "Receive"
    // button) must not create duplicate ledger entries for the same IQC.
    const alreadyReceived = await this.prisma.stockLedger.findFirst({
      where: { companyId: user.companyId, referenceType: 'IQC', referenceId: iqcId },
    });
    if (alreadyReceived) throw new BadRequestException(`Stock has already been received for ${iqc.iqcNumber}`);

    const grn = iqc.grn as any;
    const entries = [];

    for (const item of iqc.items) {
      if (item.acceptedQty > 0) {
        // Get landed cost per unit from GRN item
        const grnItem = await this.prisma.grnItem.findFirst({ where: { id: item.grnItemId } });
        const unitCost = grnItem?.landedCostPerUnit || grnItem?.unitPrice || 0;

        const entry = await this.postTransaction({
          companyId: user.companyId,
          itemCode: item.itemCode,
          itemName: item.itemName,
          warehouseId: grn.warehouseId,
          transactionType: 'IQC_ACCEPT',
          referenceType: 'IQC',
          referenceId: iqcId,
          referenceNumber: iqc.iqcNumber,
          inQty: item.acceptedQty,
          unitCost,
          remarks: `Stock received from IQC ${iqc.iqcNumber}`,
          userId: user.id,
          // STORE-010: passed IQC does not mean physically binned yet -
          // credits putAwayPendingQty, not availableQty. Only actually
          // becomes Available once StockPutaway.complete() runs.
          targetField: 'putAwayPending',
        });
        entries.push(entry);

        // STORE-009 section 30-31, 40-41: raw material previously never
        // got a StockBatch record at all - only the FG/OQC release path
        // did (see receiveFromOqc() below). Without this, batch-level
        // traceability for the exact material this whole ERP build has
        // been about was structurally impossible, not just untested.
        if ((item as any).batchNumber) {
          await this.prisma.stockBatch.create({
            data: {
              batchNumber: (item as any).batchNumber, itemCode: item.itemCode,
              itemName: item.itemName, warehouseId: grn.warehouseId,
              grnId: grn.id, grnItemId: item.grnItemId,
              originalQty: item.acceptedQty, availableQty: item.acceptedQty,
              unitCost, status: 'ACTIVE',
              companyId: user.companyId, createdBy: user.id, updatedBy: user.id,
            },
          }).catch(() => {});
        }
      }
    }

    await this.audit.log({ tableName: 'stock_ledger', recordId: iqcId, action: 'CREATE', newValues: { entries: entries.length }, changedBy: user.id });
    return { message: `${entries.length} stock entries created`, entries };
  }

  /**
   * Credits finished-goods stock into StockBalance/StockLedger - but only
   * once Outgoing QC has actually PASSED and RELEASED the lot. This is the
   * FG mirror of receiveFromIqc(): before this runs, an FG Receipt marks
   * material as physically received into Store, but it stays completely
   * invisible to StockBalance (and therefore to dispatch, shortage checks,
   * and downstream production reservation) until OQC clears it. A failed
   * or still-pending OQC inspection can never release, so that stock never
   * silently becomes available - Store is a real checkpoint on FG the same
   * way IQC already is on raw materials, not just a paperwork record.
   */
  async receiveFromOqc(oqcId: string, user: any) {
    const oqc = await this.prisma.oqcInspection.findFirst({
      where: { id: oqcId, companyId: user.companyId },
      include: { fgReceipt: true },
    });
    if (!oqc) throw new NotFoundException('OQC inspection not found');
    if (oqc.status !== 'RELEASED') throw new BadRequestException('OQC must be RELEASED');
    if (!oqc.fgReceipt) throw new BadRequestException('OQC has no linked FG Receipt to credit stock for');

    // Guard against double-crediting: release() already calls this
    // automatically, so a manual retry must not create duplicate ledger
    // entries for the same OQC.
    const alreadyReceived = await this.prisma.stockLedger.findFirst({
      where: { companyId: user.companyId, referenceType: 'OQC', referenceId: oqcId },
    });
    if (alreadyReceived) throw new BadRequestException(`Stock has already been received for ${oqc.oqcNumber}`);

    const fgReceipt = oqc.fgReceipt;
    // A PASS result releases the full received lot, not just the sampled
    // quantity - sampleSize/passQty are a statistical check on the batch,
    // standard AQL-style lot inspection, not a per-unit accept/reject.
    const entry = await this.postTransaction({
      companyId: user.companyId,
      itemCode: fgReceipt.itemCode,
      itemName: fgReceipt.itemName,
      warehouseId: fgReceipt.warehouseId,
      transactionType: 'RECEIPT',
      referenceType: 'OQC',
      referenceId: oqcId,
      referenceNumber: oqc.oqcNumber,
      inQty: fgReceipt.receivedQty,
      unitCost: fgReceipt.unitCost,
      remarks: `FG stock released to Store after OQC ${oqc.oqcNumber} PASS`,
      userId: user.id,
    });

    let stockBatchId: string | null = null;
    if (fgReceipt.batchNumber) {
      const batch = await this.prisma.stockBatch.create({
        data: {
          batchNumber: fgReceipt.batchNumber, itemCode: fgReceipt.itemCode,
          itemName: fgReceipt.itemName, warehouseId: fgReceipt.warehouseId,
          originalQty: fgReceipt.receivedQty, availableQty: fgReceipt.receivedQty,
          unitCost: fgReceipt.unitCost, status: 'ACTIVE',
          companyId: user.companyId, createdBy: user.id, updatedBy: user.id,
        },
      }).catch(() => null);
      stockBatchId = batch?.id ?? null;
    }

    // TASK-057: RM gets a bin-level StockLocationBalance row once
    // StockPutawayService.complete() picks a bin (see that service) -
    // FG never had an equivalent row at all, so it was invisible to any
    // bin-level/location query (trace, rack-bin lookups) even though it
    // was already correctly counted in StockBalance. FG has no
    // put-away/bin-assignment step of its own yet, so this is recorded
    // with binId: null (warehouse-level, not yet binned) rather than
    // inventing a placeholder bin - see StockLocationBalance's schema
    // comment for why that's safe.
    await this.locationBalance.adjustQty({
      companyId: user.companyId, itemCode: fgReceipt.itemCode, itemName: fgReceipt.itemName,
      warehouseId: fgReceipt.warehouseId, binId: null, batchId: stockBatchId,
      status: 'AVAILABLE', deltaQty: fgReceipt.receivedQty, userId: user.id,
    });

    await this.audit.log({ tableName: 'stock_ledger', recordId: oqcId, action: 'CREATE', newValues: { entry }, changedBy: user.id });
    return { message: 'Stock entry created', entry };
  }

  async findLedger(user: any, query: any) {
    const { page = 1, limit = 20, itemCode, warehouseId, transactionType } = query;
    const skip = (Number(page) - 1) * Number(limit);
    const where: any = {};
    if (user.role !== 'SUPER_ADMIN') where.companyId = user.companyId;
    if (itemCode) where.itemCode = { contains: itemCode, mode: 'insensitive' };
    if (warehouseId) where.warehouseId = warehouseId;
    if (transactionType) where.transactionType = transactionType;

    const [data, total] = await Promise.all([
      this.prisma.stockLedger.findMany({
        where, skip, take: Number(limit), orderBy: { createdAt: 'desc' },
        include: { warehouse: { select: { name: true, code: true } } },
      }),
      this.prisma.stockLedger.count({ where }),
    ]);
    return { data, total, page: Number(page), limit: Number(limit), totalPages: Math.ceil(total / Number(limit)) };
  }

  async findBalance(user: any, query: any) {
    const { page = 1, limit = 50, search, warehouseId } = query;
    const skip = (Number(page) - 1) * Number(limit);
    const where: any = {};
    if (user.role !== 'SUPER_ADMIN') where.companyId = user.companyId;
    if (search) where.OR = [
      { itemCode: { contains: search, mode: 'insensitive' } },
      { itemName: { contains: search, mode: 'insensitive' } },
    ];
    if (warehouseId) where.warehouseId = warehouseId;

    const [data, total] = await Promise.all([
      this.prisma.stockBalance.findMany({
        where, skip, take: Number(limit), orderBy: { itemCode: 'asc' },
        include: { warehouse: { select: { name: true, code: true } } },
      }),
      this.prisma.stockBalance.count({ where }),
    ]);

    // Attach minimum stock threshold from whichever master this itemCode
    // belongs to (raw material or finished-goods product - see
    // StockThresholdService) so the frontend can flag low-stock items
    // without a second round trip.
    const codes = data.map(d => d.itemCode);
    // where.companyId is only set for a non-SUPER_ADMIN user (see above) -
    // a SUPER_ADMIN viewing balances across every company gets an
    // unscoped lookup here too, matching this method's own filtering.
    const minLevelByCode = await this.stockThreshold.getMinStockLevelMap(where.companyId, codes);

    // Where physically is this stock right now - a store person managing
    // shelf space needs the bin location as much as the quantity. A bin
    // holds one item at a time (see WarehouseBin.itemCode), so this is a
    // straight lookup, not an aggregation.
    const bins = await this.prisma.warehouseBin.findMany({
      where: { itemCode: { in: codes }, currentQty: { gt: 0 }, isActive: true, ...(warehouseId ? { warehouseId } : {}) },
      select: { itemCode: true, code: true, currentQty: true, warehouseId: true },
    });
    const binsByCode = new Map<string, { code: string; currentQty: number }[]>();
    for (const b of bins) {
      if (!binsByCode.has(b.itemCode!)) binsByCode.set(b.itemCode!, []);
      binsByCode.get(b.itemCode!)!.push({ code: b.code, currentQty: b.currentQty });
    }

    const enriched = data.map(row => {
      const minStockLevel = minLevelByCode.get(row.itemCode) ?? null;
      return {
        ...row,
        minStockLevel,
        isLowStock: minStockLevel != null && row.availableQty < minStockLevel,
        bins: binsByCode.get(row.itemCode) || [],
      };
    });

    return { data: enriched, total, page: Number(page), limit: Number(limit), totalPages: Math.ceil(total / Number(limit)) };
  }

  async getItemLedger(itemCode: string, user: any) {
    const where: any = { itemCode };
    if (user.role !== 'SUPER_ADMIN') where.companyId = user.companyId;
    return this.prisma.stockLedger.findMany({
      where, orderBy: { createdAt: 'desc' }, take: 50,
      include: { warehouse: { select: { name: true } } },
    });
  }

  async adjust(dto: AdjustStockDto, user: any) {
    const inQty = dto.adjustmentType === 'ADD' ? dto.qty : 0;
    const outQty = dto.adjustmentType === 'REMOVE' ? dto.qty : 0;
    return this.postTransaction({
      companyId: user.companyId,
      itemCode: dto.itemCode,
      itemName: dto.itemCode,
      warehouseId: dto.warehouseId,
      transactionType: 'ADJUSTMENT',
      inQty, outQty,
      unitCost: dto.unitCost,
      remarks: dto.remarks,
      userId: user.id,
    });
  }

  async getStats(user: any) {
    const where: any = {};
    if (user.role !== 'SUPER_ADMIN') where.companyId = user.companyId;
    const [totalItems, totalMovements, totalValue, allBalances] = await Promise.all([
      this.prisma.stockBalance.count({ where: { ...where, availableQty: { gt: 0 } } }),
      this.prisma.stockLedger.count({ where }),
      this.prisma.stockBalance.aggregate({ where, _sum: { totalValue: true } }),
      this.prisma.stockBalance.findMany({ where, select: { itemCode: true, availableQty: true } }),
    ]);
    const byType = await this.prisma.stockLedger.groupBy({ by: ['transactionType'], where, _count: true, _sum: { inQty: true, outQty: true } });

    const codes = allBalances.map(b => b.itemCode);
    const rawMaterials = await this.prisma.rawMaterial.findMany({ where: { code: { in: codes } }, select: { code: true, minStockLevel: true } });
    const minLevelByCode = new Map<string, number>();
    for (const rm of rawMaterials) if (rm.minStockLevel != null) minLevelByCode.set(rm.code, rm.minStockLevel);
    const lowStockCount = allBalances.filter(b => {
      const min = minLevelByCode.get(b.itemCode);
      return min != null && b.availableQty < min;
    }).length;

    return { totalItems, totalMovements, totalValue: totalValue._sum.totalValue || 0, byType, lowStockCount };
  }

  // STORE-010 sections 5-6, 9, 24: the Stock screen's core ask - "what
  // do we have, how much is Available/Reserved/Free/QC Pending/Hold/
  // Rejected" for one material, in a single call. Deliberately reads
  // straight from the existing sources of truth (StockBalance, the
  // IqcInspection/IqcItem status the inspection is actually in, HoldStock
  // and RejectedStock) rather than maintaining a separate summary
  // balance that could drift - the same "single stock truth" principle
  // section 3 asks for.
  // STORE-018 follow-up: warehouseId is optional and defaults to the
  // prior company-wide behavior (backward compatible for existing
  // callers) - when a caller does have a specific warehouse in hand
  // (e.g. STORE-016's stock count, which is always scoped to one
  // warehouse), passing it scopes every sub-query below to that
  // warehouse rather than summing across all of them.
  async getMaterialSummary(itemCode: string, user: any, warehouseId?: string) {
    const companyFilter = user.role !== 'SUPER_ADMIN' ? { companyId: user.companyId } : {};
    const warehouseFilter = warehouseId ? { warehouseId } : {};

    const balances = await this.prisma.stockBalance.findMany({ where: { itemCode, ...companyFilter, ...warehouseFilter } });
    const available = balances.reduce((s, b) => s + b.availableQty, 0);
    const reserved = balances.reduce((s, b) => s + b.reservedQty, 0);
    const putAwayPending = balances.reduce((s, b) => s + (b.putAwayPendingQty || 0), 0);
    const itemName = balances[0]?.itemName;

    // QC Pending: material sent to IQC but not yet approved - the
    // inspection's own status is the source of truth, not a separately
    // maintained counter (StockBalance.inQcQty is dead precisely because
    // it tried to be that and nothing ever kept it in sync).
    const pendingIqcItems = await this.prisma.iqcItem.findMany({
      where: { itemCode, isActive: true, iqc: { status: { not: 'APPROVED' }, ...companyFilter, ...(warehouseId ? { grn: { warehouseId } } : {}) } },
      select: { receivedQty: true },
    });
    const qcPending = pendingIqcItems.reduce((s, i) => s + i.receivedQty, 0);

    const holdItems = await this.prisma.holdStockItem.findMany({
      where: { itemCode, isActive: true, reinspectionStatus: 'PENDING', holdStock: { ...companyFilter, ...warehouseFilter } },
      select: { holdQty: true },
    });
    const hold = holdItems.reduce((s, i) => s + i.holdQty, 0);

    const rejectedItems = await this.prisma.rejectedStockItem.findMany({
      where: { itemCode, isActive: true, rejectedStock: { ...companyFilter, ...warehouseFilter } },
      select: { rejectedQty: true },
    });
    const rejected = rejectedItems.reduce((s, i) => s + i.rejectedQty, 0);

    return {
      itemCode,
      itemName,
      physicalTotal: available + putAwayPending + qcPending + hold + rejected,
      available,
      reserved,
      freeAvailable: Math.max(available - reserved, 0),
      putAwayPending,
      qcPending,
      hold,
      rejected,
    };
  }
}
