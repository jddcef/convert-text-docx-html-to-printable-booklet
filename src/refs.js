// Finds Bible references and web addresses, and removes chosen ones cleanly.

const NUMBERED = 'Samuel|Sam|Sm|Kings|Kgs|Ki|Chronicles|Chron|Chr|Maccabees|Macc|Mc|Corinthians|Cor|Thessalonians|Thess|Thes|Timothy|Tim|Peter|Pet|Pt|John|Jn|Esdras|Esd';
const FULL =
  'Genesis|Exodus|Leviticus|Numbers|Deuteronomy|Joshua|Judges|Ruth|Ezra|Nehemiah|Tobit|Judith|Esther|Job|Psalms?|Proverbs|' +
  'Ecclesiastes|Song of Songs|Song of Solomon|Wisdom|Sirach|Ecclesiasticus|Isaiah|Jeremiah|Lamentations|Baruch|Ezekiel|Daniel|' +
  'Hosea|Joel|Amos|Obadiah|Jonah|Micah|Nahum|Habakkuk|Zephaniah|Haggai|Zechariah|Malachi|Matthew|Mark|Luke|John|' +
  'Acts of the Apostles|Acts|Romans|Galatians|Ephesians|Philippians|Colossians|Titus|Philemon|Hebrews|James|Jude|Revelations?|Apocalypse';
const SHORT =
  'Gen|Gn|Exod|Exo|Ex|Lev|Lv|Num|Nm|Deut|Dt|Josh|Jos|Judg|Jdg|Jgs|Neh|Tob|Tb|Jdt|Esth|Est|Jb|Pss|Psa|Ps|Prov|Prv|Eccles|Eccl|' +
  'Song|Sg|Wis|Sir|Isa|Is|Jer|Lam|Bar|Ezek|Ez|Dan|Dn|Hos|Jl|Am|Obad|Jon|Mic|Nah|Hab|Zeph|Hag|Zech|Mal|Matt|Mat|Mt|Mk|Lk|Jn|' +
  'Rom|Gal|Eph|Phil|Col|Tit|Phlm|Heb|Jas|Rev|Rv';

const S = '[ \\u00a0]';
const VERSE = '\\d{1,3}[a-c]?(?![\\d\\p{L}])';
const RANGE = `(?:${S}?[-–—]${S}?\\d{1,3}(?::\\d{1,3})?[a-c]?(?![\\d\\p{L}]))?`;
// ", 18" only continues a reference when it is not the start of new words ("John 3:16, 20 people").
const MORE = `(?:[,;]${S}?\\d{1,3}(?::\\d{1,3})?[a-c]?${RANGE}(?![\\d\\p{L}:])(?!${S}+\\p{L}))*`;
const VERSION = `(?:,?${S}\\(?(?:NIV|KJV|NKJV|ESV|NRSV|RSV|NASB|NLT|NJB|NAB|GNB|GNT|CEV|NET|MSG|AMP|ASV|WEB)\\)?(?![\\p{L}]))?`;
const BIBLE = new RegExp(
  `(?<![\\p{L}\\d])((?:(?:[123]|I{1,3}|1st|2nd|3rd|First|Second|Third)${S}?(?:${NUMBERED})|${FULL}|${SHORT})(?![\\p{L}])\\.?)` +
    `${S}(\\d{1,3}(?![\\d\\p{L}]))(?:([:.])(${VERSE}))?${RANGE}${MORE}${VERSION}`,
  'gu',
);
// Ordinary words and names that need a verse number before they count as a reference.
const NEEDS_VERSE = /^(Is|Am|Ex|Song|Col|Dan|Bar|Jos|Jon|Tit|Est|Mat|Mal|Sir|Phil)$/;
// Could be ordinary words when there is only a chapter number, so they are never removed without a tick.
const UNSURE = /^(Numbers|Job|Mark|Acts|Judges|Proverbs|Wisdom|Ruth|James|John|Rev|Gen)\.?$/;

