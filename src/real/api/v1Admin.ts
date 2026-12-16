/**
 * AOKING Direct V1.0 · P03–P08 admin API client.
 *
 * Kept separate from `src/real/api.ts` so the V1 workbench can land in
 * parallel with the 4B services. Reuses the shared cookie + CSRF helpers from
 * `src/auth/api.ts` and the CSRF-safe raw upload helper for image bytes.
 *
 * Paths follow backend-core's final implementation (migration 010 routes are
 * mounted under the existing `/api/admin/catalog` and `/api/admin/inventory`
 * routers):
 *   - product/SKU content:  /api/admin/catalog/products*, /skus*
 *   - packaging:           PUT /api/admin/catalog/products/:id/packaging
 *                          PUT /api/admin/catalog/skus/:id/packaging
 *   - history:             GET /api/admin/catalog/products/:id/history
 *                          GET /api/admin/catalog/products/:id/images/history
 *   - image workbench:     POST /api/admin/catalog/products/:id/images?...
 *                          POST /api/admin/catalog/image-matches
 *                          PATCH /api/admin/catalog/products/:id/images/:imageId
 *   - product import:      POST /api/admin/catalog/product-imports/preview
 *                          GET  /api/admin/catalog/product-imports/:batchId
 *                          POST /api/admin/catalog/product-imports/:batchId/commit
 *                          POST /api/admin/catalog/product-imports/:batchId/cancel
 *                          GET  /api/admin/catalog/product-imports/template
 *   - stock discrepancy:   /api/admin/inventory/discrepancies*
 *                          /api/admin/inventory/sku-freezes*
 *
 * Backend-core also keeps the shorter aliases (`/imports/*`, `/freezes/*`,
 * `/discrepancies/:id/dismiss`) pointing at the same handlers; the frontend
 * uses the ARCH primary paths above.
 */
import { apiJson, apiUpload, AuthApiError } from '../../auth/api';
import type { ProductDto, SkuDto } from '../types';
import type {
  AdminInventoryRowDto,
  AdminProductDto,
  AdminProductImageDto,
  AdminSkuDto,
  CatalogHistoryPage,
  CreateDiscrepancyResult,
  DismissDiscrepancyResult,
  ImageCategory,
  ImageHistoryPage,
  ImageMatchSuggestion,
  ImageSource,
  InventoryDiscrepancyDto,
  PackagingDto,
  PackagingPatch,
  ProductImportBatch,
  ProductImportCommitResult,
  ProductImportPreview,
  ProductImportTemplate,
  ReleaseFreezeResult,
  SkuFreezeDto,
} from '../typesV1Admin';

/* ------------------------------------------------------------------ */
/* Error helpers                                                       */
/* ------------------------------------------------------------------ */

export interface AdminApiErrorInfo {
  status: number;
  code: string;
  message: string;
  details: Record<string, unknown>;
}

/**
 * Normalise `AuthApiError` (and plain errors) for UI error mapping.
 *
 * The backend error envelope keeps structured details at the TOP LEVEL next to
 * `error` (`{ error: { code, message }, missingSkuCodes, reasons, errorRows,
 * staleRows, ... }`). For backwards compatibility we also merge a nested
 * `error.details` object when a handler still sends one.
 */
export function describeAdminApiError(err: unknown): AdminApiErrorInfo {
  if (err instanceof AuthApiError) {
    const body = (err.details ?? {}) as Record<string, unknown>;
    const nested = (body.error as { details?: unknown } | undefined)?.details;
    const { error: _ignoredError, ...topLevel } = body;
    const details: Record<string, unknown> = {
      ...(nested && typeof nested === 'object' ? (nested as Record<string, unknown>) : {}),
      ...topLevel,
    };
    return {
      status: err.status,
      code: err.code,
      message: err.message,
      details,
    };
  }
  if (err instanceof Error) {
    return { status: 0, code: 'request_failed', message: err.message, details: {} };
  }
  return { status: 0, code: 'request_failed', message: 'The request failed.', details: {} };
}

export function isForbiddenError(err: unknown): boolean {
  return err instanceof AuthApiError && err.status === 403;
}

/* ------------------------------------------------------------------ */
/* P03 · Product / SKU content, packaging, history                     */
/* ------------------------------------------------------------------ */

export async function listAdminProductsV1(): Promise<AdminProductDto[]> {
  return (await apiJson<{ products: AdminProductDto[] }>('GET', '/api/admin/catalog/products'))
    .products;
}

