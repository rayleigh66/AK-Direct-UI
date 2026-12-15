/** Compact SKU-line badge; the cart itself shows exact lines and total PCS. */
export function formatCartBadge(itemCount: number): string {
  if (!Number.isFinite(itemCount) || itemCount <= 0) return '0';
  return itemCount > 99 ? '99+' : String(Math.floor(itemCount));
}
