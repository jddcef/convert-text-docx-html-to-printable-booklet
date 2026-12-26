import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { findReferences } from '../src/refs.js';
import { FontSet } from '../src/fonts.js';
import { listReferences, paragraphText, removeReferences } from '../src/model.js';
import { layout, prepare } from '../src/layout.js';
import { biggestSize, bookletSides, fit } from '../src/fit.js';
import { PAPERS, paperFromCss, paperOf } from '../src/paper.js';
import { parseText } from '../src/parse-text.js';
import { prose } from './fixtures.mjs';

const fonts = new FontSet(['Regular', 'Bold', 'Italic', 'BoldItalic'].map((v) => new Uint8Array(readFileSync(new URL(`../fonts/Carlito-${v}.ttf`, import.meta.url)))), (t) => t.length);
const refs = (s) => findReferences(s).map((f) => f.text);
const textOf = (doc) => doc.blocks.map(paragraphText);
const drawn = (r) => r.pages.flat().filter((o) => o.k === 'text').map((o) => o.text).join('');

test('finds Bible references and web addresses', () => {
  assert.deepEqual(refs('See Matthew 23 and 1 Cor 13:4-7; also Ps. 23:1–6, 8.'), ['Matthew 23', '1 Cor 13:4-7', 'Ps. 23:1–6, 8']);
  assert.deepEqual(refs('Song of Songs 2:1 (NIV), II Timothy 3:16'), ['Song of Songs 2:1 (NIV)', 'II Timothy 3:16']);
  assert.deepEqual(refs('Go to https://example.org/a_(b)?c=1. Or www.test.co.za, or church.org.za/mass.'), ['https://example.org/a_(b)?c=1', 'www.test.co.za', 'church.org.za/mass']);
});

test('leaves ordinary words alone', () => {
  for (const s of ['There is 5 of them', 'I am 3 years old', 'Mark 2000 tickets', 'mail me@church.org.za', 'The end.Next 3', 'Jobs 12']) assert.deepEqual(refs(s), [], s);
  assert.deepEqual(refs('John 3:16, 20 people came'), ['John 3:16']);
});

function removed(text, all = false) {
  const doc = parseText(text);
  const ids = listReferences(doc).filter((r) => all || r.safe).map((r) => r.id);
  return textOf(removeReferences(doc, new Set(ids))).join('|');
}

test('removes references cleanly and keeps those inside sentences', () => {
  assert.equal(removed('God is love (1 John 4:8). Amen.'), 'God is love. Amen.');
  assert.equal(removed('God is love (cf. 1 John 4:8; Rom 5:8), always.'), 'God is love, always.');
  assert.equal(removed('He is risen. Matthew 28:6'), 'He is risen.');
  assert.equal(removed('“I am the way” – John 14:6.\n\nNext.'), '“I am the way”|Next.');
  assert.equal(removed('In John 3:16 we read this.'), 'In John 3:16 we read this.');
  assert.equal(removed('Text (we saw this in Matthew 23 today) here.'), 'Text (we saw this in Matthew 23 today) here.');
  assert.equal(removed('One.\n\nMatthew 5:3\n\nTwo.'), 'One.|Two.');
});

test('undoes hard-wrapped lines but keeps verse', () => {
  const wrapped = 'The quick brown fox jumps over the lazy dog and then it goes back\nto the forest where it lives with all of the other foxes in peace\nand they are all quite happy there until the winter comes at last\nand then they sleep.\n\nEnd.';
  assert.equal(textOf(parseText(wrapped))[0].includes('\n'), false);
  assert.equal(textOf(parseText('Roses are red\nViolets are blue\n\nEnd'))[0], 'Roses are red\nViolets are blue');
});

test('booklet pages are in folding order', () => {
  assert.deepEqual(bookletSides(4), [[3, 0], [1, 2]]);
  assert.deepEqual(bookletSides(8), [[7, 0], [1, 6], [5, 2], [3, 4]]);
  assert.deepEqual(bookletSides(5), [[null, 0], [1, null], [null, 2], [3, 4]]);
});