export async function getAdminProductV1(id: string): Promise<AdminProductDto> {
  return (
    await apiJson<{ product: AdminProductDto }>(
      'GET',
      `/api/admin/catalog/products/${encodeURIComponent(id)}`
    )
  ).product;
}

export interface ProductWriteInput {
  brandId?: string;
  productCode?: string;
  title?: string;
  titleEn?: string;
  description?: string;
  descriptionEn?: string;
  category?: string;
  material?: string;
  capacityOrSize?: string;
  style?: string;
  seriesId?: string | null;
  tagIds?: string[];
  translations?: Record<string, Record<string, string> | null>;
}

export async function createProductV1(input: ProductWriteInput): Promise<AdminProductDto> {
  return (
    await apiJson<{ product: AdminProductDto }>('POST', '/api/admin/catalog/products', input)
  ).product;
}

export async function updateProductV1(
  id: string,
  input: ProductWriteInput
): Promise<AdminProductDto> {
  return (
    await apiJson<{ product: AdminProductDto }>(
      'PATCH',
      `/api/admin/catalog/products/${encodeURIComponent(id)}`,
      input
    )
  ).product;
}

export interface SkuWriteInput {
  skuCode?: string;
  colorName?: string;
  colorNameEn?: string;
  colorHex?: string;
  basePriceCents?: number;
  sellableStatus?: 'active' | 'discontinued';
  imageId?: string | null;
  sortOrder?: number;
  translations?: Record<string, { colorName: string } | null>;
  confirmAffectedOrders?: boolean;
  impactToken?: string;
  initialInventory?: { warehouseId: string; onHand: number; unsellable?: number };
}

export async function createSkuV1(productId: string, input: SkuWriteInput): Promise<AdminSkuDto> {
  return (
    await apiJson<{ sku: AdminSkuDto }>(
      'POST',
      `/api/admin/catalog/products/${encodeURIComponent(productId)}/skus`,
      input
    )
  ).sku;
}

export async function updateSkuV1(skuId: string, input: SkuWriteInput): Promise<AdminSkuDto> {
  return (
    await apiJson<{ sku: AdminSkuDto }>(
      'PATCH',
      `/api/admin/catalog/skus/${encodeURIComponent(skuId)}`,
      input
    )
  ).sku;
}

export async function updateProductPackaging(
  productId: string,
  patch: PackagingPatch
): Promise<PackagingDto> {
  return (
    await apiJson<{ packaging: PackagingDto }>(
      'PUT',
      `/api/admin/catalog/products/${encodeURIComponent(productId)}/packaging`,
      patch
    )
  ).packaging;
}

export async function updateSkuPackaging(
  skuId: string,
  patch: PackagingPatch
): Promise<{ packaging: PackagingDto | null; effectivePackaging: PackagingDto }> {
  return apiJson<{ packaging: PackagingDto | null; effectivePackaging: PackagingDto }>(
    'PUT',
    `/api/admin/catalog/skus/${encodeURIComponent(skuId)}/packaging`,
    patch
  );
}

export interface ProductHistoryQuery {
  limit?: number;
  offset?: number;
  entityType?: string;
  skuId?: string;
}

export async function listProductHistory(
  productId: string,
  query: ProductHistoryQuery = {}
): Promise<CatalogHistoryPage> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  }
  const suffix = params.toString() ? `?${params.toString()}` : '';
  return apiJson<CatalogHistoryPage>(
    'GET',
    `/api/admin/catalog/products/${encodeURIComponent(productId)}/history${suffix}`
  );
}

export interface ImageHistoryQuery {
  imageId?: string;
  limit?: number;
  offset?: number;
}

export async function listProductImageHistory(
  productId: string,
  query: ImageHistoryQuery = {}
): Promise<ImageHistoryPage> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  }
  const suffix = params.toString() ? `?${params.toString()}` : '';
  return apiJson<ImageHistoryPage>(
    'GET',
    `/api/admin/catalog/products/${encodeURIComponent(productId)}/images/history${suffix}`
  );
}

/* ------------------------------------------------------------------ */
/* P04 · Images                                                        */
/* ------------------------------------------------------------------ */

export interface UploadImageOptions {
  category?: ImageCategory;
  filename?: string;
  skuCode?: string;
  skuId?: string;
  source?: ImageSource;
}

