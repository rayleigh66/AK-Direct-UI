/**
 * AOKING Direct V1.0 · P03–P08 admin DTOs.
 *
 * These types extend the legacy 4B DTOs in `./types` without modifying them,
 * so existing views keep compiling while the V1 workbench consumes the new
 * multilingual, packaging/customs, media-workbench, product-import and stock
 * discrepancy/freeze payloads from migration 010.
 */
import type { InventoryRowDto, ProductDto, SkuDto } from './types';

export type V1Locale = 'en' | 'zh-CN' | 'es' | 'fr';
export const V1_LOCALES: V1Locale[] = ['en', 'zh-CN', 'es', 'fr'];

export type ImageCategory = 'GALLERY' | 'ANGLE' | 'DETAIL' | 'SCENE' | 'COLOR';
export const IMAGE_CATEGORIES: ImageCategory[] = ['GALLERY', 'ANGLE', 'DETAIL', 'SCENE', 'COLOR'];

export type ImageSource = 'UPLOAD' | 'PASTE' | 'FILE_NAME_MATCH';

export interface ProductTranslationDto {
  title: string;
  description: string;
  style: string;
  material: string;
  capacityOrSize: string;
  category: string;
}

export interface SkuTranslationDto {
  colorName: string;
}

/** Packaging / customs values. `cartonCbm` is derived by the database. */
export interface PackagingDto {
  packagingType: string;
  unitsPerCarton: number | null;
  cartonLengthCm: number | null;
  cartonWidthCm: number | null;
  cartonHeightCm: number | null;
  cartonGrossWeightKg: number | null;
  cartonNetWeightKg: number | null;
  cartonCbm: number | null;
  hsCode: string;
  customsNameEn: string;
  customsNameZh: string;
  customsMaterial: string;
  customsOriginCountry: string;
  customsUnit: string;
  customsUsage: string;
  declarationElements: Record<string, unknown>;
}

/**
 * PUT body for product defaults / SKU overrides.
 * Omitted = unchanged; `null` = clear default / inherit; `''` = explicit clear;
 * `{}` for declarationElements = explicit empty object.
 */
export interface PackagingPatch {
  packagingType?: string | null;
  unitsPerCarton?: number | null;
  cartonLengthCm?: number | null;
  cartonWidthCm?: number | null;
  cartonHeightCm?: number | null;
  cartonGrossWeightKg?: number | null;
  cartonNetWeightKg?: number | null;
  hsCode?: string | null;
  customsNameEn?: string | null;
  customsNameZh?: string | null;
  customsMaterial?: string | null;
  customsOriginCountry?: string | null;
  customsUnit?: string | null;
  customsUsage?: string | null;
  declarationElements?: Record<string, unknown> | null;
}

export interface AdminProductImageDto {
  id: string;
  productId: string;
  url: string;
  mimeType: string;
  byteSize: number;
  sortOrder: number;
  isPrimary: boolean;
  createdAt: string;
  category?: ImageCategory;
  widthPx?: number | null;
  heightPx?: number | null;
  originalFilename?: string | null;
}

export interface AdminSkuDto extends SkuDto {
  sortOrder?: number;
  translations?: Partial<Record<V1Locale, SkuTranslationDto>>;
  packaging?: PackagingDto | null;
  effectivePackaging?: PackagingDto;
  floorPriceCents?: number | null;
}

export interface AdminProductDto extends Omit<ProductDto, 'skus' | 'images'> {
  style?: string;
  translations?: Partial<Record<V1Locale, ProductTranslationDto>>;
  packaging?: PackagingDto;
  skus: AdminSkuDto[];
  images: AdminProductImageDto[];
}

/* ------------------------------------------------------------------ */
/* History                                                             */
/* ------------------------------------------------------------------ */

export type CatalogEntityType =
  | 'PRODUCT'
  | 'SKU'
  | 'TRANSLATION'
  | 'PACKAGING_DEFAULT'
  | 'SKU_PACKAGING_OVERRIDE'
  | 'IMAGE';

export type ChangeSource = 'MANUAL' | 'IMPORT' | 'IMAGE_WORKBENCH' | 'PUBLISH' | 'SYSTEM';

export interface CatalogHistoryEvent {
  id: string;
  entityType: CatalogEntityType;
  entityId: string;
  productId: string | null;
  skuId: string | null;
  fieldName: string;
  before: unknown;
  after: unknown;
  changeSource: ChangeSource;
  importBatchId: string | null;
  actorType: 'internal' | 'system';
  actorId: string | null;
  actorLabel: string;
  reason: string | null;
  createdAt: string;
}

export interface CatalogHistoryPage {
  events: CatalogHistoryEvent[];
  total: number;
  limit: number;
  offset: number;
  /** Optional projections returned by the backend history endpoint. */
  priceHistory?: Array<Record<string, unknown>>;
  floorPriceHistory?: Array<Record<string, unknown>>;
  imageEvents?: ImageHistoryEvent[];
}

export type ImageHistoryAction =
  | 'UPLOADED'
  | 'BOUND'
  | 'UNBOUND'
  | 'REPLACED'
  | 'PRIMARY_CHANGED'
  | 'REORDERED'
  | 'REMOVED'
  | 'RESTORED'
  | 'METADATA_CHANGED';

export interface ImageHistoryEvent {
  id: string;
  productId: string;
  imageId: string;
  action: ImageHistoryAction;
  before: unknown;
  after: unknown;
  actorType: 'internal' | 'system';
  actorId: string | null;
  actorLabel: string;
  createdAt: string;
}

export interface ImageHistoryPage {
  events: ImageHistoryEvent[];
  total: number;
  limit: number;
  offset: number;
}

