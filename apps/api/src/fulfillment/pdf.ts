/**
 * Dependency-free PDF 1.4 writer for P26 formal documents.
 *
 * Why not a library / headless browser: the API image has no PDF dependency
 * and we explicitly do not ship Chromium. This module writes a small, valid
 * PDF using the 14 standard Type 1 fonts (Helvetica / Helvetica-Bold /
 * Courier, WinAnsiEncoding) with a top-down layout cursor, automatic word
 * wrap, table pagination (repeated header rows) and page footers.
 *
 * Encoding boundary: standard PDF fonts cover WinAnsi (Latin-1 + common
 * typographic punctuation). Non-Latin characters (e.g. CJK company names)
 * cannot be represented by these built-in fonts and are rendered as `?` in
 * the PDF; the HTML export of the same snapshot keeps full Unicode. English
 * product/customs fields (`title_en`, `customs_name_en`) are used for PDFs
 * wherever available. This limitation is documented in the P26 report.
 *
 * Content streams are uncompressed on purpose: the PDFs stay small (a few
 * dozen KB), are deterministic for the same inputs, and their text is easy to
 * audit/extract in tests. Never embed raw user input into operators: every
 * literal passes `pdfText` + `pdfEscape`.
 */

export const A4_WIDTH = 595.28;
export const A4_HEIGHT = 841.89;

export type PdfFont = 'F1' | 'F2' | 'F3';
const FONT_NAMES: Record<PdfFont, string> = {
  F1: 'Helvetica',
  F2: 'Helvetica-Bold',
  F3: 'Courier',
};

/** Extra WinAnsi mappings for common typographic characters. */
const WINANSI_EXTRA: Record<string, number> = {
  '\u20ac': 0x80,
  '\u201a': 0x82,
  '\u0192': 0x83,
  '\u201e': 0x84,
  '\u2026': 0x85,
  '\u2020': 0x86,
  '\u2021': 0x87,
  '\u02c6': 0x88,
  '\u2030': 0x89,
  '\u0160': 0x8a,
  '\u2039': 0x8b,
  '\u0152': 0x8c,
  '\u017d': 0x8e,
  '\u2018': 0x91,
  '\u2019': 0x92,
  '\u201c': 0x93,
  '\u201d': 0x94,
  '\u2022': 0x95,
  '\u2013': 0x96,
  '\u2014': 0x97,
  '\u02dc': 0x98,
  '\u2122': 0x99,
  '\u0161': 0x9a,
  '\u203a': 0x9b,
  '\u0153': 0x9c,
  '\u017e': 0x9e,
  '\u0178': 0x9f,
};

/**
 * Converts arbitrary text to a WinAnsi-safe single-line string. Unsupported
 * glyphs become `?`; control characters are dropped; explicit line breaks are
 * handled by the layout layer (never by raw PDF strings).
 */
export function pdfText(input: string): string {
  const source = typeof input === 'string' ? input.normalize('NFC') : '';
  let out = '';
  for (const ch of source) {
    const code = ch.codePointAt(0)!;
    if (code === 9 || code === 10 || code === 13) {
      out += ' ';
      continue;
    }
    if (code < 32 || code === 127) continue;
    if (code >= 32 && code <= 126) {
      out += ch;
      continue;
    }
    const mapped = WINANSI_EXTRA[ch];
    if (mapped !== undefined) {
      out += String.fromCharCode(mapped);
      continue;
    }
    if (code >= 160 && code <= 255) {
      out += ch;
      continue;
    }
    out += '?';
  }
  return out;
}