export function productImageUploadPath(productId: string, options: UploadImageOptions = {}): string {
  const params = new URLSearchParams();
  if (options.category) params.set('category', options.category);
  if (options.filename) params.set('filename', options.filename);
  if (options.skuCode) params.set('skuCode', options.skuCode);
  if (options.skuId) params.set('skuId', options.skuId);
  if (options.source) params.set('source', options.source);
  const suffix = params.toString() ? `?${params.toString()}` : '';
  return `/api/admin/catalog/products/${encodeURIComponent(productId)}/images${suffix}`;
}

export async function uploadProductImageV1(
  productId: string,
  file: File,
  options: UploadImageOptions = {}
): Promise<AdminProductImageDto> {
  const response = await apiUpload<{ image: AdminProductImageDto }>(
    productImageUploadPath(productId, {
      filename: file.name,
      ...options,
    }),
    file
  );
  return response.image;
}

export async function updateProductImageMeta(
  productId: string,
  imageId: string,
  input: { category?: ImageCategory; originalFilename?: string }
): Promise<AdminProductImageDto> {
  return (
    await apiJson<{ image: AdminProductImageDto }>(
      'PATCH',
      `/api/admin/catalog/products/${encodeURIComponent(productId)}/images/${encodeURIComponent(imageId)}`,
      input
    )
  ).image;
}

export async function matchProductImages(
  filenames: string[]
): Promise<{ suggestions: ImageMatchSuggestion[] }> {
  return apiJson<{ suggestions: ImageMatchSuggestion[] }>(
    'POST',
    '/api/admin/catalog/image-matches',
    { filenames }
  );
}

export async function reorderProductImages(
  productId: string,
  imageIds: string[]
): Promise<AdminProductImageDto[]> {
  return (
    await apiJson<{ images: AdminProductImageDto[] }>(
      'PATCH',
      `/api/admin/catalog/products/${encodeURIComponent(productId)}/images/order`,
      { imageIds }
    )
  ).images;
}

export async function setPrimaryProductImage(
  productId: string,
  imageId: string
): Promise<AdminProductImageDto[]> {
  return (
    await apiJson<{ images: AdminProductImageDto[] }>(
      'PUT',
      `/api/admin/catalog/products/${encodeURIComponent(productId)}/images/${encodeURIComponent(imageId)}/primary`,
      {}
    )
  ).images;
}

export async function removeProductImageV1(
  productId: string,
  imageId: string
): Promise<AdminProductImageDto[]> {
  return (
    await apiJson<{ images: AdminProductImageDto[] }>(
      'DELETE',
      `/api/admin/catalog/products/${encodeURIComponent(productId)}/images/${encodeURIComponent(imageId)}`
    )
  ).images;
}

/* ------------------------------------------------------------------ */
/* P05 · Product import                                                */
/* ------------------------------------------------------------------ */

export interface ProductImportPreviewInput {
  sourceName?: string;
  format: 'CSV' | 'XLSX';
  mode?: 'UPSERT' | 'CREATE' | 'UPDATE';
  sheets: Partial<Record<'Products' | 'SKUs' | 'Packaging' | 'Instructions', Array<Record<string, unknown>>>>;
  idempotencyKey: string;
  templateVersion?: string;
}

export async function previewProductImport(
  input: ProductImportPreviewInput
): Promise<ProductImportPreview> {
  return apiJson<ProductImportPreview>('POST', '/api/admin/catalog/product-imports/preview', input);
}

export async function getProductImportBatch(batchId: string): Promise<ProductImportPreview> {
  return apiJson<ProductImportPreview>(
    'GET',
    `/api/admin/catalog/product-imports/${encodeURIComponent(batchId)}`
  );
}

export async function commitProductImport(batchId: string): Promise<ProductImportCommitResult> {
  const response = await apiJson<{ result?: ProductImportCommitResult } & ProductImportCommitResult>(
    'POST',
    `/api/admin/catalog/product-imports/${encodeURIComponent(batchId)}/commit`,
    {}
  );
  return (response.result ?? response) as ProductImportCommitResult;
}

export async function cancelProductImport(batchId: string): Promise<ProductImportBatch> {
  return (
    await apiJson<{ batch: ProductImportBatch }>(
      'POST',
      `/api/admin/catalog/product-imports/${encodeURIComponent(batchId)}/cancel`,
      {}
    )
  ).batch;
}

export async function getProductImportTemplate(): Promise<ProductImportTemplate> {
  return apiJson<ProductImportTemplate>('GET', '/api/admin/catalog/product-imports/template?format=json');
}

