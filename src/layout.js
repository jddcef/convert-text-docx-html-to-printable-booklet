// Lays a document out into pages. All arithmetic is in em (multiples of the body font size), so a
// larger font is the same thing as a smaller page.

import { findReferences } from './refs.js';
import { paragraphText, runText } from './model.js';
import { graphemes, isRtl } from './fonts.js';

const EPS = 1e-7;
const JOIN_GAP = 1; // white space, in em, between joined paragraphs
const TAB = 2;
const CELL_PAD = 0.35;
const REF_SCALES = [0.92, 0.85, 0.78, 0.7];
const MIN_REF_PT = 6;

// ---------------------------------------------------------------- preparing

const variantOf = (r) => (r.b ? 1 : 0) + (r.i ? 2 : 0);

function styleOf(r) {
  const script = r.sup || r.sub;
  return {
    v: variantOf(r),
    size: (r.size || 1) * (script ? 0.65 : 1),
    line: r.size || 1,
    raise: r.sup ? 0.36 * (r.size || 1) : r.sub ? -0.14 * (r.size || 1) : 0,
    u: !!r.u,
    s: !!r.s,
    color: r.color || null,
  };
}

const ADDRESS_BREAK = /[/?&=_.\-#%]/;

// Turns runs into items: words (made of same-style fragments), spaces, breaks, tabs and pictures.
// Two words with no space between them mark a place where a line may break, such as after a hyphen.
function toItems(runs, fonts, refs) {
  const items = [];
  let word = null;
  const endWord = () => {
    if (word) {
      word.w = word.frags.reduce((a, f) => a + f.w, 0);
      items.push(word);
    }
    word = null;
  };
  const addText = (text, st, ref) => {
    for (const piece of fonts.pieces(text, st.v)) {
      if (piece.alone) endWord();
      word ||= { t: 'w', frags: [], w: 0 };
      word.frags.push({ text: piece.text, st, ref, w: piece.w * st.size, drawn: !!piece.drawn });
      if (piece.alone) endWord();
    }
  };
  let at = 0;
  const full = runs.map(runText).join('');
  for (const r of runs) {
    if (r.text === undefined) {
      endWord();
      if (r.br) items.push({ t: 'br' });
      else if (r.tab) items.push({ t: 'tab', right: r.tab === 'right', w: TAB });
      else items.push({ t: 'img', img: r.img, w: r.w, h: r.h });
      at++;
      continue;
    }
    const st = styleOf(r);
    let from = 0;
    const flush = (to) => {
      while (from < to) {
        const ref = refs.findIndex((f) => at + from >= f.start && at + from < f.end);
        let end = to;
        for (const f of refs) for (const edge of [f.start - at, f.end - at]) if (edge > from && edge < end) end = edge;
        addText(r.text.slice(from, end), st, ref);
        from = end;
      }
    };
    for (let i = 0; i < r.text.length; i++) {
      const c = r.text[i];
      if (c === ' ' || c === '\t' || c === '\u200b' || c === '\u3000') {
        flush(i);
        endWord();
        if (c !== '\u200b') {
          const ref = refs.findIndex((f) => at + i >= f.start && at + i < f.end);
          items.push({ t: 'sp', st, ref, w: fonts.width(' ', st.v) * st.size });
        }
        from = i + 1;
        continue;
      }
      const pos = at + i;
      const letters = /\p{L}/u.test(full[pos - 1] || '') && /\p{L}/u.test(full[pos + 1] || '');
      const inUrl = refs.some((f) => f.kind === 'url' && pos >= f.start && pos < f.end - 1);
      if (c === '—' || ((c === '-' || c === '–') && letters) || (inUrl && ADDRESS_BREAK.test(c) && !/[/:]/.test(full[pos + 1]))) {
        flush(i + 1);
        endWord();
      }
    }
    flush(r.text.length);
  }
  endWord();
  return items;
}

const looksLikeHeading = (p) => {
  const words = p.runs.filter((r) => r.text && r.text.trim());
  if (!words.length) return false;
  if (words.every((r) => r.b) || words.every((r) => r.u) || words.every((r) => (r.size || 1) > 1.1)) return true;
  const text = words.map((r) => r.text).join('');
  return /\p{Lu}.*\p{Lu}/u.test(text) && !/\p{Ll}/u.test(text);
};

function prepareParagraph(p, fonts) {
  const refs = findReferences(paragraphText(p));
  const items = toItems(p.runs, fonts, refs);
  const words = paragraphText(p).trim().split(/[\s\u00a0]+/).length;
  const plain = p.kind === 'p' && !p.marker && !p.rtl && (p.align === 'left' || p.align === 'justify') && !looksLikeHeading(p);
  const out = { t: 'p', p, items, nRefs: refs.length, words, plain };
  out.simple = plain && items.every((x) => x.t === 'w' || x.t === 'sp');
  if (p.marker) {
    const st = styleOf(p.marker);
    const frags = fonts.pieces(p.marker.text, st.v).map((x) => ({ text: x.text, st, ref: -1, w: x.w * st.size, drawn: !!x.drawn }));
    out.marker = { frags, w: frags.reduce((a, f) => a + f.w, 0) };
  }
  return out;
}

export function prepare(doc, fonts) {
  const visit = (blocks) =>
    blocks.map((b) => {
      if (b.t === 'p') return prepareParagraph(b, fonts);
      if (b.t !== 'table') return b;
      return { ...b, rows: b.rows.map((r) => r.map((c) => ({ ...c, blocks: visit(c.blocks) }))) };
    });
  return { fonts, blocks: visit(doc.blocks) };
}

// ---------------------------------------------------------------- breaking lines

const fragScale = (x, scales) => (x.ref >= 0 && scales ? scales[x.ref] : 1);

function itemWidth(x, scales) {
  if (x.t !== 'w') return x.w * (x.t === 'sp' ? fragScale(x, scales) : 1);
  if (!scales) return x.w;
  let w = 0;
  for (const f of x.frags) w += f.w * fragScale(f, scales);
  return w;
}

// Cuts a word that is wider than a whole line.
function splitWord(word, room, scales, fonts) {
  const head = { t: 'w', frags: [], w: 0 };
  const tail = { t: 'w', frags: [], w: 0 };
  let used = 0;
  for (const f of word.frags) {
    const k = fragScale(f, scales);
    if (tail.frags.length) {
      tail.frags.push(f);
      continue;
    }
    if (used + f.w * k <= room + EPS || (f.drawn && !head.frags.length)) {
      head.frags.push(f);
      used += f.w * k;
      continue;
    }
    if (f.drawn) {
      tail.frags.push(f);
      continue;
    }
    const parts = graphemes(f.text);
    let n = 0;
    while (n < parts.length) {
      // Widths simply add up, because kerning and ligatures are off.
      const w = fonts.width(parts[n], f.st.v) * f.st.size * k;
      if (used + w > room + EPS && (n || head.frags.length)) break;
      used += w;
      n++;
      if (used > room + EPS) break;
    }
    const cut = (s) => ({ ...f, text: s, w: fonts.width(s, f.st.v) * f.st.size });
    if (n) head.frags.push(cut(parts.slice(0, n).join('')));
    if (n < parts.length) tail.frags.push(cut(parts.slice(n).join('')));
    used = room;
  }
  for (const x of [head, tail]) x.w = x.frags.reduce((a, f) => a + f.w, 0);
  return [head, tail.frags.length ? tail : null];
}

// Greedy line breaking. Returns [{items, w, start}] with every width already scaled.
function breakLines(items, width, firstOffset, scales, fonts) {
  const lines = [];
  let line = { items: [], w: 0, start: firstOffset };
  let spaces = [];
  let spaceW = 0;
  const used = scales && [...scales]; // the caller goes on to change its copy
  const room = () => width - line.start;
  const push = (x, w) => {
    // Leading spaces are the first thing to go when room is short.
    if (!line.items.length && spaceW + w > room() + EPS) [spaces, spaceW] = [[], 0];
    for (const s of spaces) line.items.push(s);
    line.items.push({ x, w, scales: used });
    line.w += spaceW + w;
    spaces = [];
    spaceW = 0;
  };
  const endLine = (hard) => {
    line.hard = hard;
    lines.push(line);
    line = { items: [], w: 0, start: 0 };
    spaces = [];
    spaceW = 0;
  };
  for (let x of items) {
    if (x.t === 'br') {
      endLine(true);
      continue;
    }
    if (x.t === 'sp') {
      if (!line.items.length && lines.length && !lines[lines.length - 1].hard) continue;
      const w = itemWidth(x, scales);
      spaces.push({ x, w });
      spaceW += w;
      continue;
    }
    if (x.t === 'tab') {
      if (line.w + spaceW + x.w > room() + EPS) endLine(false);
      push(x, x.w);
      continue;
    }
    let w = itemWidth(x, scales);
    if (x.t === 'img' && w > width - line.start) {
      const k = (width - (line.items.length ? 0 : line.start)) / w;
      x = { ...x, w: x.w * k, h: x.h * k };
      w = x.w;
    }
    if (line.items.length && line.w + spaceW + w > room() + EPS) endLine(false);
    while (x.t === 'w' && w > room() + EPS) {
      spaces = [];
      spaceW = 0;
      const [head, tail] = splitWord(x, room(), scales, fonts);
      push(head, itemWidth(head, scales));
      if (!tail) {
        x = null;
        break;
      }
      endLine(false);
      x = tail;
      w = itemWidth(x, scales);
    }
    if (x) push(x, w);
  }
  lines.push(line);
  line.last = true;
  return lines;
}

// Shrinks a paragraph's references only if that saves a line, by as little as possible, and only
// those that matter.
function breakWithReferences(q, width, firstOffset, ctx) {
  const plain = breakLines(q.items, width, firstOffset, null, ctx.fonts);
  if (!ctx.shrinkRefs || !q.nRefs || plain.length < 2) return { lines: plain, shrunk: 0 };
  for (const k of REF_SCALES) {
    if (k * ctx.sizePt < MIN_REF_PT) break;
    const scales = new Array(q.nRefs).fill(k);
    let best = breakLines(q.items, width, firstOffset, scales, ctx.fonts);
    if (best.length >= plain.length) continue;
    if (q.nRefs <= 12) {
      for (let i = 0; i < q.nRefs && q.nRefs > 1; i++) {
        scales[i] = 1;
        const lines = breakLines(q.items, width, firstOffset, scales, ctx.fonts);
        if (lines.length <= best.length) best = lines;
        else scales[i] = k;
      }
    }
    return { lines: best, shrunk: scales.filter((s) => s < 1).length };
  }
  return { lines: plain, shrunk: 0 };
}

// ---------------------------------------------------------------- flowing blocks

function measureLine(line, ctx, spacing) {
  const { ascent, descent } = ctx.fonts;
  let size = 0;
  let picture = 0;
  for (const { x } of line.items) {
    if (x.t === 'w') for (const f of x.frags) size = Math.max(size, f.st.line);
    else if (x.t === 'sp') size = Math.max(size, Math.min(1, x.st.line));
    else if (x.t === 'img') picture = Math.max(picture, x.h);
  }
  size ||= picture ? 0.3 : 1;
  const lead = (size * (spacing - ascent - descent)) / 2;
  line.asc = Math.max(lead + size * ascent, picture + (picture ? 0.1 : 0));
  line.h = line.asc + lead + size * descent;
}

function flowParagraph(q, width, ctx, out) {
  const { p } = q;
  const indent = Math.min(p.indent || 0, width * 0.3, 8);
  let first = Math.max(-indent, Math.min(p.first || 0, 4));
  const markerX = indent + first;
  if (q.marker) first = Math.max(first, first + q.marker.w + 0.3, 0);
  const inner = width - indent;
  const { lines, shrunk } = breakWithReferences(q, inner, first, ctx);
  ctx.stats.shrunk += shrunk;
  if (lines.some((l) => l.start + l.w > inner + 1e-6)) ctx.overflow = true;
  const align = ctx.align && p.kind !== 'h' && p.align !== 'center' && p.align !== 'right' ? ctx.align : p.align;
  const spacing = p.kind === 'h' ? Math.min(ctx.lineSpacing, 1.15) : ctx.lineSpacing;
  lines.forEach((line, i) => {
    measureLine(line, ctx, spacing);
    out.push({
      t: 'line',
      line,
      h: line.h,
      x: indent,
      width: inner,
      align: align || 'left',
      rtl: !!p.rtl,
      gap: i ? 0 : Math.max(ctx.gapAfter, p.before || 0) * ctx.gapScale,
      keep: !!p.keepNext && i === lines.length - 1,
      keepLines: p.kind === 'h' && i < lines.length - 1,
      brk: i === 0 && !!p.pageBreak && ctx.hardBreaks,
      marker: i === 0 && q.marker ? { ...q.marker, x: markerX - indent } : null,
      head: p.kind === 'h',
      no: i,
      of: lines.length,
      joinable: i === lines.length - 1 && q.plain && !line.items.some(({ x }) => x.t === 'tab'),
    });
  });
  ctx.gapAfter = p.after || 0;
}

// Tacks a very short paragraph onto the blank end of the previous paragraph's last line.
function tryJoin(q, ctx, out) {
  if (!ctx.join || !q.simple || q.words > ctx.join || q.p.pageBreak || q.p.first > 0.01) return false;
  const prev = out[out.length - 1];
  if (!prev || prev.t !== 'line' || !prev.joinable) return false;
  if (Math.abs(prev.x - Math.min(q.p.indent || 0, 8)) > 0.01) return false;
  const lines = breakLines(q.items, Infinity, 0, null, ctx.fonts);
  const { line } = prev;
  if (line.start + line.w + JOIN_GAP + lines[0].w > prev.width + EPS) return false;
  line.items.push({ x: { t: 'gap' }, w: JOIN_GAP }, ...lines[0].items);
  line.w += JOIN_GAP + lines[0].w;
  measureLine(line, ctx, ctx.lineSpacing);
  prev.h = line.h;
  ctx.gapAfter = q.p.after || 0;
  ctx.stats.joined++;
  return true;
}

function narrowest(blocks) {
  let w = 0.5;
  for (const q of blocks) {
    if (q.t !== 'p') continue;
    const side = Math.min(q.p.indent || 0, 3) + (q.marker ? q.marker.w : 0);
    for (const x of q.items) if (x.t === 'w') w = Math.max(w, x.w + side);
  }
  return w;
}

function columnWidths(table, width) {
  const cols = table.cols.map((c) => c * width);
  const need = cols.map(() => 0);
  for (const row of table.rows) {
    let at = 0;
    for (const cell of row) {
      if (cell.span === 1) need[at] = Math.max(need[at], narrowest(cell.blocks) + 2 * CELL_PAD + 0.01);
      at += cell.span;
    }
  }
  const total = need.reduce((a, b) => a + b, 0);
  if (total >= width) return need.map((n) => (n / total) * width);
  // Widen columns whose longest word does not fit, at the cost of those with room to spare.
  const short = cols.reduce((a, c, i) => a + Math.max(0, need[i] - c), 0);
  const spare = cols.reduce((a, c, i) => a + Math.max(0, c - need[i]), 0);
  return cols.map((c, i) => (c < need[i] ? need[i] : c - (spare ? ((c - need[i]) / spare) * short : 0)));
}

function flowTable(table, width, ctx, out) {
  const cols = columnWidths(table, width);
  const { gapAfter, join } = ctx;
  ctx.join = 0;
  table.rows.forEach((row, r) => {
    let at = 0;
    let x = 0;
    const cells = row.map((cell) => {
      const w = cols.slice(at, at + cell.span).reduce((a, b) => a + b, 0);
      ctx.gapAfter = 0;
      const items = flow(cell.blocks, Math.max(0.5, w - 2 * CELL_PAD), ctx);
      if (items.length) items[0].gap = 0;
      const made = { x, w, items };
      at += cell.span;
      x += w;
      return made;
    });
    const pad = table.border ? 0.2 : 0.08;
    out.push({
      t: 'row',
      cells,
      pad,
      border: table.border,
      h: 2 * pad + Math.max(0, ...cells.map((c) => stackHeight(c.items))),
      gap: r ? 0 : Math.max(0.5, gapAfter) * ctx.gapScale,
      brk: r === 0 && !!table.pageBreak && ctx.hardBreaks,
    });
  });
  ctx.gapAfter = 0.5;
  ctx.join = join;
}

const stackHeight = (items) => items.reduce((a, it, i) => a + it.h + (i ? it.gap : 0), 0);

function flow(blocks, width, ctx) {
  const out = [];
  for (const q of blocks) {
    if (q.t === 'p') {
      if (!tryJoin(q, ctx, out)) flowParagraph(q, width, ctx, out);
    } else if (q.t === 'table') flowTable(q, width, ctx, out);
    else if (q.t === 'hr') {
      out.push({ t: 'hr', h: 0.1, gap: 0.5 * ctx.gapScale, width, brk: !!q.pageBreak && ctx.hardBreaks });
      ctx.gapAfter = 0.5;
    }
  }
  return out;
}

// ---------------------------------------------------------------- filling pages

function splitRow(row, room) {
  const head = [];
  const tail = [];
  let moved = false;
  for (const c of row.cells) {
    let y = 0;
    let n = 0;
    while (n < c.items.length) {
      const need = (n ? c.items[n].gap : 0) + c.items[n].h;
      if (y + need > room - 2 * row.pad + EPS) break;
      y += need;
      n++;
    }
    if (n) moved = true;
    head.push({ ...c, items: c.items.slice(0, n) });
    tail.push({ ...c, items: c.items.slice(n) });
  }
  if (!moved) return null;
  const make = (cells) => ({ ...row, cells, brk: false, h: 2 * row.pad + Math.max(0, ...cells.map((c) => stackHeight(c.items))) });
  return [make(head), { ...make(tail), gap: 0, rest: true }];
}

// Puts items on pages. Returns null if something cannot fit on a page of its own, or if more than
// maxPages would be needed.
// whole: null, or 'pages' to keep each paragraph on one page, or 'turns' to also let it run between
// two pages that face each other in an open booklet (2 and 3, 4 and 5, and so on).
function paginate(items, height, maxPages, tidyBreaks, whole) {
  const pages = [[]];
  let y = 0;
  const newPage = () => {
    pages.push([]);
    y = 0;
    return pages.length <= maxPages;
  };
  // Height that has to stay together, starting from item i.
  const together = (i) => {
    let h = 0;
    for (let j = i; j < items.length; j++) {
      const it = items[j];
      const pull = it.t === 'line' && tidyBreaks && it.of > 1 && (it.no === 0 || it.no === it.of - 2);
      h += (j > i ? it.gap : 0) + (it.t === 'row' && !(whole && it.h <= height) ? Math.min(it.h, height * 0.4) : it.h);
      if (!(it.keep || it.keepLines || pull)) break;
    }
    return h;
  };
  const mayBreakAfter = (page) => !whole || facesNext(page, whole);
  // The last item of the paragraph that starts at i, along with whatever its heading must stay with.
  const endOf = (i) => {
    let j = i;
    while (j + 1 < items.length && !items[j + 1].brk && (items[j].keep || items[j].keepLines || (items[j].t === 'line' && items[j].no < items[j].of - 1))) j++;
    return j;
  };
  // Would items i to end, started at height y on this page, avoid every break that is not allowed?
  const staysWhole = (i, end, y0, page) => {
    let at = y0;
    for (let j = i; j <= end; j++) {
      const gap = at > 0 ? items[j].gap : 0;
      const need = together(j);
      if (at > 0 && ((at + gap + need > height + EPS && need <= height + EPS) || at + gap + items[j].h > height + EPS)) {
        if (j > i && !mayBreakAfter(page)) return false;
        page++;
        at = 0;
      }
      at += (at > 0 ? gap : 0) + items[j].h;
      if (at > height + EPS) return false;
    }
    return true;
  };
  let gaveUp = false; // on a run of paragraphs chained together that is too long to keep as one
  for (let i = 0; i < items.length; i++) {
    let it = items[i];
    if (whole && it.t === 'line' && it.no === 0) {
      const chained = i > 0 && items[i - 1].keep;
      if (!chained) gaveUp = false;
      if (y > 0 && !it.brk && (!chained || (gaveUp && !items[i - 1].head))) {
        const end = endOf(i);
        if (!staysWhole(i, end, y, pages.length)) {
          if (!staysWhole(i, end, 0, pages.length + 1)) gaveUp = true;
          else if (!newPage()) return null;
        }
      } else if (!chained) gaveUp = !staysWhole(i, endOf(i), 0, pages.length);
    }
    if (it.brk && y > 0 && !newPage()) return null;
    let gap = y > 0 ? it.gap : 0;
    const need = together(i);
    if (y > 0 && y + gap + need > height + EPS && need <= height + EPS) {
      if (!newPage()) return null;
      gap = 0;
    }
    while (y + gap + it.h > height + EPS) {
      const parts = it.t === 'row' && (y === 0 || (whole ? mayBreakAfter(pages.length) || it.h > 2 * height : it.h > height * 0.4)) ? splitRow(it, height - y - gap) : null;
      if (parts) {
        pages[pages.length - 1].push({ it: parts[0], y: y + gap });
        it = parts[1];
      } else if (y === 0) return null;
      if (!newPage()) return null;
      gap = 0;
    }
    pages[pages.length - 1].push({ it, y: y + gap });
    y += gap + it.h;
  }
  return pages;
}

// Booklet pages 2 and 3, 4 and 5 and so on lie side by side when it is open.
const facesNext = (page, whole) => whole === 'turns' && page % 2 === 0;

// Paragraphs left split where they should not be, because they are too long for any page.
function countSplits(pages, whole) {
  let n = 0;
  for (let p = 1; p < pages.length; p++) {
    const first = pages[p][0]?.it;
    if (first && (first.no > 0 || first.rest) && !facesNext(p, whole)) n++;
  }
  return n;
}

// ---------------------------------------------------------------- positions

// Left-to-right order in which to draw a line that mixes writing directions.
function visualOrder(items, baseRtl) {
  const dir = items.map(({ x }) => (x.t === 'w' ? isRtl(x.frags.map((f) => f.text).join('')) : null));
  if (!baseRtl && !dir.includes(true)) return items;
  for (let i = 0; i < dir.length; i++) {
    if (dir[i] !== null) continue;
    const before = i ? dir[i - 1] : baseRtl;
    const after = dir.slice(i).find((d) => d !== null);
    dir[i] = before === after ? before : baseRtl;
  }
  const groups = [];
  items.forEach((x, i) => {
    const g = groups[groups.length - 1];
    if (g && g.rtl === dir[i]) g.items.push(x);
    else groups.push({ rtl: dir[i], items: [x] });
  });
  if (baseRtl) groups.reverse();
  return groups.flatMap((g) => (g.rtl ? g.items.reverse() : g.items));
}

function drawLine(it, x0, y0, unit, ops) {
  const { line } = it;
  const base = y0 + line.asc;
  const spare = it.width - line.start - line.w;
  const nTabs = line.items.filter(({ x }) => x.t === 'tab' && x.right).length;
  let align = it.align;
  if (it.rtl && align === 'left') align = 'right';
  // Right-to-left text has its indent on the right.
  let x = it.rtl ? x0 : x0 + it.x + line.start;
  let stretch = 0;
  let tabFill = 0;
  if (nTabs) tabFill = Math.max(0, spare) / nTabs;
  else if (align === 'center') x += spare / 2;
  else if (align === 'right') x += spare;
  else if (align === 'justify') {
    const n = line.items.filter((k) => k.x.t === 'sp').length;
    const stretchable = !line.last && !line.hard && n && !line.items.some((k) => k.x.t === 'tab');
    if (stretchable) stretch = Math.max(0, spare) / n;
    else if (it.rtl) x += spare;
  }
  const rule = (st, x1, w, size) => {
    if (st.u) ops.push({ k: 'rule', x: x1 * unit, y: (base + 0.12 * size) * unit, w: w * unit, t: 0.05 * size * unit, color: st.color });
    if (st.s) ops.push({ k: 'rule', x: x1 * unit, y: (base - 0.26 * size) * unit, w: w * unit, t: 0.05 * size * unit, color: st.color });
  };
  const frag = (f, w) => {
    const k = f.w ? w / f.w : 1;
    ops.push({
      k: f.drawn ? 'drawn' : 'text',
      text: f.text,
      v: f.st.v,
      color: f.st.color,
      x: x * unit,
      y: (base - f.st.raise) * unit,
      size: f.st.size * k * unit,
      w: w * unit,
    });
    rule(f.st, x, w, f.st.line);
    x += w;
  };
  if (it.marker) {
    const keep = x;
    x = it.rtl ? x0 + it.width - it.marker.x - it.marker.w : x0 + it.x + it.marker.x;
    for (const f of it.marker.frags) frag(f, f.w);
    x = keep;
  }
  for (const { x: item, w, scales } of visualOrder(line.items, it.rtl)) {
    if (item.t === 'w') {
      const frags = isRtl(item.frags.map((f) => f.text).join('')) ? [...item.frags].reverse() : item.frags;
      for (const f of frags) frag(f, f.w * fragScale(f, scales));
    } else if (item.t === 'img') {
      ops.push({ k: 'img', img: item.img, x: x * unit, y: (base - item.h) * unit, w: w * unit, h: item.h * unit });
      x += w;
    } else if (item.t === 'sp') {
      rule(item.st, x, w + stretch, item.st.line);
      x += w + stretch;
    } else x += w + (item.right ? tabFill : 0);
  }
}

function drawItem(it, x, y, unit, ops) {
  if (it.t === 'line') drawLine(it, x, y, unit, ops);
  else if (it.t === 'hr') ops.push({ k: 'rule', x: x * unit, y: y * unit, w: it.width * unit, t: 0.6, color: null });
  else {
    for (const c of it.cells) {
      if (it.border) ops.push({ k: 'box', x: (x + c.x) * unit, y: y * unit, w: c.w * unit, h: it.h * unit });
      let cy = y + it.pad;
      c.items.forEach((k, i) => {
        cy += i ? k.gap : 0;
        drawItem(k, x + c.x + CELL_PAD, cy, unit, ops);
        cy += k.h;
      });
    }
  }
}

/**
 * Lays a prepared document out at one exact setting.
 * s: {size, width, height, lineSpacing, gapScale, maxPages, shrinkRefs, join, align, hardBreaks, tidyBreaks, whole}
 *    size, width and height are in points; width and height are the text area of a page.
 * Returns null when it does not fit, else {pages, stats}. pages() gives drawing instructions in
 * points, measured from the top left of the text area.
 */
export function layout(prepared, s) {
  const width = s.width / s.size;
  const height = s.height / s.size;
  const ctx = {
    fonts: prepared.fonts,
    sizePt: s.size,
    lineSpacing: s.lineSpacing,
    gapScale: s.gapScale,
    shrinkRefs: s.shrinkRefs,
    join: s.join || 0,
    align: s.align || null,
    hardBreaks: !!s.hardBreaks,
    gapAfter: 0,
    stats: { shrunk: 0, joined: 0 },
  };
  const items = flow(capPictures(prepared.blocks, height), width, ctx);
  if (ctx.overflow) return null;
  const pages = paginate(items, height, s.maxPages ?? Infinity, s.tidyBreaks, s.whole);
  if (!pages) return null;
  ctx.stats.split = s.whole ? countSplits(pages, s.whole) : 0;
  return {
    stats: ctx.stats,
    count: pages.length,
    pages: () =>
      pages.map((page) => {
        const ops = [];
        for (const { it, y } of page) drawItem(it, 0, y, s.size, ops);
        return ops;
      }),
  };
}

// No picture may be taller than most of a page, or it could never be placed.
function capPictures(blocks, height) {
  const max = height * 0.9 - 1;
  const fix = (x) => (x.t === 'img' && x.h > max ? { ...x, w: (x.w * max) / x.h, h: max } : x);
  return blocks.map((q) => {
    if (q.t === 'p') return q.items.some((x) => x.t === 'img' && x.h > max) ? { ...q, items: q.items.map(fix) } : q;
    if (q.t !== 'table') return q;
    return { ...q, rows: q.rows.map((r) => r.map((c) => ({ ...c, blocks: capPictures(c.blocks, height) }))) };
  });
}
