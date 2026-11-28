'use strict';
/**
 * The layout's one rule: src/core/ is the engine - plain Node - so it never requires vscode, src/platform/ or
 * src/features/. A planted control proves the scan works.
 *   node scripts/check-layout.js
 */
const fs = require('fs'), path = require('path');
const root = path.resolve(__dirname, '..');
const walk = d => fs.readdirSync(path.join(root, d), { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(d + '/' + e.name) : e.name.endsWith('.js') ? [d + '/' + e.name] : []);
const bad = /require\(\s*['"](?:vscode|[^'"]*\/(?:platform|features)\/[^'"]*)['"]\s*\)/;
const scan = (name, text) => bad.test(text) ? [name] : [];
if (!scan('(planted)', "const x = require('../../features/repository');").length) { console.error('the layout scan is broken'); process.exit(1); }
const found = walk('src/core').flatMap(f => scan(f, fs.readFileSync(path.join(root, f), 'utf8')));
if (found.length) { console.error('src/core/ requires VS Code or a feature: ' + found.join(', ')); process.exit(1); }
console.log('layout: src/core/ is plain Node (' + walk('src/core').length + ' modules)');
