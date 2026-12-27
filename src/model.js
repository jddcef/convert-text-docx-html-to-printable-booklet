// The document model shared by the readers and the layout engine.
//
// doc    {blocks, warnings}
// block  {t:'p', kind:'p'|'h'|'li', runs, align, indent, first, marker, before, after, rtl, keepNext, pageBreak}
//        {t:'table', cols:[share], rows:[[{blocks, span}]], border}
//        {t:'hr'}   {t:'break'}
// run    {text, b, i, u, s, sup, sub, size, color}   {br:true}   {tab:true|'right'}   {img:{mime, bytes}, w, h}
//
// Every length (indent, before, after, picture sizes) is in "em": multiples of the body font size.
// That lets the whole document scale with one number.

import { findReferences, removalRanges } from './refs.js';

export function* paragraphs(blocks) {
  for (const b of blocks) {
    if (b.t === 'p') yield b;
    else if (b.t === 'table') for (const row of b.rows) for (const c of row) yield* paragraphs(c.blocks);
  }
}

// One character per non-text run keeps offsets in step with the runs.
export const runText = (r) => (r.text !== undefined ? r.text : r.br ? '\n' : r.tab ? '\t' : '\ufffc');
export const paragraphText = (p) => p.runs.map(runText).join('');

const cleanText = (s) =>
  s
    .normalize('NFC')
    .replace(/[\u00ad\u200c\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '')
    .replace(/[\uf000-\uf0ff]/g, '•')
    .replace(/[\r\n\u2028\u2029]/g, ' ')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '');

const isBlank = (p) => p.runs.every((r) => r.text !== undefined && !/[^\s\u00a0]/.test(r.text)) && !p.marker;

// Tidies what a reader produced: cleans characters, and turns empty paragraphs into a modest gap.
export function finishDoc(doc) {
  const tidy = (blocks) => {
    const out = [];
    let gap = 0;
    let breakNext = false;
    for (const original of blocks) {
      const b = { ...original };
      if (b.t === 'break') {
        breakNext = true;
        continue;
      }
      if (b.t === 'p') {
        b.runs = b.runs
          .map((r) => (r.text === undefined ? r : { ...r, text: cleanText(r.text) }))
          .filter((r) => r.text !== '');
        while (b.runs.length && b.runs[b.runs.length - 1].br) b.runs.pop();
        while (b.runs.length && b.runs[0].br) b.runs.shift();
        if (isBlank(b)) {
          gap = 0.8;
          breakNext ||= !!b.pageBreak;
          continue;
        }
        b.before = Math.max(b.before || 0, gap);
      } else if (b.t === 'table') {
        b.rows = b.rows.filter((r) => r.length);
        b.rows = b.rows.map((row) => row.map((c) => ({ ...c, blocks: tidy(c.blocks) })));
        if (!b.rows.length) continue;
      }
      if (breakNext) b.pageBreak = true;
      breakNext = false;
      gap = 0;
      out.push(b);
    }
    return out;
  };
  doc.blocks = tidy(doc.blocks);
  return doc;
}

// Font size used by most of the text; everything else is stored relative to it.
export function commonest(counts, fallback) {
  let best = fallback;
  let most = 0;
  for (const [size, n] of counts) if (n > most) [best, most] = [size, n];
  return best;
}

// Dark enough to read on white paper, or null for plain black.
export function inkColor(r, g, b) {
  if (r + g + b < 60) return null;
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  if (luminance > 0.62) return null;
  return '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
}

export function listReferences(doc) {
  const out = [];
  let n = 0;
  for (const p of paragraphs(doc.blocks)) {
    const text = paragraphText(p);
    for (const f of findReferences(text)) {
      out.push({
        id: n++,
        kind: f.kind,
        text: f.text,
        safe: f.safe,
        before: text.slice(Math.max(0, f.start - 30), f.start),
        after: text.slice(f.end, f.end + 20),
      });
    }
  }
  return out;
}

// A copy of the document without the references whose ids are in the set.
export function removeReferences(doc, ids) {
  if (!ids.size) return doc;
  let n = 0;
  const visit = (blocks) => {
    const out = [];
    for (const b of blocks) {
      if (b.t === 'table') {
        out.push({ ...b, rows: b.rows.map((r) => r.map((c) => ({ ...c, blocks: visit(c.blocks) }))) });
        continue;
      }
      if (b.t !== 'p') {
        out.push(b);
        continue;
      }
      const text = paragraphText(b);
      const chosen = findReferences(text).filter(() => ids.has(n++));
      if (!chosen.length) {
        out.push(b);
        continue;
      }
      const ranges = removalRanges(text, chosen);
      const runs = [];
      let at = 0;
      for (const r of b.runs) {
        const len = runText(r).length;
        if (r.text === undefined) {
          if (!ranges.some((x) => at >= x.start && at < x.end)) runs.push(r);
        } else {
          let kept = '';
          for (let i = 0; i < len; i++) if (!ranges.some((x) => at + i >= x.start && at + i < x.end)) kept += r.text[i];
          if (kept) runs.push({ ...r, text: kept });
        }
        at += len;
      }
      const p = { ...b, runs };
      while (runs.length && runs[runs.length - 1].br) runs.pop();
      while (runs.length && runs[0].br) runs.shift();
      if (!runs.every((r) => r.text !== undefined && !r.text.trim())) out.push(p);
      else if (b.pageBreak) out.push({ t: 'break' });
    }
    return out;
  };
  return finishDoc({ ...doc, blocks: visit(doc.blocks) });
}
