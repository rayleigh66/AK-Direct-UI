/**
 * Catalogues, carts and order checks share the same live brand grant.
 * The company is a bound parameter or the cart row itself, never request text.
 * The outer product table is aliased as p in each of these queries.
 */
export function brandAccess(company: '$1' | '$2' | 'ci.company_id'): string {
  return `EXISTS (
    SELECT 1 FROM brand_grants g
    JOIN brands granted_brand ON granted_brand.id = g.brand_id AND granted_brand.active
    JOIN customer_companies granted_company ON granted_company.id = g.company_id
      AND granted_company.status = 'active'
    WHERE g.company_id = ${company} AND g.brand_id = p.brand_id
  )`;
}

/** $1 is the customer company, including when an authorised manager previews it. */
export const visibleProduct = `p.published AND ${brandAccess('$1')}
  AND EXISTS (SELECT 1 FROM product_skus visible_sku
              WHERE visible_sku.product_id = p.id AND visible_sku.sellable_status = 'active')`;
