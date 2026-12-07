import { jsPDF } from 'jspdf';
import autoTable, { type CellDef, type Styles } from 'jspdf-autotable';
import type { WorkspaceTab } from '../types/tax';

/**
 * Authoritative multi-section export order for "Export All Screens PDF".
 * Filtered at runtime to screens visible for the active profile so profile
 * isolation (My Profile vs. Website Sample vs. Blank User) is strictly preserved.
 */
export const ALL_SCREENS_EXPORT_ORDER: readonly WorkspaceTab[] = [
  'setup',
  'horizon',
  'dbp',
  'cadence_forecaster',
  'scorp',
  'multistate',
  'form1040',
  'forms',
  'scenarios',
];

export interface ScreenPdfExportMetadata {
  profileName: string;
  ein?: string;
  website?: string;
  addressLine?: string;
  cpaFirmName?: string;
  screenTitle: string;
  activeTabId: string;
  selectedYear: number;
  windowLabel: string;
  sandboxLabel?: string | null;
  exportedAtLabel: string;
}

export interface ScreenPdfExportResult {
  filename: string;
  pageCount: number;
}

export interface MultiScreenPdfSection {
  tabId: WorkspaceTab;
  title: string;
  containerEl: HTMLElement;
}

export interface MultiScreenPdfMetadata {
  profileName: string;
  ein?: string;
  website?: string;
  addressLine?: string;
  cpaFirmName?: string;
  selectedYear: number;
  windowLabel: string;
  sandboxLabel?: string | null;
  exportedAtLabel: string;
}

export interface MultiScreenPdfResult {
  filename: string;
  pageCount: number;
  sectionCount: number;
  sections: Array<{ tabId: WorkspaceTab; title: string; startPage: number; endPage: number }>;
}

const SKIP_SELECTOR =
  '.no-print, .no-print-screen, .print-screen-banner, .print-only-container, [role="dialog"], [role="tooltip"], script, style, svg, datalist, input[type="file"]';

/**
 * Normalizes Unicode punctuation and symbols to clean WinAnsi/ASCII equivalents
 * so jsPDF's built-in Helvetica font renders crisp, searchable text with zero garbled glyphs.
 */
export function sanitizePdfText(raw: string): string {
  return raw
    .replace(/[\u00a0\u2007\u2009\u202f]/g, ' ')
    .replace(/\u2192/g, '->')
    .replace(/\u21b3/g, '  - ')
    .replace(/\u2264/g, '<=')
    .replace(/\u2265/g, '>=')
    .replace(/\u0394/g, 'Delta ')
    .replace(/\u03b1/g, 'alpha')
    .replace(/\u00a7/g, 'Sec. ')
    .replace(/\u2212/g, '-')
    .replace(/\u00d7/g, 'x')
    .replace(/\u2014/g, '-')
    .replace(/\u2013/g, '-')
    .replace(/\u2022/g, '-')
    .replace(/\u00b7/g, ' | ')
    .replace(/\u2026/g, '...')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/[^\x20-\x7e\n]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function buildScreenPdfFilename(
  profileName: string,
  screenTitle: string,
  date = new Date()
): string {
  const slugify = (s: string, fallback: string) => {
    const slug = s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48);
    return slug || fallback;
  };
  const datePart = [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
  return `${slugify(profileName, 'profile')}-${slugify(screenTitle, 'screen')}-${datePart}.pdf`;
}

export function buildAllScreensPdfFilename(profileName: string, date = new Date()): string {
  return buildScreenPdfFilename(profileName, 'all-screens', date);
}

function isHiddenOrExcluded(el: Element): boolean {
  if (typeof el.matches === 'function' && el.matches(SKIP_SELECTOR)) return true;
  if (el.getAttribute('aria-hidden') === 'true') return true;
  if (typeof HTMLElement !== 'undefined' && el instanceof HTMLElement) {
    if (el.hidden) return true;
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return true;
    }
  }
  return false;
}

function isHorizontalFlexContainer(el: Element): boolean {
  const cls = typeof el.className === 'string' ? el.className : '';
  if (!cls) return false;
  const tokens = cls.split(/\s+/);
  const hasFlex = tokens.includes('flex') || tokens.includes('inline-flex');
  if (!hasFlex) return false;
  if (tokens.includes('flex-col') || tokens.includes('grid')) return false;
  return true;
}

/**
 * Extracts clean visible text from an element while honoring form controls
 * (inputs, selects, checkboxes), horizontal flex/inline flows (such as formula chains),
 * and skipping interactive chrome marked no-print-screen.
 */
