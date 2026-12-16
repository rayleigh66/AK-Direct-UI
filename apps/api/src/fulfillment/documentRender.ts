/**
 * P26 formal document rendering: print-ready PDF (dependency-free, see
 * `pdf.ts`) + HTML snapshot export, driven by the immutable
 * `order_documents.snapshot` JSON and controlled template interpolation
 * (`templateVars.ts`).
 *
 * The same snapshot renders both formats, so an issued document version is
 * reproducible byte-for-byte from its row (apart from the PDF creation date in
 * the Info dictionary) and the HTML fallback always matches the PDF content.
 * Existing v1 snapshots (no `template`, no customs/English helper fields) are
 * tolerated; new snapshots add:
 *   - order/destination/shipping context, customer username, total USD
 *   - per-line English color name and resolved customs facts
 *     (SKU override → product default; empty when neither is configured)
 *   - `customs` summary (destination, origin, carton/weight/CBM totals)
 *   - `template` = { versionId, bodyFormat, bodyTemplate } (validated body)
 */
import { PdfWriter, type PdfAlign, type PdfFont } from './pdf.js';
import {
  escapeHtml,
  renderTemplateBody,
  validateTemplateBody,
  type TemplateContext,
} from './templateVars.js';

export interface DocumentRenderMeta {
  documentNo: string;
  version: number;
  docType: string;
  status: string;
  issuedByLabel?: string | null;
  issuedAt?: string | null;
  publishedToCustomer?: boolean;
  publishedAt?: string | null;
  supersedesDocumentId?: string | null;
  snapshotDigest?: string | null;
  renderDate?: Date;
}

type Json = Record<string, unknown>;

function rec(value: unknown): Json {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {};
}

function arr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return fallback;
}

function num(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function fmt(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '';
  const fixed = value.toFixed(digits);
  if (!fixed.includes('.')) return fixed;
  return fixed.replace(/0+$/, '').replace(/\.$/, '') || '0';
}

export function formatUsd(cents: number): string {
  const safe = Number.isFinite(cents) ? Math.round(cents) : 0;
  const sign = safe < 0 ? '-' : '';
  const absolute = Math.abs(safe);
  const whole = Math.floor(absolute / 100);
  const fraction = String(absolute % 100).padStart(2, '0');
  return `${sign}$${whole.toLocaleString('en-US')}.${fraction}`;
}

export function docTypeLabel(docType: string): string {
  switch (docType) {
    case 'PI':
      return 'PROFORMA INVOICE';
    case 'CI':
      return 'COMMERCIAL INVOICE';
    case 'PL':
      return 'PACKING LIST';
    case 'CUSTOMS':
      return 'CUSTOMS DECLARATION PRINT';
    default:
      return docType || 'DOCUMENT';
  }
}

function docTypeShort(docType: string): string {
  switch (docType) {
    case 'PI':
      return 'Proforma Invoice';
    case 'CI':
      return 'Commercial Invoice';
    case 'PL':
      return 'Packing List';
    case 'CUSTOMS':
      return 'Customs Declaration Print';
    default:
      return docType || 'Document';
  }
}

export function formatDocumentDate(value: unknown): string {
  if (!value) return '';
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
    return value;
  }
  return '';
}

function defaultText(defaults: unknown, keys: string[]): string {
  // Snapshots store the raw key→value map (`businessDefaults`), while older
  // snapshots/GET responses may wrap it as `{ values: {...} }`; accept both.
  const container = rec(defaults);
  const values = container.values && typeof container.values === 'object' ? rec(container.values) : container;
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(values, key)) continue;
    let raw = values[key];
    if (raw && typeof raw === 'object' && !Array.isArray(raw) && 'value' in (raw as Json)) {
      raw = (raw as Json).value;
    }
    if (raw === null || raw === undefined) continue;
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
    if (typeof raw === 'number') return String(raw);
    if (Array.isArray(raw)) {
      const joined = raw.map(item => str(item)).filter(Boolean).join('\n');
      if (joined) return joined;
    }
    if (typeof raw === 'object') {
      const text = JSON.stringify(raw);
      if (text && text !== '{}') return text;
    }
  }
  return '';
}

interface NormalizedLine {
  lineNumber: string;
  skuCode: string;
  productCode: string;
  productTitle: string;
  colorName: string;
  quantity: string;
  unitPriceCents: string;
  unitPriceUsd: string;
  lineTotalCents: string;
  lineTotalUsd: string;
  hsCode: string;
  customsName: string;
  customsNameZh: string;
  customsMaterial: string;
  customsOrigin: string;
  customsUnit: string;
  customsUsage: string;
  customsElements: string;
  customsElementsRaw: Record<string, unknown>;
}

interface NormalizedCarton {
  cartonNo: string;
  cartonType: string;
  status: string;
  lengthCm: string;
  widthCm: string;
  heightCm: string;
  grossWeightKg: string;
  netWeightKg: string;
  measuredWeightKg: string;
  cbm: string;
  shippingMarks: string;
  itemsSummary: string;
  quantity: string;
  items: Array<{ skuCode: string; quantity: number }>;
}

interface NormalizedSnapshot {
  orderId: string;
  orderNo: string;
  orderStatus: string;
  generatedAt: string;
  docType: string;
  version: number;
  documentNo: string;
  company: { code: string; name: string; country: string; customerName: string };
  lines: NormalizedLine[];
  totalCents: number;
  totalUsd: string;
  totalQuantity: number;
  cartons: NormalizedCarton[];
  cartonCount: number;
  cartonQuantity: number;
  totalCbm: string;
  totalGrossWeight: string;
  totalNetWeight: string;
  shippingMarks: string;
  logistics: {
    transportMode: string;
    carrier: string;
    forwarder: string;
    trackingNo: string;
    trackingUrl: string;
    etaDate: string;
    status: string;
    promisedShipDate: string;
  } | null;
  customs: {
    destinationCountry: string;
    shippingMethod: string;
    originCountry: string;
    totalCartons: string;
    totalCbm: string;
    totalGrossWeight: string;
    totalNetWeight: string;
    marks: string;
  };
  consignee: { name: string; address: string; contact: string; phone: string; email: string };
  exporterName: string;
  exporterAddress: string;
  notifyParty: string;
  bankReference: string;
  buyerReference: string;
  defaultTerms: string;
  termsText: string;
  templateBody: string;
  templateVersionId: string | null;
  templateBodyFormat: string;
  note: string;
}

