import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CUSTOMER_LOCALES,
  customerMessageEntry,
  customerText,
  hasCustomerMessage,
} from '../src/i18n/customerMessages';

const root = resolve(__dirname, '..');
const viewSource = readFileSync(resolve(root, 'src/real/views/v1Analytics/QuickOrderView.tsx'), 'utf8');

/**
 * Extract every English source string passed to the shared customer dictionary
 * from QuickOrderView: `text('…')`, `text('…', '…')`, `customerText(locale, '…')`
 * and `{ en: '…' }` reason-map entries. The English string is the key in
 * `src/i18n/customerMessages.ts` (P32 block appended by task-28); there is no
 * local draft dictionary anymore.
 */
function extractKeys(source: string): string[] {
  const keys = new Set<string>();
  const patterns = [
    /\btext\(\s*'((?:[^'\\]|\\.)*)'/g,
    /customerText\(locale,\s*'((?:[^'\\]|\\.)*)'/g,
    /\ben:\s*'((?:[^'\\]|\\.)*)'/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) keys.add(match[1].replace(/\\'/g, "'"));
  }
  return [...keys].sort();
}

function placeholders(value: string): string[] {
  return [...value.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
}

const keys = extractKeys(viewSource);

describe('P32 quick order i18n (single source: customerMessages)', () => {
  it('uses the shared customer dictionary directly and has no draft dictionary dependency', () => {
    expect(viewSource).toContain("from '../../../i18n/customerMessages'");
    expect(viewSource).not.toMatch(/QUICK_ORDER_I18N_DRAFT|quickOrderI18nDraft/);
    expect(existsSync(resolve(root, 'src/real/views/v1Analytics/quickOrderI18nDraft.ts'))).toBe(false);
    // The P32 block is part of the shared dictionary (all four languages).
    expect(hasCustomerMessage('Quick order')).toBe(true);
    expect(hasCustomerMessage('Added to the shared cart ({count} lines). Review the cart and submit an order request when ready.')).toBe(true);
    expect(hasCustomerMessage('Some lines cannot be added at current prices or stock. Nothing was added; review the highlighted lines.')).toBe(true);
    expect(hasCustomerMessage('The cart changed in another session. The latest cart was loaded; review and add again.')).toBe(true);
  });

  it('every English string rendered by QuickOrderView exists in the shared dictionary', () => {
    expect(keys.length).toBeGreaterThanOrEqual(70);
    const missing = keys.filter(key => !hasCustomerMessage(key));
    expect(missing).toEqual([]);
  });

  it('every P32 key has complete zh-CN/es/fr translations with matching placeholders', () => {
    const problems: string[] = [];
    for (const locale of CUSTOMER_LOCALES) {
      if (locale === 'en') continue;
      for (const key of keys) {
        const value = customerMessageEntry(key, locale);
        if (!value || value.trim().length === 0) {
          problems.push(`${locale}: missing value for "${key}"`);
          continue;
        }
        if (placeholders(value).join(',') !== placeholders(key).join(',')) {
          problems.push(`${locale}: placeholder mismatch for "${key}" → "${value}"`);
        }
        // Translations must not silently fall back to the English source unless it is a shared acronym/label.
        if (value === key && !['MOQ', 'P32', 'SKU', 'USD', 'PCS'].some(token => key.includes(token))) {
          problems.push(`${locale}: untranslated value "${key}"`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it('supported locales resolve the quick-order labels in each language', () => {
    expect(customerText('zh-CN', 'Quick order')).toBe('快速订货');
    expect(customerText('es', 'Quick order')).toBe('Pedido rápido');
    expect(customerText('fr', 'Quick order')).toBe('Commande rapide');
    expect(customerText('en', 'Quick order')).toBe('Quick order');
    // Placeholder-bearing strings keep their tokens in every language.
    for (const locale of CUSTOMER_LOCALES) {
      expect(customerText(locale, 'Added to the shared cart ({count} lines). Review the cart and submit an order request when ready.')).toContain('{count}');
      expect(customerText(locale, 'MOQ {count}')).toContain('{count}');
    }
  });
});
