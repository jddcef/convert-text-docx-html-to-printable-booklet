// Writes fitted pages to a PDF, either one page per sheet side or imposed two-up as a booklet.

import {
  PDFDocument, PDFHexString, PDFName, PrintScaling, Duplex, degrees,
  beginText, endText, setFontAndSize, setTextMatrix, showText, setFillingRgbColor,
} from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { subsetFont } from './subset.js';
import { bookletSides } from './fit.js';

const rgb = (hex) => (hex ? [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) : [0, 0, 0]);

/**
 * result: from fit(). fontSet: the FontSet it was measured with.
 * opts.booklet   impose for folding
 * opts.flip      'short' | 'long': the edge the printer turns the paper on
 * opts.only      'fronts' | 'backs' for printing the two sides by hand
 * opts.pictureOf async (image) => {png|jpg: bytes}
 * opts.drawText  async (op) => {png, pad}: a picture of text that the fonts lack
 */
export async function makePdf(result, fontSet, opts = {}) {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(opts.title || 'Document');
  pdf.setProducer('Printable booklet');
  pdf.setCreator('Printable booklet');
  const { w, h } = result.page;

  // Glyph numbers come from the fonts that did the measuring, so what is printed is what was fitted.
  const used = fontSet.files.map(() => new Set());
  const encode = (op) => fontSet.glyphs(op.text, op.v).map((g) => g.id);
  for (const op of result.pages.flat()) if (op.k === 'text') for (const id of encode(op)) used[op.v].add(id);
  const fonts = [];
  for (const [v, ids] of used.entries()) if (ids.size) fonts[v] = await pdf.embedFont(subsetFont(fontSet.files[v], ids));

  const pictures = new Map();
  for (const ops of result.pages) {
    for (const op of ops) {
      if (op.k === 'img' && !pictures.has(op.img)) {
        const data = await opts.pictureOf(op.img);
        pictures.set(op.img, data.png ? await pdf.embedPng(data.png) : await pdf.embedJpg(data.jpg));
      }
      if (op.k === 'drawn') {
        const key = `${op.v}|${op.color}|${op.size.toFixed(2)}|${op.text}`;
        if (!pictures.has(key)) {
          const d = await opts.drawText(op);
          pictures.set(key, { image: await pdf.embedPng(d.png), pad: d.pad });
        }
      }
    }
  }

  const put = (page, ops, dx) => {
    const flip = (y) => h - y;
    const keys = [];
    for (const op of ops) {
      const color = rgb(op.color);
      if (op.k === 'text') {
        const font = fonts[op.v];
        keys[op.v] ||= page.node.newFontDictionary(font.name, font.ref);
        page.pushOperators(
          beginText(),
          setFillingRgbColor(...color),
          setFontAndSize(keys[op.v], op.size),
          setTextMatrix(1, 0, 0, 1, dx + op.x, flip(op.y)),
          showText(PDFHexString.of(encode(op).map((id) => id.toString(16).padStart(4, '0')).join(''))),
          endText(),
        );
      } else if (op.k === 'rule') {
        page.drawRectangle({ x: dx + op.x, y: flip(op.y + op.t), width: op.w, height: op.t, color: { type: 'RGB', red: color[0], green: color[1], blue: color[2] } });
      } else if (op.k === 'box') {
        page.drawRectangle({ x: dx + op.x, y: flip(op.y + op.h), width: op.w, height: op.h, borderWidth: 0.5, borderColor: { type: 'RGB', red: 0.35, green: 0.35, blue: 0.35 } });
      } else if (op.k === 'img') {
        page.drawImage(pictures.get(op.img), { x: dx + op.x, y: flip(op.y + op.h), width: op.w, height: op.h });
      } else {
        const { image, pad } = pictures.get(`${op.v}|${op.color}|${op.size.toFixed(2)}|${op.text}`);
        const m = pad * op.size;
        page.drawImage(image, { x: dx + op.x - m, y: flip(op.y + op.size * 0.4 + m), width: op.w + 2 * m, height: op.size * 1.5 + 2 * m });
      }
    }
  };

  if (!opts.booklet) {
    for (const ops of result.pages) put(pdf.addPage([w, h]), ops, 0);
  } else {
    bookletSides(result.pages.length).forEach(([left, right], i) => {
      const back = i % 2 === 1;
      if (opts.only === 'fronts' && back) return;
      if (opts.only === 'backs' && !back) return;
      const page = pdf.addPage([w * 2, h]);
      if (left !== null) put(page, result.pages[left], 0);
      if (right !== null) put(page, result.pages[right], w);
      if (back && opts.flip === 'long' && !opts.only) page.setRotation(degrees(180));
    });
    const prefs = pdf.catalog.getOrCreateViewerPreferences();
    if (!opts.only) prefs.setDuplex(opts.flip === 'long' ? Duplex.DuplexFlipLongEdge : Duplex.DuplexFlipShortEdge);
  }
  pdf.catalog.getOrCreateViewerPreferences().setPrintScaling(PrintScaling.None);
  pdf.catalog.set(PDFName.of('PageLayout'), PDFName.of('SinglePage'));
  return pdf.save();
}
