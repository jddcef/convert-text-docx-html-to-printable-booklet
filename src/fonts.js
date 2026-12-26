// Measures text with the same font data, and the same shaping, that the PDF is written with.

import fontkit from '@pdf-lib/fontkit';

// Kerning and ligatures are off so that a word is exactly as wide as the sum of its letters,
// which is how the PDF writer places them.
const FEATURES = { liga: false, clig: false, dlig: false, kern: false, calt: false };

const PLAIN = /^[\x20-\x7e\u00a0-\u00ac\u00ae-\u017f‘’“”–—…•]*$/;
const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/;
const ALONE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Extended_Pictographic}]/u;
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export const isRtl = (s) => RTL.test(s);
export const graphemes = (s) => Array.from(segmenter.segment(s), (x) => x.segment);

export class FontSet {
  // files: [regular, bold, italic, boldItalic] as Uint8Array.
  // measureOther(text, variant) gives the width in em of text that the fonts lack.
  constructor(files, measureOther) {
    this.files = files;
    this.fonts = files.map((f) => fontkit.create(f));
    this.measureOther = measureOther;
    this.cache = files.map(() => new Map());
    const f = this.fonts[0];
    const asc = f.ascent / f.unitsPerEm;
    const desc = -f.descent / f.unitsPerEm;
    // Roomy fonts such as Carlito declare far more height than their letters use.
    const trim = Math.min(1, 1.12 / (asc + desc));
    this.ascent = asc * trim;
    this.descent = desc * trim;
  }

  glyphs(text, variant) {
    return this.fonts[variant].layout(text, FEATURES).glyphs;
  }

  width(text, variant) {
    const cache = this.cache[variant];
    let w = cache.get(text);
    if (w === undefined) {
      w = 0;
      for (const g of this.glyphs(text, variant)) w += g.advanceWidth;
      w /= this.fonts[variant].unitsPerEm;
      cache.set(text, w);
    }
    return w;
  }

  covers(cluster, variant) {
    if (/\p{M}/u.test(cluster)) return false;
    for (const ch of cluster) if (!this.fonts[variant].hasGlyphForCodePoint(ch.codePointAt(0))) return false;
    return true;
  }

  // Splits a word into pieces {text, w, drawn, alone}. "drawn" pieces are missing from the fonts and
  // are drawn as pictures by the browser. A line may break either side of an "alone" piece.
  pieces(word, variant) {
    if (PLAIN.test(word)) return [{ text: word, w: this.width(word, variant) }];
    const parts = graphemes(word);
    const ok = parts.map((g) => this.covers(g, variant));
    // Joined scripts and mirrored brackets need proper shaping of the whole word.
    if (isRtl(word) && (ok.includes(false) || /[()[\]{}<>]/.test(word))) {
      return [{ text: word, w: this.measureOther(word, variant), drawn: true }];
    }
    const out = [];
    for (let i = 0; i < parts.length; i++) {
      const alone = ALONE.test(parts[i]) && !/[\d#*]/.test(parts[i][0]);
      const last = out[out.length - 1];
      if (last && !alone && !last.alone && last.drawn === !ok[i]) last.text += parts[i];
      else out.push({ text: parts[i], drawn: !ok[i], alone });
    }
    for (const p of out) p.w = p.drawn ? this.measureOther(p.text, variant) : this.width(p.text, variant);
    return out;
  }
}
