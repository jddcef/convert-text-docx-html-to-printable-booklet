// Drives the built page in Chromium and inspects the PDFs it produces with a separate program.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PDFDocument } from 'pdf-lib';
import { docx, PNG, prose } from './fixtures.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const dir = mkdtempSync(join(tmpdir(), 'booklet-'));
const MM = 72 / 25.4;
let browser;
let page;
let server;
let remote;
const requests = [];

before(async () => {
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1300, height: 900 } });
  // Stands in for the internet: anything that reaches it has escaped the page.
  server = createServer((q, a) => {
    requests.push(q.url);
    a.end();
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  remote = `http://127.0.0.1:${server.address().port}`;
  await page.goto(pathToFileURL('docs/index.html').href);
});
after(async () => {
  await browser.close();
  server.close();
});

const settled = () => page.waitForFunction(() => !document.querySelector('#pages').classList.contains('busy') && !document.querySelector('#counts')?.textContent.includes('…'));
async function openDoc(name, data) {
  await page.reload();
  const file = join(dir, name);
  writeFileSync(file, data);
  await page.setInputFiles('#file', file);
  await page.waitForSelector('#result:not([hidden])');
  await settled();
}
async function setCount(n) {
  await page.fill('#count', String(n));
  await page.press('#count', 'Tab');
  await page.waitForFunction((c) => document.querySelector('#summary').textContent.includes(` ${c} `), n);
  await settled();
}
let made = 0;
async function savePdf() {
  const [d] = await Promise.all([page.waitForEvent('download'), page.click('#download')]);
  const path = join(dir, `out${++made}.pdf`);
  await d.saveAs(path);
  return path;
}
// Word boxes as an independent PDF reader sees them.
function readPdf(path) {
  const xml = execFileSync('pdftotext', ['-bbox', path, '-'], { encoding: 'utf8', maxBuffer: 1e8 });
  return xml.split('<page ').slice(1).map((p) => ({
    w: Number(/width="([\d.]+)"/.exec(p)[1]),
    h: Number(/height="([\d.]+)"/.exec(p)[1]),
    words: [...p.matchAll(/xMin="([-\d.]+)" yMin="([-\d.]+)" xMax="([-\d.]+)" yMax="([-\d.]+)">([^<]*)</g)].map((m) => ({ x0: +m[1], y0: +m[2], x1: +m[3], y1: +m[4], text: m[5] })),
  }));
}
function assertInside(pages, marginMm, across = 1) {
  const m = marginMm * MM;
  for (const p of pages) {
    for (const k of p.words) {
      const half = p.w / across;
      const left = Math.floor((k.x0 + k.x1) / 2 / half) * half;
      assert.ok(k.x0 >= left + m - 0.5 && k.x1 <= left + half - m + 0.5, `"${k.text}" is too wide`);
      // The boxes include the empty space above and below letters, hence the allowance.
      assert.ok(k.y0 >= m - 5 && k.y1 <= p.h - m + 5, `"${k.text}" is too high or low`);
    }
  }
}
// Renders the PDF and looks at the ink itself: every word must really be drawn, and nothing may be
// printed in the margins.
function assertInk(path, pages, marginMm, across = 1) {
  const dpi = 144;
  const k = dpi / 72;
  const pgm = execFileSync('pdftoppm', ['-r', String(dpi), '-gray', path], { maxBuffer: 1e9 });
  let at = 0;
  for (const p of pages) {
    const [head, w, h] = /^P5\s+(\d+)\s+(\d+)\s+255\s/.exec(pgm.subarray(at, at + 40).toString('latin1'));
    const [W, H] = [Number(w), Number(h)];
    const px = pgm.subarray(at + head.length, at + head.length + W * H);
    at += head.length + W * H;
    const dark = (x, y) => px[y * W + x] < 160;
    const m = marginMm * MM * k;
    const half = W / across;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const inX = x % half;
        // Letters such as "j" are drawn to hang a little over their own left edge.
        if (inX > m - 4 && inX < half - m + 4 && y > m - 3 && y < H - m + 3) continue;
        assert.ok(!dark(x, y), `ink in the margin at ${x},${y}`);
      }
    }
    for (const q of p.words) {
      if (!/^[\p{L}\d]{3,}/u.test(q.text)) continue;
      const [x0, x1] = [Math.round(q.x0 * k), Math.round(q.x1 * k)];
      let inked = 0;
      for (let x = x0; x < x1; x++) {
        for (let y = Math.floor(q.y0 * k); y < q.y1 * k; y++) {
          if (!dark(x, y)) continue;
          inked++;
          break;
        }
      }
      assert.ok(inked > (x1 - x0) * 0.55, `"${q.text}" is not fully drawn`);
    }
  }
}
const allText = (pages) => pages.flatMap((p) => p.words.map((k) => k.text)).join(' ');
const countOf = (s, w) => s.split(w).length - 1;

