/**
 * P26 controlled template variable interpolation.
 *
 * Template versions may use a deliberately small, declarative syntax:
 *   - scalar variables:  {{orderNo}}  {{companyName}}  {{totalUsd}} ...
 *   - repeating blocks:  {{#lines}} ... {{/lines}}   {{#cartons}} ... {{/cartons}}
 * inside a block only that block's row fields (plus nothing else) are visible.
 *
 * There is NO expression language, no helpers, no property access, no nested
 * blocks, no raw/unescaped output and no partials. Unknown variables, unknown
 * tags, expressions (`{{orderNo + 1}}`), property paths (`{{order.total}}`),
 * filter pipes, unclosed blocks and triple braces are rejected when a template
 * version is created (`validateTemplateBody`) and defensively at render time.
 *
 * Values are HTML-escaped for the HTML export and inserted in a single pass,
 * so a value containing `{{orderNo}}` or `<script>` is rendered literally /
 * escaped and is never re-interpreted as template or markup. The template body
 * itself is admin-authored and additionally rejected if it contains active
 * content (`<script>`, `<iframe>`, `<style>`, event handlers, `javascript:`
 * URLs, etc.). The PDF export converts the sanitized HTML fragment to text.
 */

export const TEMPLATE_SCALAR_VARS = [
  // Document / order identity
  'orderId',
  'orderNo',
  'documentNo',
  'docType',
  'docTypeLabel',
  'version',
  'issueDate',
  'generatedAt',
  'status',
  'issuedBy',
  'issuedAt',
  // Customer / parties
  'companyName',
  'companyCode',
  'customerName',
  'destinationCountry',
  'shippingMethod',
  // Totals
  'currency',
  'totalCents',
  'totalUsd',
  'totalQuantity',
  'lineCount',
  'cartonCount',
  'totalCartons',
  'totalCbm',
  'totalGrossWeightKg',
  'totalNetWeightKg',
  // Business defaults
  'exporterName',
  'exporterAddress',
  'notifyParty',
  'bankReference',
  'defaultTerms',
  'terms',
  'buyerReference',
  // Packing / logistics
  'shippingMarks',
  'carrier',
  'forwarder',
  'trackingNo',
  'trackingUrl',
  'etaDate',
  'promisedShipDate',
] as const;

export const TEMPLATE_LINE_FIELDS = [
  'lineNumber',
  'skuCode',
  'productCode',
  'productTitle',
  'colorName',
  'quantity',
  'unitPriceCents',
  'unitPriceUsd',
  'lineTotalCents',
  'lineTotalUsd',
  'hsCode',
  'customsName',
  'customsMaterial',
  'customsOrigin',
  'customsUnit',
  'customsUsage',
  'customsElements',
] as const;

export const TEMPLATE_CARTON_FIELDS = [
  'cartonNo',
  'cartonType',
  'status',
  'lengthCm',
  'widthCm',
  'heightCm',
  'grossWeightKg',
  'netWeightKg',
  'measuredWeightKg',
  'cbm',
  'shippingMarks',
  'itemsSummary',
  'quantity',
] as const;

export const TEMPLATE_BLOCKS = ['lines', 'cartons'] as const;
export type TemplateBlockName = (typeof TEMPLATE_BLOCKS)[number];

const SCALAR_SET = new Set<string>(TEMPLATE_SCALAR_VARS);
const BLOCK_FIELD_SETS: Record<TemplateBlockName, Set<string>> = {
  lines: new Set<string>(TEMPLATE_LINE_FIELDS),
  cartons: new Set<string>(TEMPLATE_CARTON_FIELDS),
};

export const MAX_TEMPLATE_TOKENS = 1200;
export const MAX_TEMPLATE_ROWS = 500;
export const MAX_TEMPLATE_BODY_LENGTH = 200_000;

