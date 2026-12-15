import { HttpError } from '../http/errors.js';

/**
 * R09-Q09 SKU sales freeze. An ACTIVE row in `inventory_sku_freezes` blocks new
 * sales: cart add/update, order submission and line modification, plan save and
 * acceptance, and order confirmation all return 409 `sku_frozen`. Existing
 * reservations and stock facts are never modified by a freeze.
 */
export function frozenSkuError(
  skuCode: string,
  details: { freezeId?: string | null; context?: string } = {}
): HttpError {
  return new HttpError(
    409,
    'sku_frozen',
    `SKU ${skuCode} is temporarily frozen pending a stock-count review; new sales are blocked.`,
    undefined,
    {
      skuCode,
      freezeId: details.freezeId ?? null,
      ...(details.context ? { context: details.context } : {}),
    }
  );
}
