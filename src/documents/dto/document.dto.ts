import { IsString, IsOptional, IsInt, IsIn, Min, Max, IsDateString, IsArray, ArrayMaxSize } from 'class-validator';

const CATEGORIES = ['PURCHASE','QUALITY','SALES','FINANCE','HR','PRODUCTION','COMPLIANCE','GENERAL'];
const FILE_TYPES = ['PDF','IMAGE','EXCEL','WORD','OTHER'];

// Shared by Create/NewVersion/Update - the Certificates & Licenses expiry
// fields (2026-12-08). All optional: a document with no expiryDate is
// never touched by the reminder cron, so this is inert for every existing
// use of this module (PO attachments, BOM drawings, etc.).
class ExpiryTrackingFields {
  @IsOptional() @IsDateString() issueDate?: string;
  @IsOptional() @IsDateString() expiryDate?: string;
  @IsOptional() @IsString() issuingAuthority?: string;
  @IsOptional() @IsString() responsiblePersonId?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(12) @IsInt({ each: true }) @Min(0, { each: true }) reminderDaysBefore?: number[];
}

export class CreateDocumentDto extends ExpiryTrackingFields {
  @IsString() title: string;
  @IsOptional() @IsString() @IsIn(CATEGORIES) category?: string;
  @IsOptional() @IsString() @IsIn(FILE_TYPES) fileType?: string;
  @IsString() fileName: string;
  @IsInt() @Min(1) @Max(10485760) fileSize: number; // max 10MB
  @IsString() fileData: string; // base64
  @IsString() mimeType: string;
  @IsOptional() @IsString() referenceType?: string;
  @IsOptional() @IsString() referenceId?: string;
  @IsOptional() @IsString() referenceNumber?: string;
  @IsOptional() @IsString() tags?: string;
  @IsOptional() @IsString() description?: string;
}

export class NewVersionDto extends CreateDocumentDto {
  @IsString() parentDocId: string;
}

// Metadata-only edit - no new file. Lets a mistake in the expiry date,
// responsible person, title etc. be fixed without uploading a "new
// version" (that's reserved for an actual renewed certificate/file).
export class UpdateDocumentDto extends ExpiryTrackingFields {
  @IsOptional() @IsString() title?: string;
  @IsOptional() @IsString() @IsIn(CATEGORIES) category?: string;
  @IsOptional() @IsString() tags?: string;
  @IsOptional() @IsString() description?: string;
}