/** Active-content patterns rejected in admin-authored template bodies. */
const DANGEROUS_TEMPLATE_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /<\s*script\b/i, reason: 'script tags are not allowed' },
  { pattern: /<\s*iframe\b/i, reason: 'iframe tags are not allowed' },
  { pattern: /<\s*object\b/i, reason: 'object tags are not allowed' },
  { pattern: /<\s*embed\b/i, reason: 'embed tags are not allowed' },
  { pattern: /<\s*form\b/i, reason: 'form tags are not allowed' },
  { pattern: /<\s*input\b/i, reason: 'input tags are not allowed' },
  { pattern: /<\s*button\b/i, reason: 'button tags are not allowed' },
  { pattern: /<\s*link\b/i, reason: 'link tags are not allowed' },
  { pattern: /<\s*meta\b/i, reason: 'meta tags are not allowed' },
  { pattern: /<\s*base\b/i, reason: 'base tags are not allowed' },
  { pattern: /<\s*svg\b/i, reason: 'svg tags are not allowed' },
  { pattern: /<\s*math\b/i, reason: 'math tags are not allowed' },
  { pattern: /<\s*style\b/i, reason: 'style tags are not allowed' },
  { pattern: /<\s*html\b/i, reason: 'html/head/body wrappers are not allowed in a template fragment' },
  { pattern: /<\s*head\b/i, reason: 'html/head/body wrappers are not allowed in a template fragment' },
  { pattern: /<\s*body\b/i, reason: 'html/head/body wrappers are not allowed in a template fragment' },
  { pattern: /<\s*!doctype\b/i, reason: 'doctype declarations are not allowed in a template fragment' },
  { pattern: /\son[a-z]+\s*=/i, reason: 'inline event handlers are not allowed' },
  { pattern: /javascript\s*:/i, reason: 'javascript: URLs are not allowed' },
  { pattern: /data\s*:\s*text\/html/i, reason: 'data: HTML URLs are not allowed' },
];

export class TemplateBodyError extends Error {
  readonly code: 'invalid_template_body';

  constructor(message: string) {
    super(message);
    this.name = 'TemplateBodyError';
    this.code = 'invalid_template_body';
  }
}

export interface ParsedTemplateNode {
  kind: 'text' | 'var' | 'block';
  text?: string;
  name?: string;
  block?: TemplateBlockName;
  children?: ParsedTemplateNode[];
}

interface Token {
  kind: 'text' | 'open' | 'close' | 'var';
  value: string;
  raw: string;
}

function tokenize(body: string): Token[] {
  const tokens: Token[] = [];
  let cursor = 0;
  while (cursor < body.length) {
    const start = body.indexOf('{{', cursor);
    if (start === -1) {
      tokens.push({ kind: 'text', value: body.slice(cursor), raw: '' });
      break;
    }
    if (start > cursor) tokens.push({ kind: 'text', value: body.slice(cursor, start), raw: '' });
    if (body.startsWith('{{{', start)) {
      throw new TemplateBodyError('Triple braces (raw output) are not allowed; use {{variable}}.');
    }
    const end = body.indexOf('}}', start + 2);
    if (end === -1) throw new TemplateBodyError('Unclosed template token: missing "}}".');
    const inner = body.slice(start + 2, end);
    if (inner.includes('{') || inner.includes('}')) {
      throw new TemplateBodyError('Nested or malformed braces are not allowed in a template token.');
    }
    const trimmed = inner.trim();
    if (!trimmed) throw new TemplateBodyError('Empty template token is not allowed.');
    if (trimmed.length > 80) throw new TemplateBodyError('Template token is too long.');
    if (trimmed.startsWith('#')) {
      tokens.push({ kind: 'open', value: trimmed.slice(1).trim(), raw: `{{${inner}}}` });
    } else if (trimmed.startsWith('/')) {
      tokens.push({ kind: 'close', value: trimmed.slice(1).trim(), raw: `{{${inner}}}` });
    } else {
      tokens.push({ kind: 'var', value: trimmed, raw: `{{${inner}}}` });
    }
    cursor = end + 2;
  }
  return tokens;
}

const IDENTIFIER_RE = /^[A-Za-z][A-Za-z0-9]*$/;

/**
 * Parses and validates a template body. Throws `TemplateBodyError` with a
 * human-readable reason (never echoing business data) on any unsupported
 * construct. Returns the parsed tree on success.
 */