/** Escapes an already WinAnsi-safe text run for a PDF literal string `(...)`. */
export function pdfEscape(input: string): string {
  return input.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

/**
 * Approximate Helvetica/Courier glyph widths (AFM units / 1000). Accurate
 * enough for wrapping and right alignment; deliberately conservative so text
 * never overflows a table cell.
 */
const CHAR_WIDTHS: Record<string, number> = {
  ' ': 278,
  '!': 278,
  '"': 355,
  '#': 556,
  $: 556,
  '%': 889,
  '&': 667,
  "'": 191,
  '(': 333,
  ')': 333,
  '*': 389,
  '+': 584,
  ',': 278,
  '-': 333,
  '.': 278,
  '/': 278,
  ':': 278,
  ';': 278,
  '<': 584,
  '=': 584,
  '>': 584,
  '?': 556,
  '@': 1015,
  '[': 278,
  '\\': 278,
  ']': 278,
  '^': 469,
  _: 556,
  '`': 333,
  '{': 334,
  '|': 260,
  '}': 334,
  '~': 584,
};

export function textWidth(text: string, font: PdfFont, size: number): number {
  const safe = pdfText(text);
  if (font === 'F3') return safe.length * size * 0.6;
  let units = 0;
  for (const ch of safe) {
    const code = ch.charCodeAt(0);
    if (code >= 48 && code <= 57) units += 556;
    else if (code >= 65 && code <= 90) units += code === 87 ? 944 : code === 77 ? 833 : 667;
    else if (code >= 97 && code <= 122) units += code === 105 || code === 108 ? 222 : code === 109 ? 833 : code === 119 ? 722 : 556;
    else units += CHAR_WIDTHS[ch] ?? 556;
  }
  return (units / 1000) * size;
}

export interface WrapOptions {
  font?: PdfFont;
  size?: number;
}

/** Word-wraps text to `maxWidth`; explicit newlines and long tokens are kept. */
export function wrapText(text: string, maxWidth: number, options: WrapOptions = {}): string[] {
  const font = options.font ?? 'F1';
  const size = options.size ?? 9;
  const limit = Math.max(8, maxWidth);
  const lines: string[] = [];
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const normalized = rawLine.replace(/\t/g, '  ');
    if (!normalized.trim()) {
      lines.push('');
      continue;
    }
    const words = normalized.trim().split(/\s+/);
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (textWidth(candidate, font, size) <= limit) {
        current = candidate;
        continue;
      }
      if (current) {
        lines.push(current);
        current = '';
      }
      if (textWidth(word, font, size) <= limit) {
        current = word;
        continue;
      }
      // Break an over-long token character by character.
      let chunk = '';
      for (const ch of word) {
        if (chunk && textWidth(chunk + ch, font, size) > limit) {
          lines.push(chunk);
          chunk = ch;
        } else {
          chunk += ch;
        }
      }
      current = chunk;
    }
    if (current || words.length === 0) lines.push(current);
  }
  return lines.length > 0 ? lines : [''];
}

export interface PdfMeta {
  title?: string;
  author?: string;
  subject?: string;
  creationDate?: Date;
}

interface PageState {
  ops: string[];
}

export type PdfAlign = 'left' | 'right' | 'center';

export interface TextOptions {
  font?: PdfFont;
  size?: number;
  color?: number;
  align?: PdfAlign;
}

export interface TableColumn {
  header: string;
  width: number;
  align?: PdfAlign;
  font?: PdfFont;
}

export interface TableRow {
  cells: Array<string | number | null | undefined>;
  bold?: boolean;
  muted?: boolean;
  /** Optional fixed height override (min height). */
  minHeight?: number;
}

export interface TableOptions {
  font?: PdfFont;
  size?: number;
  headerSize?: number;
  paddingX?: number;
  paddingY?: number;
  leading?: number;
  minRowHeight?: number;
  zebra?: boolean;
  headerBackground?: number;
}

/**
 * Top-down PDF layout writer. Coordinates are in points from the top-left of
 * an A4 portrait page; the first page is created by the constructor.
 */
export class PdfWriter {
  readonly width: number;
  readonly height: number;
  readonly marginLeft: number;
  readonly marginRight: number;
  readonly marginTop: number;
  readonly marginBottom: number;
  private pages: PageState[] = [];
  private pageIndex = 0;
  cursor = 0;
  private readonly creationDate: Date;

  constructor(
    options: {
      width?: number;
      height?: number;
      marginLeft?: number;
      marginRight?: number;
      marginTop?: number;
      marginBottom?: number;
      creationDate?: Date;
    } = {}
  ) {
    this.width = options.width ?? A4_WIDTH;
    this.height = options.height ?? A4_HEIGHT;
    this.marginLeft = options.marginLeft ?? 40;
    this.marginRight = options.marginRight ?? 40;
    this.marginTop = options.marginTop ?? 40;
    this.marginBottom = options.marginBottom ?? 46;
    this.creationDate = options.creationDate ?? new Date();
    this.addPage();
  }

