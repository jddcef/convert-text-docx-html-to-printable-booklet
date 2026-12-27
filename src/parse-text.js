import { finishDoc } from './model.js';

export function decodeText(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

// Text files from email or old editors break every line at about 70 characters. Those breaks are not
// the author's, so they are undone.
function isHardWrapped(blocks) {
  const inner = blocks.flatMap((b) => b.slice(0, -1)).map((l) => l.trimEnd().length);
  if (inner.length < 3) return false;
  const longest = Math.max(...inner);
  return longest >= 50 && longest <= 100 && inner.filter((n) => n > longest * 0.75).length > inner.length * 0.8;
}

export function parseText(source) {
  const lines = source.replace(/\r\n?/g, '\n').replace(/\f/g, '\n\f\n').split('\n');
  const blocks = [[]];
  for (const l of lines) {
    if (l === '\f') blocks.push(['\f'], []);
    else if (!l.trim()) blocks.push([]);
    else blocks[blocks.length - 1].push(l);
  }
  const filled = blocks.filter((b) => b.length);
  const joinLines = isHardWrapped(filled);
  const oneEach = !joinLines && filled.filter((b) => b[0] !== '\f').length === 1;
  const p = (runs) => ({ t: 'p', kind: 'p', align: 'left', before: 0, after: 0.6, runs });
  const out = [];
  for (const b of filled) {
    if (b[0] === '\f') out.push({ t: 'break' });
    else if (joinLines) out.push(p([{ text: b.map((l) => l.trim()).join(' ') }]));
    else if (oneEach) for (const l of b) out.push(p([{ text: l.trimEnd() }]));
    else out.push(p(b.flatMap((l, i) => (i ? [{ br: true }, { text: l.trimEnd() }] : [{ text: l.trimEnd() }]))));
  }
  return finishDoc({ blocks: out, warnings: [] });
}
