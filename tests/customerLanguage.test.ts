import { describe, expect, it, vi, afterEach } from 'vitest';
import { customerText, customerContent, customerDate, customerUsd, customerMessage, normalizeCustomerLocale, customerCalendarMonth, customerCalendarWeekdays, customerCountryName, customerSystemNote } from '../src/i18n/customerMessages';
import { resetCsrfForTests, saveCustomerLocale } from '../src/auth/api';

describe('customer internationalization', () => {
  afterEach(() => { vi.unstubAllGlobals(); resetCsrfForTests(); });
  it('supports all four locales, English fallback and unknown keys', () => {
    expect(['en', 'zh-CN', 'es', 'fr'].map(normalizeCustomerLocale)).toEqual(['en', 'zh-CN', 'es', 'fr']);
    expect(normalizeCustomerLocale('de')).toBe('en');
    expect(customerText('zh-CN', 'Cart')).toBe('购物车');
    expect(customerText('es', 'Cart')).toBe('Carrito');
    expect(customerText('fr', 'Cart')).toBe('Panier');
    expect(customerText('fr', 'Untranslated source text')).toBe('Untranslated source text');
    expect(customerText('fr', 'constructor')).toBe('constructor');
  });
  it('retains data values and uses existing Chinese product data only', () => {
    expect(customerContent('zh-CN', 'Daily Pack', '日常背包')).toBe('日常背包');
    expect(customerContent('zh-CN', 'Daily Pack', ' ')).toBe('Daily Pack');
    expect(customerContent('fr', 'Daily Pack', '日常背包')).toBe('Daily Pack');
    expect(customerMessage('fr', 'From {price}', { price: 'USD 18.00' })).toContain('USD 18.00');
  });
  it('does not change USD amounts or ISO date values', () => {
    expect(customerUsd('en', 1830)).toBe('$18.30');
    expect(customerUsd('fr', 1830)).toContain('USD');
    expect(customerUsd('fr', 1830)).toContain('18,30');
    expect(customerDate('en', '2026-12-15')).toBe('Dec 15, 2026');
    expect(customerDate('fr', '2026-12-15')).toContain('15');
  });
  it('localizes calendars and countries without changing their ISO identifiers', () => {
    expect(customerCalendarMonth('en', 2026, 11)).toBe('December 2026');
    expect(customerCalendarMonth('fr', 2026, 11)).toContain('décembre');
    expect(customerCalendarMonth('es', 2026, 11)).toContain('diciembre');
    expect(customerCalendarWeekdays('en')).toEqual(['S','M','T','W','T','F','S']);
    expect(customerCalendarWeekdays('zh-CN')).toHaveLength(7);
    expect(customerCountryName('en', 'US', 'United States', '美国')).toBe('United States');
    expect(customerCountryName('zh-CN', 'US', 'United States', '美国')).toBe('美国');
    expect(customerCountryName('fr', 'US', 'United States', '美国')).toBe('États-Unis');
    expect(customerCountryName('es', '!', 'English fallback', '')).toBe('English fallback');
  });
  it('localizes known notes and dynamic labels while preserving user text and IDs', () => {
    const note = 'Order confirmed. Stock is reserved until 2026-12-15T12:00:00.000Z.';
    expect(customerSystemNote('en', note)).toBe(note);
    expect(customerSystemNote('fr', note)).toContain('Stock réservé');
    expect(customerSystemNote('zh-CN', 'The customer cancelled this pending request. Reason: OEM label {sku}')).toContain('OEM label {sku}');
    expect(customerSystemNote('es', 'Custom shipping note')).toBe('Custom shipping note');
    expect(customerMessage('fr', 'Quantity for {sku}', {sku:'UAT01-BK'})).toBe('Quantité de UAT01-BK');
    expect(customerText('es', 'Invalid username or password.')).toBe('Usuario o contraseña incorrectos.');
    expect(customerText('fr', 'Choose an expected ship date.')).toBe('Choisissez une date d’expédition prévue.');
  });
  it('sends a CSRF-protected account precondition without selecting another account', async () => {
    resetCsrfForTests();
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ csrfToken: 'token' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ locale: 'fr' })));
    vi.stubGlobal('fetch', fetchMock);
    await expect(saveCustomerLocale('fr', 'customer-1')).resolves.toEqual({locale: 'fr'});
    const [path, request] = fetchMock.mock.calls[1];
    expect(path).toBe('/api/auth/locale');
    expect(request).toMatchObject({method: 'PUT', credentials: 'include', headers: {'X-CSRF-Token': 'token'}});
    expect(JSON.parse(request.body)).toEqual({locale: 'fr', expectedAccountId: 'customer-1'});
  });
});
