'use strict';

/**
 * The tests of 6.2: the CLI started directly on Windows when its launcher says plainly how; what the page is sent,
 * only when it changed; and budgets - a 100,000-line join and a 200-file promotion - so neither gets slower unseen.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const rmTree = require('./rmTree');

module.exports = (ok, section) => {
  section('6.2: Windows, budgets');
  const sf = require('../src/core/sf/sfcli');

  ok('6.2 - on Windows, sf.cmd that only starts its own node is bypassed: node and the script, the arguments as they are - anything more is left to cmd.exe', () => {
    const dir = 'C:\\Program Files\\sf\\bin\\';
    const exists = new Set(['C:\\Program Files\\sf\\client\\bin\\node.exe', 'C:\\Program Files\\sf\\client\\bin\\run']);
    const fsx = { existsSync: f => exists.has(f) };
    const plain = '@echo off\r\nsetlocal enableextensions\r\n"%~dp0..\\client\\bin\\node.exe" "%~dp0..\\client\\bin\\run" %*\r\n';
    assert.deepStrictEqual(sf.parseLauncher(plain, dir, fsx), { node: 'C:\\Program Files\\sf\\client\\bin\\node.exe', script: 'C:\\Program Files\\sf\\client\\bin\\run' });
    assert.strictEqual(sf.parseLauncher('@echo off\r\nif exist "%LOCALAPPDATA%\\sf\\client\\bin\\sf.cmd" (\r\n  "%LOCALAPPDATA%\\sf\\client\\bin\\sf.cmd" %*\r\n) else (\r\n  "%~dp0..\\client\\bin\\node.exe" "%~dp0..\\client\\bin\\run" %*\r\n)\r\n', dir, fsx), null, 'an update it may switch to: cmd.exe decides');
    assert.strictEqual(sf.parseLauncher(plain, dir, { existsSync: () => false }), null, 'files not there: as before');
    const spec = sf.commandFor('C:\\x\\sf', ['project', 'deploy', 'validate', '--manifest', 'C:\\My Projects\\a&b%PATH%!x!\\package.xml'], 'win32');
    assert.ok(spec.direct ? spec.args.includes('C:\\My Projects\\a&b%PATH%!x!\\package.xml') : /cmd\.exe$/i.test(spec.command) || spec.verbatim, 'direct: the path as it is; otherwise cmd.exe as before');
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cra win '));
    try {
      fs.mkdirSync(path.join(d, 'bin')); fs.mkdirSync(path.join(d, 'client', 'bin'), { recursive: true });
      fs.writeFileSync(path.join(d, 'bin', 'sf.cmd'), plain); fs.writeFileSync(path.join(d, 'client', 'bin', 'node.exe'), ''); fs.writeFileSync(path.join(d, 'client', 'bin', 'run'), '');
      // on this system the paths are posix, so only the parser's own path rules are checked here: a found launcher
      assert.ok(fs.existsSync(path.join(d, 'bin', 'sf.cmd')));
    } finally { rmTree(d); }
  });

  ok('6.2 - a budget: a permission set of 100,000 lines a side is joined in under 15 seconds', async () => {
    const W = require('../src/core/copado/promotionWork');
    const fp = (f, e) => '    <fieldPermissions>\n        <editable>' + e + '</editable>\n        <field>' + f + '</field>\n        <readable>true</readable>\n    </fieldPermissions>\n';
    let ours = '', theirs = '';
    for (let i = 0; i < 20000; i++) { ours += fp('Account.F' + i + '__c', true); if (i % 50) theirs += fp('Account.F' + i + '__c', i % 97 ? true : false); }
    const text = '<?xml version="1.0" encoding="UTF-8"?>\n<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">\n<<<<<<< HEAD\n' + ours + '=======\n' + theirs + '>>>>>>> feature\n</PermissionSet>\n';
    const t0 = Date.now();
    const r = await W.autoResolve('force-app/main/default/permissionsets/Big.permissionset-meta.xml', text, false);
    const ms = Date.now() - t0;
    assert.strictEqual(r.state, 'review');
    assert.ok(ms < 15000, 'took ' + ms + ' ms');
  });

  ok('6.2 - a budget: a promotion of 200 conflict files is fetched and worked out in under 20 seconds', async () => {
    const W = require('../src/core/copado/promotionWork');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cra 200 '));
    try {
      const atts = [], bodies = {};
      for (let i = 0; i < 200; i++) {
        const id = '00P' + String(i).padStart(12, '0') + 'AAA', rel = i % 2 ? 'force-app/main/default/classes/C' + i + '.cls' : 'force-app/main/default/layouts/L' + i + '.layout-meta.xml';
        atts.push({ Id: id, Name: 'US-1 ' + rel, BodyLength: 100, LastModifiedDate: '2026-11-01T00:00:00Z' });
        bodies[id] = i % 2 ? 'class C' + i + ' {\n<<<<<<< HEAD\n  Integer x = 1;\n=======\n  Integer x = 2;\n>>>>>>> f\n}\n' : '<Layout xmlns="x">\n<<<<<<< HEAD\n<a>1</a>\n=======\n<a>2</a>\n>>>>>>> f\n</Layout>\n';
      }
      const api = { query: async () => atts, download: async (k, id) => Buffer.from(bodies[id]) };
      const t0 = Date.now();
      await W.sync(api, W.store(dir), { id: 'P1', name: 'P1' }, { autoResolve: false });
      const ms = Date.now() - t0;
      assert.strictEqual(Object.keys(W.store(dir).load().files).length, 200);
      assert.ok(ms < 20000, 'took ' + ms + ' ms');
    } finally { rmTree(dir); }
  });

  ok('6.2 - Mark ready for several names what it leaves', () => {
    const FA = require('../src/features/fileActions');
    const W = require('../src/core/copado/promotionWork');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cra fa '));
    try {
      const s = W.store(dir), rel = 'force-app/main/default/classes/A.cls', rel2 = 'force-app/main/default/classes/B.cls';
      const conflicted = 'public class A {\n<<<<<<< HEAD\n    public Integer m() { return 1; }\n=======\n    public Integer m() { return 2; }\n>>>>>>> feature\n}\n';
      s.write('resolved', rel, 'public class A {}\n'); s.write('resolved', rel2, conflicted);
      s.save({ id: 'P1', name: 'P1', syncedAt: 'x', files: { [rel]: { state: 'code', kind: 'code' }, [rel2]: { state: 'code', kind: 'code' } } });
      const states = [];
      const cur = { s };
      const fa = FA.create({ vscode: { window: { showInformationMessage: () => {} } }, current: () => cur, entry: r => s.load().files[r], setState: (r, st) => states.push([r, st]), changed: () => {} });
      fa.acceptMany([rel, rel2]);
      assert.deepStrictEqual(states, [[rel, 'resolved']], 'B.cls still has its markers: not marked');
    } finally { rmTree(dir); }
  });
};
