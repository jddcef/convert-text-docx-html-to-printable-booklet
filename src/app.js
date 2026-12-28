import { listReferences, removeReferences } from './model.js';
import { prepare, layout } from './layout.js';
import { PAPERS } from './paper.js';
import { DEFAULTS, biggestSize, bookletSides, fit, pageSize } from './fit.js';
import { makePdf } from './pdf.js';
import { decodeText, parseText } from './parse-text.js';
import { parseHtml } from './parse-html.js';
import { parseDocx, DocumentError } from './parse-docx.js';
import { FAMILIES, drawPages, drawText, loadFonts, pictureOf } from './browser.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
};
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const pt = (n) => `${n.toFixed(1).replace(/\.0$/, '')} pt`;
const breathe = () => new Promise((ok) => setTimeout(ok));

const COMFORTABLE = 11;
const HARD_TO_READ = 8;

const state = { doc: null, name: 'Document', refs: [], overrides: new Map(), count: null, result: null, fonts: null, run: 0 };

for (const [k, f] of Object.entries(FAMILIES)) $('font').append(el('option', { value: k, textContent: f.label }));
for (const [k, p] of Object.entries(PAPERS)) $('sheet').append(el('option', { value: k, textContent: p.name }));

// "Same as document" comes first and is chosen, when the document says what size it is.
function offerSizes(own) {
  $('size').replaceChildren(
    ...(own ? [el('option', { value: 'own', textContent: `Same as document (${own.name})` })] : []),
    ...Object.entries(PAPERS).filter(([, p]) => p !== own).map(([k, p]) => el('option', { value: k, textContent: p.name })),
  );
  $('sheet').value = own === PAPERS.Letter ? 'Letter' : 'A4';
}

// ---------------------------------------------------------------- opening documents

async function open(read, name, label) {
  $('error').hidden = true;
  try {
    const doc = await read();
    if (!doc.blocks.length) throw new DocumentError('No text was found in this document.');
    Object.assign(state, { doc, name, refs: listReferences(doc), overrides: new Map(), count: null });
    offerSizes(doc.paper);
    $('file-name').textContent = label;
    $('file-note').textContent = 'Open a different file';
    $('warnings').replaceChildren(...doc.warnings.map((w) => el('li', { textContent: w })));
    $('warnings').hidden = !doc.warnings.length;
    $('options').hidden = false;
    await update();
  } catch (e) {
    if (!(e instanceof DocumentError)) console.error(e);
    $('error').textContent = e instanceof DocumentError ? e.message : 'Sorry, this document could not be read.';
    $('error').hidden = false;
  }
}

function openFile(file) {
  if (!file) return undefined;
  const base = file.name.replace(/\.[^.]*$/, '');
  return open(async () => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const zip = bytes[0] === 0x50 && bytes[1] === 0x4b;
    if (zip || /\.docx?$/i.test(file.name)) return parseDocx(bytes);
    if (/^%PDF/.test(String.fromCharCode(...bytes.subarray(0, 4)))) throw new DocumentError('PDF files cannot be opened. Use the Word, text or HTML version.');
    const text = decodeText(bytes);
    const html = /\.x?html?$/i.test(file.name) || file.type === 'text/html' || /^\s*(<!doctype html|<html)/i.test(text);
    return html ? parseHtml(text) : parseText(text);
  }, base, file.name);
}

$('file').addEventListener('change', (e) => {
  openFile(e.target.files[0]);
  e.target.value = '';
});
for (const type of ['dragover', 'dragleave', 'drop']) {
  document.addEventListener(type, (e) => {
    if ($('paste').contains(e.target)) return;
    e.preventDefault();
    $('drop').classList.toggle('over', type === 'dragover');
    if (type === 'drop') openFile(e.dataTransfer.files[0]);
  });
}

