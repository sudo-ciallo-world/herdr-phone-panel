import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = path.join(root, 'public/vendor');
fs.mkdirSync(target, { recursive: true });
for (const [packageName, source, name] of [
  ['marked', 'lib/marked.esm.js', 'marked.js'],
  ['marked', 'LICENSE', 'marked.LICENSE'],
  ['dompurify', 'dist/purify.es.mjs', 'purify.js'],
  ['dompurify', 'LICENSE', 'purify.LICENSE'],
]) {
  fs.copyFileSync(path.join(root, 'node_modules', packageName, source), path.join(target, name));
}