test('fits many lengths on many page counts, using the biggest size, losing nothing', () => {
  for (const n of [30, 400, 900, 2500]) {
    const doc = parseText(Array.from({ length: Math.ceil(n / 70) }, (_, i) => prose(Math.min(n, 70), i + n)).join('\n\n'));
    const p = prepare(doc, fonts);
    const all = textOf(doc).join('').replace(/\s/g, '');
    for (const o of [{ pages: 1 }, { pages: 2 }, { pages: 3, pageNumbers: false, align: 'justify' }, { pages: 4, booklet: true }]) {
      const r = fit(p, o);
      if (!r) continue;
      assert.ok(r.used <= o.pages);
      assert.equal(r.overflow, 0);
      assert.equal(drawn(r), all);
      if (r.size < 18) assert.equal(r.used, o.pages, 'all pages are used');
    }
  }
});

test('a page count that cannot work is refused', () => {
  assert.equal(fit(prepare(parseText(prose(20000)), fonts), { pages: 1 }), null);
});

const setting = { size: 11, width: 300, height: 700, lineSpacing: 1.15, gapScale: 1 };
test('joins a short paragraph onto a blank line end, saving a line', () => {
  const p = prepare(parseText(`${prose(20)}\n\nAmen to that.\n\n${prose(30, 5)}`), fonts);
  const plain = layout(p, setting);
  const joined = layout(p, { ...setting, join: 8 });
  assert.equal(joined.stats.joined, 1);
  const low = (l) => Math.max(...l.pages()[0].map((o) => o.y));
  assert.ok(low(plain) - low(joined) > 11 * 1.15);
  const heading = prepare(parseText(`${prose(20)}\n\nTHE NEXT PART\n\n${prose(30, 5)}`), fonts);
  assert.equal(layout(heading, { ...setting, join: 8 }).stats.joined, 0);
});

test('shrinks a reference only where it saves a line', () => {
  let saved = 0;
  for (let n = 5; n < 60; n++) {
    const p = prepare(parseText(`${prose(n)} (Matthew 23:12-14)`), fonts);
    const a = layout(p, setting);
    const b = layout(p, { ...setting, shrinkRefs: true });
    const lines = (l) => new Set(l.pages()[0].map((o) => o.y.toFixed(2))).size;
    if (b.stats.shrunk) {
      saved++;
      assert.equal(lines(b), lines(a) - 1);
    } else assert.equal(lines(b), lines(a));
  }
  assert.ok(saved > 0);
});

test('breaks words that are wider than the page', () => {
  const p = prepare(parseText(`x ${'m'.repeat(400)} y`), fonts);
  const r = fit(p, { pages: 1 });
  assert.equal(r.overflow, 0);
  assert.equal(drawn(r), `x${'m'.repeat(400)}y`);
});

test('options never make the text smaller', () => {
  const doc = parseText(Array.from({ length: 9 }, (_, i) => `${prose(50 + i, i + 1)} (Matt 5:${i + 1})\n\nLord, hear us.`).join('\n\n'));
  const p = prepare(doc, fonts);
  const plain = biggestSize(p, { pages: 1, shrinkRefs: false });
  assert.ok(biggestSize(p, { pages: 1 }) >= plain);
  assert.ok(fit(p, { pages: 1, join: 8 }).size > plain);
});

test('recognises page sizes', () => {
  assert.equal(paperOf(595.3, 841.9), PAPERS.A4);
  assert.equal(paperOf(841.9, 595.3).name, 'A4 landscape');
  assert.equal(paperOf(400, 600).name, '141 × 212 mm');
  assert.equal(paperOf(0, 600), null);
  assert.equal(paperFromCss('@page WordSection1\n\t{size:419.55pt 595.3pt;margin:72pt}'), PAPERS.A5);
  assert.equal(paperFromCss('@page { margin: 1cm; size: letter landscape }').name, 'US Letter landscape');
  assert.equal(paperFromCss('p { font-size: 12pt }'), null);
});