/** Fetch a CSV template sheet (text/csv) through the authenticated session. */
export async function downloadProductImportTemplateCsv(sheet: string): Promise<string> {
  const path = `/api/admin/catalog/product-imports/template?format=csv&sheet=${encodeURIComponent(sheet)}`;
  const response = await fetch(path, {
    credentials: 'include',
    headers: { Accept: 'text/csv, text/plain, */*' },
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as {
      error?: { code?: string; message?: string; details?: unknown };
    };
    throw new AuthApiError(
      response.status,
      body.error?.code ?? 'request_failed',
      body.error?.message ?? 'The template could not be downloaded.',
      body as Record<string, unknown>
    );
  }
  return response.text();
}

/* ------------------------------------------------------------------ */
/* P06 · Publish                                                       */
/* ------------------------------------------------------------------ */

export async function publishProductV1(id: string): Promise<AdminProductDto> {
  return (
    await apiJson<{ product: AdminProductDto }>(
      'POST',
      `/api/admin/catalog/products/${encodeURIComponent(id)}/publish`,
      {}
    )
  ).product;
}

export async function unpublishProductV1(
  id: string,
  options: { confirmAffectedOrders?: boolean; impactToken?: string } = {}
): Promise<AdminProductDto> {
  return (
    await apiJson<{ product: AdminProductDto }>(
      'POST',
      `/api/admin/catalog/products/${encodeURIComponent(id)}/unpublish`,
      options
    )
  ).product;
}

/* ------------------------------------------------------------------ */
/* P07 · Discrepancies & SKU freezes                                   */
/* ------------------------------------------------------------------ */

export interface DiscrepancyQuery {
  status?: 'OPEN' | 'RESOLVED' | 'DISMISSED';
  skuId?: string;
  warehouseId?: string;
}

function toQueryString(query: Record<string, string | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value) params.set(key, value);
  const suffix = params.toString();
  return suffix ? `?${suffix}` : '';
}

export async function listInventoryDiscrepancies(
  query: DiscrepancyQuery = {}
): Promise<InventoryDiscrepancyDto[]> {
  const suffix = toQueryString({
    status: query.status,
    skuId: query.skuId,
    warehouseId: query.warehouseId,
  });
  return (
    await apiJson<{ discrepancies: InventoryDiscrepancyDto[] }>(
      'GET',
      `/api/admin/inventory/discrepancies${suffix}`
    )
  ).discrepancies;
}

export interface CreateDiscrepancyInput {
  skuId: string;
  warehouseId: string;
  countedOnHand: number;
  countedAt?: string;
  reason: string;
}

export async function createInventoryDiscrepancy(
  input: CreateDiscrepancyInput
): Promise<CreateDiscrepancyResult> {
  return apiJson<CreateDiscrepancyResult>('POST', '/api/admin/inventory/discrepancies', input);
}

export async function dismissInventoryDiscrepancy(
  id: string,
  note: string
): Promise<DismissDiscrepancyResult> {
  return apiJson<DismissDiscrepancyResult>(
    'PATCH',
    `/api/admin/inventory/discrepancies/${encodeURIComponent(id)}/resolve`,
    { status: 'DISMISSED', note }
  );
}

export interface ResolveDiscrepancyInput {
  status: 'RESOLVED' | 'DISMISSED';
  note: string;
  resolutionCorrectionId?: string;
  releaseFreeze?: boolean;
}

export async function resolveInventoryDiscrepancy(
  id: string,
  input: ResolveDiscrepancyInput
): Promise<DismissDiscrepancyResult> {
  return apiJson<DismissDiscrepancyResult>(
    'PATCH',
    `/api/admin/inventory/discrepancies/${encodeURIComponent(id)}/resolve`,
    input
  );
}

export async function listInventoryFreezes(
  query: { status?: 'ACTIVE' | 'RELEASED'; skuId?: string } = {}
): Promise<SkuFreezeDto[]> {
  const suffix = toQueryString({ status: query.status, skuId: query.skuId });
  return (
    await apiJson<{ freezes: SkuFreezeDto[] }>('GET', `/api/admin/inventory/sku-freezes${suffix}`)
  ).freezes;
}

export async function releaseInventoryFreeze(
  id: string,
  reason: string
): Promise<ReleaseFreezeResult> {
  return apiJson<ReleaseFreezeResult>(
    'POST',
    `/api/admin/inventory/sku-freezes/${encodeURIComponent(id)}/release`,
    { reason }
  );
}

export type { AdminInventoryRowDto, SkuFreezeDto };
export type AdminProduct = AdminProductDto;
export type AdminSku = AdminSkuDto;
export type AdminImage = AdminProductImageDto;
export type AdminProductRecord = ProductDto;
export type AdminSkuRecord = SkuDto;