/* ------------------------------------------------------------------ */
/* Image workbench matches                                             */
/* ------------------------------------------------------------------ */

export interface ImageMatchCandidate {
  productId?: string;
  productCode?: string;
  skuId?: string;
  skuCode?: string;
}

export interface ImageMatchSuggestion {
  filename: string;
  matchKind: 'SKU_CODE' | 'PRODUCT_CODE' | 'NONE';
  suggestedProductId: string | null;
  suggestedProductCode?: string | null;
  suggestedSkuId: string | null;
  suggestedSkuCode?: string | null;
  confidence: 'exact' | 'prefix' | 'none';
  imageCategory: ImageCategory;
  reason?: 'ambiguous' | 'unmatched';
  candidates?: ImageMatchCandidate[];
}

/* ------------------------------------------------------------------ */
/* Product import                                                      */
/* ------------------------------------------------------------------ */

export type ImportSheetName = 'Products' | 'SKUs' | 'Packaging' | 'Instructions';
export const IMPORT_SHEET_NAMES: ImportSheetName[] = ['Products', 'SKUs', 'Packaging', 'Instructions'];
export type ProductImportMode = 'UPSERT' | 'CREATE' | 'UPDATE';
export type ProductImportAction = 'CREATE' | 'UPDATE' | 'NO_CHANGE' | 'ERROR' | 'SKIP';
export type ProductImportEntityType = 'PRODUCT' | 'SKU' | 'PACKAGING' | 'SKU_PACKAGING' | 'INSTRUCTION';

export interface ProductImportRow {
  rowNumber: number;
  sheetName: string;
  entityType: ProductImportEntityType;
  operation: 'CREATE' | 'UPDATE' | 'SKIP';
  productCode: string | null;
  skuCode: string | null;
  action: ProductImportAction;
  errorCode: string | null;
  errorMessage: string | null;
  rawData: Record<string, unknown>;
  normalizedData: Record<string, unknown>;
  beforeData: Record<string, unknown> | null;
  diff: Record<string, unknown> | unknown[] | null;
  priceChange: boolean;
}

export interface ProductImportSummary {
  create: number;
  update: number;
  noChange: number;
  error: number;
  skip: number;
  priceChanges: number;
}

export interface ProductImportBatch {
  id: string;
  status: 'PREVIEWED' | 'COMMITTED' | 'FAILED' | 'CANCELLED';
  sourceName: string | null;
  sourceFormat: 'CSV' | 'XLSX';
  templateVersion: string;
  rowCount: number;
  createdAt: string;
  previewExpiresAt: string;
  committedAt: string | null;
  failureCode?: string | null;
  failureMessage?: string | null;
}

export interface ProductImportPreview {
  batch: ProductImportBatch;
  rows: ProductImportRow[];
  summary: ProductImportSummary;
}

export interface ProductImportCommitResult {
  batchId: string;
  status?: string;
  alreadyCommitted: boolean;
  committedAt: string;
  summary?: ProductImportSummary;
  rows?: unknown[];
  createdProductIds?: string[];
  updatedProductIds?: string[];
  createdSkuIds?: string[];
  updatedSkuIds?: string[];
  [key: string]: unknown;
}

export interface ProductImportTemplateSheet {
  columns: string[];
  required?: string[];
  notes?: Record<string, string> | string[];
  sample?: Record<string, unknown> | Array<Record<string, unknown>>;
}

export interface ProductImportTemplate {
  templateVersion: string;
  sheets: Record<string, ProductImportTemplateSheet>;
}

/* ------------------------------------------------------------------ */
/* Inventory discrepancies / SKU freezes                               */
/* ------------------------------------------------------------------ */

export type DiscrepancyStatus = 'OPEN' | 'RESOLVED' | 'DISMISSED';
export type FreezeStatus = 'ACTIVE' | 'RELEASED';

export interface InventoryDiscrepancyDto {
  id: string;
  skuId: string;
  skuCode: string;
  productCode: string;
  warehouseId: string;
  warehouseCode: string;
  onHandRecorded: number;
  reservedRecorded: number;
  unsellableRecorded: number;
  countedOnHand: number;
  shortageQuantity: number;
  countedAt: string;
  countedBy: string | { label?: string; name?: string } | null;
  reason: string;
  status: DiscrepancyStatus;
  freezeRequired: boolean;
  activeFreezeId: string | null;
  resolutionNote: string | null;
  resolvedBy: string | { label?: string; name?: string } | null;
  resolvedAt: string | null;
  createdAt: string;
}

export interface SkuFreezeDto {
  id: string;
  skuId: string;
  skuCode: string;
  discrepancyId: string | null;
  status: FreezeStatus;
  reason: string;
  createdBy: string | { label?: string; name?: string } | null;
  createdAt: string;
  releasedBy: string | { label?: string; name?: string } | null;
  releasedAt: string | null;
  releaseReason: string | null;
}

export interface AdminInventoryRowDto extends InventoryRowDto {
  frozen?: boolean;
  activeFreezeId?: string | null;
  openDiscrepancyId?: string | null;
}

export interface CreateDiscrepancyResult {
  discrepancy: InventoryDiscrepancyDto;
  freeze: SkuFreezeDto | null;
  freezeCreated: boolean;
  inventory: AdminInventoryRowDto | null;
}

export interface DismissDiscrepancyResult {
  discrepancy: InventoryDiscrepancyDto;
  freeze: SkuFreezeDto | null;
}

export interface ReleaseFreezeResult {
  freeze: SkuFreezeDto;
  /** The backend returns the refreshed inventory row(s) for the SKU. */
  inventory: AdminInventoryRowDto | AdminInventoryRowDto[] | null;
}