  get contentWidth(): number {
    return this.width - this.marginLeft - this.marginRight;
  }

  get pageCount(): number {
    return this.pages.length;
  }

  get currentPage(): number {
    return this.pageIndex;
  }

  get y(): number {
    return this.cursor;
  }

  set y(value: number) {
    this.cursor = value;
  }

  get bottomLimit(): number {
    return this.height - this.marginBottom;
  }

  addPage(): void {
    this.pages.push({ ops: [] });
    this.pageIndex = this.pages.length - 1;
    this.cursor = this.marginTop;
  }

  /** Starts a new page when `needed` points do not fit on the current page. */
  ensureSpace(needed: number): void {
    if (this.cursor + needed > this.bottomLimit) this.addPage();
  }

  private paint(color: number, stroke = false): string {
    const safe = Math.max(0, Math.min(1, color)).toFixed(2);
    return stroke ? `${safe} ${safe} ${safe} RG` : `${safe} ${safe} ${safe} rg`;
  }

  private emit(op: string): void {
    this.pages[this.pageIndex].ops.push(op);
  }

  private baselinePdfY(top: number): number {
    return this.height - top;
  }

  /** Draws a single line of text with its baseline at `top` (from page top). */
  drawTextAt(
    text: string,
    x: number,
    top: number,
    options: TextOptions & { maxWidth?: number } = {}
  ): number {
    const font = options.font ?? 'F1';
    const size = options.size ?? 9;
    const align = options.align ?? 'left';
    const safe = pdfText(text);
    if (!safe) return 0;
    const width = textWidth(text, font, size);
    let drawX = x;
    if (align === 'right') drawX = x - width;
    else if (align === 'center') drawX = x - width / 2;
    const y = this.baselinePdfY(top);
    const parts: string[] = ['BT', `/${font} ${size.toFixed(2)} Tf`, this.paint(options.color ?? 0), `1 0 0 1 ${drawX.toFixed(2)} ${y.toFixed(2)} Tm`, `(${pdfEscape(safe)}) Tj`, 'ET'];
    this.emit(parts.join(' '));
    return width;
  }

  /** Draws wrapped text at x, advancing the cursor. Returns the drawn height. */
  drawText(
    text: string,
    options: TextOptions & { x?: number; maxWidth?: number; leading?: number; after?: number } = {}
  ): number {
    const font = options.font ?? 'F1';
    const size = options.size ?? 9;
    const x = options.x ?? this.marginLeft;
    const maxWidth = options.maxWidth ?? this.width - x - this.marginRight;
    const leading = options.leading ?? size * 1.35;
    const lines = wrapText(text, maxWidth, { font, size });
    for (const line of lines) {
      this.ensureSpace(leading);
      this.drawTextAt(line, x, this.cursor + size, { font, size, color: options.color, align: options.align });
      this.cursor += leading;
    }
    this.cursor += options.after ?? 0;
    return lines.length * leading + (options.after ?? 0);
  }

  /** Draws a horizontal rule at the current cursor. */
  rule(options: { color?: number; width?: number; after?: number } = {}): void {
    this.ensureSpace(8);
    const y = this.baselinePdfY(this.cursor + 2);
    this.emit(
      `q ${this.paint(options.color ?? 0.78, true)} ${(options.width ?? 0.6).toFixed(2)} w ${this.marginLeft.toFixed(2)} ${y.toFixed(2)} m ${(this.width - this.marginRight).toFixed(2)} ${y.toFixed(2)} l S Q`
    );
    this.cursor += 4 + (options.after ?? 4);
  }

  /** Draws a straight line between two top-down points (public helper). */
  drawLine(x1: number, top1: number, x2: number, top2: number, color = 0.65, lineWidth = 0.5): void {
    this.strokeLine(x1, top1, x2, top2, color, lineWidth);
  }

  private fillRect(x: number, top: number, width: number, height: number, gray: number): void {
    const y = this.height - top - height;
    this.emit(`q ${this.paint(gray)} ${x.toFixed(2)} ${y.toFixed(2)} ${width.toFixed(2)} ${height.toFixed(2)} re f Q`);
  }

