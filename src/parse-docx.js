// Reads a Word .docx file (a zip of XML files).

import { unzipSync, strFromU8 } from 'fflate';
import { commonest, finishDoc, inkColor } from './model.js';
import { paperOf } from './paper.js';
import { numberLabel } from './parse-html.js';

const kids = (e, name) => (e ? [...e.children].filter((c) => c.localName === name) : []);
const kid = (e, name) => (e ? [...e.children].find((c) => c.localName === name) : undefined);
const attr = (e, name) => {
  if (!e) return undefined;
  for (const a of e.attributes) if (a.localName === name) return a.value;
  return undefined;
};
const val = (e, name) => attr(kid(e, name), 'val');
const num = (s, otherwise = 0) => (Number.isFinite(parseFloat(s)) ? parseFloat(s) : otherwise);
// A Word on/off property: present without a value means on.
const flag = (e, name) => {
  const k = kid(e, name);
  return k ? !/^(0|false|off|none)$/i.test(attr(k, 'val') ?? '1') : undefined;
};
const deep = (e, name) => (e ? [...e.getElementsByTagName('*')].filter((c) => c.localName === name) : []);
const defined = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', svg: 'image/svg+xml' };

export class DocumentError extends Error {}

export function parseDocx(bytes) {
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) {
    throw new DocumentError('This is an old .doc file, or it has a password. Open it in Word, save it as .docx without a password, then try again.');
  }
  let files;
  try {
    files = unzipSync(bytes);
  } catch {
    throw new DocumentError('This file could not be read as a Word document.');
  }
  const xml = (path) => (files[path] ? new DOMParser().parseFromString(strFromU8(files[path]), 'application/xml').documentElement : null);
  const relations = (path) => {
    const m = /^(.*\/)?([^/]+)$/.exec(path);
    const root = xml(`${m[1] || ''}_rels/${m[2]}.rels`);
    return new Map(kids(root, 'Relationship').map((r) => [attr(r, 'Id'), { type: attr(r, 'Type') || '', target: resolve(m[1] || '', attr(r, 'Target') || '') }]));
  };
  const resolve = (dir, target) => {
    if (/^[a-z]+:/i.test(target)) return target;
    const out = [];
    for (const part of (target.startsWith('/') ? target : dir + target).split('/')) {
      if (part === '..') out.pop();
      else if (part && part !== '.') out.push(part);
    }
    return out.join('/');
  };
  const top = xml('_rels/.rels');
  const main = kids(top, 'Relationship').find((r) => /\/officeDocument$/.test(attr(r, 'Type') || ''));
  const mainPath = main ? resolve('', attr(main, 'Target')) : 'word/document.xml';
  const root = xml(mainPath);
  const body = kid(root, 'body');
  if (!body) throw new DocumentError('This file does not look like a Word document.');

  const rels = relations(mainPath);
  const part = (suffix) => {
    for (const r of rels.values()) if (r.type.endsWith(`/${suffix}`)) return xml(r.target);
    return null;
  };
  const warnings = new Set();

  // ---- styles

  const textProps = (e) => {
    if (!e) return {};
    const u = val(e, 'u');
    const va = val(e, 'vertAlign');
    const sz = val(e, 'sz');
    const color = val(e, 'color');
    return defined({
      b: flag(e, 'b'),
      i: flag(e, 'i'),
      u: kid(e, 'u') ? u !== 'none' : undefined,
      s: flag(e, 'strike') ?? flag(e, 'dstrike'),
      caps: flag(e, 'caps') ?? flag(e, 'smallCaps'),
      hidden: flag(e, 'vanish'),
      va,
      pt: sz ? num(sz) / 2 : undefined,
      color,
    });
  };
  const paraProps = (e) => {
    if (!e) return {};
    const ind = kid(e, 'ind');
    const sp = kid(e, 'spacing');
    const np = kid(e, 'numPr');
    const tw = (el, ...names) => {
      for (const n of names) if (attr(el, n) !== undefined) return num(attr(el, n)) / 20;
      return undefined;
    };
    const hanging = tw(ind, 'hanging');
    const outline = val(e, 'outlineLvl');
    return defined({
      jc: val(e, 'jc'),
      left: tw(ind, 'left', 'start'),
      first: hanging !== undefined ? -hanging : tw(ind, 'firstLine'),
      before: /^(1|true|on)$/.test(attr(sp, 'beforeAutospacing') || '') ? 12 : tw(sp, 'before'),
      after: /^(1|true|on)$/.test(attr(sp, 'afterAutospacing') || '') ? 12 : tw(sp, 'after'),
      numId: val(np, 'numId'),
      lvl: val(np, 'ilvl'),
      outline: outline === undefined ? undefined : num(outline),
      keepNext: flag(e, 'keepNext'),
      pageBreak: flag(e, 'pageBreakBefore'),
      rtl: flag(e, 'bidi'),
      snug: flag(e, 'contextualSpacing'),
      rightTab: kids(kid(e, 'tabs'), 'tab').some((t) => /^(right|end)$/.test(attr(t, 'val') || '')) || undefined,
    });
  };

  const stylesRoot = part('styles');
  const defaults = kid(stylesRoot, 'docDefaults');
  const baseText = { pt: 10, ...textProps(kid(kid(defaults, 'rPrDefault'), 'rPr')) };
  const basePara = paraProps(kid(kid(defaults, 'pPrDefault'), 'pPr'));
  const styleEls = new Map(kids(stylesRoot, 'style').map((s) => [attr(s, 'styleId'), s]));
  const defaultPara = kids(stylesRoot, 'style').find((s) => attr(s, 'type') === 'paragraph' && /^(1|true|on)$/.test(attr(s, 'default') || ''));
  const styleCache = new Map();
  const styleOf = (id, depth = 0) => {
    if (!id || !styleEls.has(id) || depth > 20) return { text: {}, para: {}, name: '', border: false };
    if (styleCache.has(id)) return styleCache.get(id);
    const e = styleEls.get(id);
    const up = styleOf(val(e, 'basedOn'), depth + 1);
    const made = {
      text: { ...up.text, ...textProps(kid(e, 'rPr')) },
      para: { ...up.para, ...paraProps(kid(e, 'pPr')) },
      name: (val(e, 'name') || '').toLowerCase(),
      border: up.border || hasBorder(kid(kid(e, 'tblPr'), 'tblBorders')),
    };
    styleCache.set(id, made);
    return made;
  };
  function hasBorder(e) {
    return !!e && [...e.children].some((b) => !/^(nil|none)$/.test(attr(b, 'val') || 'none'));
  }

  // ---- list numbers

  const numbering = part('numbering');
  const abstracts = new Map(kids(numbering, 'abstractNum').map((a) => [attr(a, 'abstractNumId'), a]));
  const level = (e) => ({
    start: num(val(e, 'start'), 1),
    format: val(e, 'numFmt') || 'decimal',
    text: val(e, 'lvlText') ?? '',
    para: paraProps(kid(e, 'pPr')),
    run: textProps(kid(e, 'rPr')),
  });
  const lists = new Map();
  for (const n of kids(numbering, 'num')) {
    let abs = abstracts.get(val(n, 'abstractNumId'));
    const link = val(abs, 'numStyleLink');
    if (link) abs = [...abstracts.values()].find((a) => val(a, 'styleLink') === link) || abs;
    const levels = [];
    for (const l of kids(abs, 'lvl')) levels[num(attr(l, 'ilvl'))] = level(l);
    const restart = {};
    for (const o of kids(n, 'lvlOverride')) {
      const i = num(attr(o, 'ilvl'));
      if (kid(o, 'lvl')) levels[i] = level(kid(o, 'lvl'));
      const s = val(o, 'startOverride');
      if (s !== undefined) restart[i] = num(s, 1);
    }
    lists.set(attr(n, 'numId'), { key: abs ? attr(abs, 'abstractNumId') : '', levels, restart, used: false });
  }
  const counters = new Map();
  const nextMarker = (numId, lvl) => {
    const list = lists.get(numId);
    const def = list?.levels[lvl];
    if (!def) return null;
    if (!counters.has(list.key)) counters.set(list.key, []);
    const count = counters.get(list.key);
    if (!list.used) {
      list.used = true;
      for (const [i, s] of Object.entries(list.restart)) count[i] = s - 1;
    }
    count[lvl] = (count[lvl] ?? def.start - 1) + 1;
    count.length = lvl + 1;
    if (def.format === 'bullet') return { def, text: /^[\u2013\u2014\-–oo]$/.test(def.text) ? '–' : '•' };
    if (def.format === 'none') return { def, text: def.text.replace(/%\d/g, '') };
    const text = def.text.replace(/%(\d)/g, (_, d) => {
      const i = Number(d) - 1;
      return numberLabel(count[i] ?? list.levels[i]?.start ?? 1, list.levels[i]?.format || 'decimal');
    });
    return { def, text };
  };

  // ---- content

  const sizes = new Map();
  const notes = [];
  const note = (kind, id) => {
    const key = `${kind}${id}`;
    let i = notes.findIndex((n) => n.key === key);
    if (i < 0) i = notes.push({ key, kind, id }) - 1;
    return String(i + 1);
  };

  function picture(ids, w, h, imgRels) {
    for (const id of ids) {
      const target = imgRels.get(id)?.target;
      const bytesOf = target && files[target];
      const mime = MIME[(target || '').split('.').pop().toLowerCase()];
      if (bytesOf && mime) return { img: { mime, bytes: bytesOf }, wPt: w, hPt: h };
    }
    warnings.add('Some pictures were left out because their format (such as EMF or WMF) cannot be shown in a browser.');
    return null;
  }

  // Walks the inline content of a paragraph. "extra" collects blocks from text boxes inside it.
  function inline(parent, base, runs, extra, imgRels, field) {
    for (const e of parent.children) {
      switch (e.localName) {
        case 'r':
          textRun(e, base, runs, extra, imgRels, field);
          break;
        case 'hyperlink':
        case 'ins':
        case 'moveTo':
        case 'smartTag':
        case 'customXml':
        case 'fldSimple':
        case 'dir':
        case 'bdo':
          inline(e, base, runs, extra, imgRels, field);
          break;
        case 'sdt':
          if (kid(e, 'sdtContent')) inline(kid(e, 'sdtContent'), base, runs, extra, imgRels, field);
          break;
        case 'oMath':
        case 'oMathPara': {
          const text = deep(e, 't').map((t) => t.textContent).join('');
          if (text) runs.push({ ...look(base), text });
          warnings.add('Equations were turned into plain text. Check that they still read correctly.');
          break;
        }
        default:
      }
    }
  }

  function look(p) {
    let color = null;
    if (/^[0-9a-f]{6}$/i.test(p.color || '')) color = inkColor(...[0, 2, 4].map((i) => parseInt(p.color.slice(i, i + 2), 16)));
    return { b: !!p.b, i: !!p.i, u: !!p.u, s: !!p.s, sup: p.va === 'superscript', sub: p.va === 'subscript', pt: p.pt, color };
  }

  function textRun(r, base, runs, extra, imgRels, field) {
    const rPr = kid(r, 'rPr');
    const styleId = val(rPr, 'rStyle');
    const charStyle = styleOf(styleId);
    const direct = textProps(rPr);
    const p = { ...base, ...charStyle.text, ...direct };
    // Link text is printed plainly.
    if (/hyperlink/.test(charStyle.name)) {
      if (direct.u === undefined) p.u = base.u;
      if (direct.color === undefined) p.color = base.color;
    }
    if (p.hidden) return;
    const style = look(p);
    const add = (text) => {
      if (field.depth && field.code[field.depth]) return;
      const t = p.caps ? text.toUpperCase() : text;
      sizes.set(p.pt, (sizes.get(p.pt) || 0) + t.trim().length);
      runs.push({ ...style, text: t });
    };
    const content = (parent) => {
      for (const e of parent.children) {
        switch (e.localName) {
          case 't':
            add(e.textContent);
            break;
          case 'tab':
          case 'ptab':
            runs.push({ tab: base.rightTab && !runs.some((x) => x.tab === 'right') ? 'right' : true });
            break;
          case 'br':
            if (/^(page|column)$/.test(attr(e, 'type') || '')) runs.push({ page: attr(e, 'type') === 'page', br: true });
            else runs.push({ br: true });
            break;
          case 'cr':
            runs.push({ br: true });
            break;
          case 'noBreakHyphen':
            add('\u2011');
            break;
          case 'sym':
            add(/symbol|wingdings|webdings/i.test(attr(e, 'font') || '') ? '•' : String.fromCharCode(parseInt(attr(e, 'char') || '2022', 16)));
            break;
          case 'fldChar': {
            const type = attr(e, 'fldCharType');
            if (type === 'begin') field.code[++field.depth] = true;
            else if (type === 'separate') field.code[field.depth] = false;
            else if (type === 'end' && field.depth) field.depth--;
            break;
          }
          case 'footnoteReference':
          case 'endnoteReference':
            runs.push({ ...style, sup: true, text: note(e.localName === 'footnoteReference' ? 'footnotes' : 'endnotes', attr(e, 'id')) });
            break;
          case 'AlternateContent':
            content(kid(e, 'Choice') || kid(e, 'Fallback') || e);
            break;
          case 'drawing':
          case 'pict':
          case 'object':
            drawing(e, runs, extra, imgRels);
            break;
          default:
        }
      }
    };
    content(r);
  }

  function drawing(e, runs, extra, imgRels) {
    const box = deep(e, 'txbxContent')[0];
    if (box) {
      extra.push(...blocksOf(box, imgRels));
      return;
    }
    if (e.localName === 'drawing') {
      const size = deep(e, 'extent')[0];
      const blips = deep(e, 'blip');
      const w = num(attr(size, 'cx')) / 12700;
      const h = num(attr(size, 'cy')) / 12700;
      if (blips.length && w && h) {
        for (const b of blips) {
          const alt = deep(b, 'svgBlip').map((s) => attr(s, 'embed'));
          const run = picture([attr(b, 'embed'), ...alt], w, h, imgRels);
          if (run) runs.push(run);
        }
      } else if (deep(e, 'chart').length || deep(e, 'relIds').length) warnings.add('Charts and SmartArt were left out.');
      return;
    }
    const data = deep(e, 'imagedata')[0];
    if (!data) return;
    const css = deep(e, 'shape').map((s) => attr(s, 'style') || '').join(';');
    const dim = (n) => {
      const m = new RegExp(`(?:^|;)\\s*${n}:([\\d.]+)(pt|in|px|cm|mm)?`).exec(css);
      return m ? num(m[1]) * { pt: 1, in: 72, px: 0.75, cm: 28.35, mm: 2.835 }[m[2] || 'px'] : 0;
    };
    if (dim('width') && dim('height')) {
      const run = picture([attr(data, 'id')], dim('width'), dim('height'), imgRels);
      if (run) runs.push(run);
    }
  }

  const field = { depth: 0, code: [] };

  function paragraph(e, imgRels, tableText) {
    const pPr = kid(e, 'pPr');
    const styleId = val(pPr, 'pStyle') || attr(defaultPara, 'styleId');
    const style = styleOf(styleId);
    const own = paraProps(pPr);
    const merged = { ...basePara, ...style.para, ...own };
    let marker = null;
    let listPara = {};
    if (merged.numId && merged.numId !== '0') {
      marker = nextMarker(merged.numId, num(merged.lvl));
      if (marker) listPara = marker.def.para;
    }
    const pp = { ...basePara, ...(own.numId ? style.para : {}), ...listPara, ...(own.numId ? {} : style.para), ...own };
    const text = { ...baseText, ...tableText, ...style.text, rightTab: pp.rightTab };
    const heading = /^(heading \d|title|subtitle)/.test(style.name) || (merged.outline !== undefined && merged.outline < 9);
    const runs = [];
    const extra = [];
    inline(e, text, runs, extra, imgRels, field);

    const make = (list) => ({
      t: 'p',
      kind: heading ? 'h' : marker ? 'li' : 'p',
      keepNext: heading || !!pp.keepNext,
      runs: list,
      align: /^(center|right|both|end|distribute)$/.test(pp.jc || '') ? { center: 'center', right: 'right', end: 'right', both: 'justify', distribute: 'justify' }[pp.jc] : 'left',
      rtl: !!pp.rtl,
      leftPt: pp.left || 0,
      firstPt: pp.first || 0,
      beforePt: pp.before || 0,
      afterPt: pp.after || 0,
      snug: pp.snug && styleId,
    });
    const out = [];
    let list = [];
    for (const r of runs) {
      if (r.page) {
        out.push(make(list), { t: 'break' });
        list = [];
      } else list.push(r);
    }
    out.push(make(list));
    if (marker?.text) {
      const lead = runs.find((r) => r.text) || look(text);
      const m = marker.def.run;
      const target = out.find((b) => b.t === 'p' && b.runs.length);
      if (target) target.marker = { text: marker.text, b: m.b ?? (/\w/.test(marker.text) && !!lead.b), i: !!m.i, pt: m.pt || lead.pt, color: null };
    }
    if (pp.pageBreak) out.unshift({ t: 'break' });
    // Unnumbered empty paragraphs still leave a gap; ones that only held a text box do not.
    if (extra.length && !runs.length) return [...out.filter((b) => b.t !== 'p'), ...extra];
    return [...out, ...extra];
  }

  function table(e, imgRels) {
    const tblPr = kid(e, 'tblPr');
    const style = styleOf(val(tblPr, 'tblStyle'));
    let border = kid(tblPr, 'tblBorders') ? hasBorder(kid(tblPr, 'tblBorders')) : style.border;
    const rows = [];
    const rowEls = [];
    const collect = (p) => {
      for (const c of p.children) {
        if (c.localName === 'tr') rowEls.push(c);
        else if (/^(sdt|sdtContent|customXml|ins)$/.test(c.localName)) collect(c);
      }
    };
    collect(e);
    for (const tr of rowEls) {
      if (kid(kid(tr, 'trPr'), 'del')) continue;
      const row = [];
      const skipped = num(val(kid(tr, 'trPr'), 'gridBefore'));
      if (skipped) row.push({ blocks: [], span: skipped, wPt: 0 });
      const cellEls = [...tr.children].flatMap((c) => (c.localName === 'sdt' ? kids(kid(c, 'sdtContent'), 'tc') : c.localName === 'tc' ? [c] : []));
      for (const tc of cellEls) {
        const pr = kid(tc, 'tcPr');
        if (hasBorder(kid(pr, 'tcBorders'))) border = true;
        const vm = kid(pr, 'vMerge');
        const merged = vm && attr(vm, 'val') !== 'restart';
        const raw = merged ? [] : blocksOf(tc, imgRels, style.text);
        row.push({ raw, blocks: flat(raw), span: Math.max(1, num(val(pr, 'gridSpan'), 1)), wPt: num(attr(kid(pr, 'tcW'), 'w')) / 20 });
      }
      if (row.length) rows.push(row);
    }
    if (!rows.length) return [];
    const n = Math.max(...rows.map((r) => r.reduce((a, c) => a + c.span, 0)));
    if (n === 1) return rows.flatMap((r) => r[0].raw || []);
    let cols = kids(kid(e, 'tblGrid'), 'gridCol').map((g) => num(attr(g, 'w')));
    if (cols.length !== n || cols.some((c) => c <= 0)) cols = new Array(n).fill(1);
    const total = cols.reduce((a, b) => a + b, 0);
    for (const r of rows) {
      const used = r.reduce((a, c) => a + c.span, 0);
      if (used < n) r.push({ blocks: [], span: n - used });
    }
    return [{ t: 'table', cols: cols.map((c) => c / total), rows, border }];
  }
  // A table inside a table cell is read as plain paragraphs.
  function flat(blocks) {
    return blocks.flatMap((b) => (b.t === 'table' ? b.rows.flatMap((r) => r.flatMap((c) => flat(c.blocks))) : b.t === 'p' ? [b] : []));
  }

  function blocksOf(parent, imgRels, tableText = {}) {
    const out = [];
    for (const e of parent.children) {
      if (e.localName === 'p') out.push(...paragraph(e, imgRels, tableText));
      else if (e.localName === 'tbl') out.push(...table(e, imgRels));
      else if (e.localName === 'sdt' && kid(e, 'sdtContent')) out.push(...blocksOf(kid(e, 'sdtContent'), imgRels, tableText));
      else if (/^(customXml|ins|moveTo)$/.test(e.localName)) out.push(...blocksOf(e, imgRels, tableText));
      else if (e.localName === 'altChunk') warnings.add('An embedded document inside this file was left out.');
    }
    return out;
  }

  const blocks = blocksOf(body, rels);

  if (notes.length) {
    blocks.push({ t: 'hr' });
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      const rel = [...rels.values()].find((r) => r.type.endsWith(`/${n.kind}`));
      const source = rel && kids(xml(rel.target), n.kind.slice(0, -1)).find((x) => attr(x, 'id') === n.id);
      const made = source ? blocksOf(source, relations(rel.target)).filter((b) => b.t === 'p') : [];
      const lead = made.find((b) => b.runs.some((r) => r.text?.trim()));
      if (lead) lead.runs.unshift({ text: `${i + 1} `, sup: true, pt: lead.runs.find((r) => r.pt)?.pt });
      blocks.push(...made);
    }
    warnings.add('Footnotes were moved to the end of the document.');
  }

  for (const r of rels.values()) {
    if (!/\/(header|footer)$/.test(r.type)) continue;
    if (deep(xml(r.target), 't').some((t) => /\p{L}/u.test(t.textContent))) warnings.add('Page headers and footers were left out.');
  }

  // ---- from points to multiples of the body size

  const body0 = commonest(sizes, baseText.pt);
  const em = (pt) => pt / body0;
  const ratio = (pt) => (pt ? Math.min(3.5, Math.max(0.5, Math.round(em(pt) * 100) / 100)) : 1);
  const convert = (list) => {
    list.forEach((b, i) => {
      if (b.t === 'table') for (const row of b.rows) for (const c of row) convert(c.blocks);
      if (b.t !== 'p' || b.beforePt === undefined) return;
      const next = list[i + 1];
      const prev = list[i - 1];
      const same = (o) => b.snug && o?.t === 'p' && o.snug === b.snug;
      b.indent = Math.max(0, em(b.leftPt));
      b.first = em(b.firstPt);
      b.before = same(prev) ? 0 : Math.min(1.5, em(b.beforePt));
      b.after = same(next) ? 0 : Math.min(1.5, em(b.afterPt));
      if (b.marker) b.marker.size = ratio(b.marker.pt);
      for (const r of b.runs) {
        if (r.img) [r.w, r.h] = [em(r.wPt), em(r.hPt)];
        else if (r.text !== undefined) r.size = ratio(r.pt);
      }
    });
    for (const b of list) if (b.t === 'p') delete b.beforePt;
  };
  convert(blocks);
  // Each section of a Word document can have its own page size; the first one is used.
  const papers = deep(body, 'sectPr')
    .map((s) => kid(s, 'pgSz'))
    .filter(Boolean)
    .map((z) => paperOf(num(attr(z, 'w')) / 20, num(attr(z, 'h')) / 20))
    .filter(Boolean);
  const paper = papers[0] || null;
  if (papers.some((p) => p.name !== paper.name)) warnings.add(`This document mixes page sizes. "Same as document" uses the first one, ${paper.name}.`);

  return { ...finishDoc({ blocks, warnings: [...warnings] }), paper };
}