// Plain pastes go through the text reader, which copes with hard-wrapped lines.
let pastedPlain = null;
$('paste').addEventListener('paste', (e) => {
  if (e.clipboardData.types.includes('text/html')) {
    pastedPlain = null;
    return;
  }
  e.preventDefault();
  const text = e.clipboardData.getData('text/plain');
  const wasEmpty = !$('paste').textContent.trim();
  document.execCommand('insertText', false, text);
  pastedPlain = wasEmpty ? { text, shown: $('paste').innerHTML } : null;
});
$('use-paste').addEventListener('click', () => {
  const box = $('paste');
  const plain = pastedPlain && pastedPlain.shown === box.innerHTML ? pastedPlain.text : null;
  open(async () => (plain ? parseText(plain) : parseHtml(box.innerHTML)), 'Document', 'Pasted text');
});

// ---------------------------------------------------------------- settings

const booklet = () => document.querySelector('input[name=mode]:checked').value === 'booklet';
const perCount = () => (booklet() ? 4 : 1);

function options() {
  return {
    ...DEFAULTS,
    booklet: booklet(),
    paper: booklet() ? PAPERS[$('sheet').value] : $('size').value === 'own' ? state.doc.paper : PAPERS[$('size').value],
    minMargin: Number($('margin').value),
    minLineSpacing: Number($('lines').value),
    maxSize: Number($('largest').value),
    align: $('align').value || null,
    shrinkRefs: $('shrink').checked,
    join: $('join').checked ? Math.max(1, Number($('join-words').value) || 8) : 0,
    hardBreaks: $('breaks').checked,
    pageNumbers: $('numbers').checked,
    keepWhole: $('whole').checked,
  };
}

const cutKinds = () => new Set([...($('cut-bible').checked ? ['bible'] : []), ...($('cut-url').checked ? ['url'] : [])]);
const removedIds = (kinds) => new Set(state.refs.filter((r) => kinds.has(r.kind) && (state.overrides.get(r.id) ?? r.safe)).map((r) => r.id));

const changed = (e) => {
  if (e.target.name === 'mode' || e.target.id === 'size' || e.target.id === 'sheet') state.count = null;
  if (e.target.name === 'count') state.count = Number(e.target.value);
  if (e.target.id === 'count') state.count = Math.min(400, Math.max(1, Math.round(Number(e.target.value)) || 1));
  if (e.target.dataset.ref) state.overrides.set(Number(e.target.dataset.ref), e.target.checked);
  if (e.target.id === 'duplex') showActions();
  else update();
};
for (const id of ['options', 'format']) {
  $(id).addEventListener('submit', (e) => e.preventDefault());
  $(id).addEventListener('change', changed);
}
$('order').addEventListener('change', () => showPages());

function showReview(kinds) {
  const list = state.refs.filter((r) => kinds.has(r.kind));
  $('review').hidden = !list.length;
  const removed = removedIds(kinds);
  $('review').querySelector('summary').textContent = `Review: ${removed.size} of ${list.length} will be removed`;
  const key = [...kinds].join() + state.refs.length + state.name;
  if ($('review-list').dataset.key === key) return;
  $('review-list').dataset.key = key;
  $('review-list').replaceChildren(
    ...list.map((r) => {
      const box = el('input', { type: 'checkbox', checked: removed.has(r.id) });
      box.dataset.ref = r.id;
      return el('li', {}, el('label', { className: 'check' }, box, el('span', {}, r.before, el('b', { textContent: r.text }), r.after)));
    }),
  );
}

// ---------------------------------------------------------------- fitting

