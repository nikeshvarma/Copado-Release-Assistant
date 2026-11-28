'use strict';

/** The tests of 6.3: a pre-check's errors in their own file; the features moved out of the large files, each made on its own. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const rmTree = require('./rmTree');

module.exports = (ok, section) => {
  section('6.3: errors on disk, features on their own');

  ok('6.3 - a pre-check\u2019s hundreds of errors go to their own file once; promotion.json keeps how many; reading the promotion gives them back', () => {
    const W = require('../src/core/copado/promotionWork');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cra errs '));
    try {
      const s = W.store(dir);
      const failures = Array.from({ length: 300 }, (_, i) => ({ type: 'ApexClass', fullName: 'C' + i, problem: 'Variable does not exist: x' + i }));
      s.save({ id: 'P1', name: 'P1', files: {}, precheck: { state: 'failed', result: { success: false, failures, tests: [] } } });
      const raw = JSON.parse(fs.readFileSync(path.join(dir, 'promotion.json'), 'utf8'));
      assert.deepStrictEqual([raw.precheck.result.failures, raw.precheck.result.failuresIn, raw.precheck.result.failureCount], [undefined, 'precheck-errors.json', 300]);
      const back = s.load();
      assert.strictEqual(back.precheck.result.failures.length, 300);
      const t = fs.statSync(path.join(dir, 'precheck-errors.json')).mtimeMs;
      back.files.x = { state: 'review' };
      s.save(back);
      assert.strictEqual(fs.statSync(path.join(dir, 'precheck-errors.json')).mtimeMs, t, 'saving a file\u2019s change does not write the errors again');
      assert.strictEqual(s.load().precheck.result.failures[299].fullName, 'C299');
      // a few errors stay where they were
      s.save({ id: 'P1', name: 'P1', files: {}, precheck: { state: 'failed', result: { success: false, failures: failures.slice(0, 3), tests: [] } } });
      assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'promotion.json'), 'utf8')).precheck.result.failures.length, 3);
    } finally { rmTree(dir); }
  });

  ok('6.3 - the features moved out of the large files are each made on their own: package.xml, the working files, the side bar\u2019s state', async () => {
    const pk = require('../src/features/packageXml').create({ vscode: {}, rc: () => ({}), apiVersion: async () => '62.0', projectOrFolder: () => os.tmpdir(), output: { appendLine() {} }, state: {} });
    assert.deepStrictEqual(Object.keys(pk).sort(), ['cmdPackage', 'generatePackage', 'writePackageFiles']);
    const st = require('../src/features/storage').create({ vscode: {}, ctx: () => null, output: () => null, session: () => null, nextSeq: () => 1 });
    assert.ok(['sessionDir', 'writeTemp', 'storageDir', 'cmdCleanStorage', 'resolveProject'].every(k => typeof st[k] === 'function') && Array.isArray(st.busyFns));
    const ss = require('../src/features/sideState').create({ current: () => null, h: () => ({ rc: () => ({ copadoOrg: 'c', environmentOrgs: { uat: 'u', qa: 'q' } }), deps: { storageDir: async () => ({ fsPath: path.join(os.tmpdir(), 'cra-none-' + Date.now()) }) } }), ctx: () => ({ workspaceState: { get: (k, d) => d } }) });
    const side = await ss.sideState();
    assert.deepStrictEqual([side.promotion, side.connections.copadoOrg, side.connections.environments], [null, 'c', 2]);
  });

  ok('6.3.1 - no words for what is gone: nothing that ships speaks of read-backs, Deploy Check, branch conflicts, the old tabs, removed commands or a deployment followed here', () => {
    const root = path.join(__dirname, '..');
    const walk = d => fs.readdirSync(path.join(root, d), { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(d + '/' + e.name) : /\.(js|md|json)$/.test(e.name) ? [d + '/' + e.name] : []);
    // files left over from earlier versions (scripts/removed.txt) are not what ships - npm run tidy removes them
    const gone = new Set(require('../scripts/ship').removed(root));
    const files = fs.readdirSync(root).filter(f => /\.(js|md|json)$/.test(f) && !/^CHANGELOG\.md$|^package-lock/.test(f)).concat(walk('src'), walk('docs'), ['media/page.js', 'media/page-compare.js', 'media/merge.js', 'media/side.js']).filter(f => !gone.has(f));
    const GONE = [/read back (and identical|byte for byte)|then read back|uploaded and read back|each read back/i, /Deploy Check/, /Branch conflicts|for branch conflicts/, /Manual tab|the Compare tab|The Merge tab|Promotions tab|The \*\*(Compare|Branches|Merge)\*\* tab|\*\*Manual\*\* tab|\*\*Promotions\*\* tab/,
      /cmr\.(validate\.run|policy|checkDuplicates|showOrder|writeWorkspaceSettings|package\.openFile|merge\.codeIn|merge\.customEditor)\b/, /follow it here|follow the deployment|Deployment tab|story journey|guardrail|copado-policy/i,
      /status pill|one file at a time by default|View \u203a Layout|What you are choosing between|Resolve in editor|Review in editor/];
    const found = [];
    for (const f of files) {
      const text = fs.readFileSync(path.join(root, f), 'utf8').split('\n').filter(l => !/legacy|old name|earlier versions|was called/i.test(l)).join('\n');
      for (const re of GONE) { const m = re.exec(text); if (m) found.push(f + ': ' + m[0]); }
    }
    assert.deepStrictEqual(found, []);
  });
};
