// Reads HTML by letting the browser style it in a sealed frame: no scripts, and the page's security
// policy, which the frame inherits, blocks every network request.

import { paperFromCss } from './paper.js';
import { commonest, finishDoc, inkColor } from './model.js';

const SKIP = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'IFRAME', 'OBJECT', 'EMBED', 'VIDEO', 'AUDIO', 'CANVAS', 'INPUT', 'SELECT', 'TEXTAREA', 'BUTTON', 'HEAD', 'TITLE', 'META', 'LINK']);
const INLINE = /^(inline|contents|ruby)/;

export function dataUrlImage(url) {
  const m = /^data:([^;,]+)([^,]*),(.*)$/s.exec(url);
  if (!m) return null;
  try {
    const raw = /;base64/i.test(m[2]) ? atob(m[3].replace(/\s/g, '')) : unescape(decodeURIComponent(m[3]));
    return { mime: m[1].toLowerCase(), bytes: Uint8Array.from(raw, (c) => c.charCodeAt(0)) };
  } catch {
    return null;
  }
}

async function openFrame(source) {
  const parsed = new DOMParser().parseFromString(source, 'text/html');
  parsed.querySelectorAll('script,iframe,frame,object,embed,link,base,meta').forEach((e) => e.remove());
  // The security policy would block these anyway; this way they are never even asked for.
  for (const e of parsed.querySelectorAll('[src],[srcset],[poster],[background]')) {
    for (const a of ['srcset', 'poster', 'background']) e.removeAttribute(a);
    const src = e.getAttribute('src');
    if (src && !/^data:/i.test(src)) {
      e.removeAttribute('src');
      e.dataset.missing = '1';
    }
  }
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-same-origin');
  frame.style.cssText = 'position:fixed;left:-9999px;top:0;width:800px;height:1000px;visibility:hidden;color-scheme:light';
  const loaded = new Promise((ok) => frame.addEventListener('load', ok, { once: true }));
  frame.srcdoc = '<!DOCTYPE html>' + parsed.documentElement.outerHTML;
  document.body.append(frame);
  await loaded;
  return frame;
}