function templateElementsText(raw: Record<string, unknown>): string {
  const entries = Object.entries(raw);
  if (entries.length === 0) return '';
  return entries
    .map(([key, value]) => {
      const text = typeof value === 'string' ? value : Array.isArray(value) ? value.map(item => str(item)).join(', ') : JSON.stringify(value);
      return `${key}: ${text}`;
    })
    .join('; ');
}

function normalizeSnapshot(snapshotInput: unknown): NormalizedSnapshot {
  const snapshot = rec(snapshotInput);
  const companyRaw = rec(snapshot.company);
  const customsRaw = rec(snapshot.customs);
  const logisticsRaw = snapshot.logistics ? rec(snapshot.logistics) : null;
  const packingRaw = rec(snapshot.packing);
  const rawLines = arr(snapshot.lines);
  let lines: NormalizedLine[] = rawLines.map((rawLine, index) => {
    const line = rec(rawLine);
    const customs = rec(line.customs);
    const unitPriceCents = num(line.unitPriceCents) ?? 0;
    const lineTotalCents = num(line.lineTotalCents) ?? num(line.lineTotal) ?? 0;
    return {
      lineNumber: str(line.lineNumber, String(index + 1)),
      skuCode: str(line.skuCode),
      productCode: str(line.productCode),
      productTitle: str(line.productTitle) || str(line.productTitleEn),
      colorName: str(line.colorNameEn) || str(line.colorName),
      quantity: str(line.quantity),
      unitPriceCents: str(unitPriceCents),
      unitPriceUsd: formatUsd(unitPriceCents),
      lineTotalCents: str(lineTotalCents),
      lineTotalUsd: formatUsd(lineTotalCents),
      hsCode: str(customs.hsCode) || str(line.hsCode),
      customsName: str(customs.nameEn) || str(customs.nameZh) || str(line.customsName),
      customsNameZh: str(customs.nameZh),
      customsMaterial: str(customs.material),
      customsOrigin: str(customs.originCountry),
      customsUnit: str(customs.unit),
      customsUsage: str(customs.usage),
      customsElements: templateElementsText(rec(customs.declarationElements)),
      customsElementsRaw: rec(customs.declarationElements),
    };
  });
  // Old snapshots stored `totalCents`; derive line totals when absent.
  for (let index = 0; index < rawLines.length; index += 1) {
    const rawLine = rec(rawLines[index]);
    const line = lines[index];
    if (!line.lineTotalCents || line.lineTotalCents === '0') {
      const total = num(rawLine.lineTotalCents) ?? (num(rawLine.unitPriceCents) ?? 0) * (num(rawLine.quantity) ?? 0);
      line.lineTotalCents = str(total);
      line.lineTotalUsd = formatUsd(total);
    }
  }
  lines = lines.filter(line => line.skuCode || line.productTitle || line.quantity);
  const cartons: NormalizedCarton[] = arr(packingRaw.cartons).map(rawCarton => {
    const carton = rec(rawCarton);
    const items = arr(carton.items).map(rawItem => {
      const item = rec(rawItem);
      return {
        skuCode: str(item.skuCode) || str(item.skuId),
        quantity: num(item.quantity) ?? 0,
      };
    });
    const quantity = items.reduce((sum, item) => sum + item.quantity, 0);
    return {
      cartonNo: str(carton.cartonNo),
      cartonType: str(carton.cartonType),
      status: str(carton.status),
      lengthCm: str(carton.lengthCm),
      widthCm: str(carton.widthCm),
      heightCm: str(carton.heightCm),
      grossWeightKg: str(carton.grossWeightKg),
      netWeightKg: str(carton.netWeightKg),
      measuredWeightKg: str(carton.measuredWeightKg),
      cbm: str(carton.cbm),
      shippingMarks: str(carton.shippingMarks),
      itemsSummary: items.map(item => `${item.skuCode} x ${item.quantity}`).join('; '),
      quantity: String(quantity),
      items,
    };
  });
  const totalCents = num(snapshot.totalCents) ?? lines.reduce((sum, line) => sum + (num(line.lineTotalCents) ?? 0), 0);
  const totalQuantity = lines.reduce((sum, line) => sum + (num(line.quantity) ?? 0), 0);
  const cartonQuantity = cartons.reduce((sum, carton) => sum + (num(carton.quantity) ?? 0), 0);
  const sumCartons = (key: 'grossWeightKg' | 'netWeightKg' | 'cbm' | 'measuredWeightKg'): number =>
    cartons.reduce((sum, carton) => sum + (num(carton[key]) ?? 0), 0);
  const totalCbm = fmt(sumCartons('cbm'), 4);
  const totalGrossWeight = fmt(sumCartons('grossWeightKg'), 3);
  const totalNetWeight = fmt(sumCartons('netWeightKg'), 3);
  const marks = cartons.map(carton => carton.shippingMarks).filter(Boolean);
  const shippingMarks = marks.length > 0 ? marks.join(' | ') : defaultText(snapshot.businessDefaults, ['shipping_marks', 'packing_shipping_marks', 'default_shipping_marks']);
  const destinationCountry =
    str(customsRaw.destinationCountry) ||
    str(snapshot.destinationCountry) ||
    str(companyRaw.country) ||
    str(rec(logisticsRaw).destinationCountry);
  const shippingMethod = str(snapshot.shippingMethod) || str(rec(logisticsRaw).transportMode);
  const templateRaw = rec(snapshot.template);
  const consigneeRaw = rec(snapshot.consignee);
  const consigneeOverride = {
    name: str(consigneeRaw.name).trim(),
    address: str(consigneeRaw.address).trim(),
    contact: str(consigneeRaw.contact).trim(),
    phone: str(consigneeRaw.phone).trim(),
    email: str(consigneeRaw.email).trim(),
  };
  const defaultTerms = defaultText(snapshot.businessDefaults, ['default_terms', 'terms.default', 'defaultTerms', 'terms']);
  const buyerReference = str(snapshot.buyerReference).trim() || defaultText(snapshot.businessDefaults, ['buyer_reference', 'buyerReference', 'customer_reference', 'po_reference']);
  const termsText = str(snapshot.terms).trim() || defaultTerms;
  return {
    orderId: str(snapshot.orderId),
    orderNo: str(snapshot.orderNo),
    orderStatus: str(snapshot.orderStatus),
    generatedAt: str(snapshot.generatedAt),
    docType: str(snapshot.docType),
    version: num(snapshot.version) ?? 0,
    documentNo: str(snapshot.documentNo),
    company: {
      code: str(companyRaw.code),
      name: str(companyRaw.name),
      country: destinationCountry || str(companyRaw.country),
      customerName: str(companyRaw.customerUsername) || str(snapshot.customerName),
    },
    lines,
    totalCents,
    totalUsd: formatUsd(totalCents),
    totalQuantity,
    cartons,
    cartonCount: cartons.length,
    cartonQuantity,
    totalCbm,
    totalGrossWeight,
    totalNetWeight,
    shippingMarks,
    logistics: logisticsRaw
      ? {
          transportMode: str(logisticsRaw.transportMode),
          carrier: str(logisticsRaw.carrier),
          forwarder: str(logisticsRaw.forwarder),
          trackingNo: str(logisticsRaw.trackingNo),
          trackingUrl: str(logisticsRaw.trackingUrl),
          etaDate: str(logisticsRaw.etaDate),
          status: str(logisticsRaw.status),
          promisedShipDate: str(logisticsRaw.promisedShipDate),
        }
      : null,
    customs: {
      destinationCountry,
      shippingMethod,
      originCountry: str(customsRaw.originCountry) || defaultText(snapshot.businessDefaults, ['customs_origin_country', 'origin_country']),
      totalCartons: String(cartons.length),
      totalCbm,
      totalGrossWeight,
      totalNetWeight,
      marks: shippingMarks,
    },
    consignee: consigneeOverride,
    exporterName: defaultText(snapshot.businessDefaults, ['exporter_name', 'exporter.name', 'exporterName', 'exporter', 'seller_name']),
    exporterAddress: defaultText(snapshot.businessDefaults, ['exporter_address', 'exporter.address', 'exporterAddress', 'seller_address']),
    notifyParty: defaultText(snapshot.businessDefaults, ['notify_party', 'notify.party', 'notifyParty', 'consignee_notify']),
    bankReference: defaultText(snapshot.businessDefaults, ['bank_reference', 'bank.reference', 'bankReference', 'bank_ref']),
    buyerReference,
    defaultTerms,
    termsText,
    templateBody: str(templateRaw.bodyTemplate),
    templateVersionId: str(templateRaw.versionId) || null,
    templateBodyFormat: str(templateRaw.bodyFormat, 'HTML') || 'HTML',
    note: str(snapshot.note),
  };
}

