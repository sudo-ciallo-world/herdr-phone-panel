import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'node_modules/sortablejs');
const target = path.join(root, 'public/vendor');
fs.mkdirSync(target, { recursive: true });
fs.copyFileSync(path.join(source, 'modular/sortable.complete.esm.js'), path.join(target, 'sortable.js'));
fs.copyFileSync(path.join(source, 'LICENSE'), path.join(target, 'sortable.LICENSE'));
