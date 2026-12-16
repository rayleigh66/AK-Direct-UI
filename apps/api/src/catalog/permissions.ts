import { HttpError } from '../http/errors.js';
import type { AuthContext } from '../auth/types.js';

/**
 * V1 granular catalogue/inventory permission keys (migration 010). Legacy
 * `catalog.manage` / `inventory.manage` remain on the admin role for old
 * routes, but V1 operations check the granular keys below; a legacy key never
 * bypasses them.
 */
export const CATALOG_PERMISSIONS = {
  read: 'catalog.read',
  write: 'catalog.write',
  mediaWrite: 'media.write',
  publish: 'catalog.publish',
  basePriceWrite: 'pricing.base.write',
  floorPriceWrite: 'pricing.floor.write',
  inventoryAdjust: 'inventory.adjust',
  inventoryDiscrepancyManage: 'inventory.discrepancy.manage',
  inventoryManage: 'inventory.manage',
  inventoryRead: 'inventory.read',
} as const;

export function hasPermission(auth: AuthContext | undefined, permission: string): boolean {
  return auth?.user.permissions.includes(permission) ?? false;
}

export function assertPermission(
  auth: AuthContext,
  permission: string,
  message: string
): void {
  if (!hasPermission(auth, permission)) {
    throw new HttpError(403, 'forbidden', message);
  }
}

export function assertAnyPermission(
  auth: AuthContext,
  permissions: readonly string[],
  message: string
): void {
  if (!permissions.some(permission => hasPermission(auth, permission))) {
    throw new HttpError(403, 'forbidden', message);
  }
}