function buildTemplateContext(snapshot: NormalizedSnapshot, meta: DocumentRenderMeta): TemplateContext {
  const issueDate = formatDocumentDate(meta.issuedAt || snapshot.generatedAt);
  const vars: TemplateContext['vars'] = {
    orderId: snapshot.orderId,
    orderNo: snapshot.orderNo,
    documentNo: meta.documentNo || snapshot.documentNo,
    docType: meta.docType || snapshot.docType,
    docTypeLabel: docTypeLabel(meta.docType || snapshot.docType),
    version: meta.version || snapshot.version,
    issueDate,
    generatedAt: formatDocumentDate(snapshot.generatedAt),
    status: meta.status,
    issuedBy: meta.issuedByLabel ?? '',
    issuedAt: formatDocumentDate(meta.issuedAt),
    companyName: snapshot.company.name,
    companyCode: snapshot.company.code,
    customerName: snapshot.company.customerName,
    destinationCountry: snapshot.customs.destinationCountry,
    shippingMethod: snapshot.customs.shippingMethod,
    currency: 'USD',
    totalCents: snapshot.totalCents,
    totalUsd: snapshot.totalUsd,
    totalQuantity: snapshot.totalQuantity,
    lineCount: snapshot.lines.length,
    cartonCount: snapshot.cartonCount,
    totalCartons: snapshot.cartonCount,
    totalCbm: snapshot.totalCbm,
    totalGrossWeightKg: snapshot.totalGrossWeight,
    totalNetWeightKg: snapshot.totalNetWeight,
    exporterName: snapshot.exporterName,
    exporterAddress: snapshot.exporterAddress,
    notifyParty: snapshot.notifyParty,
    bankReference: snapshot.bankReference,
    buyerReference: snapshot.buyerReference,
    defaultTerms: snapshot.defaultTerms,
    terms: snapshot.termsText,
    shippingMarks: snapshot.shippingMarks,
    carrier: snapshot.logistics?.carrier ?? '',
    forwarder: snapshot.logistics?.forwarder ?? '',
    trackingNo: snapshot.logistics?.trackingNo ?? '',
    trackingUrl: snapshot.logistics?.trackingUrl ?? '',
    etaDate: snapshot.logistics?.etaDate ?? '',
    promisedShipDate: snapshot.logistics?.promisedShipDate ?? '',
  };
  return {
    vars,
    blocks: {
      lines: snapshot.lines.map(line => ({
        lineNumber: line.lineNumber,
        skuCode: line.skuCode,
        productCode: line.productCode,
        productTitle: line.productTitle,
        colorName: line.colorName,
        quantity: line.quantity,
        unitPriceCents: line.unitPriceCents,
        unitPriceUsd: line.unitPriceUsd,
        lineTotalCents: line.lineTotalCents,
        lineTotalUsd: line.lineTotalUsd,
        hsCode: line.hsCode,
        customsName: line.customsName,
        customsMaterial: line.customsMaterial,
        customsOrigin: line.customsOrigin,
        customsUnit: line.customsUnit,
        customsUsage: line.customsUsage,
        customsElements: line.customsElements,
      })),
      cartons: snapshot.cartons.map(carton => ({
        cartonNo: carton.cartonNo,
        cartonType: carton.cartonType,
        status: carton.status,
        lengthCm: carton.lengthCm,
        widthCm: carton.widthCm,
        heightCm: carton.heightCm,
        grossWeightKg: carton.grossWeightKg,
        netWeightKg: carton.netWeightKg,
        measuredWeightKg: carton.measuredWeightKg,
        cbm: carton.cbm,
        shippingMarks: carton.shippingMarks,
        itemsSummary: carton.itemsSummary,
        quantity: carton.quantity,
      })),
    },
  };
}

interface RenderedTemplateContent {
  html: string;
  text: string;
}

function renderTemplateContent(snapshot: NormalizedSnapshot, meta: DocumentRenderMeta): RenderedTemplateContent {
  if (!snapshot.templateBody.trim()) return { html: '', text: '' };
  // Defensive validation: snapshot.template is server-written and immutable
  // after generation, but re-validating here guarantees a tampered snapshot
  // can never inject active content or unknown expressions.
  const check = validateTemplateBody(snapshot.templateBody);
  if (!check.valid) return { html: '', text: '' };
  try {
    const rendered = renderTemplateBody(snapshot.templateBody, buildTemplateContext(snapshot, meta));
    return { html: rendered.html, text: rendered.text };
  } catch {
    return { html: '', text: '' };
  }
}

