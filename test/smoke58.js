'use strict';

/**
 * The tests of 5.8: safe data and big promotions - the same as the target is ready (F1), one side whole (F2), paths
 * from Copado kept inside the store (B8), characters above U+FFFF (B5), the CLI stopped whole and its deploy cancelled
 * (B6), compressed downloads, redirects without tokens, retries, scratch orgs, and large joins in worker threads.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const zlib = require('zlib');
const rmTree = require('./rmTree');

module.exports = (ok, section) => {
  section('5.8: safe data and big promotions');
  const W = require('../src/core/copado/promotionWork');
  const PS = 'force-app/main/default/permissionsets/Ops.permissionset-meta.xml';
  const fp = (f, e) => '    <fieldPermissions>\n        <editable>' + e + '</editable>\n        <field>' + f + '</field>\n        <readable>true</readable>\n    </fieldPermissions>\n';
  const psFile = (blockOurs, blockTheirs, blockBase) => '<?xml version="1.0" encoding="UTF-8"?>\n<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">\n' + fp('Account.A__c', true) +
    '<<<<<<< HEAD\n' + blockOurs + (blockBase != null ? '||||||| base\n' + blockBase : '') + '=======\n' + blockTheirs + '>>>>>>> feature\n    <label>Ops</label>\n</PermissionSet>\n';

  ok('B5 - a character above U+FFFF in a numeric entity is one character, never half of one', () => {
    const X = require('../src/core/xml/xmlParser');
    const d = X.parse('<a><b>&#128512; &#x1F600;</b><c>&#1114112;</c></a>');
    const [b, c] = X.elements(d.root);
    assert.strictEqual(X.textOf(b), '\u{1F600} \u{1F600}');
    assert.strictEqual(X.textOf(c), '&#1114112;', 'not a character at all: left as written');
  });

  ok('B8 - a path from Copado stays inside the promotion: no .., no absolute path, no drive letter; such a conflict file is skipped and said', async () => {
    for (const bad of ['../x.cls', 'force-app/../../x.cls', '/etc/x.xml', 'C:/x.cls', 'a//b.cls', 'a\\b.cls', 'a/./b.cls', '']) assert.strictEqual(W.safeRel(bad), null, bad);
    assert.strictEqual(W.safeRel('force-app/main/default/classes/A.cls'), 'force-app/main/default/classes/A.cls');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cra 58 '));
    try {
      const s = W.store(dir);
      assert.throws(() => s.write('resolved', '../../escape.txt', 'x'), /not a path inside the promotion/);
      assert.ok(!fs.existsSync(path.join(dir, '..', 'escape.txt')));
      const atts = [{ Id: '00P000000000001AAA', Name: 'US-1 force-app/../../../evil.cls', BodyLength: 3, LastModifiedDate: '2026-11-01T00:00:00Z' },
        { Id: '00P000000000002AAA', Name: 'US-1 force-app/main/default/classes/Good.cls', BodyLength: 3, LastModifiedDate: '2026-11-01T00:00:00Z' }];
      const api = { query: async () => atts, download: async () => Buffer.from('<<<<<<< HEAD\na\n=======\nb\n>>>>>>> f\n') };
      await W.sync(api, s, { id: 'P1', name: 'P1' }, { autoResolve: false });
      const st = s.load();
      assert.deepStrictEqual(Object.keys(st.files), ['force-app/main/default/classes/Good.cls'], 'only the safe file');
      assert.ok(JSON.stringify(st.events || []).includes('evil.cls'), 'the skipped one is said');
    } finally { rmTree(dir); }
  });

  ok('F1 - a permission set whose feature entries the target has already is ready, as the target, with resolving automatically off', async () => {
    const r = await W.autoResolve(PS, psFile(fp('Account.B__c', true) + fp('Account.C__c', true), fp('Account.C__c', true) + fp('Account.B__c', true)), false);
    assert.deepStrictEqual([r.state, !!r.sameAsTarget, r.conflicts], ['auto', true, 0]);
    assert.ok(/same as the target/.test(r.note));
    assert.ok(r.merged.indexOf('Account.B__c') < r.merged.indexOf('Account.C__c'), 'the target as it is, its own order');
  });

  ok('F1 - fetched with resolving automatically off, the same as the target stays ready; anything else comes back to you', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cra 58 '));
    try {
      const s = W.store(dir);
      const same = psFile(fp('Account.B__c', true), fp('Account.B__c', true));
      const atts = [{ Id: '00P000000000003AAA', Name: 'US-1 ' + PS, BodyLength: 9, LastModifiedDate: '2026-11-01T00:00:00Z' }];
      await W.sync({ query: async () => atts, download: async () => Buffer.from(same) }, s, { id: 'P1', name: 'P1' }, { autoResolve: false });
      const e = s.load().files[PS];
      assert.deepStrictEqual([e.state, e.sameAsTarget], ['auto', true]);
      assert.ok(W.READY.includes(e.state), 'ready to upload');
    } finally { rmTree(dir); }
  });

  ok('F1 - never ready when the common ancestor shows the feature took something out the target still has', async () => {
    const r = await W.autoResolve(PS, psFile(fp('Account.Old__c', true) + fp('Account.T__c', true), fp('Account.T__c', true), fp('Account.Old__c', true)), false);
    assert.notStrictEqual(!!r.sameAsTarget, true, 'not the same');
    assert.strictEqual(r.state, 'review');
  });

  ok('F1 - code whose every block is the target\u2019s - the same, or only the target changed it - is ready; a real difference stays yours', async () => {
    const cls = 'force-app/main/default/classes/A.cls';
    const onlyTarget = 'class A {\n<<<<<<< HEAD\n  Integer x = 2;\n||||||| base\n  Integer x = 1;\n=======\n  Integer x = 1;\n>>>>>>> f\n}\n';
    const r = await W.autoResolve(cls, onlyTarget, false);
    assert.deepStrictEqual([r.state, r.merged], ['auto', 'class A {\n  Integer x = 2;\n}\n']);
    const both = onlyTarget.replace('=======\n  Integer x = 1;', '=======\n  Integer x = 3;');
    assert.strictEqual((await W.autoResolve(cls, both, false)).state, 'code');
  });

  ok('F2 - which files are joined entry by entry; what taking one side whole leaves out of the other, per conflict', () => {
    const text = psFile(fp('Account.B__c', true), fp('Account.B__c', false));
    assert.strictEqual(W.isUnion(PS, text), true);
    assert.strictEqual(W.isUnion('force-app/main/default/flows/F.flow-meta.xml', '<Flow xmlns="x"/>'), false);
    assert.strictEqual(W.isUnion('force-app/main/default/classes/A.cls', 'class A {}'), false);
    const code = 'a\n<<<<<<< HEAD\nt1\nt2\n=======\nf1\n>>>>>>> f\nb\n<<<<<<< HEAD\n=======\nonly feature\n>>>>>>> f\n';
    assert.deepStrictEqual(W.wholeFileLoss(code, 'feature').map(l => l.lines), [2, 0], 'Use feature file: the target\u2019s lines in each');
    assert.deepStrictEqual(W.wholeFileLoss(code, 'target').map(l => l.lines), [1, 1], 'Keep target file: the feature\u2019s');
  });

  ok('scale - a large file is joined in a worker thread, with the same result as here', async () => {
    let ours = '', theirs = '';
    for (let i = 0; i < 3000; i++) { ours += fp('Account.F' + i + '__c', true); if (i % 7) theirs += fp('Account.F' + i + '__c', i % 11 ? true : false); }
    const text = psFile(ours, theirs);
    const here = await W.autoResolve(PS, text, false);
    const there = await require('../src/core/copado/resolvePool').autoResolve(PS, text, false, { threshold: 1 });
    assert.deepStrictEqual([there.state, there.conflicts, there.merged], [here.state, here.conflicts, here.merged]);
  });

  ok('scale - responses come compressed and are read as sent; a redirect to plain http, or to another host, carries no token', async () => {
    const H = require('../src/core/net/http');
    const body = '<x>' + 'y'.repeat(5000) + '</x>';
    const server = http.createServer((req, res) => {
      const gz = /gzip/.test(req.headers['accept-encoding'] || '');
      res.writeHead(200, gz ? { 'Content-Encoding': 'gzip' } : {});
      res.end(gz ? zlib.gzipSync(body) : body);
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    try {
      const r = await H.request('http://127.0.0.1:' + server.address().port + '/');
      assert.strictEqual(r.body.toString('utf8'), body);
      assert.strictEqual(r.headers['content-encoding'], 'gzip', 'it was compressed on the wire');
    } finally { server.close(); }
    assert.strictEqual(H.unpack(zlib.deflateSync(Buffer.from('abc')), 'deflate').toString(), 'abc');
    const auth = { Authorization: 'Bearer t', Accept: '*/*' };
    assert.deepStrictEqual(H.redirectHeaders('https://a.my.salesforce.com/x', 'https://a.my.salesforce.com/y', auth, false), auth, 'same host: as it was');
    assert.deepStrictEqual(H.redirectHeaders('https://a.my.salesforce.com/x', 'http://a.my.salesforce.com/y', auth, false), { Accept: '*/*' }, 'to plain http: no token');
    assert.strictEqual(H.redirectHeaders('https://a.example/x', 'https://b.example/y', auth, false), null, 'another host: not followed');
    assert.deepStrictEqual(H.redirectHeaders('https://a.example/x', 'https://b.example/y', auth, true), { Accept: '*/*' });
  });

  ok('scale - a busy org (429, 503) is asked again after a pause; a refusal is not', async () => {
    const { createClient } = require('../src/core/copado/copadoClient');
    let calls = 0;
    const sfcli = { loginFor: async () => ({ url: 'https://x', token: 't' }),
      httpGet: async u => { calls++; if (/busy/.test(u) && calls < 3) throw new Error('HTTP 503: try later'); if (/refused/.test(u)) throw new Error('HTTP 400: [{"message":"bad","errorCode":"MALFORMED_QUERY"}]'); return Buffer.from(JSON.stringify({ done: true, records: [{ Id: '1' }] })); } };
    const c = createClient({ sfcli, org: 'o', retryDelays: [5, 5, 5] });
    assert.deepStrictEqual(await c.query('SELECT busy'), [{ Id: '1' }]);
    assert.strictEqual(calls, 3, 'twice busy, then answered');
    calls = 0;
    await assert.rejects(c.query('SELECT refused'), /bad/);
    assert.strictEqual(calls, 1, 'never retried');
    assert.strictEqual(c.mode, 'direct', 'an answer from Salesforce is not network trouble: still direct, never the CLI for the rest of the session');
  });

  ok('B11 - a scratch org is never taken for production', () => {
    const sf = require('../src/core/sf/sfcli');
    const orgs = sf.parseOrgs({ result: { scratchOrgs: [{ username: 's@x.com', alias: 'scratch', instanceUrl: 'https://x.scratch.my.salesforce.com', devHubUsername: 'hub@x.com' }],
      nonScratchOrgs: [{ username: 'p@x.com', alias: 'prod', instanceUrl: 'https://acme.my.salesforce.com', isSandbox: false }] } });
    assert.deepStrictEqual(orgs.map(o => [o.alias, o.isSandbox]), [['prod', false], ['scratch', true]]);
  });

  ok('B6 - a CLI command that never answers is stopped at its limit, and Cancel of a validation cancels its deploy in the org', async () => {
    const sf = require('../src/core/sf/sfcli');
    const t0 = Date.now();
    await assert.rejects(sf.runRaw(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], undefined, { limitMs: 300 }), /did not answer/);
    assert.ok(Date.now() - t0 < 5000, 'stopped at once');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cra sf '));
    try {
      const fake = path.join(dir, 'sf');
      fs.writeFileSync(fake, '#!' + process.execPath + '\nconsole.log(JSON.stringify({ status: 0, result: { args: process.argv.slice(2) } }));\n');
      fs.chmodSync(fake, 0o755);
      const said = [];
      if (process.platform !== 'win32') {
        const r = await sf.cancelDeploy(fake, { org: 'uat', onLine: l => said.push(l) }, '0Af000000000001');
        assert.deepStrictEqual(r.json.result.args.slice(0, 5), ['project', 'deploy', 'cancel', '--job-id', '0Af000000000001']);
        assert.ok(said.some(l => /cancelled/.test(l)), said.join(' | '));
      }
      assert.strictEqual(sf.cancelDeploy(fake, { org: 'uat' }, null), null, 'no deploy ID: nothing to cancel');
    } finally { rmTree(dir); }
    // on Windows the whole tree goes: taskkill /T - here only that it is asked for, never a throw on a gone process
    sf.killTree(null); sf.killTree({ exitCode: 0 });
  });
};
