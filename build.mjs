// Packs everything, fonts included, into one HTML file that works offline.
import { build } from 'esbuild';
import { deflateRawSync } from 'node:zlib';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';

const js = await build({ entryPoints: ['src/app.js'], bundle: true, minify: true, format: 'iife', target: 'es2022', write: false, legalComments: 'none' });
const fonts = readdirSync('fonts')
  .filter((f) => f.endsWith('.ttf'))
  .sort()
  .map((f) => `<script type="text/plain" id="font-${f.replace('.ttf', '')}">${deflateRawSync(readFileSync(`fonts/${f}`), { level: 9 }).toString('base64')}</script>`)
  .join('\n');
const html = readFileSync('src/index.html', 'utf8')
  .replace('/*CSS*/', () => readFileSync('src/style.css', 'utf8'))
  .replace('<!--FONTS-->', () => fonts)
  .replace('/*JS*/', () => js.outputFiles[0].text.replace(/<\/script/gi, '<\\/script'));
mkdirSync('docs', { recursive: true });
writeFileSync('docs/index.html', html);
console.log(`docs/index.html: ${(html.length / 1e6).toFixed(1)} MB`);