test('a Word document fits exactly on the pages asked for', async () => {
  await openDoc('reflection.docx', docx());
  let previous = 0;
  for (const n of [1, 2, 3]) {
    await setCount(n);
    const size = Number(/at ([\d.]+) pt/.exec(await page.textContent('#summary'))[1]);
    assert.ok(size > previous);
    previous = size;
    const path = await savePdf();
    const pages = readPdf(path);
    assertInk(path, pages, 10);
    assert.equal(pages.length, n);
    assert.ok(Math.abs(pages[0].w - 210 * MM) < 0.1 && Math.abs(pages[0].h - 297 * MM) < 0.1);
    assertInside(pages, 10);
    const text = allText(pages);
    for (const s of ['Sunday Reflection', '(Matthew 13:47-50)', 'bold words', '1. First point', 'a) Nested point', '2. Second point', 'fieldresult', 'Row5', 'A note about nets.', 'š and ê', 'Ἐν ἀρχῇ']) assert.ok(text.includes(s), `missing: ${s}`);
    assert.ok(!/HIDDENCODE|DELETEDTEXT/.test(text));
    for (let i = 0; i < 14; i++) assert.equal(text.split(/\s+/).join(' ').includes(prose(60 + ((i * 13) % 50), i + 2)), true);
  }
});

test('a booklet has the right pages side by side', async () => {
  const marks = Array.from({ length: 24 }, (_, i) => `Mark${String(i).padStart(2, '0')} ${prose(110, i + 1)}`);
  await openDoc('long.txt', marks.join('\n\n'));
  await page.check('input[value=booklet]', { force: true });
  await settled();
  await setCount(2);
  const path = await savePdf();
  const sides = readPdf(path);
  assert.equal(sides.length, 4);
  assertInside(sides, 10, 2);
  assertInk(path, sides, 10, 2);
  const prefs = (await PDFDocument.load(await (await import('node:fs/promises')).readFile(path))).catalog.getViewerPreferences();
  assert.equal(prefs.getDuplex(), 'DuplexFlipShortEdge');
  // Unfold it again: reading pages 1 to 8 in order must give the text in order.
  const order = [[8, 1], [2, 7], [6, 3], [4, 5]];
  const reading = [];
  sides.forEach((s, i) => [0, 1].forEach((k) => (reading[order[i][k]] = s.words.filter((q) => (q.x0 < s.w / 2) === (k === 0)).map((q) => q.text).join(' '))));
  assert.equal(reading.slice(1).join(' ').replace(/\s+/g, ' '), marks.join(' '));
});

test('saves at the document size, A4 or as a booklet, whichever is chosen', async () => {
  await openDoc('a5.docx', docx({ paragraphs: 5, section: '<w:pgSz w:w="8391" w:h="11906"/>' }));
  assert.equal(await page.textContent('#size option:checked'), 'Same as document (A5)');
  const check = async (w, h, across) => {
    const path = await savePdf();
    const pages = readPdf(path);
    assert.ok(Math.abs(pages[0].w - w * MM) < 1 && Math.abs(pages[0].h - h * MM) < 1, `${pages[0].w} x ${pages[0].h}`);
    assertInk(path, pages, 10, across);
  };
  await check(148, 210);
  await page.selectOption('#size', 'A4');
  await settled();
  await check(210, 297);
  // Saving straight after switching must wait for the booklet, not save the old pages.
  await page.check('input[value=booklet]', { force: true });
  await check(297, 210, 2);
  await page.check('input[value=pages]', { force: true });
  await page.selectOption('#size', 'own');
  await settled();
  await check(148, 210);
  await openDoc('plain.txt', prose(50));
  assert.equal(await page.textContent('#size option:checked'), 'A4');
});

