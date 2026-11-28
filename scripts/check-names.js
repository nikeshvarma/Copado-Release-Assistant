'use strict';
/**
 * 6.2: every name the code uses is defined - TypeScript's checker over the JavaScript, reporting only names it cannot
 * find (TS2304, TS2552); 6.3.1: and no name declared and never used (TS6133, TS6192, TS6196, TS6198) - no dead code. The rest of its type checks are
 * not asked for: this code is not typed. TypeScript is installed by CI (npm install --no-save typescript); without
 * it, locally, this says so and passes.
 *   node scripts/check-names.js
 */
const path = require('path');
const root = path.resolve(__dirname, '..');
let ts;
try { ts = require('typescript'); } catch (e) { try { ts = require(process.env.TYPESCRIPT || 'typescript'); } catch (x) { console.log('names: skipped - npm install --no-save typescript to run it'); process.exit(0); } }
const fs = require('fs');
const walk = d => fs.readdirSync(path.join(root, d), { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(d + '/' + e.name) : e.name.endsWith('.js') ? [d + '/' + e.name] : []);
// 6.6.4: files earlier versions had and this one does not (scripts/removed.txt) are left over in a clone, not code to
// check - npm run tidy removes them, and CI's tidy check names them
const gone = new Set(require('./ship').removed(root));
const left = walk('src').filter(f => gone.has(f));
if (left.length) console.log('names: left over from earlier versions, not checked - run npm run tidy: ' + left.join(', '));
const files = fs.readdirSync(root).filter(f => f.endsWith('.js') && !gone.has(f)).concat(walk('src').filter(f => !gone.has(f)), ['media/page.js', 'media/page-compare.js', 'media/merge.js', 'media/side.js']).map(f => path.join(root, f));
const program = ts.createProgram(files, { allowJs: true, checkJs: true, noEmit: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'], types: [], skipLibCheck: true, noUnusedLocals: true });
// what the runtimes give that no file defines
const GIVEN = new Set(['require', 'module', 'exports', 'process', '__dirname', '__filename', 'Buffer', 'setImmediate', 'clearImmediate', 'global', 'acquireVsCodeApi', 'monaco']);
const found = [];
for (const d of ts.getPreEmitDiagnostics(program)) {
  if (![2304, 2552, 6133, 6192, 6196, 6198].includes(d.code)) continue;
  const name = (/'([^']+)'/.exec(ts.flattenDiagnosticMessageText(d.messageText, ' ')) || [])[1];
  if (GIVEN.has(name)) continue;
  const at = d.file ? path.relative(root, d.file.fileName) + ':' + (d.file.getLineAndCharacterOfPosition(d.start).line + 1) : '';
  found.push(at + ' ' + name);
}
if (found.length) { console.error('names used but never defined, or defined and never used:\n  ' + found.join('\n  ')); process.exit(1); }
console.log('names: every name defined, none unused (' + files.length + ' files)');
