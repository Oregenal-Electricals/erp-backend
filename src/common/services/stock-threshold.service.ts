import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * Minimum-stock-level lookups, shared by every place that needs to decide
 * whether an item is "low stock": the Stock Balance list's isLowStock flag
 * (stock-ledger.service.ts), the Inventory Dashboard's low-stock alert and
 * the Stock Report's lowStockItems count (both previously hardcoded to a
 * flat "availableQty <= 10", ignoring whatever threshold a user actually
 * configured per item), the Stock Report Excel export's Reorder Level
 * column (previously hardcoded to 0), and postTransaction()'s in-app
 * low-stock notification.
 *
 * StockBalance/StockLedger key everything by a flat `itemCode` string, not
 * a typed foreign key, because the same stock tables serve two separate
 * masters: raw_materials (the one actually used by BOM/PO/SO/GRN/Store -
 * see raw-materials/raw-material.service.ts) for raw material/consumable/
 * packaging items, and products for finished goods. A given itemCode
 * matches at most one of the two tables, so every lookup here checks both
 * and merges the result.
 */
@Injectable()
export class StockThresholdService {
  constructor(private prisma: PrismaService) {}

  /**
   * Minimum stock level for a set of item codes, keyed by itemCode. An
   * item with no threshold configured (minStockLevel left null on its
   * master record) is simply absent from the returned map - callers must
   * treat "no entry" as "no threshold set", never as "alert at 0".
   */
  async getMinStockLevelMap(companyId: string | undefined, itemCodes: string[]): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    const codes = [...new Set(itemCodes.filter(Boolean))];
    if (codes.length === 0) return map;
    const codeFilter = { in: codes };

    const [rawMaterials, products] = await Promise.all([
      this.prisma.rawMaterial.findMany({
        where: companyId ? { companyId, code: codeFilter } : { code: codeFilter },
        select: { code: true, minStockLevel: true },
      }),
      this.prisma.product.findMany({
        where: companyId ? { companyId, code: codeFilter } : { code: codeFilter },
        select: { code: true, minStockLevel: true },
      }),
    ]);
    for (const rm of rawMaterials) if (rm.minStockLevel != null) map.set(rm.code, rm.minStockLevel);
    for (const p of products) if (p.minStockLevel != null) map.set(p.code, p.minStockLevel);
    return map;
  }

  /** Minimum stock level for a single item code, or null if unconfigured. */
  async getMinStockLevel(companyId: string, itemCode: string): Promise<number | null> {
    const map = await this.getMinStockLevelMap(companyId, [itemCode]);
    return map.get(itemCode) ?? null;
  }
}
