// The parts of drawing that need a browser: fonts, pictures, and the on-screen preview.

import { inflateSync } from 'fflate';
import { FontSet, isRtl } from './fonts.js';

export const FAMILIES = {
  carlito: { label: 'Carlito (like Calibri)', files: 'Carlito', generic: 'sans-serif' },
  serif: { label: 'Liberation Serif (like Times New Roman)', files: 'LiberationSerif', generic: 'serif' },
  sans: { label: 'Liberation Sans (like Arial)', files: 'LiberationSans', generic: 'sans-serif' },
};
const VARIANTS = ['Regular', 'Bold', 'Italic', 'BoldItalic'];
const PAD = 0.35;

const loaded = new Map();
const scratch = document.createElement('canvas').getContext('2d');

export function cssFont(set, v, px) {
  return `${v & 2 ? 'italic ' : ''}${v & 1 ? 'bold ' : ''}${px}px "fit-${set.family}-${v}", ${FAMILIES[set.family].generic}`;
}

export async function loadFonts(family) {
  if (loaded.has(family)) return loaded.get(family);
  const files = VARIANTS.map((v) => {
    const raw = atob(document.getElementById(`font-${FAMILIES[family].files}-${v}`).textContent.trim());
    return inflateSync(Uint8Array.from(raw, (c) => c.charCodeAt(0)));
  });
  await Promise.all(files.map((f, v) => new FontFace(`fit-${family}-${v}`, f).load().then((face) => document.fonts.add(face))));
  const set = new FontSet(files, (text, v) => {
    scratch.font = cssFont(set, v, 100);
    return scratch.measureText(text).width / 100;
  });
  set.family = family;
  loaded.set(family, set);
  return set;
}

const toBytes = (canvas, type, quality) => new Promise((ok, no) => canvas.toBlob((b) => (b ? b.arrayBuffer().then((a) => ok(new Uint8Array(a))) : no(new Error('Could not draw a picture'))), type, quality));

function plainText(ctx, op, set, scale, dx, dy) {
  ctx.font = cssFont(set, op.v, op.size * scale);
  ctx.fontKerning = 'none';
  ctx.textRendering = op.k === 'text' ? 'optimizeSpeed' : 'auto';
  ctx.fillStyle = op.color || '#000';
  ctx.direction = isRtl(op.text) ? 'rtl' : 'ltr';
  ctx.textAlign = 'left';
  ctx.fillText(op.text, dx, dy);
}

export async function drawText(op, set) {
  const scale = 400 / 72;
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil((op.w + 2 * PAD * op.size) * scale);
  canvas.height = Math.ceil((1.5 + 2 * PAD) * op.size * scale);
  plainText(canvas.getContext('2d'), op, set, scale, PAD * op.size * scale, (1.1 + PAD) * op.size * scale);
  return { png: await toBytes(canvas, 'image/png'), pad: PAD };
}

const elements = new WeakMap();
export function pictureElement(img) {
  if (!elements.has(img)) {
    elements.set(
      img,
      new Promise((ok) => {
        const e = new Image();
        const url = URL.createObjectURL(new Blob([img.bytes], { type: img.mime }));
        e.onload = () => ok(e);
        e.onerror = () => ok(null);
        e.src = url;
      }),
    );
  }
  return elements.get(img);
}

export async function pictureOf(img) {
  // Photos that carry a rotation note must be turned here, as PDF readers ignore it.
  const noted = img.mime === 'image/jpeg' && new TextDecoder('latin1').decode(img.bytes.subarray(0, 4096)).includes('Exif');
  if (img.mime === 'image/jpeg' && !noted) return { jpg: img.bytes };
  if (img.mime === 'image/png') return { png: img.bytes };
  const e = await pictureElement(img);
  const canvas = document.createElement('canvas');
  if (!e) return { png: await toBytes(Object.assign(canvas, { width: 1, height: 1 }), 'image/png') };
  const k = Math.min(1, 3000 / Math.max(e.naturalWidth, e.naturalHeight));
  canvas.width = Math.max(1, Math.round(e.naturalWidth * k));
  canvas.height = Math.max(1, Math.round(e.naturalHeight * k));
  canvas.getContext('2d').drawImage(e, 0, 0, canvas.width, canvas.height);
  return noted ? { jpg: await toBytes(canvas, 'image/jpeg', 0.92) } : { png: await toBytes(canvas, 'image/png') };
}

// Draws one or two pages (null is blank) side by side on a canvas.
export async function drawPages(canvas, result, set, indexes, cssWidth) {
  const { w, h } = result.page;
  const across = w * indexes.length;
  const scale = (cssWidth * Math.min(3, window.devicePixelRatio || 1)) / across;
  canvas.width = Math.round(across * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < indexes.length; i++) {
    const dx = i * w * scale;
    for (const op of indexes[i] === null ? [] : result.pages[indexes[i]]) {
      const x = dx + op.x * scale;
      const y = op.y * scale;
      if (op.k === 'text' || op.k === 'drawn') plainText(ctx, op, set, scale, x, y);
      else if (op.k === 'rule') {
        ctx.fillStyle = op.color || '#000';
        ctx.fillRect(x, y, op.w * scale, Math.max(0.5, op.t * scale));
      } else if (op.k === 'box') {
        ctx.strokeStyle = '#595959';
        ctx.lineWidth = Math.max(0.5, 0.5 * scale);
        ctx.strokeRect(x, y, op.w * scale, op.h * scale);
      } else {
        const e = await pictureElement(op.img);
        if (e) ctx.drawImage(e, x, y, op.w * scale, op.h * scale);
      }
    }
  }
  if (indexes.length > 1) {
    ctx.strokeStyle = '#b9c0c9';
    ctx.setLineDash([6, 6]);
    ctx.beginPath();
    ctx.moveTo(canvas.width / 2, 0);
    ctx.lineTo(canvas.width / 2, canvas.height);
    ctx.stroke();
  }
}