function statusLabel(meta: DocumentRenderMeta): string {
  switch (meta.status) {
    case 'DRAFT':
      return 'DRAFT — NOT ISSUED';
    case 'ISSUED':
      return meta.publishedToCustomer ? 'ISSUED · PUBLISHED TO CUSTOMER' : 'ISSUED';
    case 'SUPERSEDED':
      return 'SUPERSEDED';
    case 'CANCELLED':
      return 'CANCELLED';
    default:
      return meta.status;
  }
}

function partiesForHtml(snapshot: NormalizedSnapshot): string {
  const rows: Array<[string, string]> = [
    ['Exporter', snapshot.exporterName || 'AOKING Direct'],
    ['Exporter address', snapshot.exporterAddress],
    ['Consignee', [snapshot.consignee.name || snapshot.company.name, snapshot.company.code ? `(${snapshot.company.code})` : '', snapshot.company.country].filter(Boolean).join(' ')],
    ['Consignee address', snapshot.consignee.address],
    ['Consignee contact', [snapshot.consignee.contact, snapshot.consignee.phone, snapshot.consignee.email].filter(Boolean).join(' · ')],
    ['Customer account', snapshot.company.customerName],
    ['Notify party', snapshot.notifyParty || '—'],
    ['Buyer reference', snapshot.buyerReference || '—'],
    ['Bank reference', snapshot.bankReference || '—'],
    ['Destination / method', [snapshot.customs.destinationCountry, snapshot.customs.shippingMethod].filter(Boolean).join(' · ') || '—'],
  ];
  return `<table class="kv">${rows
    .filter(([, value]) => value && value !== '—')
    .map(([label, value]) => `<tr><th>${escapeHtml(label)}</th><td>${escapeHtml(value)}</td></tr>`)
    .join('')}</table>`;
}

function htmlLinesTable(snapshot: NormalizedSnapshot, includeCustoms: boolean): string {
  if (snapshot.lines.length === 0) return '<p class="muted">No line items.</p>';
  const head = includeCustoms
    ? '<tr><th>#</th><th>SKU</th><th>Product</th><th>HS Code</th><th>Customs name</th><th>Qty</th><th>Unit (USD)</th><th>Amount (USD)</th></tr>'
    : '<tr><th>#</th><th>SKU</th><th>Product</th><th>Color</th><th>Qty</th><th>Unit (USD)</th><th>Amount (USD)</th></tr>';
  const rows = snapshot.lines
    .map(line => {
      const product = [line.productTitle, line.colorName ? `(${line.colorName})` : ''].filter(Boolean).join(' ');
      if (includeCustoms) {
        return `<tr><td>${escapeHtml(line.lineNumber)}</td><td>${escapeHtml(line.skuCode)}</td><td>${escapeHtml(product)}</td><td>${escapeHtml(line.hsCode || '—')}</td><td>${escapeHtml(line.customsName || '—')}</td><td class="num">${escapeHtml(line.quantity)}</td><td class="num">${escapeHtml(line.unitPriceUsd)}</td><td class="num">${escapeHtml(line.lineTotalUsd)}</td></tr>`;
      }
      return `<tr><td>${escapeHtml(line.lineNumber)}</td><td>${escapeHtml(line.skuCode)}</td><td>${escapeHtml(product)}</td><td>${escapeHtml(line.colorName)}</td><td class="num">${escapeHtml(line.quantity)}</td><td class="num">${escapeHtml(line.unitPriceUsd)}</td><td class="num">${escapeHtml(line.lineTotalUsd)}</td></tr>`;
    })
    .join('');
  return `<table class="grid"><thead>${head}</thead><tbody>${rows}</tbody><tfoot><tr><td colspan="${includeCustoms ? 8 : 7}" class="num"><strong>Total: ${escapeHtml(snapshot.totalUsd)} (${escapeHtml(String(snapshot.totalCents))} cents) · ${escapeHtml(String(snapshot.totalQuantity))} unit(s)</strong></td></tr></tfoot></table>`;
}

function htmlCartonsTable(snapshot: NormalizedSnapshot): string {
  if (snapshot.cartons.length === 0) return '<p class="muted">No packing cartons recorded.</p>';
  const rows = snapshot.cartons
    .map(
      carton =>
        `<tr><td>${escapeHtml(carton.cartonNo)}</td><td>${escapeHtml(carton.cartonType)}</td><td>${escapeHtml([carton.lengthCm, carton.widthCm, carton.heightCm].filter(Boolean).join(' × '))}</td><td class="num">${escapeHtml(carton.grossWeightKg)}</td><td class="num">${escapeHtml(carton.netWeightKg)}</td><td class="num">${escapeHtml(carton.cbm)}</td><td>${escapeHtml(carton.shippingMarks)}</td><td>${escapeHtml(carton.itemsSummary)}</td></tr>`
    )
    .join('');
  return `<table class="grid"><thead><tr><th>Carton</th><th>Type</th><th>Dimensions (cm)</th><th>Gross kg</th><th>Net kg</th><th>CBM</th><th>Shipping marks</th><th>Contents</th></tr></thead><tbody>${rows}</tbody><tfoot><tr><td colspan="8" class="num"><strong>${snapshot.cartonCount} carton(s) · ${escapeHtml(String(snapshot.cartonQuantity))} unit(s) · ${escapeHtml(snapshot.totalCbm || '0')} CBM · gross ${escapeHtml(snapshot.totalGrossWeight || '0')} kg · net ${escapeHtml(snapshot.totalNetWeight || '0')} kg</strong></td></tr></tfoot></table>`;
}

