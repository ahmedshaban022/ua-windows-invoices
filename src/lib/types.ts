/**
 * Types mirroring the Rust command layer. Every amount is an integer count of
 * minor currency units (piastres for EGP); quantities are integer thousandths.
 * No binary floating point is used for money anywhere in the application.
 */

export type CurrencyCode = "EGP" | "USD" | "EUR" | "SAR" | "AED" | string;

export interface Product {
  id: number;
  name: string;
  sku: string | null;
  basePriceMinor: number;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProductSuggestion {
  id: number;
  name: string;
  sku: string | null;
  basePriceMinor: number;
}

export interface ProductPage {
  items: Product[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ProductInput {
  name: string;
  basePriceMinor: number;
  sku?: string | null;
}

/** The product behind an invoice line that was typed by hand. */
export interface LineProduct {
  product: Product;
  /** False when the catalog already held a product with this name. */
  created: boolean;
}

export type InvoiceStatus = "draft" | "issued";

export interface SellerSnapshot {
  companyName: string;
  companyPhone: string;
  companyAddress: string;
  logoSvg: string;
  brandColor: string;
  currencyCode: string;
  currencyExponent: number;
  dateFormat: string;
}

export interface StoredLine {
  id: number;
  productId: number | null;
  name: string;
  quantityThousandths: number;
  quantityDisplay: string;
  unitPriceMinor: number;
  lineTotalMinor: number;
  sortOrder: number;
}

export interface Invoice {
  id: number;
  invoiceNumber: string | null;
  displayNumber: string;
  invoiceDate: string;
  customerName: string;
  customerPhone: string | null;
  notes: string | null;
  /** The custom terms (بنود) the user attached to this invoice. */
  terms: string[];
  status: InvoiceStatus;
  sellerSnapshot: SellerSnapshot;
  /** How the discount was expressed: "amount" or "percent". */
  discountKind: DiscountKind;
  /** The typed value: minor units for an amount, hundredths of a percent for a percentage. */
  discountValue: number;
  /** The discount that was applied, in minor units. */
  discountMinor: number;
  /** The amount due: the subtotal minus the discount. */
  totalMinor: number;
  lines: StoredLine[];
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** When the invoice was last corrected after it was issued, if ever. */
  editedAt: string | null;
}

export interface InvoicePage {
  items: Invoice[];
  total: number;
  page: number;
  pageSize: number;
}

export interface InvoiceLineInput {
  productId?: number | null;
  name: string;
  quantity: string;
  unitPrice: string;
}

/** How a discount is expressed. */
export type DiscountKind = "amount" | "percent";

/** The discount the user types in the editor. */
export interface DiscountInput {
  kind: DiscountKind;
  /** The value as typed, e.g. "250.00" or "10". */
  value: string;
}

export interface InvoiceInput {
  invoiceDate: string;
  customerName: string;
  customerPhone?: string | null;
  notes?: string | null;
  /** The custom terms (بنود) to print at the end of the invoice. */
  terms?: string[];
  /** The discount applied to the whole invoice. */
  discount?: DiscountInput | null;
  lines: InvoiceLineInput[];
}

export interface InvoiceFilter {
  query?: string;
  /** Which invoices to list; the issued ones by default. */
  status?: InvoiceStatus | null;
  dateFrom?: string | null;
  dateTo?: string | null;
  page?: number | null;
  pageSize?: number | null;
}

export interface ComputedLine {
  productId: number | null;
  name: string;
  quantityThousandths: number;
  quantityDisplay: string;
  unitPriceMinor: number;
  lineTotalMinor: number;
  sortOrder: number;
}

export interface ComputedInvoice {
  lines: ComputedLine[];
  /** The sum of the line totals, before the discount. */
  subtotalMinor: number;
  /** The discount that was applied, in minor units. */
  discountMinor: number;
  discountKind: DiscountKind;
  /** The typed value: minor units for an amount, hundredths of a percent for a percentage. */
  discountValue: number;
  /** The amount due: the subtotal minus the discount. */
  totalMinor: number;
  currencyCode: string;
  currencyExponent: number;
}

export interface AppSettings {
  companyName: string;
  companyPhone: string;
  companyAddress: string;
  logoSvg: string;
  brandColor: string;
  currencyCode: CurrencyCode;
  currencyExponent: number;
  dateFormat: string;
  backupLocation: string;
  autoBackupEnabled: boolean;
  autoBackupRetention: number;
  /** The custom terms (بنود) the user can attach to an invoice. */
  invoiceTerms: string[];
}

export interface BrandLogo {
  svg: string;
  brandColor: string;
}

/** The canonical document shared by preview, PDF, print and images. */
export interface DocumentLine {
  name: string;
  quantityDisplay: string;
  unitPriceDisplay: string;
  lineTotalDisplay: string;
}

export interface DocumentSeller {
  companyName: string;
  companyPhone: string;
  companyAddress: string;
  logoSvg: string;
  brandColor: string;
  dateFormat: string;
}

export interface InvoiceDocument {
  invoiceNumber: string;
  isDraft: boolean;
  invoiceDate: string;
  customerName: string;
  customerPhone: string | null;
  notes: string | null;
  /** The custom terms (بنود) printed at the end of the document. */
  terms: string[];
  currencyCode: string;
  currencyNameAr: string;
  seller: DocumentSeller;
  lines: DocumentLine[];
  /** The sum of the line totals, before the discount. */
  subtotalDisplay: string;
  /** The discount amount, formatted. Null when the invoice has no discount. */
  discountDisplay: string | null;
  /** The discount rate, e.g. "10%". Null for a fixed-amount discount. */
  discountRateDisplay: string | null;
  totalDisplay: string;
}

export interface ColumnMapping {
  name: number;
  price: number;
  sku?: number | null;
}

export interface SheetInfo {
  name: string;
  rowCount: number;
}

export interface SheetPreview {
  sheets: SheetInfo[];
  headers: string[];
  sampleRows: string[][];
  suggestedMapping: ColumnMapping | null;
}

export type RowClassification =
  "new" | "duplicate_in_file" | "sku_match" | "name_match" | "invalid";

export interface RowVerdict {
  rowNumber: number;
  name: string;
  price: string;
  sku: string | null;
  valid: boolean;
  reason: string;
  classification: RowClassification;
  existingProductId: number | null;
  existingProductName: string | null;
}

export interface ImportPreview {
  rows: RowVerdict[];
  totalRows: number;
  validNew: number;
  duplicates: number;
  matches: number;
  invalid: number;
}

export interface ImportResult {
  imported: number;
  updated: number;
  skipped: number;
  invalid: number;
}

export type MatchStrategy = "skipMatched" | "updateConfirmed" | "addNewOnly";

export interface BackupInfo {
  filePath: string;
  sha256: string;
  sizeBytes: number;
  createdAt: string;
}

export interface BackupValidation {
  valid: boolean;
  sha256: string;
  sizeBytes: number;
  message: string;
}

/** Whether the user has to do something about the backups. */
export type BackupHealth = "ok" | "failed" | "stale" | "never";

export interface BackupStatus {
  health: BackupHealth;
  /** When the data was last known to be in a backup file. */
  lastSuccessAt: string | null;
  /** Why the latest attempt failed. */
  error: string | null;
}

export interface BackupFile {
  fileName: string;
  filePath: string;
  sizeBytes: number;
  createdAt: string;
}

export type ImageFormat = "png" | "jpg";

export interface ImageExportResult {
  files: string[];
  pageCount: number;
}

export interface UpdateStatus {
  currentVersion: string;
  updateAvailable: boolean;
  latestVersion: string | null;
  notes: string | null;
  publishedAt: string | null;
  message: string;
}

export interface UpdateProgress {
  downloaded: number;
  total: number | null;
}

export interface StoredDraft {
  key: string;
  data: unknown;
  updatedAt: string;
}
