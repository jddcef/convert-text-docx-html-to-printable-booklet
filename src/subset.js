// Cuts a TrueType font down to the glyphs a PDF uses. Glyph numbers stay the same; unused ones become
// empty. (pdf-lib's own subsetting loses letters from these fonts.)

const KEEP = ['OS/2', 'cmap', 'cvt ', 'fpgm', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'post', 'prep'];

export function subsetFont(bytes, glyphIds) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tables = new Map();
  for (let i = 0; i < view.getUint16(4); i++) {
    const at = 12 + 16 * i;
    const tag = String.fromCharCode(...bytes.subarray(at, at + 4));
    const start = view.getUint32(at + 8);
    tables.set(tag, bytes.slice(start, start + view.getUint32(at + 12)));
  }
  const dv = (t) => new DataView(t.buffer, t.byteOffset, t.byteLength);
  const head = tables.get('head');
  const long = dv(head).getInt16(50) === 1;
  const loca = dv(tables.get('loca'));
  const glyf = tables.get('glyf');
  const count = dv(tables.get('maxp')).getUint16(4);
  const offset = (g) => (long ? loca.getUint32(4 * g) : 2 * loca.getUint16(2 * g));

  // Accented letters are built from other glyphs, which are needed too.
  const wanted = new Set([0, ...glyphIds]);
  for (const g of wanted) {
    const data = glyf.subarray(offset(g), offset(g + 1));
    if (data.length < 10 || dv(data).getInt16(0) >= 0) continue;
    const d = dv(data);
    let at = 10;
    let flags;
    do {
      flags = d.getUint16(at);
      wanted.add(d.getUint16(at + 2));
      at += 4 + (flags & 1 ? 4 : 2) + (flags & 8 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0);
    } while (flags & 0x20);
  }

  const newLoca = new Uint8Array(4 * (count + 1));
  const parts = [];
  let size = 0;
  for (let g = 0; g < count; g++) {
    dv(newLoca).setUint32(4 * g, size);
    if (!wanted.has(g)) continue;
    const data = glyf.subarray(offset(g), offset(g + 1));
    parts.push([size, data]);
    size += (data.length + 3) & ~3;
  }
  dv(newLoca).setUint32(4 * count, size);
  const newGlyf = new Uint8Array(size);
  for (const [at, data] of parts) newGlyf.set(data, at);
  dv(head).setInt16(50, 1);

  const out = [...KEEP.filter((t) => tables.has(t)).map((t) => [t, tables.get(t)]), ['glyf', newGlyf], ['loca', newLoca]];
  out.sort(([a], [b]) => (a < b ? -1 : 1));
  let at = 12 + 16 * out.length;
  const file = new Uint8Array(out.reduce((n, [, t]) => n + ((t.length + 3) & ~3), at));
  const f = dv(file);
  const power = Math.floor(Math.log2(out.length));
  f.setUint32(0, 0x00010000);
  f.setUint16(4, out.length);
  f.setUint16(6, 16 << power);
  f.setUint16(8, power);
  f.setUint16(10, 16 * out.length - (16 << power));
  out.forEach(([tag, data], i) => {
    const e = 12 + 16 * i;
    for (let k = 0; k < 4; k++) file[e + k] = tag.charCodeAt(k);
    file.set(data, at);
    const padded = (data.length + 3) & ~3;
    let sum = 0;
    for (let k = 0; k < padded; k += 4) sum = (sum + f.getUint32(at + k)) >>> 0;
    f.setUint32(e + 4, sum);
    f.setUint32(e + 8, at);
    f.setUint32(e + 12, data.length);
    at += padded;
  });
  return file;
}