export function extractNodeText(node: Node, inInlineFlow = false): string {
  if (node.nodeType === 3) {
    return node.textContent ?? '';
  }
  if (node.nodeType !== 1) return '';
  const el = node as Element;

  // Allow explicit printable symbol/text override (e.g., data-pdf-text="->" around an aria-hidden SVG arrow)
  const pdfTextOverride = el.getAttribute('data-pdf-text');
  if (pdfTextOverride !== null) {
    return ` ${pdfTextOverride} `;
  }

  if (isHiddenOrExcluded(el)) return '';

  const tag = el.tagName.toLowerCase();
  if (tag === 'br') return '\n';
  if (tag === 'input') {
    const input = el as HTMLInputElement;
    if (input.type === 'checkbox' || input.type === 'radio') {
      return input.checked ? 'Yes' : 'No';
    }
    if (input.type === 'hidden' || input.type === 'file' || input.type === 'range') {
      return '';
    }
    return input.value ? ` ${input.value} ` : '';
  }
  if (tag === 'select') {
    const select = el as HTMLSelectElement;
    const opt = select.options[select.selectedIndex];
    return opt ? ` ${opt.text} ` : '';
  }
  if (tag === 'textarea') {
    return (el as HTMLTextAreaElement).value ?? '';
  }

  const pdfFlow = el.getAttribute('data-pdf-flow');
  const isExplicitInline = el.getAttribute('data-pdf-inline') === 'true';
  const isHorizFlex = isHorizontalFlexContainer(el);
  const childInInlineFlow = inInlineFlow || pdfFlow === 'inline' || isExplicitInline || isHorizFlex;

  const parts: string[] = [];
  for (const child of Array.from(el.childNodes)) {
    const txt = extractNodeText(child, childInInlineFlow);
    if (txt) parts.push(txt);
  }

  // Horizontal flex items rely on CSS gap-* instead of whitespace text nodes; join cleanly with spaces
  const joined = (pdfFlow === 'inline' || isExplicitInline || isHorizFlex)
    ? parts
        .map((p) => p.replace(/[ \t]+/g, ' ').trim())
        .filter(Boolean)
        .join(' ')
    : parts.join('');

  if (!joined) return '';

  // Keep inline/flex child <div> tokens on the same horizontal line instead of stacking vertically
  if (inInlineFlow || isExplicitInline) {
    return `${joined} `;
  }

  if (
    tag === 'div' ||
    tag === 'p' ||
    tag === 'li' ||
    tag === 'h1' ||
    tag === 'h2' ||
    tag === 'h3' ||
    tag === 'h4'
  ) {
    return `${joined}\n`;
  }
  return joined;
}

function getCleanText(el: Element): string {
  return sanitizePdfText(extractNodeText(el, false));
}