const roman = (n) => {
  let out = '';
  for (const [v, s] of [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']]) while (n >= v) [out, n] = [out + s, n - v];
  return out;
};
const letters = (n) => (n > 0 ? letters(Math.floor((n - 1) / 26)) + String.fromCharCode(97 + ((n - 1) % 26)) : '');

export function numberLabel(n, format) {
  if (/roman/i.test(format)) return /^upper/i.test(format) ? roman(n).toUpperCase() : roman(n);
  if (/(alpha|letter|latin)/i.test(format)) return /^upper/i.test(format) ? letters(n).toUpperCase() : letters(n);
  return /leading-zero|decimalZero/i.test(format) && n < 10 ? `0${n}` : String(n);
}

export async function parseHtml(source) {
  const frame = await openFrame(source);
  try {
    return { ...read(frame.contentDocument.body, frame.contentWindow), paper: paperFromCss(source) };
  } finally {
    frame.remove();
  }
}

function read(body, win) {
  const warnings = new Set();
  const style = (e) => win.getComputedStyle(e);
  const px = (s) => parseFloat(s) || 0;

  const counts = new Map();
  const walker = win.document.createTreeWalker(body, 4 /* text nodes */);
  while (walker.nextNode()) {
    const e = walker.currentNode.parentElement;
    if (e.closest('script,style,template,noscript')) continue;
    const n = walker.currentNode.data.trim().length;
    const size = px(style(e).fontSize);
    if (n && size) counts.set(size, (counts.get(size) || 0) + n);
  }
  const base = commonest(counts, 16);
  const ratio = (size) => Math.min(3.5, Math.max(0.5, Math.round((size / base) * 100) / 100));

  function pictureRun(e) {
    const src = e.getAttribute('src') || '';
    const img = dataUrlImage(src);
    if (!img || !e.naturalWidth) {
      if (src || e.dataset.missing) warnings.add('Some pictures were left out because they are not stored inside the document.');
      return null;
    }
    const box = e.getBoundingClientRect();
    const w = box.width || e.naturalWidth;
    return { img, w: w / base, h: (box.height || (w * e.naturalHeight) / e.naturalWidth) / base };
  }

  // Adds the inline content of a node to runs.
  function inline(node, runs, deco) {
    if (node.nodeType === 3) {
      const e = node.parentElement;
      const cs = style(e);
      if (cs.visibility === 'hidden' && !frameHidden) return;
      const keep = /^(pre|break-spaces)/.test(cs.whiteSpaceCollapse === 'preserve' ? 'pre' : cs.whiteSpace);
      const keepLines = keep || cs.whiteSpace === 'pre-line';
      let text = node.data;
      if (/symbol|wingdings/i.test(cs.fontFamily) && text.trim().length === 1) text = '•';
      if (cs.textTransform === 'uppercase') text = text.toUpperCase();
      const va = e.closest('sup,sub') ? e.closest('sup,sub').tagName.toLowerCase() : /^(super|sub)$/.test(cs.verticalAlign) ? cs.verticalAlign : '';
      const rgb = (cs.color.match(/[\d.]+/g) || [0, 0, 0]).map(Number);
      const script = va.startsWith('su');
      const run = {
        b: Number(cs.fontWeight) >= 600,
        i: /italic|oblique/.test(cs.fontStyle),
        u: deco.u,
        s: deco.s,
        sup: va === 'sup' || va === 'super',
        sub: va === 'sub',
        size: ratio(script ? px(style((e.closest('sup,sub') || e).parentElement).fontSize) : px(cs.fontSize)),
        color: inkColor(...rgb),
      };
      text.split(keepLines ? /\n/ : /(?!)/).forEach((part, i) => {
        if (i) runs.push({ br: true });
        const t = keep ? part.replace(/\t/g, '    ') : part.replace(/[ \t\r\n\f]+/g, ' ');
        if (t) runs.push({ ...run, text: t, keep });
      });
      return;
    }
    if (node.nodeType !== 1 || SKIP.has(node.tagName)) return;
    if (node.tagName === 'BR') {
      runs.push({ br: true });
      return;
    }
    const cs = style(node);
    if (cs.display === 'none') return;
    if (node.tagName === 'IMG') {
      const r = pictureRun(node);
      if (r) runs.push(r);
      return;
    }
    if (node.tagName.toLowerCase() === 'svg') {
      warnings.add('Drawings (SVG) were left out.');
      return;
    }
    const line = cs.textDecorationLine;
    // Links are not underlined: on paper it only makes them harder to read.
    const link = node.tagName === 'A' && node.hasAttribute('href');
    const next = { u: deco.u || (!link && line.includes('underline')), s: deco.s || line.includes('line-through') };
    for (const c of node.childNodes) inline(c, runs, next);
  }
  const frameHidden = style(body).visibility === 'hidden';

  function trim(runs) {
    let space = true;
    const out = [];
    for (const r of runs) {
      if (r.text === undefined) {
        out.push(r);
        space = !!r.br;
        continue;
      }
      const { keep, ...run } = r;
      if (!keep && space) run.text = run.text.replace(/^ /, '');
      if (!run.text) continue;
      space = !keep && run.text.endsWith(' ');
      out.push(run);
    }
    const last = out[out.length - 1];
    if (last && last.text) last.text = last.text.replace(/ +$/, '');
    return out;
  }

  const isBlock = (n) => n.nodeType === 1 && !SKIP.has(n.tagName) && n.tagName !== 'BR' && n.tagName !== 'IMG' && !INLINE.test(style(n).display) && style(n).display !== 'none';
  const holdsBlock = (n) => n.nodeType === 1 && !SKIP.has(n.tagName) && style(n).display !== 'none' && (isBlock(n) || [...n.children].some(holdsBlock));

  function readTable(table) {
    const grid = [];
    const spans = [];
    let border = Number(table.getAttribute('border')) > 0;
    [...table.rows].forEach((tr) => {
      if (style(tr).display === 'none') return;
      const row = [];
      let col = 0;
      const covered = () => {
        while (spans[col] > 0) {
          spans[col]--;
          row.push({ blocks: [], span: 1 });
          col++;
        }
      };
      for (const td of tr.cells) {
        covered();
        const cs = style(td);
        if (cs.display === 'none') continue;
        if (px(cs.borderTopWidth) + px(cs.borderBottomWidth) > 0) border = true;
        const span = Math.max(1, td.colSpan);
        if (td.rowSpan > 1) for (let k = 0; k < span; k++) spans[col + k] = td.rowSpan - 1;
        const raw = block(td, { u: false, s: false }, 0);
        row.push({ raw, blocks: flat(raw), span, px: td.getBoundingClientRect().width });
        col += span;
      }
      covered();
      if (row.length) grid.push(row);
    });
    const n = Math.max(0, ...grid.map((r) => r.reduce((a, c) => a + c.span, 0)));
    if (!n) return [];
    if (n === 1) return grid.flatMap((r) => r[0].raw || []); // a one-column table is only there for looks
    const cols = new Array(n).fill(0);
    for (const r of grid) {
      let at = 0;
      for (const c of r) {
        if (c.px) for (let k = 0; k < c.span; k++) if (c.span === 1 || !cols[at + k]) cols[at + k] = Math.max(c.span === 1 ? cols[at + k] : 0, c.px / c.span);
        at += c.span;
      }
      if (at < n) r.push({ blocks: [], span: n - at });
    }
    const total = cols.reduce((a, b) => a + (b || 1), 0);
    return [{ t: 'table', cols: cols.map((c) => (c || 1) / total), rows: grid, border }];
  }
  // A table inside a table cell is read as plain paragraphs.
  const flat = (blocks) => blocks.flatMap((b) => (b.t === 'table' ? b.rows.flatMap((r) => r.flatMap((c) => flat(c.blocks))) : b.t === 'p' ? [b] : []));

  function markerFor(li) {
    const cs = style(li);
    const kind = cs.listStyleType;
    if (kind === 'none') return null;
    const list = li.parentElement;
    if (/^(disc|circle|square)$/.test(kind) || !list) return { text: kind === 'circle' ? '–' : '•' };
    let n = list.tagName === 'OL' ? list.start - 1 : 0;
    for (const c of list.children) {
      if (c.tagName !== 'LI') continue;
      n = c.hasAttribute('value') ? c.value : n + 1;
      if (c === li) break;
    }
    return { text: `${numberLabel(n, kind)}.` };
  }

  // Reads a block element into blocks.
  function block(el, deco, indent) {
    const cs = style(el);
    if (el.tagName === 'TABLE') return readTable(el);
    if (el.tagName === 'HR') return [{ t: 'hr' }];
    const line = cs.textDecorationLine;
    const inner = { u: deco.u || line.includes('underline'), s: deco.s || line.includes('line-through') };
    if (/^(UL|OL)$/.test(el.tagName) && px(cs.paddingLeft) + px(cs.marginLeft) > 5) indent += 1.5;
    if (/^(BLOCKQUOTE|DD)$/.test(el.tagName)) indent += 1.5;
    const h = /^H([1-6])$/.exec(el.tagName);
    const out = [];
    let runs = [];
    const make = (r) => ({
      t: 'p',
      kind: h ? 'h' : 'p',
      keepNext: !!h,
      runs: r,
      align: cs.textAlign === 'center' || cs.textAlign === '-webkit-center' ? 'center' : /right$|^end$/.test(cs.textAlign) && cs.direction !== 'rtl' ? 'right' : cs.textAlign === 'justify' ? 'justify' : 'left',
      rtl: cs.direction === 'rtl',
      indent,
      first: Math.max(0, px(cs.textIndent) / base),
      before: 0,
      after: 0,
    });
    const flush = () => {
      const list = trim(runs);
      runs = [];
      // Two line breaks in a row are how many pages mark a new paragraph.
      let part = [];
      const parts = [part];
      list.forEach((r, i) => {
        if (r.br && list[i + 1]?.br) {
          part = [];
          parts.push(part);
        } else if (!(r.br && !part.length)) part.push(r);
      });
      parts.forEach((q, i) => {
        if (!q.some((r) => r.img || r.text?.trim())) return;
        const p = make(q);
        if (i) p.before = 0.8;
        out.push(p);
      });
    };
    const visit = (n, d) => {
      if (n.nodeType === 1 && holdsBlock(n)) {
        flush();
        if (isBlock(n)) out.push(...block(n, d, indent));
        else {
          const l = style(n).textDecorationLine;
          const nd = { u: d.u || (n.tagName !== 'A' && l.includes('underline')), s: d.s || l.includes('line-through') };
          for (const c of n.childNodes) visit(c, nd);
        }
      } else inline(n, runs, d);
    };
    for (const n of el.childNodes) visit(n, inner);
    flush();
    if (!out.length) return out;
    if (cs.display === 'list-item') {
      const marker = markerFor(el);
      const target = out[0];
      if (marker && target.t === 'p' && !target.marker) {
        const lead = target.runs.find((r) => r.text) || {};
        target.marker = { ...marker, b: lead.b && /\d|\w/.test(marker.text), size: lead.size, color: lead.color };
        target.kind = 'li';
        target.first = -1.2;
      }
    }
    const gap = (s) => Math.min(1.5, px(s) / base);
    out[0].before = Math.max(out[0].before || 0, gap(cs.marginTop), el.tagName === 'BODY' ? 0 : gap(cs.paddingTop));
    const last = out[out.length - 1];
    last.after = Math.max(last.after || 0, gap(cs.marginBottom), el.tagName === 'BODY' ? 0 : gap(cs.paddingBottom));
    if (/^(page|always|left|right)$/.test(cs.breakBefore)) out.unshift({ t: 'break' });
    if (/^(page|always|left|right)$/.test(cs.breakAfter)) out.push({ t: 'break' });
    return out;
  }

  return finishDoc({ blocks: block(body, { u: false, s: false }, 0), warnings: [...warnings] });
}
