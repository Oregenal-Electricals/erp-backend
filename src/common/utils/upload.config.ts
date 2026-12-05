// SECURITY: shared Multer hardening for every FileInterceptor('file') upload
// route in the app - these used to accept ANY file, of ANY size, with no
// extension/mimetype check (DoS via huge uploads + arbitrary file content
// reaching parser libraries). (2026-12-05 security audit - Medium)
//
// Usage: @UseInterceptors(FileInterceptor('file', spreadsheetUploadOptions))
import { BadRequestException } from '@nestjs/common';
import { MulterOptions } from '@nestjs/platform-express/multer/interfaces/multer-options.interface';

// .xls (legacy binary format) deliberately excluded: the parsing services
// now use `exceljs`, which only reads .xlsx/.csv - see excel-rows.util.ts.
const SPREADSHEET_EXTENSIONS = ['xlsx', 'csv'];
const SPREADSHEET_MIMETYPES = new Set([
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', // .xlsx
  'text/csv',
  'application/csv',
  'application/octet-stream', // some browsers send this for .xlsx/.csv - extension check below still applies
]);

function extensionOf(filename: string): string {
  return (filename || '').toLowerCase().split('.').pop() || '';
}

/**
 * Options for routes that parse an uploaded spreadsheet (BOM import, IQC
 * template import, etc.): .xlsx/.csv only, capped at 10 MB.
 */
export const spreadsheetUploadOptions: MulterOptions = {
  limits: {
    fileSize: 10 * 1024 * 1024, // 10 MB
    files: 1,
  },
  fileFilter: (_req, file, callback) => {
    const ext = extensionOf(file.originalname);
    if (ext === 'xls') {
      return callback(
        new BadRequestException(`Legacy ".xls" files are no longer supported - please re-save as .xlsx and upload again`),
        false,
      );
    }
    if (!SPREADSHEET_EXTENSIONS.includes(ext) || !SPREADSHEET_MIMETYPES.has(file.mimetype)) {
      return callback(
        new BadRequestException(
          `Unsupported file "${file.originalname}" - only .xlsx or .csv files are allowed`,
        ),
        false,
      );
    }
    callback(null, true);
  },
};