async function update() {
  if (!state.doc) return;
  const run = ++state.run;
  const stale = () => run !== state.run;
  $('pages').classList.add('busy');
  setReady(false);
  const o = options();
  const kinds = cutKinds();
  $('join-row').hidden = !o.join;
  $('duplex-row').hidden = !o.booklet;
  $('sheet-row').hidden = !o.booklet;
  $('whole-note').hidden = !o.booklet;
  $('sheet-note').hidden = !o.booklet;
  $('sheet-note').textContent = `Each sheet is folded in half, so a booklet page is half of ${o.paper.name}.`;
  $('size-row').hidden = o.booklet;
  showReview(kinds);
  await breathe();
  try {
    const fonts = await loadFonts($('font').value);
    if (stale()) return;
    const prepared = prepare(removeReferences(state.doc, removedIds(kinds)), fonts);

    const started = performance.now();
    const natural = pagesAt(prepared, o, COMFORTABLE);
    const slow = performance.now() - started > 80;
    const each = perCount();
    const advised = Math.max(1, Math.ceil(natural / each));
    const count = state.count ?? advised;

    // The answer first, then the comparisons.
    const result = fit(prepared, { ...o, pages: count * each });
    if (stale()) return;
    Object.assign(state, { result, fonts, shownCount: count });
    $('count').value = count;
    $('count-label').textContent = o.booklet ? 'Other number of sheets' : 'Other number of pages';
    $('count-title').textContent = o.booklet ? 'How many sheets of paper?' : 'How many pages?';
    showResult(o, count);
    setReady(true);
    await showPages();

    const from = Math.max(1, advised - 2);
    const nearby = Array.from({ length: slow ? 3 : 4 }, (_, i) => from + i);
    showCounts(nearby, count, o, new Map([[count, result?.size ?? 0]]));
    const sizes = new Map();
    for (const n of nearby) {
      await breathe();
      if (stale()) return;
      sizes.set(n, n === count ? (result?.size ?? 0) : biggestSize(prepared, { ...o, pages: n * each }));
      showCounts(nearby, count, o, sizes);
    }
    for (const id of ['gain-whole', 'gain-join', 'gain-bible', 'gain-url']) $(id).textContent = '';
    if (slow) return;
    const now = result?.size ?? 0;
    const tell = async (id, make, already) => {
      await breathe();
      if (stale()) return;
      const size = make();
      if (already) return;
      $(id).textContent = size > now + 0.04 ? `Would allow ${pt2(size)} instead of ${now ? pt2(now) : 'no fit'}` : 'Would not make the text bigger here';
    };
    const at = { ...o, pages: count * each };
    if (!o.keepWhole && now) {
      await breathe();
      if (stale()) return;
      const size = biggestSize(prepared, { ...at, keepWhole: true });
      $('gain-whole').textContent = !size ? 'Would not fit' : size < now - 0.04 ? `Text would be ${pt2(size)} instead of ${pt2(now)}` : 'Would not make the text smaller here';
    }
    if (!o.join) await tell('gain-join', () => biggestSize(prepared, { ...at, join: Number($('join-words').value) || 8 }));
    for (const kind of ['bible', 'url']) {
      const box = $(`cut-${kind}`);
      const found = state.refs.filter((r) => r.kind === kind).length;
      if (!found) $(`gain-${kind}`).textContent = 'None found';
      else if (!box.checked) await tell(`gain-${kind}`, () => biggestSize(prepare(removeReferences(state.doc, removedIds(new Set([...kinds, kind]))), fonts), at));
    }
  } catch (e) {
    console.error(e);
    if (stale()) return;
    $('error').textContent = 'Sorry, something went wrong while fitting this document.';
    $('error').hidden = false;
  } finally {
    if (!stale()) $('pages').classList.remove('busy');
  }
}
// Nothing can be saved while the choices on screen are still being fitted.
function setReady(ready) {
  for (const id of ['print', 'print-backs', 'download']) $(id).disabled = !ready;
}
const pt2 = (n) => `${n.toFixed(2).replace(/0$/, '').replace(/\.0$/, '')} pt`;