  private strokeLine(x1: number, top1: number, x2: number, top2: number, color = 0.8, lineWidth = 0.5): void {
    this.emit(
      `q ${this.paint(color, true)} ${lineWidth.toFixed(2)} w ${x1.toFixed(2)} ${this.baselinePdfY(top1).toFixed(2)} m ${x2.toFixed(2)} ${this.baselinePdfY(top2).toFixed(2)} l S Q`
    );
  }

  /** Draws a heading at the current cursor. */
  heading(text: string, options: { size?: number; after?: number; color?: number } = {}): void {
    const size = options.size ?? 12;
    this.ensureSpace(size * 1.5);
    this.drawText(text, { font: 'F2', size, color: options.color ?? 0, after: options.after ?? 6 });
  }

  /** Draws a muted small section label. */
  sectionLabel(text: string): void {
    this.ensureSpace(16);
    this.drawText(text, { font: 'F2', size: 8.5, color: 0.35, after: 2 });
  }

  /** Two-column key/value grid (labels muted, values normal). */
  keyValues(
    pairs: Array<[string, string]>,
    options: { columns?: 1 | 2; labelWidth?: number; valueWidth?: number; size?: number; gap?: number } = {}
  ): void {
    const columns = options.columns ?? 2;
    const size = options.size ?? 8.5;
    const gap = options.gap ?? 14;
    const colWidth = (this.contentWidth - gap * (columns - 1)) / columns;
    const labelWidth = options.labelWidth ?? Math.min(88, colWidth * 0.34);
    const valueWidth = options.valueWidth ?? colWidth - labelWidth;
    const leading = size * 1.35;
    const rows: Array<Array<[string, string]>> = [];
    for (let index = 0; index < pairs.length; index += columns) {
      rows.push(pairs.slice(index, index + columns));
    }
    for (const row of rows) {
      const wrapped = row.map(([label, value]) => ({
        label,
        labelLines: wrapText(label, labelWidth, { font: 'F1', size }),
        valueLines: wrapText(value ?? '', valueWidth, { font: 'F1', size }),
      }));
      const lineCount = Math.max(1, ...wrapped.map(cell => Math.max(cell.labelLines.length, cell.valueLines.length)));
      const height = lineCount * leading + 3;
      this.ensureSpace(height);
      for (let col = 0; col < row.length; col += 1) {
        const x = this.marginLeft + col * (colWidth + gap);
        const cell = wrapped[col];
        for (let line = 0; line < cell.labelLines.length; line += 1) {
          this.drawTextAt(cell.labelLines[line], x, this.cursor + size + line * leading, { font: 'F1', size, color: 0.35 });
        }
        for (let line = 0; line < cell.valueLines.length; line += 1) {
          this.drawTextAt(cell.valueLines[line], x + labelWidth, this.cursor + size + line * leading, { font: 'F1', size });
        }
      }
      this.cursor += height;
    }
  }