test('paragraphs can be kept whole', async () => {
  await openDoc('whole.txt', Array.from({ length: 24 }, (_, i) => `Start${i} ${prose(40 + ((i * 31) % 70), i + 1)} End${i}`).join('\n\n'));
  await setCount(3);
  const splits = async () => {
    const path = await savePdf();
    const pages = readPdf(path);
    assertInk(path, pages, 10);
    assert.equal(pages.length, 3);
    const on = (w) => pages.findIndex((p) => p.words.some((k) => k.text === w));
    return Array.from({ length: 24 }, (_, i) => i).filter((i) => on(`Start${i}`) !== on(`End${i}`)).length;
  };
  assert.ok((await splits()) > 0);
  await page.check('#whole');
  await settled();
  assert.equal(await splits(), 0);
});

test('HTML keeps its structure and nothing hidden or remote gets in', async () => {
  const html = `<html><head><link rel="stylesheet" href="${remote}/a.css"><style>@import url(${remote}/b.css);.x{display:none}h1{background:url(${remote}/c.png)}</style><script>document.title='ran'</script></head><body>
    <h1>Order of Service</h1><p class="x">SECRET</p><p>Hello <b>there</b> all<br>second line</p>
    <img src="${remote}/d.png" srcset="${remote}/e.png 2x"><img width="80" src="data:image/png;base64,${PNG.toString('base64')}">
    <ol start="3"><li>Third<ul><li>Inner</li></ul></li><li>Fourth</li></ol>
    <table border="1"><tr><th>Day</th><th>Reading</th></tr><tr><td>Monday</td><td>${prose(40)}</td></tr></table>
    <p>${prose(300)}</p><p>Emoji 🙏 and 平安 and سلام work.</p></body></html>`;
  await openDoc('service.html', html);
  await setCount(1);
  const path = await savePdf();
  const pages = readPdf(path);
  assertInk(path, pages, 10);
  assert.equal(pages.length, 1);
  assertInside(pages, 10);
  const text = allText(pages);
  for (const s of ['Order of Service', 'Hello there all', '3. Third', '– Inner', '4. Fourth', 'Monday']) assert.ok(text.includes(s), `missing: ${s} in ${text.slice(0, 300)}`);
  assert.ok(!text.includes('SECRET'));
  assert.match(await page.textContent('#warnings'), /pictures were left out/);
});

test('removing references is opt-in and can be reviewed', async () => {
  await openDoc('refs.txt', `${prose(200)} God is love (1 John 4:8). In John 3:16 we read it.\n\nSee more:\nhttps://example.org/page`);
  assert.equal(countOf(allText(readPdf(await savePdf())), 'John'), 2);
  await page.check('#cut-bible');
  await settled();
  assert.match(await page.textContent('#review summary'), /1 of 2/);
  let text = allText(readPdf(await savePdf()));
  assert.ok(text.includes('God is love. In John 3:16 we read it.') && text.includes('example.org'));
  await page.click('#review summary');
  await page.locator('#review-list input').nth(1).check();
  await page.check('#cut-url');
  await settled();
  text = allText(readPdf(await savePdf()));
  assert.ok(!text.includes('John') && !text.includes('example.org'));
});

test('unreadable files give a clear message', async () => {
  await page.reload();
  writeFileSync(join(dir, 'old.doc'), Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3]));
  await page.setInputFiles('#file', join(dir, 'old.doc'));
  await page.waitForSelector('#error:not([hidden])');
  assert.match(await page.textContent('#error'), /save it as \.docx/);
});

test('the page cannot reach the network', async () => {
  const blocked = await page.evaluate((u) => fetch(u, { mode: 'no-cors' }).then(() => false, () => true), `${remote}/f`);
  assert.equal(blocked, true);
  assert.deepEqual(requests, []);
});