function pagesAt(prepared, o, size) {
  const page = pageSize(o);
  const m = (o.minMargin * 72) / 25.4;
  const made = layout(prepared, {
    size: Math.min(size, o.maxSize), width: page.w - 2 * m, height: page.h - 2 * m - (o.pageNumbers ? 14 : 0),
    lineSpacing: o.minLineSpacing, gapScale: 0.5, shrinkRefs: o.shrinkRefs, join: o.join, hardBreaks: o.hardBreaks,
  });
  return made ? made.count : 1;
}

function showCounts(list, chosen, o, sizes) {
  const focused = document.activeElement?.name === 'count' ? document.activeElement.value : null;
  $('counts').replaceChildren(
    ...list.map((n) => {
      const size = sizes.get(n);
      const input = el('input', { type: 'radio', name: 'count', value: n, checked: n === chosen });
      const note = size === undefined ? '…' : size ? pt(size) : 'too small';
      return el('label', {}, input, el('span', {}, o.booklet ? plural(n, 'sheet') : plural(n, 'page'), el('small', { textContent: note })));
    }),
  );
  if (focused) $('counts').querySelector(`input[value="${focused}"]`)?.focus();
}

function showResult(o, count) {
  const r = state.result;
  $('result').hidden = false;
  const paper = o.paper.name;
  const target = o.booklet ? `${plural(count, 'sheet')} of ${paper}` : `${plural(count, 'page')} of ${paper}`;
  const ok = r && !r.overflow;
  $('actions').hidden = !ok;
  $('print-note').hidden = !ok;
  $('order-row').hidden = !ok || !o.booklet;
  $('summary').classList.toggle('bad', !ok || r.size < HARD_TO_READ);
  if (!ok) {
    $('summary').textContent = `This does not fit on ${target}, even at the smallest text size.`;
    $('detail').textContent = 'Choose more pages, or switch on more ways to save space.';
    return;
  }
  $('summary').textContent = r.size < HARD_TO_READ ? `Fits on ${target}, but at ${pt2(r.size)} it will be hard to read` : `Fits on ${target} at ${pt2(r.size)}`;
  const bits = [`${Math.round(r.margin)} mm margins`, `${r.lineSpacing.toFixed(2)} line spacing`];
  if (r.shrunk) bits.push(`${plural(r.shrunk, 'reference')} shrunk`);
  if (r.joined) bits.push(`${plural(r.joined, 'short paragraph')} joined`);
  const removed = removedIds(cutKinds()).size;
  if (removed) bits.push(`${plural(removed, 'reference')} removed`);
  let text = `${bits.join(', ')}. Checked: nothing runs past the margins.`;
  const needed = Math.ceil(r.used / perCount());
  const blank = needed * perCount() - r.used;
  if (needed < count) text += ` At the largest text size allowed it only needs ${plural(needed, o.booklet ? 'sheet' : 'page')}.`;
  if (blank) text += ` ${plural(blank, 'page')} at the end ${blank === 1 ? 'is' : 'are'} blank.`;
  if (r.split) text += ` ${r.split === 1 ? 'One paragraph is' : `${r.split} paragraphs are`} too long to keep whole, so ${r.split === 1 ? 'it is' : 'they are'} still split.`;
  if (o.join && !r.joined) text += ' Joining paragraphs would not help here, so none were joined.';
  $('detail').textContent = text;
  showActions();
}

// ---------------------------------------------------------------- preview