export function parseTemplateBody(body: string): ParsedTemplateNode[] {
  if (typeof body !== 'string') throw new TemplateBodyError('Template body must be text.');
  if (body.length === 0) throw new TemplateBodyError('Template body is empty.');
  if (body.length > MAX_TEMPLATE_BODY_LENGTH) {
    throw new TemplateBodyError(`Template body exceeds ${MAX_TEMPLATE_BODY_LENGTH} characters.`);
  }
  for (const { pattern, reason } of DANGEROUS_TEMPLATE_PATTERNS) {
    if (pattern.test(body)) throw new TemplateBodyError(`Template body rejected: ${reason}.`);
  }
  const tokens = tokenize(body);
  if (tokens.filter(token => token.kind !== 'text').length > MAX_TEMPLATE_TOKENS) {
    throw new TemplateBodyError(`Template body exceeds ${MAX_TEMPLATE_TOKENS} tokens.`);
  }
  const root: ParsedTemplateNode[] = [];
  let currentBlock: { name: TemplateBlockName; children: ParsedTemplateNode[] } | null = null;
  let nodeCount = 0;
  for (const token of tokens) {
    if (token.kind === 'text') {
      if (token.value) {
        (currentBlock ? currentBlock.children : root).push({ kind: 'text', text: token.value });
        nodeCount += 1;
      }
      continue;
    }
    if (token.kind === 'open') {
      if (currentBlock) throw new TemplateBodyError('Nested template blocks are not allowed.');
      if (!(TEMPLATE_BLOCKS as readonly string[]).includes(token.value)) {
        throw new TemplateBodyError(
          `Unknown block "${token.value}"; allowed blocks are {{#lines}} and {{#cartons}}. Conditions and loops are not supported.`
        );
      }
      currentBlock = { name: token.value as TemplateBlockName, children: [] };
      continue;
    }
    if (token.kind === 'close') {
      if (!currentBlock) throw new TemplateBodyError(`Unexpected closing block {{/${token.value}}}.`);
      if (currentBlock.name !== token.value) {
        throw new TemplateBodyError(`Mismatched template block: expected {{/${currentBlock.name}}}, found {{/${token.value}}}.`);
      }
      root.push({ kind: 'block', block: currentBlock.name, children: currentBlock.children });
      currentBlock = null;
      nodeCount += 1;
      continue;
    }
    // Variable reference.
    const name = token.value;
    if (!IDENTIFIER_RE.test(name)) {
      throw new TemplateBodyError(
        `Invalid variable "${name}"; only plain variable names like {{orderNo}} are allowed (no expressions, filters or property paths).`
      );
    }
    if (currentBlock) {
      if (!BLOCK_FIELD_SETS[currentBlock.name].has(name)) {
        throw new TemplateBodyError(
          `Unknown variable "{{${name}}}" inside {{#${currentBlock.name}}}; allowed fields: ${[...BLOCK_FIELD_SETS[currentBlock.name]].join(', ')}.`
        );
      }
      currentBlock.children.push({ kind: 'var', name });
    } else {
      if (!SCALAR_SET.has(name)) {
        throw new TemplateBodyError(
          `Unknown template variable "{{${name}}}". Allowed scalar variables: ${TEMPLATE_SCALAR_VARS.join(', ')}.`
        );
      }
      root.push({ kind: 'var', name });
    }
    nodeCount += 1;
    if (nodeCount > MAX_TEMPLATE_TOKENS * 3) throw new TemplateBodyError('Template body is too complex.');
  }
  if (currentBlock) {
    throw new TemplateBodyError(`Unclosed template block {{#${currentBlock.name}}}; add {{/${currentBlock.name}}}.`);
  }
  return root;
}

/** Validates a template body without rendering it. */
export function validateTemplateBody(body: string): { valid: true } | { valid: false; message: string } {
  try {
    parseTemplateBody(body);
    return { valid: true };
  } catch (error) {
    if (error instanceof TemplateBodyError) return { valid: false, message: error.message };
    throw error;
  }
}

