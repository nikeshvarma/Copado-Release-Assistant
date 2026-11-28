'use strict';

/**
 * The tests of 6.4: a three-way merge of our own; Copado's file cut one choice per element; engine 2 - the conflicts
 * from the branches, only the files the stories committed, Copado's conflict still winning.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const rmTree = require('./rmTree');

const fp = (f, e, r) => '    <fieldPermissions>\n        <editable>' + e + '</editable>\n        <field>' + f + '</field>\n        <readable>' + (r || 'true') + '</readable>\n    </fieldPermissions>\n';
const ps = b => '<?xml version="1.0" encoding="UTF-8"?>\n<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">\n' + b + '    <label>X</label>\n</PermissionSet>\n';

module.exports = (ok, section) => {
  section('6.4: our own merge');
  const TW = require('../src/core/merge/threeWay');

  ok('6.4 - three ways, element by element: one side\u2019s change taken, a removal on one side taken, the same change once; both changing the same field is one choice, with the ancestor in it', () => {
    const base = ps(fp('A.a', true) + fp('A.b', true) + fp('A.gone', true));
    const ours = ps(fp('A.a', true) + fp('A.b', false) + fp('A.c', true));
    const theirs = ps(fp('A.a', false) + fp('A.b', true) + fp('A.gone', true) + fp('A.d', true));
    const r = TW.mergeXml(base, ours, theirs, { ours: 'qa', base: 'base', theirs: 'feature/US-1' });
    assert.strictEqual(r.conflicts, 0);
    assert.ok(/<field>A\.a<\/field>/.test(r.text) && /<editable>false<\/editable>\s*<field>A\.a/.test(r.text), 'the feature\u2019s change to A.a');
    assert.ok(/<editable>false<\/editable>\s*<field>A\.b/.test(r.text), 'the target\u2019s change to A.b');
    assert.ok(!/A\.gone/.test(r.text), 'the target took A.gone out; the feature left it as it was: out');
    assert.ok(/A\.c/.test(r.text) && /A\.d/.test(r.text), 'each side\u2019s addition');
    const c = TW.mergeXml(base, ps(fp('A.a', true, 'false') + fp('A.b', true)), ps(fp('A.a', true, 'true') + fp('A.b', true)).replace('<editable>true</editable>\n        <field>A.a', '<editable>false</editable>\n        <field>A.a'), { ours: 'qa', theirs: 'f' });
    assert.strictEqual(c.conflicts, 0, 'one changed readable, the other editable: both taken');
    const x = TW.mergeXml(base, ps(fp('A.a', 'true', 'false') + fp('A.b', true) + fp('A.gone', true)), ps(fp('A.a', 'true', 'maybe') + fp('A.b', true) + fp('A.gone', true)), { ours: 'qa', base: 'base', theirs: 'f' });
    assert.strictEqual(x.conflicts, 1);
    assert.ok(/<<<<<<< qa\n        <readable>false<\/readable>\n\|\|\|\|\|\|\| base\n        <readable>true<\/readable>\n=======\n        <readable>maybe<\/readable>\n>>>>>>> f/.test(x.text), x.text);
  });

  ok('6.4 - code by line, as git\u2019s diff3: a change on one side taken, both changing the same lines a block with the ancestor', () => {
    const r = TW.mergeText('a\nb\nc\nd\ne\n', 'a\nB\nc\nd\ne\n', 'a\nb\nc\nd\nE\n', {});
    assert.deepStrictEqual([r.conflicts, r.text], [0, 'a\nB\nc\nd\nE\n']);
    const x = TW.mergeText('a\nb\nc\n', 'a\nX\nc\n', 'a\nY\nc\n', { ours: 'qa', base: 'base', theirs: 'f' });
    assert.deepStrictEqual([x.conflicts, x.text], [1, 'a\n<<<<<<< qa\nX\n||||||| base\nb\n=======\nY\n>>>>>>> f\nc\n']);
  });

  ok('6.4 - engine 1: Copado\u2019s one block of many entries becomes one choice per entry - only when taking every choice one way gives that side back', async () => {
    const W = require('../src/core/copado/promotionWork');
    const L = (n, f) => '    <layoutSections>\n        <label>' + n + '</label>\n        <style>' + f + '</style>\n    </layoutSections>\n';
    const doc = b => '<?xml version="1.0" encoding="UTF-8"?>\n<Layout xmlns="http://soap.sforce.com/2006/04/metadata">\n' + b + '</Layout>\n';
    const copado = doc('<<<<<<< HEAD\n' + L('Info', 'TwoColumns') + L('System', 'OneColumn') + '=======\n' + L('Info', 'OneColumn') + L('System', 'OneColumn') + L('Extra', 'OneColumn') + '>>>>>>> feature/US-1\n');
    const r = await W.autoResolve('force-app/main/default/layouts/Account-Account Layout.layout-meta.xml', copado, false);
    assert.ok(r.perElement, JSON.stringify(r.note));
    assert.strictEqual(r.conflicts, 2, 'Info changed, Extra only on one side - System the same on both, no choice');
    assert.ok(!/<<<<<<<[^\n]*\n\s*<layoutSections>\s*<label>System/.test(r.merged));
    assert.strictEqual(r.suggestion, false, 'nothing decided for you');
  });

  section('6.4: engine 2 - from the branches');

  ok('6.4 - engine 2: the stories in Copado\u2019s order, only the files their commits hold, three ways from the repository; Copado\u2019s conflict still yours to decide, our merge on it', async () => {
    const BE = require('../src/features/branchEngine');
    const W = require('../src/core/copado/promotionWork');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cra e2 '));
    try {
      const s = W.store(dir);
      const rel = 'force-app/main/default/permissionsets/Sales.permissionset-meta.xml', cls = 'force-app/main/default/classes/A.cls', other = 'force-app/main/default/classes/NotCommitted.cls';
      s.save({ id: 'P1', name: 'P1', files: { [rel]: { state: 'review', kind: 'xml', attachmentId: '00P1' } } });
      const files = {
        qa: { [rel]: ps(fp('A.a', true) + fp('A.b', false)), [cls]: 'class A {\n  Integer x = 1;\n}\n', [other]: 'x' },
        'feature/US-0000002': { [rel]: ps(fp('A.a', false) + fp('A.b', true)), [cls]: 'class A {\n  Integer x = 2;\n}\n', [other]: 'y' },
        base1: { [rel]: ps(fp('A.a', true) + fp('A.b', true)), [cls]: 'class A {\n  Integer x = 0;\n}\n' }
      };
      const read = [];
      const host = {
        changedFiles: async (from, to) => from === 'feature/US-0000002' ? [rel, cls, other].map(p => ({ path: p, kind: 'changed' })) : [],
        mergeBase: async () => 'base1',
        readFile: async (b, p) => { read.push(b + ':' + p); return files[b] && files[b][p] != null ? Buffer.from(files[b][p]) : null; },
        readAt: async (c, p) => { read.push(c + ':' + p); return files[c] && files[c][p] != null ? Buffer.from(files[c][p]) : null; }
      };
      const L = require('../src/core/copado/lifecycle');
      const keep = { ps: L.promotionStories, sc: L.storyComponents, fb: L.featureBranch };
      L.promotionStories = async () => [{ id: 's2', name: 'US-0000002' }, { id: 's1', name: 'US-0000001' }];
      L.storyComponents = async () => ({ s2: { rows: [{ type: 'PermissionSet', name: 'Sales' }, { type: 'ApexClass', name: 'A' }] }, s1: { rows: [] } });
      L.featureBranch = async (a, st) => ({ branch: 'feature/' + st.name });
      try {
        const r = await BE.run({ api: {}, store: s, host, targetBranch: 'qa', pattern: 'feature/{story}', promotionId: 'P1' });
        assert.deepStrictEqual([r.stories, r.files, r.conflicts, r.merged], [2, 2, 1, 1], JSON.stringify(r));
        assert.ok(!read.some(x => /NotCommitted/.test(x)), 'a file the story did not commit is never read');
        const e = s.load().files[rel];
        assert.deepStrictEqual([e.engine, e.state, e.suggestion, e.conflicts], ['branches', 'review', true, 0], 'Copado holds it in conflict: our clean merge offered, never taken for you');
        assert.ok(/check it and accept/.test(e.note));
        assert.deepStrictEqual(r.extra.map(x => [path.basename(x.rel), x.conflicts]), [['A.cls', 1]], 'both changed A.cls; Copado has no conflict file for it - named');
        assert.ok(/<editable>false<\/editable>\s*<field>A\.a/.test(s.read('resolved', rel)) && /<editable>false<\/editable>\s*<field>A\.b/.test(s.read('resolved', rel)));
        assert.strictEqual(s.load().engine2.extra.length, 1);
      } finally { Object.assign(L, { promotionStories: keep.ps, storyComponents: keep.sc, featureBranch: keep.fb }); }
    } finally { rmTree(dir); }
  });

  section('6.4.1: fixes');

  ok('6.4.1 - a layout cut one choice per element keeps every line as it was - its indentation too - and never two blocks side by side: the editor marks none of them resolved for you', async () => {
    const W = require('../src/core/copado/promotionWork');
    const CM = require('../src/core/merge/codeMerge');
    const it = (b, f) => '                <layoutItems>\n                    <behavior>' + b + '</behavior>\n                    <field>' + f + '</field>\n                </layoutItems>\n';
    const four = it('Required', 'CreditMemoId') + it('Required', 'Name') + it('Edit', 'StartDate') + it('Edit', 'EndDate');
    const sec = items => '    <layoutSections>\n        <label>Information</label>\n        <layoutColumns>\n' + items + '        </layoutColumns>\n        <style>TwoColumnsTopToBottom</style>\n    </layoutSections>\n';
    const head = '<?xml version="1.0" encoding="UTF-8"?>\n<Layout xmlns="http://soap.sforce.com/2006/04/metadata">\n';
    const copado = head + '<<<<<<< HEAD\n    <fullName>CreditMemoLine-NWL Credit Memo Line Layout</fullName>\n    <excludeButtons>OpenSlackRecordChannel</excludeButtons>\n=======\n>>>>>>> feature/US-1\n' +
      sec('<<<<<<< HEAD\n' + four + '=======\n' + four + it('Edit', 'Status') + '>>>>>>> feature/US-1\n') + '</Layout>\n';
    const r = await W.autoResolve('force-app/main/default/layouts/CreditMemoLine-NWL Credit Memo Line Layout.layout-meta.xml', copado, false);
    assert.ok(r.perElement, r.note);
    assert.ok(!/>>>>>>>[^\n]*\n<<<<<<</.test(r.merged), 'no two blocks side by side');
    assert.ok(/\n {16}<layoutItems>\n {20}<behavior>Edit<\/behavior>\n {20}<field>Status/.test(r.merged), 'its own indentation');
    const TW = require('../src/core/merge/threeWay');
    assert.strictEqual(TW.takeAll(r.merged, 'ours').replace(/\n$/, ''), r.sides.ours.replace(/\n$/, ''), 'every choice the target\u2019s: the target\u2019s file, line for line');
    const g = CM.fromConflictFile(r.merged);
    const k = CM.marks({ text: g.text, conflicts: g.conflicts, typeName: 'Layout' });
    assert.deepStrictEqual([k.counts.conflicts, k.counts.resolved, k.rows.every(x => x.needs)], [2, 0, true], 'nothing marked resolved for you');
    // the Status item alone is the second choice - the four the same on both sides are no choice
    assert.ok(!/<<<<<<< HEAD\n {16}<layoutItems>\n {20}<behavior>Required/.test(r.merged));
  });

  ok('6.4.1 - entries both changed side by side are one choice, as git makes them', () => {
    const TW = require('../src/core/merge/threeWay');
    const r = TW.mergeXml(null, ps(fp('A.a', true) + fp('A.b', true)), ps(fp('A.a', false) + fp('A.b', false)), { ours: 'qa', theirs: 'f' });
    assert.strictEqual((r.text.match(/^<<<<<<</gm) || []).length, r.conflicts);
  });

  ok('6.4.1 - a permission set the feature adds nothing to, only a duplicate of the target taken out: said so - never "the feature added"', async () => {
    const W = require('../src/core/copado/promotionWork');
    const ca = c => '    <classAccesses>\n        <apexClass>' + c + '</apexClass>\n        <enabled>true</enabled>\n    </classAccesses>\n';
    const t = ca('NWL_Constants') + ca('NWL_Constants') + ca('NWL_ConstantsTest') + fp('A.b', false) + fp('A.a', false), f = ca('NWL_Constants') + ca('NWL_ConstantsTest') + fp('A.a', false) + fp('A.b', false);
    const head = '<?xml version="1.0" encoding="UTF-8"?>\n<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">\n';
    const r = await W.autoResolve('force-app/main/default/permissionsets/NWL.permissionset-meta.xml', head + '<<<<<<< HEAD\n' + t + '=======\n' + f + '>>>>>>> feature/US-1\n    <label>X</label>\n</PermissionSet>\n', false);
    assert.ok(/nothing from the feature the target lacks/.test(r.note) && /1 duplicate entry/.test(r.note), r.note);
  });

  section('6.6.1: fixes');

  ok('6.6.1 - Edit again and upload: the same resolution read directly at the start and through the CLI at the end - its last line ending differently - is not taken for a change in Copado', async () => {
    const P = require('../src/core/copado/promotion');
    const body = '<?xml version="1.0" encoding="UTF-8"?>\r\n<Flow xmlns="http://soap.sforce.com/2006/04/metadata">\r\n    <label>X</label>\r\n</Flow>';
    const rec = { Id: '00P1', Name: 'RESOLVED US-1 force-app/main/default/flows/X.flow-meta.xml', LastModifiedDate: 't1' };
    let sent = null;
    const api = { query: async () => [rec], download: async () => Buffer.from(body + '\n'), patchBlob: async (o, id, f, field, b) => { sent = b; } };
    const r = await P.reviseResolution(api, { id: '00P1', expectSha: P.textSha(Buffer.from(body)), modified: 't1' }, '<Flow>new</Flow>\n');
    assert.ok(r.revised && sent && /new/.test(String(sent)));
    // written in Copado since, and different: refused, with who and when
    rec.LastModifiedDate = 't2';
    const api2 = Object.assign({}, api, { download: async () => Buffer.from('<Flow>someone else</Flow>'), query: async q => /LastModifiedBy/.test(q) ? [{ LastModifiedBy: { Name: 'A. Person' } }] : [rec] });
    await assert.rejects(P.reviseResolution(api2, { id: '00P1', expectSha: P.textSha(Buffer.from(body)), modified: 't1' }, '<Flow>new</Flow>\n'), /changed in Copado since you started editing it \(A\. Person, at t2\)/);
  });

  ok('6.6.1 - a failed name lookup is tried twice more before the CLI takes over - and direct requests are tried again later; uploads go through the CLI meanwhile', async () => {
    const { createClient } = require('../src/core/copado/copadoClient');
    let calls = 0, cliPatch = null;
    const sfcli = { loginFor: async () => ({ url: 'https://x', token: 't' }),
      httpGet: async () => { calls++; const e = new Error('cannot reach x (ENOTFOUND)'); e.code = 'ENOTFOUND'; throw e; },
      query: async () => [], restGet: async () => Buffer.from(''),
      restPatch: async (sf, org, p, fields) => { cliPatch = fields; return {}; },
      httpPatchBlob: async () => { throw new Error('direct used'); } };
    const notes = [];
    const c = createClient({ sfcli, org: 'o', retryDelays: [1, 1], directRetryMs: 50, onNote: t => notes.push(t) });
    await c.query('SELECT Id FROM Account');
    assert.strictEqual(calls, 3, 'three tries before the CLI');
    assert.ok(notes.some(t => /tried again in five minutes/.test(t)));
    await c.patchBlob('Attachment', '00P1', { Name: 'n' }, 'Body', Buffer.from('abc'), 'f');
    assert.deepStrictEqual(cliPatch, { Name: 'n', Body: Buffer.from('abc').toString('base64') }, 'the upload through the CLI');
    await new Promise(r => setTimeout(r, 60));
    await c.query('SELECT Id FROM Account').catch(() => {});
    assert.ok(calls > 3, 'direct tried again after the wait');
  });

  ok('6.6.2 - a file the repository holds as "%5BA%5D S%26P Admin" goes to the pre-check named as the Salesforce CLI names it - "[A] S&P Admin" - so the package.xml\u2019s profile is found', () => {
    const { cliFileName } = require('../src/core/util/paths');
    assert.deepStrictEqual(['%5BA%5D S%26P System Administrator.profile-meta.xml', 'Custom%3A Marketing Profile.profile-meta.xml', '100%25 Off.layout-meta.xml', 'Caf%C3%A9.profile-meta.xml', 'bad%ZZ.xml', 'Plain.cls'].map(cliFileName),
      ['[A] S&P System Administrator.profile-meta.xml', 'Custom%3A Marketing Profile.profile-meta.xml', '100%25 Off.layout-meta.xml', 'Caf\u00e9.profile-meta.xml', 'bad%ZZ.xml', 'Plain.cls'],
      'what no file system takes stays encoded, as the CLI writes it; everything else as it is named');
    const src = fs.readFileSync(path.join(__dirname, '..', 'release.js'), 'utf8');
    assert.ok(src.indexOf('renameForCli(dir, emit);') > 0 && src.indexOf('renameForCli(dir, emit);') < src.indexOf("const deployFile = path.join(dir, 'manifest', 'package.xml');"), 'renamed before the package.xml is written and deployed');
  });
};