let watcher = null;
async function showPages() {
  watcher?.disconnect();
  const r = state.result;
  const box = $('pages');
  if (!r || r.overflow) {
    box.replaceChildren();
    return;
  }
  const folded = booklet() && !$('order').checked;
  const views = folded
    ? bookletSides(r.pages.length).map((pair, i) => ({ pages: pair, label: `Sheet ${(i >> 1) + 1}, ${i % 2 ? 'back' : 'front'}` }))
    : r.pages.map((_, i) => ({ pages: [i], label: `Page ${i + 1}` }));
  const avail = box.clientWidth || 600;
  const width = Math.min(avail, folded ? 760 : 520);
  const draw = new Map();
  box.replaceChildren(
    ...views.map((v) => {
      const canvas = el('canvas');
      canvas.style.aspectRatio = `${r.page.w * v.pages.length} / ${r.page.h}`;
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', v.label);
      const f = el('figure', {}, canvas, el('figcaption', { textContent: v.label }));
      f.style.width = `${width}px`;
      draw.set(f, () => drawPages(canvas, r, state.fonts, v.pages, width));
      return f;
    }),
  );
  // Long documents are only drawn as they come into view.
  watcher = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting || !draw.has(e.target)) continue;
      draw.get(e.target)();
      draw.delete(e.target);
    }
  }, { rootMargin: '800px' });
  for (const f of draw.keys()) watcher.observe(f);
}

// ---------------------------------------------------------------- printing

const byHand = () => booklet() && $('duplex').value === 'hand';
// Phones have no built-in PDF printing from a page, so there the PDF is handed to another app.
const canPrintHere = () => navigator.pdfViewerEnabled === true;

function showActions() {
  const hand = byHand();
  $('print').textContent = `${canPrintHere() ? 'Open to print' : 'Share or print'}${hand ? ': fronts' : ''}`;
  $('print-backs').textContent = `${canPrintHere() ? 'Open to print' : 'Share or print'}: backs`;
  $('print-backs').hidden = !hand;
  $('download').textContent = hand ? 'Download fronts and backs' : 'Download PDF';
  $('print-note').textContent = printAdvice();
}

function printAdvice() {
  const scale = 'In the print window, keep the scale at 100% or "Actual size".';
  if (!booklet()) return scale;
  if (byHand()) return `Print the fronts, put the stack back in the printer, then print the backs. Try it with one sheet first to see which way round the paper goes. ${scale}`;
  return `Print on both sides, flipping on the ${$('duplex').value} edge. Then stack the sheets and fold them in half. ${scale}`;
}

async function pdfFile(only) {
  const r = state.result;
  const bytes = await makePdf(r, state.fonts, {
    title: state.name,
    booklet: booklet(),
    flip: $('duplex').value,
    only,
    pictureOf,
    drawText: (op) => drawText(op, state.fonts),
  });
  const suffix = only ? ` (${only})` : booklet() ? ' (booklet)' : ' (fitted)';
  return new File([bytes], `${state.name}${suffix}.pdf`, { type: 'application/pdf' });
}

function save(file) {
  const url = URL.createObjectURL(file);
  const a = el('a', { href: url, download: file.name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function print(file) {
  if (!canPrintHere()) {
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
        return;
      } catch (e) {
        if (e.name === 'AbortError') return;
      }
    }
    save(file);
    $('print-note').textContent = 'The PDF has been saved to your downloads. Open it there and choose Print.';
    return;
  }
  // A new tab rather than a silent print: browsers do not let a page opened from a folder start
  // printing a PDF by itself, and this way the person sees exactly what will be printed.
  if (window.open(URL.createObjectURL(file))) $('print-note').textContent = `The PDF is open in a new tab. Press Print there. ${printAdvice()}`;
  else {
    save(file);
    $('print-note').textContent = `The PDF has been downloaded. Open it and press Print. ${printAdvice()}`;
  }
}

function onClick(id, act) {
  $(id).addEventListener('click', async () => {
    $(id).disabled = true;
    try {
      await act();
    } catch (e) {
      console.error(e);
      $('print-note').textContent = 'Sorry, the PDF could not be made.';
    } finally {
      setReady(!$('pages').classList.contains('busy'));
    }
  });
}
onClick('print', async () => print(await pdfFile(byHand() ? 'fronts' : undefined)));
onClick('print-backs', async () => print(await pdfFile('backs')));
onClick('download', async () => {
  if (!byHand()) return save(await pdfFile());
  save(await pdfFile('fronts'));
  return save(await pdfFile('backs'));
});