const URL_RE =
  /(?<![\p{L}\d@.\/-])(?:https?:\/\/[^\s<>"“”]+|www\.[^\s<>"“”]+|(?:[a-z0-9-]+\.)+(?:com|org|net|edu|gov|info|io|int|va|za|uk|au)(?![\p{L}\d-])(?:\/[^\s<>"“”]*)?)/giu;

export function findReferences(text) {
  const found = [];
  for (const m of text.matchAll(URL_RE)) {
    let t = m[0].replace(/[.,;:!?'’]+$/, '');
    if (t.endsWith(')') && !t.includes('(')) t = t.replace(/\)+[.,;:]*$/, '');
    if (t.endsWith(']') && !t.includes('[')) t = t.slice(0, -1);
    found.push({ kind: 'url', start: m.index, end: m.index + t.length, sure: true });
  }
  for (const m of text.matchAll(BIBLE)) {
    const hasVerse = m[4] !== undefined || /^\s?[-–—]/.test(m[0].slice(m[0].indexOf(m[2]) + m[2].length));
    if (m[4] === undefined && NEEDS_VERSE.test(m[1])) continue;
    const start = m.index;
    const end = start + m[0].length;
    if (found.some((f) => f.kind === 'url' && start < f.end && end > f.start)) continue;
    found.push({ kind: 'bible', start, end, sure: hasVerse || !UNSURE.test(m[1]) });
  }
  found.sort((a, b) => a.start - b.start);
  for (const f of found) {
    f.text = text.slice(f.start, f.end);
    f.safe = f.sure && isDetached(text, f, found);
  }
  return found;
}

const FILLER = /^(?:[\s,;&.:–—-]|\bcf\b|\bsee\b|\balso\b|\band\b|\bread\b|\bfrom\b|\bcompare\b|\bat\b|\be\.g\.)*$/i;

function bracketAround(text, f) {
  const open = Math.max(text.lastIndexOf('(', f.start - 1), text.lastIndexOf('[', f.start - 1));
  if (open < 0 || f.start === 0) return null;
  const closer = text[open] === '(' ? ')' : ']';
  if (text.slice(open, f.start).includes(closer)) return null;
  const close = text.indexOf(closer, f.end);
  return close < 0 ? null : { start: open, end: close + 1 };
}

function residue(text, range, refs) {
  let out = '';
  let at = range.start;
  for (const r of refs) {
    if (r.start < range.start || r.end > range.end) continue;
    out += text.slice(at, r.start);
    at = r.end;
  }
  return out + text.slice(at, range.end);
}

// True when taking the reference out leaves the sentence around it whole.
function isDetached(text, f, all) {
  const b = bracketAround(text, f);
  if (b) return FILLER.test(residue(text, b, all).slice(1, -1));
  const before = text.slice(0, f.start);
  const after = text.slice(f.end);
  const startsClean = /(?:^|\n|[.!?”"’')\]–—:-])\s*$/.test(before);
  const endsClean = /^[.\s]*(?:$|\n)/.test(after);
  return startsClean && endsClean;
}

// Character ranges to delete so that the chosen references go without leaving "()" or stray spaces.
export function removalRanges(text, chosen) {
  const ranges = [];
  for (const f of chosen) {
    let { start, end } = f;
    const b = bracketAround(text, f);
    if (b && FILLER.test(residue(text, b, chosen).slice(1, -1))) {
      start = b.start;
      end = b.end;
    } else if (/^[.\s]*(?:$|\n)/.test(text.slice(end))) {
      const lead = /(?:[ \u00a0]*[–—-])?[ \u00a0]*$/.exec(text.slice(0, start))[0];
      start -= lead.length;
      // "… he said. John 3:16." must not leave a second full stop.
      if (text[end] === '.' && /[.!?”"’–—]\s*$|^\s*$/.test(text.slice(0, start))) end++;
      ranges.push({ start, end });
      continue;
    }
    const space = /[ \u00a0]+$/.exec(text.slice(0, start));
    if (space) start -= space[0].length;
    else if (start === 0) end += /^[ \u00a0]*/.exec(text.slice(end))[0].length;
    ranges.push({ start, end });
  }
  ranges.sort((a, b) => a.start - b.start);
  const merged = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end);
    else merged.push({ ...r });
  }
  return merged;
}
