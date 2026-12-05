// SECURITY: shared row-extraction helper built on `exceljs` (already a
// dependency - see excel-export.service.ts) in place of the unpatched
// `xlsx` (SheetJS) package, whose prototype-pollution/ReDoS CVEs have no
// npm fix available. Used by every service that parses an uploaded
// spreadsheet into plain array-of-arrays rows (BOM import, IQC template
// import). (2026-12-05 security audit follow-up)
//
// Note: exceljs reads/writes .xlsx (and .csv) only - it does NOT support
// the legacy binary .xls format. Callers should reject ".xls" uploads
// with a clear "please re-save as .xlsx" message rather than attempting
// to parse them.
import * as ExcelJS from 'exceljs';

/**
 * Normalizes one exceljs cell value down to a plain string/number/Date/null
 * - exceljs returns richer wrapper objects for formulas, rich text and
 * hyperlinks instead of a plain scalar (the shape XLSX.utils.sheet_to_json
 * used to hand back directly).
 */
export function normalizeCellValue(v: any): any {
  if (v === null || v === undefined) return null;
  if (typeof v === 'object') {
    if (v instanceof Date) return v;
    if (Array.isArray(v.richText)) return v.richText.map((rt: any) => rt.text).join('');
    if ('result' in v) return v.result ?? null; // formula cell: { formula, result }
    if ('text' in v) return v.text; // hyperlink cell: { text, hyperlink }
  }
  return v;
}

function worksheetToRows(worksheet: ExcelJS.Worksheet): any[][] {
  const rows: any[][] = [];
  worksheet.eachRow({ includeEmpty: true }, (row) => {
    // row.values is 1-indexed ([empty, colA, colB, ...]) - drop index 0.
    const values = (row.values as any[]) || [];
    rows.push(values.slice(1).map(normalizeCellValue));
  });
  return rows;
}

/** Reads only the first worksheet (the common case: a single-sheet upload). */
export async function rowsFromExcelBuffer(buffer: Buffer): Promise<any[][]> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as any);
  const worksheet = workbook.worksheets[0];
  return worksheet ? worksheetToRows(worksheet) : [];
}

/** Reads every worksheet, keeping each sheet's name (e.g. multi-template imports). */
export async function rowsFromExcelBufferAllSheets(buffer: Buffer): Promise<{ sheetName: string; rows: any[][] }[]> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as any);
  return workbook.worksheets.map((worksheet) => ({
    sheetName: worksheet.name,
    rows: worksheetToRows(worksheet),
  }));
}