function getSingleLineText(el: Element): string {
  return getCleanText(el).replace(/\s*\n+\s*/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

function isNumericLooking(text: string): boolean {
  const firstLine = text.split('\n')[0]?.trim() ?? '';
  if (!firstLine) return false;
  return /^[+-]?(\$|\()?[0-9,]+(\.[0-9]+)?\)?(%|x|\/\$1)?$/.test(firstLine) || firstLine === '-';
}

function extractCellStyleFromRow(tr: HTMLTableRowElement): Partial<Styles> {
  const cls = tr.className || '';
  if (cls.includes('bg-slate-900') || cls.includes('bg-teal-900')) {
    return {
      fillColor: [15, 23, 42],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
    };
  }
  if (cls.includes('bg-teal-50')) {
    return {
      fillColor: [240, 253, 250],
      textColor: [19, 78, 74],
      fontStyle: cls.includes('font-semibold') || cls.includes('font-bold') ? 'bold' : 'normal',
    };
  }
  if (cls.includes('bg-amber-50') || cls.includes('bg-red-50')) {
    return {
      fillColor: cls.includes('bg-red-50') ? [254, 242, 242] : [255, 251, 235],
      textColor: cls.includes('bg-red-50') ? [153, 27, 27] : [146, 64, 14],
    };
  }
  if (cls.includes('bg-slate-100') || cls.includes('bg-slate-50')) {
    return {
      fillColor: [248, 250, 252],
      textColor: [15, 23, 42],
      fontStyle: cls.includes('font-semibold') || cls.includes('font-bold') ? 'bold' : 'normal',
    };
  }
  if (cls.includes('font-semibold') || cls.includes('font-bold')) {
    return { fontStyle: 'bold' };
  }
  return {};
}

function extractTableRows(
  section: HTMLTableSectionElement | null,
  isHead = false
): CellDef[][] {
  if (!section || isHiddenOrExcluded(section)) return [];
  const rows: CellDef[][] = [];

  for (const tr of Array.from(section.rows)) {
    if (isHiddenOrExcluded(tr)) continue;
    const rowStyle = isHead ? {} : extractCellStyleFromRow(tr);
    const cells: CellDef[] = [];

    for (const cell of Array.from(tr.cells)) {
      if (isHiddenOrExcluded(cell)) continue;
      const content = isHead ? getSingleLineText(cell) : getCleanText(cell);
      const cellCls = cell.className || '';
      const isRight =
        cellCls.includes('text-right') || (!isHead && cells.length > 0 && isNumericLooking(content));

      const styles: Partial<Styles> = {
        ...rowStyle,
        halign: isRight ? 'right' : cellCls.includes('text-center') ? 'center' : 'left',
      };
      if (
        !isHead &&
        (cellCls.includes('font-semibold') || cellCls.includes('font-bold'))
      ) {
        styles.fontStyle = 'bold';
      }
      if (!isHead && cellCls.includes('text-red-700') && !rowStyle.textColor) {
        styles.textColor = [185, 28, 28];
      } else if (!isHead && cellCls.includes('text-emerald-700') && !rowStyle.textColor) {
        styles.textColor = [4, 120, 87];
      }

      const cellDef: CellDef = {
        content,
        colSpan: cell.colSpan > 1 ? cell.colSpan : undefined,
        rowSpan: cell.rowSpan > 1 ? cell.rowSpan : undefined,
        styles,
      };
      cells.push(cellDef);
    }

    if (cells.length > 0) {
      rows.push(cells);
    }
  }
  return rows;
}

export type ExtractedBlock =
  | { kind: 'heading'; level: 1 | 2 | 3; text: string; subtitle?: string }
  | {
      kind: 'table';
      head: CellDef[][];
      body: CellDef[][];
      foot: CellDef[][];
      colCount: number;
      tableKey?: string;
    }
  | { kind: 'cards'; items: string[] }
  | { kind: 'kv'; pairs: [string, string][] }
  | { kind: 'callout'; tone: 'dark' | 'warn' | 'ok' | 'neutral'; text: string };

function extractFormPairs(container: Element): [string, string][] {
  const pairs: [string, string][] = [];
  const labels = Array.from(container.querySelectorAll('label'));
  const seenControls = new Set<Element>();

  for (const label of labels) {
    if (isHiddenOrExcluded(label)) continue;
    const parent = label.parentElement;
    const control =
      label.querySelector('input, select, textarea') ??
      parent?.querySelector('input, select, textarea') ??
      null;
    if (!control || isHiddenOrExcluded(control) || seenControls.has(control)) continue;
    if (control instanceof HTMLInputElement && (control.type === 'file' || control.type === 'hidden')) {
      continue;
    }
    seenControls.add(control);

    // Label text without control value
    const labelClone = label.cloneNode(true) as Element;
    labelClone.querySelectorAll('input, select, textarea, button, svg').forEach((n) => n.remove());
    const labelText = sanitizePdfText(labelClone.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (!labelText) continue;

    let valText = '';
    if (control instanceof HTMLInputElement) {
      if (control.type === 'checkbox' || control.type === 'radio') {
        valText = control.checked ? 'Yes' : 'No';
      } else {
        valText = sanitizePdfText(control.value || '-');
      }
    } else if (control instanceof HTMLSelectElement) {
      const opt = control.options[control.selectedIndex];
      valText = sanitizePdfText(opt?.text ?? control.value ?? '-');
    } else if (control instanceof HTMLTextAreaElement) {
      valText = sanitizePdfText(control.value || '-');
    }
    pairs.push([labelText, valText || '-']);
  }

  return pairs;
}

export function collectBlocksFromDom(root: HTMLElement): ExtractedBlock[] {
  const blocks: ExtractedBlock[] = [];
  const visited = new WeakSet<Element>();

  const markVisited = (el: Element) => {
    visited.add(el);
    el.querySelectorAll('*').forEach((child) => visited.add(child));
  };

  const walk = (node: Element) => {
    if (visited.has(node) || isHiddenOrExcluded(node)) return;
    const tag = node.tagName.toLowerCase();

    // 1. Table block (highest priority — render directly with autoTable)
    if (tag === 'table') {
      const table = node as HTMLTableElement;
      const head = extractTableRows(table.tHead, true);
      const body: CellDef[][] = [];
      for (const tb of Array.from(table.tBodies)) {
        body.push(...extractTableRows(tb, false));
      }
      const foot = extractTableRows(table.tFoot, false);

      const maxCols = Math.max(
        1,
        ...head.map((r) => r.reduce((sum, c) => sum + (typeof c === 'object' && c?.colSpan ? c.colSpan : 1), 0)),
        ...body.map((r) => r.reduce((sum, c) => sum + (typeof c === 'object' && c?.colSpan ? c.colSpan : 1), 0)),
        ...foot.map((r) => r.reduce((sum, c) => sum + (typeof c === 'object' && c?.colSpan ? c.colSpan : 1), 0))
      );

      if (head.length > 0 || body.length > 0 || foot.length > 0) {
        blocks.push({
          kind: 'table',
          head,
          body,
          foot,
          colCount: maxCols,
          tableKey: table.getAttribute('data-pdf-table') ?? undefined,
        });
      }
      markVisited(node);
      return;
    }

    // 1b. Definition list (<dl>) summary waterfall (e.g., Form 1040 Summary)
    if (tag === 'dl') {
      const body: CellDef[][] = [];
      for (const rowEl of Array.from(node.children)) {
        if (isHiddenOrExcluded(rowEl)) continue;
        const dt = rowEl.querySelector('dt');
        const dd = rowEl.querySelector('dd');
        if (!dt || !dd) continue;
        const leftText = getSingleLineText(dt);
        const rightText = getCleanText(dd);
        if (!leftText && !rightText) continue;
        const dtCls = typeof dt.className === 'string' ? dt.className : '';
        const isBold = dtCls.includes('font-semibold') || dtCls.includes('font-bold');
        body.push([
          {
            content: leftText,
            styles: isBold ? { fontStyle: 'bold', fillColor: [248, 250, 252] } : {},
          },
          {
            content: rightText,
            styles: {
              halign: 'right',
              ...(isBold ? { fontStyle: 'bold', fillColor: [248, 250, 252] } : {}),
            },
          },
        ]);
      }
      if (body.length > 0) {
        blocks.push({
          kind: 'table',
          head: [
            [
              { content: 'Summary Line Item', styles: { halign: 'left' } },
              { content: 'Amount', styles: { halign: 'right' } },
            ],
          ],
          body,
          foot: [],
          colCount: 2,
          tableKey: 'form1040-summary',
        });
      }
      markVisited(node);
      return;
    }

    // 1c. Dedicated Form 1040 Medicare & IRMAA summary section (keeps Primary/Spouse rows stacked cleanly)
    const pdfSection = node.getAttribute('data-pdf-section');
    if (pdfSection === 'medicare-irmaa') {
      const titleEl = node.querySelector('[data-pdf-medicare-title]');
      const lookbackEl = node.querySelector('[data-pdf-medicare-lookback]');
      const surchargeEl = node.querySelector('[data-pdf-medicare-surcharge]');
      const futureEl = node.querySelector('[data-pdf-medicare-future]');
      const enrolledRows = Array.from(node.querySelectorAll('[data-pdf-medicare-row]'));

      const titleText = titleEl ? getSingleLineText(titleEl) : 'Medicare & IRMAA';
      const surchargeText = surchargeEl ? getSingleLineText(surchargeEl) : '';
      const body: CellDef[][] = [];
      if (lookbackEl) {
        body.push([
          { content: getSingleLineText(lookbackEl), styles: { halign: 'left' } },
          { content: surchargeText, styles: { halign: 'right', fontStyle: 'bold' } },
        ]);
      }
      if (futureEl) {
        body.push([
          { content: getSingleLineText(futureEl), colSpan: 2, styles: { halign: 'left' } },
        ]);
      }
      for (const row of enrolledRows) {
        const spans = Array.from(row.children).filter((c) => !isHiddenOrExcluded(c));
        const left = spans[0] ? getSingleLineText(spans[0]) : getSingleLineText(row);
        const right = spans[1] ? getSingleLineText(spans[1]) : '';
        body.push([
          { content: left, styles: { halign: 'left', fillColor: [248, 250, 252] } },
          {
            content: right,
            styles: { halign: 'right', fontStyle: 'bold', fillColor: [248, 250, 252] },
          },
        ]);
      }
      if (body.length > 0) {
        blocks.push({
          kind: 'table',
          head: [
            [
              { content: titleText, styles: { halign: 'left' } },
              { content: 'Annual Impact', styles: { halign: 'right' } },
            ],
          ],
          body,
          foot: [],
          colCount: 2,
          tableKey: 'medicare-irmaa',
        });
      }
      markVisited(node);
      return;
    }

    // 1d. Dedicated Form 1040 Roth IRA Guardrail callout (positioned cleanly below Medicare rows)
    if (pdfSection === 'roth-guardrail') {
      const titleEl = node.querySelector('[data-pdf-roth-title]');
      const badgeEl = node.querySelector('[data-pdf-roth-badge]');
      const detailEl = node.querySelector('[data-pdf-roth-detail]');
      const allowableEl = node.querySelector('[data-pdf-roth-allowable]');
      const rawTone = node.getAttribute('data-pdf-tone');
      const tone: 'warn' | 'ok' | 'neutral' =
        rawTone === 'danger' || rawTone === 'warning'
          ? 'warn'
          : rawTone === 'ok' || rawTone === 'success'
          ? 'ok'
          : 'neutral';
      const titleLine = [
        titleEl ? getSingleLineText(titleEl) : 'Roth IRA MAGI Phase-Out Guardrail',
        badgeEl ? `[${getSingleLineText(badgeEl)}]` : '',
      ]
        .filter(Boolean)
        .join('  ');
      const lines = [
        titleLine,
        detailEl ? getSingleLineText(detailEl) : '',
        allowableEl ? getSingleLineText(allowableEl) : '',
      ].filter(Boolean);
      if (lines.length > 0) {
        blocks.push({ kind: 'callout', tone, text: lines.join('\n') });
      }
      markVisited(node);
      return;
    }

    // 2. Headings (h1, h2, h3)
    if (tag === 'h1' || tag === 'h2' || tag === 'h3') {
      const text = getSingleLineText(node);
      if (text) {
        const level = tag === 'h1' ? 1 : tag === 'h2' ? 2 : 3;
        // Check if immediate sibling is a short subtitle <p>
        const nextEl = node.nextElementSibling;
        let subtitle: string | undefined;
        if (
          nextEl &&
          nextEl.tagName.toLowerCase() === 'p' &&
          !isHiddenOrExcluded(nextEl) &&
          !nextEl.querySelector('table')
        ) {
          const sub = getSingleLineText(nextEl);
          if (sub && sub.length <= 260) {
            subtitle = sub;
            markVisited(nextEl);
          }
        }
        blocks.push({ kind: 'heading', level, text, subtitle });
      }
      markVisited(node);
      return;
    }

    const cls = typeof node.className === 'string' ? node.className : '';
    const hasTableDescendant = node.querySelector('table') !== null;

    // 3. Dark Actuarial Formula Chain / Summary Callout Strip (no tables inside)
    if (!hasTableDescendant && tag !== 'span' && cls.includes('bg-slate-900')) {
      const text = getCleanText(node);
      if (text) {
        blocks.push({ kind: 'callout', tone: 'dark', text });
      }
      markVisited(node);
      return;
    }

    // 4. Block-level Alert / Status Banners (amber, red, emerald) — never rip out inline <span> badges
    if (
      !hasTableDescendant &&
      tag !== 'span' &&
      tag !== 'button' &&
      !node.querySelector('h1, h2, h3') &&
      (cls.includes('bg-amber-50') || cls.includes('bg-red-50') || cls.includes('bg-emerald-50')) &&
      cls.includes('border')
    ) {
      const text = getCleanText(node);
      if (text && text.length > 8) {
        const tone = cls.includes('bg-red-50')
          ? 'warn'
          : cls.includes('bg-amber-50')
          ? 'warn'
          : 'ok';
        blocks.push({ kind: 'callout', tone, text });
      }
      markVisited(node);
      return;
    }

    // 5. Compact Grid of KPI Cards or Key-Value Form Fields (no nested tables)
    if (!hasTableDescendant && cls.includes('grid')) {
      const visibleChildren = Array.from(node.children).filter((c) => !isHiddenOrExcluded(c));
      const hasSubHeadings = node.querySelector('h1, h2, h3') !== null;
      const formPairs = extractFormPairs(node);

      if (!hasSubHeadings && formPairs.length >= 2) {
        blocks.push({ kind: 'kv', pairs: formPairs });
        markVisited(node);
        return;
      }

      if (
        !hasSubHeadings &&
        visibleChildren.length >= 2 &&
        visibleChildren.length <= 7 &&
        formPairs.length === 0
      ) {
        const cardTexts = visibleChildren
          .map((c) => getCleanText(c))
          .filter((t) => t.length > 0 && t.length <= 280);
        if (cardTexts.length === visibleChildren.length) {
          blocks.push({ kind: 'cards', items: cardTexts });
          markVisited(node);
          return;
        }
      }
    }

    // 6. Leaf card / summary footer strip with meaningful text (no nested headings/tables/grids)
    if (
      !hasTableDescendant &&
      !node.querySelector('h1, h2, h3, .grid') &&
      (tag === 'div' || tag === 'section') &&
      cls.includes('border-t') &&
      cls.includes('bg-slate-50')
    ) {
      const text = getSingleLineText(node);
      if (text && text.length > 8) {
        blocks.push({ kind: 'callout', tone: 'neutral', text });
        markVisited(node);
        return;
      }
    }

    // Otherwise recurse into children in DOM order
    for (const child of Array.from(node.children)) {
      walk(child);
    }
  };

  walk(root);
  return blocks;
}

interface PdfLayoutMetrics {
  pageWidth: number;
  pageHeight: number;
  marginX: number;
  marginTop: number;
  marginBottom: number;
  contentWidth: number;
}

function getHeaderCellText(cell: CellDef | undefined): string {
  if (cell && typeof cell === 'object' && 'content' in cell) {
    return String(cell.content ?? '');
  }
  return String(cell ?? '');
}

/**
 * Computes deterministic autoTable column widths so wide text columns never crush
 * rightmost currency totals (especially State Total Tax in the Seven-Year Multi-State
 * Tax & Residency Matrix).
 */
export function resolvePdfTableColumnStyles(
  head: CellDef[][],
  colCount: number,
  contentWidth: number,
  tableKey?: string
): Record<number, Partial<Styles>> {
  const firstHeadText = getHeaderCellText(head[0]?.[0]);
  const lastHeadText = getHeaderCellText(head[0]?.[Math.max(0, (head[0]?.length ?? 1) - 1)]);
  const isFormsMapTable = colCount === 7 && firstHeadText.startsWith('Form / Schedule');
  const isMultiStateMatrixTable =
    tableKey === 'multistate-matrix' ||
    (colCount === 5 &&
      firstHeadText === 'Tax Year' &&
      /state\s+tax|state\s+total\s+tax|total\s+state\s+tax/i.test(lastHeadText));

  const columnStyles: Record<number, Partial<Styles>> = {};

  if (isMultiStateMatrixTable) {
    const w0 = Math.round(contentWidth * 0.09);
    const w2 = Math.round(contentWidth * 0.13);
    const w3 = Math.round(contentWidth * 0.14);
    const w4 = Math.max(96, Math.round(contentWidth * 0.16));
    const w1 = Math.max(180, Math.floor(contentWidth - w0 - w2 - w3 - w4));
    columnStyles[0] = { cellWidth: w0, halign: 'left', fontStyle: 'bold' };
    columnStyles[1] = { cellWidth: w1, halign: 'left', overflow: 'linebreak' };
    columnStyles[2] = { cellWidth: w2, halign: 'right' };
    columnStyles[3] = { cellWidth: w3, halign: 'right' };
    columnStyles[4] = { cellWidth: w4, minCellWidth: 96, halign: 'right', fontStyle: 'bold' };
    return columnStyles;
  }

  if (tableKey === 'form1040-summary' || tableKey === 'medicare-irmaa') {
    const w1 = Math.max(130, Math.round(contentWidth * 0.28));
    const w0 = Math.max(200, Math.floor(contentWidth - w1));
    columnStyles[0] = { cellWidth: w0, halign: 'left' };
    columnStyles[1] = { cellWidth: w1, halign: 'right' };
    return columnStyles;
  }

  if (isFormsMapTable) {
    columnStyles[0] = { cellWidth: Math.round(contentWidth * 0.16) };
    columnStyles[1] = { cellWidth: Math.round(contentWidth * 0.14) };
    columnStyles[2] = { cellWidth: Math.round(contentWidth * 0.08) };
    columnStyles[3] = { cellWidth: Math.round(contentWidth * 0.08) };
    columnStyles[4] = { cellWidth: Math.round(contentWidth * 0.12) };
    columnStyles[5] = { cellWidth: Math.round(contentWidth * 0.08) };
    columnStyles[6] = { cellWidth: Math.round(contentWidth * 0.34) };
  } else if (colCount === 5 && /tax|total/i.test(lastHeadText)) {
    const w4 = Math.max(96, Math.round(contentWidth * 0.16));
    columnStyles[4] = { cellWidth: w4, minCellWidth: 96, halign: 'right', fontStyle: 'bold' };
  } else if (colCount >= 6 && colCount <= 9 && !firstHeadText.startsWith('Year')) {
    // E.g. Seven-Year Horizon (Line Item + 7 years) or CPA Horizon Summary (Metric + 7 years + Total)
    columnStyles[0] = {
      cellWidth: Math.round(contentWidth * (colCount >= 8 ? 0.26 : 0.3)),
    };
  } else if (colCount >= 9) {
    // E.g. 10-column DBP Actuarial Matrix
    columnStyles[0] = { cellWidth: Math.round(contentWidth * 0.1) };
    columnStyles[colCount - 1] = { cellWidth: Math.round(contentWidth * 0.14) };
  }

  return columnStyles;
}

/**
 * Shared vector block renderer used by both single-screen Export Screen PDF
 * and combined multi-section Export All Screens PDF.
 */
function renderBlocksIntoPdf(
  doc: jsPDF,
  blocks: ExtractedBlock[],
  containerEl: HTMLElement,
  layout: PdfLayoutMetrics,
  initialCursorY: number,
  screenTitle: string
): number {
  const { pageHeight, marginX, marginTop, marginBottom, contentWidth } = layout;
  let cursorY = initialCursorY;

  const ensureSpace = (neededPt: number) => {
    if (cursorY + neededPt > pageHeight - marginBottom) {
      doc.addPage();
      cursorY = marginTop;
    }
  };

  for (const block of blocks) {
    if (block.kind === 'heading') {
      // Avoid duplicating page title if identical to header screenTitle
      if (
        block.level === 1 &&
        block.text.toLowerCase() === sanitizePdfText(screenTitle).toLowerCase()
      ) {
        if (block.subtitle) {
          ensureSpace(18);
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(8);
          doc.setTextColor(100, 116, 139);
          const lines = doc.splitTextToSize(block.subtitle, contentWidth);
          doc.text(lines, marginX, cursorY);
          cursorY += lines.length * 10 + 6;
        }
        continue;
      }

      const fontSize = block.level === 1 ? 11 : block.level === 2 ? 9.8 : 8.8;
      ensureSpace(block.subtitle ? 36 : 24);

      if (cursorY > marginTop + 20) {
        cursorY += 4;
      }
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(fontSize);
      doc.setTextColor(15, 23, 42);
      const titleLines = doc.splitTextToSize(block.text, contentWidth);
      doc.text(titleLines, marginX, cursorY + fontSize * 0.85);
      cursorY += titleLines.length * (fontSize + 2) + 2;

      if (block.subtitle) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.5);
        doc.setTextColor(100, 116, 139);
        const subLines = doc.splitTextToSize(block.subtitle, contentWidth);
        doc.text(subLines, marginX, cursorY + 7);
        cursorY += subLines.length * 9.5 + 4;
      } else {
        cursorY += 3;
      }
      continue;
    }

    if (block.kind === 'cards') {
      ensureSpace(44);
      autoTable(doc, {
        startY: cursorY,
        margin: { left: marginX, right: marginX, top: marginTop, bottom: marginBottom },
        theme: 'grid',
        body: [block.items],
        styles: {
          font: 'helvetica',
          fontSize: 7.5,
          cellPadding: 5,
          textColor: [15, 23, 42],
          fillColor: [248, 250, 252],
          lineColor: [203, 213, 225],
          lineWidth: 0.5,
          valign: 'top',
          overflow: 'linebreak',
        },
        rowPageBreak: 'avoid',
      });
      const finalY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY;
      cursorY = (finalY ?? cursorY + 40) + 8;
      continue;
    }

    if (block.kind === 'kv') {
      ensureSpace(36);
      // Pair up into a compact 4-column table: Field | Value | Field | Value
      const kvRows: string[][] = [];
      for (let i = 0; i < block.pairs.length; i += 2) {
        const left = block.pairs[i];
        const right = block.pairs[i + 1];
        kvRows.push([
          left[0],
          left[1],
          right ? right[0] : '',
          right ? right[1] : '',
        ]);
      }
      autoTable(doc, {
        startY: cursorY,
        margin: { left: marginX, right: marginX, top: marginTop, bottom: marginBottom },
        theme: 'grid',
        body: kvRows,
        styles: {
          font: 'helvetica',
          fontSize: 7.5,
          cellPadding: 3.5,
          textColor: [15, 23, 42],
          lineColor: [226, 232, 240],
          lineWidth: 0.4,
          overflow: 'linebreak',
        },
        columnStyles: {
          0: { fontStyle: 'bold', fillColor: [248, 250, 252], cellWidth: contentWidth * 0.28 },
          1: { cellWidth: contentWidth * 0.22 },
          2: { fontStyle: 'bold', fillColor: [248, 250, 252], cellWidth: contentWidth * 0.28 },
          3: { cellWidth: contentWidth * 0.22 },
        },
        rowPageBreak: 'avoid',
      });
      const finalY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY;
      cursorY = (finalY ?? cursorY + 30) + 8;
      continue;
    }

    if (block.kind === 'callout') {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      const textLines = doc.splitTextToSize(block.text, contentWidth - 14);
      const boxHeight = textLines.length * 10 + 10;
      ensureSpace(boxHeight + 6);

      if (block.tone === 'dark') {
        doc.setFillColor(15, 23, 42);
        doc.setDrawColor(15, 23, 42);
        doc.setTextColor(241, 245, 249);
      } else if (block.tone === 'warn') {
        doc.setFillColor(255, 251, 235);
        doc.setDrawColor(252, 211, 77);
        doc.setTextColor(120, 53, 15);
      } else if (block.tone === 'ok') {
        doc.setFillColor(236, 253, 245);
        doc.setDrawColor(167, 243, 208);
        doc.setTextColor(6, 78, 59);
      } else {
        doc.setFillColor(248, 250, 252);
        doc.setDrawColor(203, 213, 225);
        doc.setTextColor(51, 65, 85);
      }

      doc.setLineWidth(0.6);
      doc.roundedRect(marginX, cursorY, contentWidth, boxHeight, 3, 3, 'FD');
      doc.text(textLines, marginX + 7, cursorY + 12);
      cursorY += boxHeight + 8;
      continue;
    }

    if (block.kind === 'table') {
      ensureSpace(48);
      const fontSize = block.colCount >= 9 ? 6.5 : block.colCount >= 6 ? 7.2 : 7.8;
      const cellPadding = block.colCount >= 9 ? 2.5 : 3;

      const columnStyles = resolvePdfTableColumnStyles(
        block.head,
        block.colCount,
        contentWidth,
        block.tableKey
      );

      autoTable(doc, {
        startY: cursorY,
        margin: { left: marginX, right: marginX, top: marginTop, bottom: marginBottom },
        theme: 'grid',
        head: block.head.length > 0 ? block.head : undefined,
        body: block.body,
        foot: block.foot.length > 0 ? block.foot : undefined,
        showHead: 'everyPage',
        showFoot: 'lastPage',
        rowPageBreak: 'avoid',
        styles: {
          font: 'helvetica',
          fontSize,
          cellPadding,
          textColor: [15, 23, 42],
          lineColor: [226, 232, 240],
          lineWidth: 0.4,
          overflow: 'linebreak',
          valign: 'top',
        },
        headStyles: {
          fillColor: [241, 245, 249],
          textColor: [30, 41, 59],
          fontStyle: 'bold',
          lineColor: [203, 213, 225],
          lineWidth: 0.5,
        },
        footStyles: {
          fillColor: [241, 245, 249],
          textColor: [15, 23, 42],
          fontStyle: 'bold',
          lineColor: [203, 213, 225],
          lineWidth: 0.5,
        },
        columnStyles,
      });

      const finalY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY;
      cursorY = (finalY ?? cursorY + 40) + 10;
    }
  }

  // Fallback if a screen had no extractable tables/cards (plain text screen)
  if (blocks.length === 0) {
    const fallbackText = getCleanText(containerEl) || 'No printable content on active view.';
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(30, 41, 59);
    const lines = doc.splitTextToSize(fallbackText, contentWidth);
    doc.text(lines, marginX, cursorY + 10);
    cursorY += lines.length * 11 + 12;
  }

  return cursorY;
}

/**
 * Generates and downloads a crisp, searchable, landscape vector PDF of the currently
 * rendered screen inside `containerEl` using jsPDF + jspdf-autotable.
 */
export function exportActiveScreenToVectorPdf(
  containerEl: HTMLElement,
  meta: ScreenPdfExportMetadata
): ScreenPdfExportResult {
  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'pt',
    format: 'letter',
    compress: true,
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 28.8; // 0.4in
  const marginTop = 28.8;
  const marginBottom = 36;
  const contentWidth = pageWidth - marginX * 2;
  const layout: PdfLayoutMetrics = {
    pageWidth,
    pageHeight,
    marginX,
    marginTop,
    marginBottom,
    contentWidth,
  };

  let cursorY = marginTop;

  // --- Page 1 Header Banner ---
  const titleLine = sanitizePdfText(
    meta.ein ? `${meta.profileName}   EIN ${meta.ein}` : meta.profileName
  );
  const subParts = [
    meta.screenTitle,
    `Active Tax Year: ${meta.selectedYear}`,
    `Window: ${meta.windowLabel}`,
    meta.sandboxLabel ? meta.sandboxLabel : null,
  ].filter(Boolean);
  const subtitleLine = sanitizePdfText(subParts.join(' | '));
  const rightLine = sanitizePdfText(`Exported ${meta.exportedAtLabel}`);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12.5);
  doc.setTextColor(15, 23, 42);
  doc.text(titleLine, marginX, cursorY + 10);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text(rightLine, pageWidth - marginX, cursorY + 10, { align: 'right' });

  cursorY += 21;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(51, 65, 85);
  doc.text(subtitleLine, marginX, cursorY);

  if (meta.website) {
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(sanitizePdfText(meta.website), pageWidth - marginX, cursorY, { align: 'right' });
  }

  if (meta.addressLine || meta.cpaFirmName) {
    cursorY += 11;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(71, 85, 105);
    const overlayHeaderLine = sanitizePdfText(
      [
        meta.addressLine ? meta.addressLine : null,
        meta.cpaFirmName ? `CPA Firm: ${meta.cpaFirmName}` : null,
      ]
        .filter(Boolean)
        .join(' | ')
    );
    doc.text(overlayHeaderLine, marginX, cursorY);
  }

  cursorY += 7;
  doc.setDrawColor(15, 23, 42);
  doc.setLineWidth(1.1);
  doc.line(marginX, cursorY, pageWidth - marginX, cursorY);
  cursorY += 12;

  const blocks = collectBlocksFromDom(containerEl);
  renderBlocksIntoPdf(doc, blocks, containerEl, layout, cursorY, meta.screenTitle);

  // --- Stamp Crisp Page Footer on Every Page ---
  const totalPages = doc.getNumberOfPages();
  const footerLeft = sanitizePdfText(
    `${meta.profileName} | ${meta.screenTitle} (Tax Year ${meta.selectedYear})`
  );
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.5);
    doc.line(marginX, pageHeight - 24, pageWidth - marginX, pageHeight - 24);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(footerLeft, marginX, pageHeight - 14);
    doc.text(`Page ${p} of ${totalPages}`, pageWidth - marginX, pageHeight - 14, {
      align: 'right',
    });
  }

  const filename = buildScreenPdfFilename(meta.profileName, meta.screenTitle);
  doc.save(filename);

  return {
    filename,
    pageCount: totalPages,
  };
}