function htmlCustomsTable(snapshot: NormalizedSnapshot): string {
  if (snapshot.lines.length === 0) return '<p class="muted">No customs lines.</p>';
  const rows = snapshot.lines
    .map(
      line =>
        `<tr><td>${escapeHtml(line.lineNumber)}</td><td>${escapeHtml(line.skuCode)}</td><td>${escapeHtml(line.customsName || '—')}</td><td>${escapeHtml(line.hsCode || '—')}</td><td>${escapeHtml(line.customsMaterial || '—')}</td><td>${escapeHtml(line.customsOrigin || '—')}</td><td>${escapeHtml(line.customsUnit || '—')}</td><td class="num">${escapeHtml(line.quantity)}</td><td>${escapeHtml(line.customsUsage || '—')}</td></tr>`
    )
    .join('');
  const elements = snapshot.lines
    .filter(line => line.customsElements)
    .map(line => `<li>Line ${escapeHtml(line.lineNumber)}: ${escapeHtml(line.customsElements)}</li>`)
    .join('');
  return `<table class="grid"><thead><tr><th>#</th><th>SKU</th><th>Customs name</th><th>HS Code</th><th>Material</th><th>Origin</th><th>Unit</th><th>Qty</th><th>Usage</th></tr></thead><tbody>${rows}</tbody></table>${
    elements ? `<p class="muted">Declaration elements:</p><ul class="elements">${elements}</ul>` : ''
  }`;
}

function logisticsRows(snapshot: NormalizedSnapshot): Array<[string, string]> {
  const logistics = snapshot.logistics;
  if (!logistics) return [];
  const rows: Array<[string, string]> = [
    ['Transport mode', logistics.transportMode],
    ['Carrier', logistics.carrier],
    ['Forwarder', logistics.forwarder],
    ['Tracking no.', logistics.trackingNo],
    ['Tracking URL', logistics.trackingUrl],
    ['ETA', logistics.etaDate],
    ['Promised ship date', logistics.promisedShipDate],
    ['Logistics status', logistics.status],
  ];
  return rows.filter(([, value]) => value);
}

/**
 * Renders the HTML snapshot export (full Unicode, values escaped, template
 * fragment sanitized). Used for `?format=html` and as the archival HTML view.
 */
