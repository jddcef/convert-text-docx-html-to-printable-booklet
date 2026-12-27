// Paper sizes, in points, upright.

export const MM = 72 / 25.4;

export const PAPERS = {
  A4: { name: 'A4', w: 210 * MM, h: 297 * MM },
  A5: { name: 'A5', w: 148 * MM, h: 210 * MM },
  A3: { name: 'A3', w: 297 * MM, h: 420 * MM },
  Letter: { name: 'US Letter', w: 612, h: 792 },
};

// Turns a page size found in a document into {name, w, h}, or null if it makes no sense.
export function paperOf(w, h) {
  const least = 60 * MM;
  const most = 1200 * MM;
  if (!(w >= least && h >= least && w <= most && h <= most)) return null;
  const near = (a, b) => Math.abs(a - b) < 3;
  for (const p of Object.values(PAPERS)) {
    if (near(w, p.w) && near(h, p.h)) return p;
    if (near(w, p.h) && near(h, p.w)) return { name: `${p.name} landscape`, w: p.h, h: p.w };
  }
  return { name: `${Math.round(w / MM)} × ${Math.round(h / MM)} mm`, w, h };
}

const UNITS = { pt: 1, in: 72, cm: 10 * MM, mm: MM, px: 0.75 };

// The size in a style sheet's "@page { size: … }", which web pages rarely have but Word's HTML does.
export function paperFromCss(source) {
  const size = /@page[^{]*\{[^}]*?\bsize\s*:\s*([^;}]+)/i.exec(source)?.[1].trim();
  if (!size) return null;
  const n = /^([\d.]+)(pt|in|cm|mm|px)\s+([\d.]+)(pt|in|cm|mm|px)/i.exec(size);
  if (n) return paperOf(n[1] * UNITS[n[2].toLowerCase()], n[3] * UNITS[n[4].toLowerCase()]);
  const key = Object.keys(PAPERS).find((k) => new RegExp(`\\b${k}\\b`, 'i').test(size));
  if (!key) return null;
  const p = PAPERS[key];
  return /landscape/i.test(size) ? paperOf(p.h, p.w) : p;
}