  /**
   * Draws a table at the current cursor with header repetition across pages
   * and per-cell wrapping. Column widths are points and should sum to
   * `contentWidth` (any remainder stays as right padding).
   */
  table(columns: TableColumn[], rows: TableRow[], options: TableOptions = {}): void {
    const font = options.font ?? 'F1';
    const size = options.size ?? 8.5;
    const headerSize = options.headerSize ?? 8;
    const paddingX = options.paddingX ?? 4;
    const paddingY = options.paddingY ?? 3;
    const leading = options.leading ?? size * 1.3;
    const minRowHeight = options.minRowHeight ?? size + paddingY * 2;
    const headerHeight = headerSize + paddingY * 2;
    const totalWidth = columns.reduce((sum, column) => sum + column.width, 0);
    const drawHeader = () => {
      this.ensureSpace(headerHeight + minRowHeight);
      const headerTop = this.cursor;
      this.fillRect(this.marginLeft, headerTop, totalWidth, headerHeight, options.headerBackground ?? 0.92);
      let x = this.marginLeft;
      for (const column of columns) {
        const align = column.align ?? 'left';
        const anchor = align === 'right' ? x + column.width - paddingX : align === 'center' ? x + column.width / 2 : x + paddingX;
        this.drawTextAt(column.header, anchor, headerTop + paddingY + headerSize, { font: 'F2', size: headerSize, align });
        x += column.width;
      }
      this.cursor = headerTop + headerHeight;
    };
    drawHeader();
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
      const row = rows[rowIndex];
      const cells = columns.map((column, index) => {
        const raw = row.cells[index];
        return wrapText(raw === null || raw === undefined ? '' : String(raw), Math.max(6, column.width - paddingX * 2), {
          font: row.bold ? 'F2' : column.font ?? font,
          size,
        });
      });
      const lineCount = Math.max(1, ...cells.map(lines => lines.length));
      const height = Math.max(row.minHeight ?? 0, lineCount * leading + paddingY * 2, minRowHeight);
      if (this.cursor + height > this.bottomLimit) {
        this.addPage();
        drawHeader();
      }
      const top = this.cursor;
      if (options.zebra && rowIndex % 2 === 1) {
        this.fillRect(this.marginLeft, top, totalWidth, height, 0.975);
      }
      let x = this.marginLeft;
      for (let index = 0; index < columns.length; index += 1) {
        const column = columns[index];
        const align = column.align ?? 'left';
        const anchor = align === 'right' ? x + column.width - paddingX : align === 'center' ? x + column.width / 2 : x + paddingX;
        const lines = cells[index];
        for (let line = 0; line < lines.length; line += 1) {
          this.drawTextAt(lines[line], anchor, top + paddingY + size + line * leading, {
            font: row.bold ? 'F2' : column.font ?? font,
            size,
            align,
            color: row.muted ? 0.4 : 0,
          });
        }
        x += column.width;
      }
      this.strokeLine(this.marginLeft, top + height, this.marginLeft + totalWidth, top + height, 0.88, 0.4);
      this.cursor = top + height;
    }
    this.cursor += 6;
  }

  /** Adds a right/left footer line to every page before serialization. */
  setFooters(left: string, right?: string): void {
    const size = 7.5;
    const yTop = this.height - 26;
    for (let index = 0; index < this.pages.length; index += 1) {
      const pageNumber = index + 1;
      const current = this.pages[index];
      const savedOps = current.ops;
      current.ops = [];
      this.pageIndex = index;
      this.drawTextAt(left, this.marginLeft, yTop, { size, color: 0.45 });
      const rightText = `${right ? `${right} · ` : ''}Page ${pageNumber} of ${this.pages.length}`;
      this.drawTextAt(rightText, this.width - this.marginRight, yTop, { size, color: 0.45, align: 'right' });
      const footerOps = current.ops;
      current.ops = savedOps.concat(footerOps);
    }
  }

  private pdfDate(date: Date): string {
    const pad = (value: number) => String(value).padStart(2, '0');
    return `D:${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
  }

  /** Serializes the document to a valid PDF 1.4 byte stream. */
  toBuffer(meta: PdfMeta = {}): Buffer {
    const objects: string[] = [];
    const addObject = (body: string): number => {
      objects.push(body);
      return objects.length;
    };
    // Reserve ids 1 (catalog) and 2 (pages) so pages can reference them.
    const catalogId = 1;
    const pagesId = 2;
    objects.push('', '');
    const fontIds: Record<PdfFont, number> = { F1: 0, F2: 0, F3: 0 };
    for (const font of ['F1', 'F2', 'F3'] as PdfFont[]) {
      fontIds[font] = addObject(
        `<< /Type /Font /Subtype /Type1 /BaseFont /${FONT_NAMES[font]} /Encoding /WinAnsiEncoding >>`
      );
    }
    const pageIds: number[] = [];
    for (const page of this.pages) {
      const content = `${page.ops.join('\n')}\n`;
      const contentId = addObject(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}endstream`);
      const pageId = addObject(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${this.width.toFixed(2)} ${this.height.toFixed(2)}] /Resources << /Font << /F1 ${fontIds.F1} 0 R /F2 ${fontIds.F2} 0 R /F3 ${fontIds.F3} 0 R >> >> /Contents ${contentId} 0 R >>`
      );
      pageIds.push(pageId);
    }
    const infoParts: string[] = ['/Producer (AOKING Direct API)'];
    if (meta.title) infoParts.push(`/Title (${pdfEscape(meta.title)})`);
    if (meta.author) infoParts.push(`/Author (${pdfEscape(meta.author)})`);
    if (meta.subject) infoParts.push(`/Subject (${pdfEscape(meta.subject)})`);
    infoParts.push(`/CreationDate (${this.pdfDate(meta.creationDate ?? this.creationDate)})`);
    const infoId = addObject(`<< ${infoParts.join(' ')} >>`);
    objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
    objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

    const header = '%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n';
    let body = header;
    const offsets: number[] = [0];
    for (let index = 0; index < objects.length; index += 1) {
      offsets.push(body.length);
      body += `${index + 1} 0 obj\n${objects[index]}\nendobj\n`;
    }
    const xrefOffset = body.length;
    let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (let index = 1; index <= objects.length; index += 1) {
      xref += `${String(offsets[index]).padStart(10, '0')} 00000 n \n`;
    }
    const trailer = `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
    return Buffer.from(body + xref + trailer, 'latin1');
  }
}