export function renderDocumentHtml(snapshotInput: unknown, meta: DocumentRenderMeta): string {
  const snapshot = normalizeSnapshot(snapshotInput);
  const template = renderTemplateContent(snapshot, meta);
  const issuedLine = [meta.issuedByLabel ? `Issued by ${meta.issuedByLabel}` : '', formatDocumentDate(meta.issuedAt)].filter(Boolean).join(' · ');
  const publishedLine = meta.publishedToCustomer ? `Published to customer ${formatDocumentDate(meta.publishedAt)}` : '';
  const title = `${docTypeShort(meta.docType || snapshot.docType)} ${meta.documentNo}`;
  const isPackingList = (meta.docType || snapshot.docType) === 'PL';
  const includeCustoms = ['CI', 'PL', 'CUSTOMS'].includes(meta.docType || snapshot.docType);
  const isCustoms = (meta.docType || snapshot.docType) === 'CUSTOMS';
  const logistics = logisticsRows(snapshot);
  const style = `
    body{font-family:Helvetica,Arial,sans-serif;font-size:11px;color:#111;margin:28px;line-height:1.45}
    h1{font-size:20px;margin:0 0 4px;letter-spacing:.5px} h2{font-size:12px;margin:18px 0 6px;text-transform:uppercase;letter-spacing:.4px;color:#333;border-bottom:1px solid #ccc;padding-bottom:3px}
    .meta{display:flex;justify-content:space-between;gap:24px;margin:10px 0 6px} .muted{color:#666;font-size:10px}
    table{border-collapse:collapse;width:100%;margin:6px 0 10px} .grid th,.grid td{border:1px solid #bbb;padding:4px 6px;vertical-align:top;text-align:left} .grid th{background:#f0f0f0;font-size:10px}
    .kv th{width:150px;text-align:left;vertical-align:top;color:#555;font-weight:normal;padding:2px 8px 2px 0} .kv td{padding:2px 0}
    .num{text-align:right;white-space:nowrap} .status{display:inline-block;border:1px solid #999;padding:1px 6px;font-size:10px;font-weight:bold;letter-spacing:.4px}
    .sign{margin-top:26px;display:flex;justify-content:space-between;gap:40px} .sign div{flex:1;border-top:1px solid #999;padding-top:4px;font-size:10px;color:#444}
    ul.elements{margin:4px 0 10px 16px;padding:0;font-size:10px} .footer{margin-top:22px;border-top:1px solid #ddd;padding-top:6px;font-size:9px;color:#777}
  `;
  const content: string[] = [];
  content.push(`<div class="meta"><div><h1>${escapeHtml(docTypeLabel(meta.docType || snapshot.docType))}</h1><div class="muted">AOKING Direct · formal document version ${escapeHtml(String(meta.version || snapshot.version))}</div></div><div style="text-align:right"><div><strong>${escapeHtml(meta.documentNo)}</strong></div><div class="muted">Order ${escapeHtml(snapshot.orderNo)}</div><div style="margin-top:4px"><span class="status">${escapeHtml(statusLabel(meta))}</span></div></div></div>`);
  content.push(`<table class="kv">${[
    ['Document no.', meta.documentNo],
    ['Version', String(meta.version || snapshot.version)],
    ['Document type', docTypeShort(meta.docType || snapshot.docType)],
    ['Order', snapshot.orderNo],
    ['Issue date', formatDocumentDate(meta.issuedAt || snapshot.generatedAt)],
    ['Generated at', formatDocumentDate(snapshot.generatedAt)],
    ['Issued', issuedLine || '—'],
    ['Published', publishedLine || '—'],
    ['Supersedes', meta.supersedesDocumentId || '—'],
    ['Note', snapshot.note || '—'],
    ['Currency', 'USD'],
  ]
    .map(([label, value]) => `<tr><th>${escapeHtml(label)}</th><td>${escapeHtml(value)}</td></tr>`)
    .join('')}</table>`);
  content.push('<h2>Parties</h2>');
  content.push(partiesForHtml(snapshot));
  if (template.html.trim()) {
    content.push('<h2>Template content</h2>');
    content.push(`<div class="template-content">${template.html}</div>`);
  }
  if (!isPackingList) {
    content.push(`<h2>${isCustoms ? 'Goods' : 'Line items'}</h2>`);
    content.push(htmlLinesTable(snapshot, includeCustoms && !isCustoms));
  }
  if (includeCustoms && !isCustoms) {
    content.push('<h2>Customs information</h2>');
    content.push(htmlCustomsTable(snapshot));
  }
  if (isPackingList || snapshot.cartons.length > 0) {
    content.push('<h2>Packing list</h2>');
    content.push(htmlCartonsTable(snapshot));
  }
  if (logistics.length > 0) {
    content.push('<h2>Logistics</h2>');
    content.push(`<table class="kv">${logistics.map(([label, value]) => `<tr><th>${escapeHtml(label)}</th><td>${escapeHtml(value)}</td></tr>`).join('')}</table>`);
  }
  if (snapshot.termsText) {
    content.push('<h2>Terms</h2>');
    content.push(`<p>${escapeHtml(snapshot.termsText)}</p>`);
  }
  if (isCustoms || (meta.docType || snapshot.docType) === 'CI') {
    content.push('<div class="sign"><div>Authorised signature / company stamp<br/>AOKING Direct</div><div>Date: ' + escapeHtml(formatDocumentDate(meta.issuedAt || snapshot.generatedAt)) + '</div></div>');
  }
  content.push(
    `<div class="footer">Document ${escapeHtml(meta.documentNo)} · v${escapeHtml(String(meta.version || snapshot.version))} · Order ${escapeHtml(snapshot.orderNo)} · Snapshot SHA-256 ${escapeHtml((meta.snapshotDigest ?? '').slice(0, 16))} · Generated from immutable order snapshot; HTML export of the same content as the PDF.</div>`
  );
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>${style}</style></head><body>${content.join('\n')}</body></html>`;
}

function headingLabel(meta: DocumentRenderMeta, snapshot: NormalizedSnapshot): string {
  return docTypeLabel(meta.docType || snapshot.docType);
}

const PI_COLUMNS = [
  { header: '#', width: 24 },
  { header: 'SKU', width: 76 },
  { header: 'Product', width: 175 },
  { header: 'Color', width: 64 },
  { header: 'Qty', width: 36, align: 'right' as PdfAlign },
  { header: 'Unit (USD)', width: 65, align: 'right' as PdfAlign },
  { header: 'Amount (USD)', width: 75.28, align: 'right' as PdfAlign },
];
const CI_COLUMNS = [
  { header: '#', width: 20 },
  { header: 'SKU', width: 58 },
  { header: 'Product', width: 118 },
  { header: 'HS Code', width: 54 },
  { header: 'Customs name', width: 104 },
  { header: 'Qty', width: 30, align: 'right' as PdfAlign },
  { header: 'Unit (USD)', width: 58, align: 'right' as PdfAlign },
  { header: 'Amount (USD)', width: 73.28, align: 'right' as PdfAlign },
];
const PL_COLUMNS = [
  { header: 'Carton', width: 40 },
  { header: 'Type', width: 34 },
  { header: 'Dimensions (cm)', width: 86 },
  { header: 'Gross kg', width: 46, align: 'right' as PdfAlign },
  { header: 'Net kg', width: 46, align: 'right' as PdfAlign },
  { header: 'CBM', width: 42, align: 'right' as PdfAlign },
  { header: 'Shipping marks', width: 100 },
  { header: 'Contents', width: 121.28 },
];
const CUSTOMS_COLUMNS = [
  { header: '#', width: 20 },
  { header: 'SKU', width: 52 },
  { header: 'Customs name', width: 116 },
  { header: 'HS Code', width: 52 },
  { header: 'Material', width: 66 },
  { header: 'Origin', width: 36 },
  { header: 'Unit', width: 28 },
  { header: 'Qty', width: 28, align: 'right' as PdfAlign },
  { header: 'Usage', width: 117.28 },
];

function drawHeader(writer: PdfWriter, snapshot: NormalizedSnapshot, meta: DocumentRenderMeta): void {
  const title = headingLabel(meta, snapshot);
  writer.drawTextAt('AOKING DIRECT', writer.marginLeft, 42, { font: 'F2', size: 8.5, color: 0.35 });
  writer.drawTextAt(title, writer.marginLeft, 66, { font: 'F2', size: 19 });
  writer.drawTextAt(`Formal document · version ${meta.version || snapshot.version}`, writer.marginLeft, 82, { size: 8.5, color: 0.4 });
  writer.drawTextAt(meta.documentNo, writer.width - writer.marginRight, 54, { font: 'F2', size: 11, align: 'right' });
  writer.drawTextAt(`Order ${snapshot.orderNo}`, writer.width - writer.marginRight, 68, { size: 8.5, align: 'right', color: 0.35 });
  writer.drawTextAt(statusLabel(meta), writer.width - writer.marginRight, 82, { font: 'F2', size: 8, align: 'right', color: statusColor(meta) });
  writer.cursor = 100;
  writer.rule({ after: 8 });
}

function statusColor(meta: DocumentRenderMeta): number {
  if (meta.status === 'DRAFT') return 0.55;
  if (meta.status === 'CANCELLED') return 0.35;
  return 0;
}

function drawParties(writer: PdfWriter, snapshot: NormalizedSnapshot): void {
  writer.heading('PARTIES', { size: 9.5, after: 4 });
  const exporter = snapshot.exporterName || 'AOKING Direct';
  const pairs: Array<[string, string]> = [
    ['Exporter', exporter],
    ['Exporter address', snapshot.exporterAddress],
    ['Consignee', [snapshot.consignee.name || snapshot.company.name, snapshot.company.code ? `(${snapshot.company.code})` : '', snapshot.company.country].filter(Boolean).join(' ')],
    ['Consignee address', snapshot.consignee.address],
    ['Consignee contact', [snapshot.consignee.contact, snapshot.consignee.phone, snapshot.consignee.email].filter(Boolean).join(' · ')],
    ['Customer account', snapshot.company.customerName || '—'],
    ['Notify party', snapshot.notifyParty || '—'],
    ['Buyer reference', snapshot.buyerReference],
    ['Bank reference', snapshot.bankReference || '—'],
    ['Destination / method', [snapshot.customs.destinationCountry, snapshot.customs.shippingMethod].filter(Boolean).join(' · ') || '—'],
  ];
  writer.keyValues(pairs.filter(([, value]) => Boolean(value)));
  writer.cursor += 4;
}

function drawDocumentMeta(writer: PdfWriter, snapshot: NormalizedSnapshot, meta: DocumentRenderMeta): void {
  const issued = [meta.issuedByLabel ? `Issued by ${meta.issuedByLabel}` : '', formatDocumentDate(meta.issuedAt)].filter(Boolean).join(' · ');
  writer.heading('DOCUMENT', { size: 9.5, after: 4 });
  const pairs: Array<[string, string]> = [
    ['Order', snapshot.orderNo],
    ['Order status', snapshot.orderStatus || '—'],
    ['Issue date', formatDocumentDate(meta.issuedAt || snapshot.generatedAt)],
    ['Generated at', formatDocumentDate(snapshot.generatedAt)],
    ['Issued', issued || '—'],
    ['Supersedes', meta.supersedesDocumentId || '—'],
    ['Note', snapshot.note],
  ];
  writer.keyValues(pairs.filter(([, value]) => Boolean(value)));
  writer.cursor += 4;
}

function drawTotals(writer: PdfWriter, snapshot: NormalizedSnapshot, title: string, extra: Array<[string, string]> = []): void {
  writer.ensureSpace(42);
  writer.rule({ color: 0.6, after: 5 });
  const pairs: Array<[string, string]> = [
    ['Total quantity', `${snapshot.totalQuantity} unit(s)`],
    ['Total amount', `${snapshot.totalUsd} (${snapshot.totalCents} cents)`],
    ...extra,
  ];
  writer.keyValues(pairs, { columns: 1, labelWidth: 120 });
  writer.drawTextAt(title, writer.width - writer.marginRight, writer.cursor + 16, { font: 'F2', size: 9, align: 'right' });
  writer.cursor += 24;
}

function drawTemplateText(writer: PdfWriter, templateText: string): void {
  if (!templateText.trim()) return;
  writer.heading('TEMPLATE CONTENT', { size: 9.5, after: 4 });
  writer.drawText(templateText, { size: 8.5, after: 8 });
}

function drawCustomsElements(writer: PdfWriter, snapshot: NormalizedSnapshot): void {
  const withElements = snapshot.lines.filter(line => line.customsElements);
  if (withElements.length === 0) return;
  writer.heading('DECLARATION ELEMENTS', { size: 9.5, after: 4 });
  for (const line of withElements) {
    writer.drawText(`Line ${line.lineNumber} (${line.skuCode}): ${line.customsElements}`, { size: 8, after: 1 });
  }
  writer.cursor += 4;
}

function drawCustomsSummary(writer: PdfWriter, snapshot: NormalizedSnapshot): void {
  writer.heading('CUSTOMS & PACKING SUMMARY', { size: 9.5, after: 4 });
  writer.keyValues([
    ['Destination', snapshot.customs.destinationCountry || '—'],
    ['Shipping method', snapshot.customs.shippingMethod || '—'],
    ['Origin country', snapshot.customs.originCountry || '—'],
    ['Cartons', `${snapshot.cartonCount} carton(s) · ${snapshot.cartonQuantity} unit(s)`],
    ['CBM', snapshot.totalCbm || '0'],
    ['Gross weight', `${snapshot.totalGrossWeight || '0'} kg`],
    ['Net weight', `${snapshot.totalNetWeight || '0'} kg`],
    ['Shipping marks', snapshot.shippingMarks || '—'],
  ]);
  writer.cursor += 4;
}

function drawLogistics(writer: PdfWriter, snapshot: NormalizedSnapshot): void {
  const rows = logisticsRows(snapshot);
  if (rows.length === 0) return;
  writer.heading('LOGISTICS', { size: 9.5, after: 4 });
  writer.keyValues(rows);
  writer.cursor += 4;
}

function drawSignature(writer: PdfWriter, meta: DocumentRenderMeta, snapshot: NormalizedSnapshot): void {
  writer.ensureSpace(50);
  writer.cursor += 8;
  const left = writer.marginLeft;
  const right = writer.marginLeft + writer.contentWidth / 2 + 24;
  writer.drawTextAt('Authorised signature / company stamp', left, writer.cursor, { size: 8, color: 0.45 });
  workerLine(writer, left, writer.cursor + 26);
  writer.drawTextAt('AOKING Direct', left, writer.cursor + 38, { size: 8 });
  writer.drawTextAt('Date', right, writer.cursor, { size: 8, color: 0.45 });
  workerLine(writer, right, writer.cursor + 26);
  writer.drawTextAt(formatDocumentDate(meta.issuedAt || snapshot.generatedAt), right, writer.cursor + 38, { size: 8 });
  writer.cursor += 48;
}

function workerLine(writer: PdfWriter, x: number, top: number): void {
  writer.drawLine(x, top, x + 170, top, 0.65, 0.5);
}

function drawPdfLines(writer: PdfWriter, snapshot: NormalizedSnapshot, meta: DocumentRenderMeta): void {
  const docType = meta.docType || snapshot.docType;
  const customs = ['CI', 'PL', 'CUSTOMS'].includes(docType);
  const columns = docType === 'CI' ? CI_COLUMNS : PI_COLUMNS;
  writer.heading(docType === 'CUSTOMS' ? 'GOODS' : 'LINE ITEMS', { size: 9.5, after: 4 });
  if (snapshot.lines.length === 0) {
    writer.drawText('No line items.', { size: 8.5, color: 0.4, after: 6 });
    return;
  }
  const rows = snapshot.lines.map(line => {
    const product = [line.productTitle, line.colorName ? `(${line.colorName})` : ''].filter(Boolean).join(' ');
    if (columns === CI_COLUMNS) {
      return { cells: [line.lineNumber, line.skuCode, product, line.hsCode || '—', line.customsName || '—', line.quantity, line.unitPriceUsd, line.lineTotalUsd] };
    }
    return { cells: [line.lineNumber, line.skuCode, product, line.colorName, line.quantity, line.unitPriceUsd, line.lineTotalUsd] };
  });
  writer.table(columns, rows, { size: 8, headerSize: 7.5, zebra: true });
  if (customs && docType !== 'CUSTOMS') {
    writer.ensureSpace(24);
    writer.drawText(`Total: ${snapshot.totalUsd} (${snapshot.totalCents} cents) · ${snapshot.totalQuantity} unit(s)`, { font: 'F2', size: 9, align: 'right', after: 6 });
  }
}

function drawPdfCartons(writer: PdfWriter, snapshot: NormalizedSnapshot): void {
  writer.heading('PACKING LIST', { size: 9.5, after: 4 });
  if (snapshot.cartons.length === 0) {
    writer.drawText('No packing cartons recorded.', { size: 8.5, color: 0.4, after: 6 });
    return;
  }
  writer.table(
    PL_COLUMNS,
    snapshot.cartons.map(carton => ({
      cells: [
        carton.cartonNo,
        carton.cartonType,
        [carton.lengthCm, carton.widthCm, carton.heightCm].filter(Boolean).join(' x '),
        carton.grossWeightKg,
        carton.netWeightKg,
        carton.cbm,
        carton.shippingMarks,
        carton.itemsSummary,
      ],
    })),
    { size: 7.6, headerSize: 7.2, zebra: true }
  );
  writer.drawText(
    `${snapshot.cartonCount} carton(s) · ${snapshot.cartonQuantity} unit(s) · ${snapshot.totalCbm || '0'} CBM · gross ${snapshot.totalGrossWeight || '0'} kg · net ${snapshot.totalNetWeight || '0'} kg`,
    { font: 'F2', size: 8.5, align: 'right', after: 6 }
  );
}

function drawPdfCustomsTable(writer: PdfWriter, snapshot: NormalizedSnapshot): void {
  writer.heading('CUSTOMS INFORMATION', { size: 9.5, after: 4 });
  if (snapshot.lines.length === 0) {
    writer.drawText('No customs lines.', { size: 8.5, color: 0.4, after: 6 });
    return;
  }
  writer.table(
    CUSTOMS_COLUMNS,
    snapshot.lines.map(line => ({
      cells: [
        line.lineNumber,
        line.skuCode,
        line.customsName || '—',
        line.hsCode || '—',
        line.customsMaterial || '—',
        line.customsOrigin || '—',
        line.customsUnit || '—',
        line.quantity,
        line.customsUsage || '—',
      ],
    })),
    { size: 7.6, headerSize: 7.2, zebra: true }
  );
}

function drawPdfTerms(writer: PdfWriter, snapshot: NormalizedSnapshot): void {
  if (!snapshot.termsText) return;
  writer.heading('TERMS', { size: 9.5, after: 4 });
  writer.drawText(snapshot.termsText, { size: 8.5, after: 8 });
}

function footerText(meta: DocumentRenderMeta, snapshot: NormalizedSnapshot, customsMode: boolean): string {
  if (customsMode) {
    return `AOKING Direct · Customs declaration print · Order ${snapshot.orderNo} · Prepared for declaration; not an automatically filed declaration`;
  }
  return `AOKING Direct · ${docTypeShort(meta.docType || snapshot.docType)} ${meta.documentNo} v${meta.version || snapshot.version} · Order ${snapshot.orderNo} · Snapshot ${(meta.snapshotDigest ?? '').slice(0, 16)}`;
}

/**
 * Renders the print-ready PDF for one document version. The same snapshot and
 * metadata always produce the same layout; `renderDate` only affects the PDF
 * Info dictionary.
 */
export function renderDocumentPdf(snapshotInput: unknown, meta: DocumentRenderMeta): Buffer {
  const snapshot = normalizeSnapshot(snapshotInput);
  const docType = meta.docType || snapshot.docType;
  const isPackingList = docType === 'PL';
  const isCustoms = docType === 'CUSTOMS';
  const includeCustoms = ['CI', 'PL', 'CUSTOMS'].includes(docType);
  const template = renderTemplateContent(snapshot, meta);
  const writer = new PdfWriter({ creationDate: meta.renderDate ?? new Date() });
  drawHeader(writer, snapshot, meta);
  drawDocumentMeta(writer, snapshot, meta);
  drawParties(writer, snapshot);
  drawTemplateText(writer, template.text);
  if (!isPackingList && !isCustoms) drawPdfLines(writer, snapshot, meta);
  if (isPackingList) {
    drawPdfCartons(writer, snapshot);
    drawCustomsSummary(writer, snapshot);
  }
  if (includeCustoms) {
    if (isCustoms) {
      drawPdfLines(writer, snapshot, meta);
      drawPdfCustomsTable(writer, snapshot);
      drawCustomsElements(writer, snapshot);
      drawPdfCartons(writer, snapshot);
      drawCustomsSummary(writer, snapshot);
    } else if (!isPackingList) {
      drawPdfCustomsTable(writer, snapshot);
      drawCustomsElements(writer, snapshot);
    }
  }
  if (!isPackingList && !isCustoms && snapshot.cartons.length > 0) {
    drawCustomsSummary(writer, snapshot);
  }
  drawLogistics(writer, snapshot);
  drawPdfTerms(writer, snapshot);
  drawTotals(writer, snapshot, docTypeShort(docType), isPackingList ? [['Cartons', `${snapshot.cartonCount} · ${snapshot.totalCbm || '0'} CBM`]] : []);
  if (isCustoms || docType === 'CI') drawSignature(writer, meta, snapshot);
  writer.setFooters(footerText(meta, snapshot, isCustoms), 'Page');
  return writer.toBuffer({
    title: `${docTypeShort(docType)} ${meta.documentNo}`,
    author: 'AOKING Direct',
    subject: `Order ${snapshot.orderNo} · ${docTypeShort(docType)} v${meta.version || snapshot.version}`,
    creationDate: meta.renderDate ?? new Date(),
  });
}

/**
 * Print-only customs declaration sheet built from the same snapshot without
 * creating an order_documents version (audited download). Uses docType label
 * `CUSTOMS` and the customs table + packing facts.
 */
export function renderCustomsPrintPdf(snapshotInput: unknown, options: { snapshotDigest?: string; renderDate?: Date } = {}): Buffer {
  // Only peek at orderNo/generatedAt here; pass the RAW snapshot to
  // renderDocumentPdf so it is normalized exactly once (normalizing first
  // would drop nested customs facts, packing cartons and business defaults).
  const preview = normalizeSnapshot(snapshotInput);
  const meta: DocumentRenderMeta = {
    documentNo: `${preview.orderNo}-CUSTOMS`,
    version: 1,
    docType: 'CUSTOMS',
    status: 'PRINT',
    issuedAt: preview.generatedAt,
    snapshotDigest: options.snapshotDigest ?? null,
    renderDate: options.renderDate ?? new Date(),
  };
  return renderDocumentPdf(snapshotInput, meta);
}

/** Safe download filename for a document version. */
export function documentFileName(meta: { documentNo: string; docType?: string }, format: 'pdf' | 'html'): string {
  const base = (meta.documentNo || 'document').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100) || 'document';
  return `${base}.${format}`;
}

/** Builds a standalone HTML page for the print-only customs sheet (not used by default). */
export function renderCustomsPrintHtml(snapshotInput: unknown, snapshotDigest?: string | null): string {
  const preview = normalizeSnapshot(snapshotInput);
  return renderDocumentHtml(snapshotInput, {
    documentNo: `${preview.orderNo}-CUSTOMS`,
    version: 1,
    docType: 'CUSTOMS',
    status: 'PRINT',
    issuedAt: preview.generatedAt,
    snapshotDigest: snapshotDigest ?? null,
  });
}