export interface TemplateContext {
  vars: Record<string, string | number | null | undefined>;
  blocks: {
    lines: Array<Record<string, string | number | null | undefined>>;
    cartons: Array<Record<string, string | number | null | undefined>>;
  };
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function scalarToText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

type RowBag = Record<string, string | number | null | undefined>;

function renderNodesHtml(
  nodes: ParsedTemplateNode[],
  vars: RowBag,
  blocks: TemplateContext['blocks']
): string {
  let out = '';
  for (const node of nodes) {
    if (node.kind === 'text') {
      out += node.text ?? '';
    } else if (node.kind === 'var') {
      out += escapeHtml(scalarToText(vars[node.name ?? '']));
    } else if (node.kind === 'block') {
      const rows = node.block === 'lines' ? blocks.lines : blocks.cartons;
      for (const row of rows.slice(0, MAX_TEMPLATE_ROWS)) {
        // Blocks cannot nest (rejected at parse time); row fields are the only
        // variables visible inside the block, so globals are not merged in.
        out += renderNodesHtml(node.children ?? [], row, blocks);
      }
    }
  }
  return out;
}

const ENTITY_MAP: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** Converts the sanitized, interpolated HTML fragment into plain text for PDFs. */
export function htmlFragmentToText(html: string): string {
  let text = html;
  text = text.replace(/<\s*br\s*\/?\s*>/gi, '\n');
  text = text.replace(/<\s*li\b[^>]*>/gi, '\n- ');
  text = text.replace(/<\s*\/\s*(p|div|h[1-6]|tr|li|ul|ol|table|thead|tbody|section|article)\s*>/gi, '\n');
  text = text.replace(/<\s*\/\s*(td|th)\s*>/gi, ' | ');
  text = text.replace(/<\s*(td|th)\b[^>]*>/gi, '');
  text = text.replace(/<\s*hr\s*\/?\s*>/gi, '\n----------------------------------------\n');
  text = text.replace(/<[^>]*>/g, '');
  text = text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(Math.min(0x10ffff, code)) : match;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(Math.min(0x10ffff, code)) : match;
    }
    return ENTITY_MAP[entity.toLowerCase()] ?? match;
  });
  text = text
    .split('\n')
    .map(line => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n');
  text = text.replace(/\n{3,}/g, '\n\n');
  return text.trim();
}

export interface RenderedTemplate {
  html: string;
  text: string;
  usedVariables: string[];
}

/**
 * Renders a validated template body in one pass. Values are escaped before
 * insertion and never re-scanned, so template injection via business data is
 * impossible.
 */
export function renderTemplateBody(body: string, context: TemplateContext): RenderedTemplate {
  const nodes = parseTemplateBody(body);
  const usedVariables = new Set<string>();
  const collect = (list: ParsedTemplateNode[]): void => {
    for (const node of list) {
      if (node.kind === 'var') usedVariables.add(node.name ?? '');
      else if (node.kind === 'block') collect(node.children ?? []);
    }
  };
  collect(nodes);
  const blocks = { lines: context.blocks.lines ?? [], cartons: context.blocks.cartons ?? [] };
  const html = renderNodesHtml(nodes, context.vars, blocks);
  return { html, text: htmlFragmentToText(html), usedVariables: [...usedVariables].sort() };
}

/** Validates a template body and returns its variable usage summary. */
export function inspectTemplateBody(body: string): {
  valid: boolean;
  message?: string;
  usedVariables?: string[];
  blocks?: string[];
} {
  try {
    const nodes = parseTemplateBody(body);
    const used = new Set<string>();
    const blocks = new Set<string>();
    const walk = (list: ParsedTemplateNode[]): void => {
      for (const node of list) {
        if (node.kind === 'var') used.add(node.name ?? '');
        else if (node.kind === 'block') {
          blocks.add(node.block ?? '');
          walk(node.children ?? []);
        }
      }
    };
    walk(nodes);
    return { valid: true, usedVariables: [...used].sort(), blocks: [...blocks].sort() };
  } catch (error) {
    if (error instanceof TemplateBodyError) return { valid: false, message: error.message };
    throw error;
  }
}
