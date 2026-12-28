// Finds the biggest font that puts a document on the chosen number of pages.

import { layout } from './layout.js';
import { MM, PAPERS } from './paper.js';

export const SMALLEST_PT = 4;
const STEP = 0.05;
const FOOTER = 14; // points kept free for page numbers
const LOOSEST_LINES = 1.5;

export const DEFAULTS = {
  booklet: false,
  paper: PAPERS.A4,
  pages: 1,
  minMargin: 10,
  minLineSpacing: 1.15,
  maxSize: 18,
  align: null,
  shrinkRefs: true,
  join: 0,
  hardBreaks: false,
  pageNumbers: false,
  keepWhole: false, // never split a paragraph, except between facing booklet pages
};

// A booklet page is half a sheet.
export function pageSize(o) {
  const p = o.paper;
  return o.booklet ? { w: p.h / 2, h: p.w } : { w: p.w, h: p.h };
}

const setting = (o, v) => {
  const page = pageSize(o);
  const m = v.margin * MM;
  return {
    size: v.size,
    width: page.w - 2 * m,
    height: page.h - 2 * m - (o.pageNumbers ? FOOTER : 0),
    lineSpacing: v.lineSpacing,
    gapScale: v.gapScale,
    maxPages: o.pages,
    shrinkRefs: o.shrinkRefs,
    join: o.join,
    align: o.align,
    hardBreaks: o.hardBreaks,
    tidyBreaks: v.tidyBreaks,
    whole: o.keepWhole ? (o.booklet ? 'turns' : 'pages') : null,
  };
};

const tightest = (o, size) => ({
  size,
  margin: o.minMargin,
  lineSpacing: o.minLineSpacing,
  gapScale: Math.min(1, Math.max(0.35, (o.minLineSpacing - 0.65) * 1.0)),
  tidyBreaks: false,
});

const sizeAt = (n) => Math.round(n * STEP * 100) / 100;

/** The largest size, in steps of 0.05pt, that fits at the tightest allowed settings; 0 if none. */
export function biggestSize(prepared, options) {
  const o = { ...DEFAULTS, ...options };
  const fits = (n) => !!layout(prepared, setting(o, tightest(o, sizeAt(n))));
  let lo = Math.round(SMALLEST_PT / STEP);
  let hi = Math.floor(o.maxSize / STEP + 1e-9);
  if (fits(hi)) return sizeAt(hi);
  if (!fits(lo)) return 0;
  const top = hi;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (fits(mid)) lo = mid;
    else hi = mid;
  }
  // Line breaks can happen to fall better at a slightly larger size, so look a little further up.
  // Whole paragraphs fill pages in bigger jumps, so there it can happen further up.
  for (let n = Math.min(top - 1, Math.ceil(lo * (o.keepWhole ? 1.2 : 1.05))); n > lo; n--) if (fits(n)) return sizeAt(n);
  return sizeAt(lo);
}

// The largest t in [0, 1] found to pass; 0 is known to.
function most(test) {
  if (test(1)) return 1;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 6; i++) {
    const mid = (lo + hi) / 2;
    if (test(mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}

/**
 * Fits the document. Returns null if it cannot fit even at the smallest size, else
 * {size, margin, lineSpacing, page, pages, used, shrunk, joined} with pages as drawing instructions.
 */
export function fit(prepared, options) {
  let o = { ...DEFAULTS, ...options };
  let size = biggestSize(prepared, { ...o, join: 0 });
  if (o.join) {
    const joined = biggestSize(prepared, o);
    if (joined > size) size = joined;
    else o = { ...o, join: 0 }; // joining gains nothing, so leave the paragraphs alone
  }
  if (!size) return null;

  // The size is settled. Give whatever room is left back to spacing, then to margins.
  let v = tightest(o, size);
  let best = layout(prepared, setting(o, v));
  const attempt = (change) => {
    const next = { ...v, ...change };
    const made = layout(prepared, setting(o, next));
    if (!made) return false;
    v = next;
    best = made;
    return true;
  };
  attempt({ tidyBreaks: true });
  const { gapScale, lineSpacing, margin } = v;
  const looseLines = Math.max(lineSpacing, Math.min(LOOSEST_LINES, lineSpacing + 0.25));
  const looseMargin = Math.max(margin, Math.min(25, pageSize(o).w / MM / 9));
  most((t) => attempt({ gapScale: gapScale + (1 - gapScale) * t }));
  most((t) => attempt({ lineSpacing: lineSpacing + (looseLines - lineSpacing) * t }));
  most((t) => attempt({ margin: margin + (looseMargin - margin) * t }));

  const page = pageSize(o);
  const m = v.margin * MM;
  const pages = best.pages().map((ops) => ops.map((op) => ({ ...op, x: op.x + m, y: op.y + m })));
  if (o.pageNumbers) {
    const { fonts } = prepared;
    pages.forEach((ops, i) => {
      const text = String(i + 1);
      const w = fonts.width(text, 0) * 8;
      ops.push({ k: 'text', text, v: 0, color: null, x: (page.w - w) / 2, y: page.h - m - 1, size: 8, w });
    });
  }
  const result = { ...v, page, pages, used: pages.length, ...best.stats, overflow: 0 };
  result.overflow = countOverflow(result, prepared.fonts);
  return result;
}

/** Independent check on the finished pages: counts anything that reaches outside the margins. */
export function countOverflow({ page, pages, margin }, fonts) {
  const m = margin * MM;
  const tol = 0.05;
  let n = 0;
  for (const ops of pages) {
    for (const op of ops) {
      const text = op.k === 'text' || op.k === 'drawn';
      const top = text ? op.y - 0.72 * op.size : op.y; // capital height
      const bottom = text ? op.y + fonts.descent * op.size : op.y + (op.h || 0);
      // Tight line spacing lets the empty part of a letter's box reach a hair past the text area.
      const slack = text ? 0.08 * op.size + tol : tol;
      if (op.x < m - tol || op.x + op.w > page.w - m + tol || top < m - slack || bottom > page.h - m + slack) n++;
    }
  }
  return n;
}

/**
 * Folding order for a booklet. Returns one [left, right] pair per side of paper, front then back for
 * each sheet, as page indexes; null is a blank page.
 */
export function bookletSides(pageCount) {
  const total = Math.max(4, Math.ceil(pageCount / 4) * 4);
  const at = (i) => (i < pageCount ? i : null);
  const sides = [];
  for (let s = 0; s < total / 4; s++) {
    sides.push([at(total - 1 - 2 * s), at(2 * s)]);
    sides.push([at(2 * s + 1), at(total - 2 - 2 * s)]);
  }
  return sides;
}