const WINANSI_REVERSE: Record<number, string> = Object.fromEntries(
  Object.entries(WINANSI_EXTRA).map(([ch, code]) => [code, ch])
);

/** Decodes a WinAnsi byte string (0-255) back to Unicode for text extraction. */
export function winAnsiToUnicode(input: string): string {
  let out = '';
  for (const ch of input) {
    const code = ch.charCodeAt(0);
    if (code >= 0x80 && code <= 0x9f && WINANSI_REVERSE[code]) {
      out += WINANSI_REVERSE[code];
    } else if (code <= 0xff) {
      out += String.fromCharCode(code);
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Validates the structural invariants of a PDF produced by this module (used
 * by tests and export guards): header, xref table offsets, page tree and EOF.
 */
export function inspectPdf(buffer: Buffer): {
  valid: boolean;
  pageCount: number;
  text: string;
  reason?: string;
} {
  const raw = buffer.toString('latin1');
  if (!raw.startsWith('%PDF-1.4')) return { valid: false, pageCount: 0, text: '', reason: 'missing_header' };
  if (!raw.trimEnd().endsWith('%%EOF')) return { valid: false, pageCount: 0, text: '', reason: 'missing_eof' };
  const startxref = /startxref\s+(\d+)\s+%%EOF/.exec(raw);
  if (!startxref) return { valid: false, pageCount: 0, text: '', reason: 'missing_startxref' };
  const xrefOffset = Number(startxref[1]);
  if (!raw.startsWith('xref', xrefOffset)) return { valid: false, pageCount: 0, text: '', reason: 'bad_xref_offset' };
  const xrefMatch = /^xref\n0 (\d+)\n/.exec(raw.slice(xrefOffset));
  if (!xrefMatch) return { valid: false, pageCount: 0, text: '', reason: 'bad_xref_table' };
  const size = Number(xrefMatch[1]);
  const entriesStart = xrefOffset + xrefMatch[0].length;
  for (let index = 1; index < size; index += 1) {
    const entry = raw.slice(entriesStart + index * 20, entriesStart + index * 20 + 20);
    const offsetMatch = /^(\d{10}) 00000 n /.exec(entry);
    if (!offsetMatch) return { valid: false, pageCount: 0, text: '', reason: 'bad_xref_entry' };
    const offset = Number(offsetMatch[1]);
    if (!raw.startsWith(`${index} 0 obj`, offset)) return { valid: false, pageCount: 0, text: '', reason: 'bad_object_offset' };
  }
  const pageCount = (raw.match(/\/Type \/Page\b/g) ?? []).length;
  const texts: string[] = [];
  const streamRegex = /stream\n([\s\S]*?)endstream/g;
  let match: RegExpExecArray | null;
  while ((match = streamRegex.exec(raw)) !== null) {
    const content = match[1];
    const strings = content.matchAll(/\(((?:\\.|[^\\()])*)\) Tj/g);
    for (const run of strings) {
      const decoded = run[1]
        .replace(/\\([()\\])/g, '$1')
        .replace(/\\([nrtbf])/g, ' ');
      texts.push(winAnsiToUnicode(decoded));
    }
  }
  return { valid: true, pageCount, text: texts.join('\n') };
}