/**
 * Generates and downloads one combined, searchable, landscape multi-section PDF
 * covering every active workspace screen in order, with a Page 1 Executive Cover
 * & Table of Contents, clean section page breaks, section header banners, and
 * per-section running footers.
 */
export function exportAllScreensToVectorPdf(
  sections: MultiScreenPdfSection[],
  meta: MultiScreenPdfMetadata
): MultiScreenPdfResult {
  if (sections.length === 0) {
    throw new Error('No active screens were available to include in the combined PDF.');
  }

  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'pt',
    format: 'letter',
    compress: true,
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 28.8; // 0.4in
  const marginTop = 28.8;
  const marginBottom = 36;
  const contentWidth = pageWidth - marginX * 2;
  const layout: PdfLayoutMetrics = {
    pageWidth,
    pageHeight,
    marginX,
    marginTop,
    marginBottom,
    contentWidth,
  };

  // --- Reserve Page 1 for Executive Cover & Table of Contents ---
  const titleLine = sanitizePdfText(
    meta.ein ? `${meta.profileName}   EIN ${meta.ein}` : meta.profileName
  );
  const coverSubParts = [
    'Complete Multi-Screen Tax Plan Package',
    `Active Tax Year: ${meta.selectedYear}`,
    `Window: ${meta.windowLabel}`,
    `${sections.length} Sections`,
    meta.sandboxLabel ? meta.sandboxLabel : null,
  ].filter(Boolean);
  const coverSubtitle = sanitizePdfText(coverSubParts.join(' | '));
  const rightLine = sanitizePdfText(`Exported ${meta.exportedAtLabel}`);

  let coverY = marginTop;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(15, 23, 42);
  doc.text(titleLine, marginX, coverY + 12);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text(rightLine, pageWidth - marginX, coverY + 12, { align: 'right' });

  coverY += 25;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(51, 65, 85);
  doc.text(coverSubtitle, marginX, coverY);

  if (meta.website) {
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(sanitizePdfText(meta.website), pageWidth - marginX, coverY, { align: 'right' });
  }

  if (meta.addressLine || meta.cpaFirmName) {
    coverY += 12;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    const coverOverlayLine = sanitizePdfText(
      [
        meta.addressLine ? meta.addressLine : null,
        meta.cpaFirmName ? `Prepared for CPA Firm: ${meta.cpaFirmName}` : null,
      ]
        .filter(Boolean)
        .join(' | ')
    );
    doc.text(coverOverlayLine, marginX, coverY);
  }

  coverY += 9;
  doc.setDrawColor(15, 23, 42);
  doc.setLineWidth(1.2);
  doc.line(marginX, coverY, pageWidth - marginX, coverY);
  coverY += 18;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(15, 23, 42);
  doc.text('Package Table of Contents', marginX, coverY);
  coverY += 6;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text(
    'Each workspace screen below starts on a new landscape page with collapsible sections, schedules, and checklists expanded.',
    marginX,
    coverY + 7
  );
  const tocTableStartY = coverY + 16;

  // --- Render Each Screen Section on Its Own Clean Page(s) ---
  const pageFooterLabels = new Map<number, string>();
  pageFooterLabels.set(
    1,
    sanitizePdfText(
      `${meta.profileName} | Complete Multi-Screen Package (Tax Year ${meta.selectedYear})`
    )
  );

  const sectionSpans: Array<{
    tabId: WorkspaceTab;
    title: string;
    startPage: number;
    endPage: number;
  }> = [];

  for (let idx = 0; idx < sections.length; idx++) {
    const section = sections[idx];
    doc.addPage();
    const startPage = doc.getNumberOfPages();

    // Crisp Section Header Banner
    let sectionY = marginTop;
    doc.setFillColor(15, 23, 42);
    doc.roundedRect(marginX, sectionY, contentWidth, 24, 3, 3, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(255, 255, 255);
    const secHeading = sanitizePdfText(
      `SECTION ${idx + 1} OF ${sections.length}  |  ${section.title}`
    );
    doc.text(secHeading, marginX + 10, sectionY + 15.5);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(203, 213, 225);
    const secRight = sanitizePdfText(
      `${meta.profileName} | TY ${meta.selectedYear} (${meta.windowLabel})`
    );
    doc.text(secRight, pageWidth - marginX - 10, sectionY + 15.5, { align: 'right' });

    sectionY += 34;

    const blocks = collectBlocksFromDom(section.containerEl);
    renderBlocksIntoPdf(doc, blocks, section.containerEl, layout, sectionY, section.title);

    const endPage = doc.getNumberOfPages();
    sectionSpans.push({
      tabId: section.tabId,
      title: section.title,
      startPage,
      endPage,
    });

    const footerLabel = sanitizePdfText(
      `${meta.profileName} | Section ${idx + 1}: ${section.title} (Tax Year ${meta.selectedYear})`
    );
    for (let p = startPage; p <= endPage; p++) {
      pageFooterLabels.set(p, footerLabel);
    }
  }

  // --- Stamp Accurate Table of Contents Back on Page 1 ---
  doc.setPage(1);
  autoTable(doc, {
    startY: tocTableStartY,
    margin: { left: marginX, right: marginX, top: marginTop, bottom: marginBottom },
    theme: 'grid',
    head: [['Section', 'Workspace Screen / Module', 'Starts on Page', 'Page Span']],
    body: sectionSpans.map((sp, i) => {
      const count = sp.endPage - sp.startPage + 1;
      const spanText =
        count === 1
          ? `Page ${sp.startPage} (1 page)`
          : `Pages ${sp.startPage}-${sp.endPage} (${count} pages)`;
      return [
        `Section ${i + 1}`,
        sanitizePdfText(sp.title),
        `Page ${sp.startPage}`,
        spanText,
      ];
    }),
    styles: {
      font: 'helvetica',
      fontSize: 8.5,
      cellPadding: 5,
      textColor: [15, 23, 42],
      lineColor: [226, 232, 240],
      lineWidth: 0.5,
    },
    headStyles: {
      fillColor: [241, 245, 249],
      textColor: [30, 41, 59],
      fontStyle: 'bold',
      lineColor: [203, 213, 225],
      lineWidth: 0.6,
    },
    columnStyles: {
      0: { cellWidth: Math.round(contentWidth * 0.14), fontStyle: 'bold' },
      1: { cellWidth: Math.round(contentWidth * 0.48) },
      2: { cellWidth: Math.round(contentWidth * 0.18), halign: 'right' },
      3: { cellWidth: Math.round(contentWidth * 0.20), halign: 'right' },
    },
    rowPageBreak: 'avoid',
  });

  // --- Stamp Crisp Running Footer on Every Page ---
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.5);
    doc.line(marginX, pageHeight - 24, pageWidth - marginX, pageHeight - 24);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    const label =
      pageFooterLabels.get(p) ??
      sanitizePdfText(`${meta.profileName} | Tax Year ${meta.selectedYear}`);
    doc.text(label, marginX, pageHeight - 14);
    doc.text(`Page ${p} of ${totalPages}`, pageWidth - marginX, pageHeight - 14, {
      align: 'right',
    });
  }

  const filename = buildAllScreensPdfFilename(meta.profileName);
  doc.save(filename);

  return {
    filename,
    pageCount: totalPages,
    sectionCount: sections.length,
    sections: sectionSpans,
  };
}
