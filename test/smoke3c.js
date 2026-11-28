'use strict';

/** The 3.x tests, part 3 of 3 (from 4.0: the rule book). Their shared helpers are in helpers3.js. Registered by smoke.js. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const rmTree = require('./rmTree');
const http = require('http');
const https = require('https');
const net = require('net');
const H = require('./helpers3');
const { FIX, fakeProxy } = H;

module.exports = function register(ok, section, h) {
  const { jobOrg, fakeCode, loadWith, runPage, libs, realMergeView, copado5 } = H.make(h);
  section('4.0: the rule book');

  ok('A6 - a save never leaves a gap: conflicts left, the target\u2019s kept for them, or nothing saved', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cra a6 '));
    try {
      const conflict = 'public class A {\n<<<<<<< HEAD\n    Integer a = 1;\n=======\n    Integer a = 2;\n>>>>>>> f\n    void b() {}\n<<<<<<< HEAD\n    Integer c = 3;\n=======\n    Integer c = 4;\n>>>>>>> f\n}\n';
      const T = 'public class A {\n    Integer a = 1;\n    void b() {}\n    Integer c = 3;\n}\n', F = T.replace('= 1', '= 2').replace('= 3', '= 4');
      const put = (n, t) => { const f = path.join(root, n); fs.writeFileSync(f, t); return f; };
      const mv = await realMergeView(root, {});
      await mv.deps().startSession(mv.vs.Uri.file(put('t.cls', T)), mv.vs.Uri.file(put('f.cls', F)), null, { applyToUri: mv.vs.Uri.file(put('r.cls', conflict)), applyOnSave: true, openAfterApply: false, theirs: 'the feature branch', copado: true, conflictText: conflict, startFrom: null });
      const w = mv.webviews[mv.webviews.length - 1];
      await w.send({ type: 'ready' });
      const text = w.last('init').text;
      // go back: nothing saved
      mv.vs.answers.warn.push({ re: /2 conflicts are not resolved yet/, v: items => items.find(i => i && i.title === 'Go back') });
      await w.send({ type: 'save', text, close: false });
      assert.deepStrictEqual([w.last('saved').ok, /still yours/.test(w.last('saved').message)], [false, true], JSON.stringify([w.last('saved'), mv.vs.log.warn.slice(-2)]));
      // keep the target's: both conflicts the target's, nothing of the feature's
      mv.vs.answers.warn.push({ re: /2 conflicts are not resolved yet/, v: items => items.find(i => i && /Keep the target\u2019s for 2/.test(i.title)) });
      await w.send({ type: 'save', text, close: false });
      const saved = w.last('saved');
      assert.ok(saved.ok && saved.text.includes('Integer a = 1;') && saved.text.includes('Integer c = 3;') && !/= 2;|= 4;/.test(saved.text), JSON.stringify(saved));
    } finally { rmTree(root); }
  });

  ok('A7 - a file with a conflict unresolved is never uploaded; an empty version chosen is not a gap', () => {
    const W = require('../src/core/copado/promotionWork');
    // as git writes them: two blocks with a line of the file between
    const conflicted = 'public class A {\n<<<<<<< HEAD\n    one();\n=======\n    two();\n>>>>>>> f\n    keep();\n<<<<<<< HEAD\n    gone();\n=======\n>>>>>>> f\n}\n';
    assert.strictEqual(W.gapsIn('A.cls', conflicted, 'public class A {\n    keep();\n}\n'), 1, 'the first: both versions have lines, nothing there - a gap; the second: its feature version empty - a choice');
    assert.strictEqual(W.gapsIn('A.cls', conflicted, 'public class A {\n    two();\n    keep();\n}\n'), 0);
  });

  ok('B2 - GlobalValueSetTranslation and StandardValueSetTranslation joined as translations are', () => {
    const MS = require('../src/core/merge/mergeStart'), U = require('../src/core/merge/unionMerge');
    for (const t of ['GlobalValueSetTranslation', 'StandardValueSetTranslation']) assert.ok(MS.ADDITIVE.has(t), t);
    const vt = (m, x) => '    <valueTranslation>\n        <masterLabel>' + m + '</masterLabel>\n        <translation>' + x + '</translation>\n    </valueTranslation>\n';
    const r = U.resolve('<GlobalValueSetTranslation xmlns="x">\n<<<<<<< HEAD\n' + vt('A', 'a') + '=======\n' + vt('A', 'aa') + vt('B', 'b') + '>>>>>>> f\n</GlobalValueSetTranslation>\n', 'GlobalValueSetTranslation');
    // the new translation added; the one the branches translate differently, yours to choose (B2.10)
    assert.ok(r.ok && r.narrowed === 1 && r.values === 1 && /<translation>a<\/translation>[\s\S]*={7}[\s\S]*<translation>aa</.test(r.text) && /<masterLabel>B</.test(r.text), r.text);
  });

  ok('B2.8 - a profile\u2019s security settings: all of a kind against all of it - one conflict, target or feature; unchanged, none', () => {
    const U = require('../src/core/merge/unionMerge');
    const ip = (a, b) => '    <loginIpRanges>\n        <endAddress>' + b + '</endAddress>\n        <startAddress>' + a + '</startAddress>\n    </loginIpRanges>\n';
    const doc = b => '<Profile xmlns="x">\n    <userLicense>Salesforce</userLicense>\n' + b + '</Profile>\n';
    const r = U.resolve(doc('<<<<<<< HEAD\n' + ip('10.0.0.0', '10.0.0.255') + '=======\n' + ip('10.0.0.0', '10.0.255.255') + ip('192.168.0.0', '192.168.0.255') + '>>>>>>> f\n'), 'Profile');
    assert.strictEqual(r.narrowed, 1);
    const [mine, theirs] = r.text.split(/^={7}\n/m);
    assert.ok(/10\.0\.0\.255/.test(mine) && !/192\.168/.test(mine.split(/^<{7}[^\n]*\n/m)[1]) && /10\.0\.255\.255/.test(theirs) && /192\.168/.test(theirs), r.text);
  });

  ok('B2.11, B2.12, B2.15 - the target\u2019s own duplicates: the same, the second out, said; different, the copy granting more kept, said, swappable; nothing to choose - resolved automatically when that is on', async () => {
    const U = require('../src/core/merge/unionMerge'), W = require('../src/core/copado/promotionWork');
    const fp = (f, e) => '    <fieldPermissions>\n        <editable>' + e + '</editable>\n        <field>' + f + '</field>\n    </fieldPermissions>\n';
    const c = '<PermissionSet xmlns="x">\n<<<<<<< HEAD\n' + fp('A', 'true') + fp('B', 'false') + fp('A', 'true') + fp('B', 'true') + '=======\n' + fp('A', 'true') + fp('C', 'true') + '>>>>>>> f\n</PermissionSet>\n';
    const r = U.resolve(c, 'PermissionSet');
    assert.deepStrictEqual([r.narrowed, r.removedDups.length, (r.text.match(/<field>A</g) || []).length, (r.text.match(/<field>B</g) || []).length], [0, 2, 1, 1]);
    assert.ok(/<editable>true<\/editable>\n        <field>B<\/field>/.test(r.text), 'B: the copy granting more - editable true - kept');
    assert.deepStrictEqual(r.removedInfo.map(x => x && x.label), [null, 'editable: false'], 'what the other sets, for its button');
    assert.ok(!/^<{7}/m.test(r.text), 'nothing to choose');
    // a tie keeps the first
    const tie = U.resolve('<PermissionSet xmlns="x">\n<<<<<<< HEAD\n' + fp('B', 'true') + '    <fieldPermissions>\n        <editable>false</editable>\n        <readable>true</readable>\n        <field>B</field>\n    </fieldPermissions>\n=======\n' + fp('C', 'true') + '>>>>>>> f\n</PermissionSet>\n', 'PermissionSet');
    assert.ok(/<editable>true<\/editable>\n        <field>B<\/field>/.test(tie.text), 'one grant each: the first');
    assert.deepStrictEqual([(await W.autoResolve('force-app/main/default/permissionsets/P.permissionset-meta.xml', c, true)).state, (await W.autoResolve('force-app/main/default/permissionsets/P.permissionset-meta.xml', c, false)).state], ['auto', 'review'], 'B2.15');
  });

  ok('B3.1 - every other metadata\u2019s conflict: target or feature, never both', () => {
    const MP = require('../src/core/merge/mergePanel'), CM = require('../src/core/merge/codeMerge');
    const g = CM.fromConflictFile('<Flow xmlns="x">\n<<<<<<< HEAD\n    <label>A</label>\n=======\n    <label>B</label>\n>>>>>>> f\n</Flow>\n');
    const o = { git: true, codeView: 'onePane', typeName: 'Flow', target: '', incoming: '', code: { conflicts: g.conflicts, reviewed: new Map() } };
    assert.deepStrictEqual(MP.forPage(MP.marksFor(o, g.text, 'order'), true, o).rows[0].actions.map(a => a.choice), ['target', 'feature']);
    const code = { git: true, language: 'apex', codeView: 'onePane', target: '', incoming: '', code: { conflicts: g.conflicts, reviewed: new Map() } };
    assert.deepStrictEqual(MP.forPage(MP.marksFor(code, g.text, 'order'), true, code).rows[0].actions.map(a => a.choice), ['target', 'feature', 'both'], 'code keeps both');
  });

  ok('B3.2 - a flow\u2019s conflict only moving the canvas: the feature\u2019s, marked; every other one yours; never automatic unless that is all', async () => {
    const FP = require('../src/core/merge/flowPositions'), CM = require('../src/core/merge/codeMerge'), W = require('../src/core/copado/promotionWork');
    const pos = (x, y) => '        <locationX>' + x + '</locationX>\n        <locationY>' + y + '</locationY>\n';
    const f = '<Flow xmlns="x">\n    <decisions>\n        <name>D</name>\n<<<<<<< HEAD\n' + pos(10, 20) + '=======\n' + pos(440, 288) + '>>>>>>> f\n        <rules/>\n<<<<<<< HEAD\n        <label>Old</label>\n=======\n        <label>New</label>\n>>>>>>> f\n    </decisions>\n</Flow>\n';
    const g = FP.apply(CM.fromConflictFile(f));
    assert.ok(g.moved === 1 && g.text.includes('<locationX>440</locationX>'));
    const rows = CM.marks({ text: g.text, conflicts: g.conflicts }).rows;
    assert.deepStrictEqual(rows.map(r => [r.positions || false, r.chosen]), [[true, 'feature'], [false, 'none']]);
    const r = await W.autoResolve('force-app/main/default/flows/F.flow-meta.xml', f, true);
    assert.deepStrictEqual([r.state, r.conflicts], ['review', 1]);
    const only = f.replace(/<<<<<<< HEAD\n        <label>Old[\s\S]*?>>>>>>> f\n/, '        <label>Old</label>\n');
    assert.strictEqual((await W.autoResolve('force-app/main/default/flows/F.flow-meta.xml', only, true)).state, 'auto', 'positions only, auto on: resolved');
  });

  ok('B3.4 - duplicate entries do not hold a file back: uploaded as they are, said before uploading; what is not valid XML still is', () => {
    const W = require('../src/core/copado/promotionWork');
    const fp = f => '    <fieldPermissions>\n        <editable>true</editable>\n        <field>' + f + '</field>\n    </fieldPermissions>\n';
    const twice = '<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">\n' + fp('A__c.B__c') + fp('A__c.B__c') + '</PermissionSet>\n';
    const store = (resolved) => ({ read: k => k === 'resolved' ? resolved : k === 'promotion' ? twice : null });
    const libs = { X: require('../src/core/xml/xmlParser'), duplicates: require('../src/core/metadata/duplicates'), rules: require('../src/core/metadata/rules') };
    const g = W.gates(store(twice), 'force-app/main/default/permissionsets/P.permissionset-meta.xml', { kind: 'xml', state: 'resolved' }, libs);
    assert.deepStrictEqual([g.ok, g.warn], [true, '1 duplicate entry'], JSON.stringify(g));
    assert.strictEqual(W.gates(store('<PermissionSet>\n  <a>\n</PermissionSet>\n'), 'force-app/main/default/permissionsets/P.permissionset-meta.xml', { kind: 'xml', state: 'resolved' }, libs).ok, false, 'not valid XML: still held back');
    // the page's dialog says it
    const page = runPage();
    page.state({ copadoOrg: 'copado', recent: [], validation: null, current: { promotion: { id: 'P1', name: 'P0001', status: 'Merge Conflict' }, state: { name: 'P0001', from: 'qa', to: 'uat', syncedAt: new Date().toISOString(), events: [], files: { 'force-app/main/default/permissionsets/P.permissionset-meta.xml': { state: 'resolved', kind: 'xml' } } },
      plan: { ready: [{ rel: 'force-app/main/default/permissionsets/P.permissionset-meta.xml', how: 'yours', warn: '1 duplicate entry' }], held: [], last: false, revised: 0 }, canUndo: false, health: [], flagged: {}, info: null, jobs: null } });
    assert.ok(/Duplicates/.test(page.text()), 'the row says so');
    page.click({ a: 'uploadAsk' });
    assert.ok(/Duplicate entries are uploaded as they are/.test(page.text()) && /1 duplicate entry/.test(page.text()), page.text().slice(0, 400));
  });

  ok('B4.1 - neither code nor XML: resolved in Copado - never merged here, never uploaded from here', async () => {
    const W = require('../src/core/copado/promotionWork');
    for (const rel of ['staticresources/Logo.resource', 'x/data.json', 'x/notes.txt']) {
      const r = await W.autoResolve(rel, '<<<<<<< HEAD\na\n=======\nb\n>>>>>>> f\n', true);
      assert.deepStrictEqual([r.kind, r.state], ['copado', 'copadoOnly'], rel);
      assert.strictEqual(W.gates({ read: () => 'b\n' }, rel, r, {}).ok, false, 'never uploaded: ' + rel);
    }
    assert.ok(W.isCode('a/A.cls') && W.isCode('lwc/c/c.html') && !W.isCode('a/b.resource'));
  });

  ok('the CLI\u2019s session: since May 2026 sf org display hides the token - it comes from sf org auth show-access-token; a redacted placeholder is never sent', async () => {
    const http = require('http'), sfcli = require('../src/core/sf/sfcli');
    const seen = [];
    const server = http.createServer((q, r) => { seen.push(q.headers.authorization); r.writeHead(204); r.end(); });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cra token '));
    try {
      const sf = h.fakeSf(dir);
      process.env.FAKE_SF_INSTANCE = 'http://127.0.0.1:' + server.address().port;
      // the CLI of today: the token from the explicit command
      process.env.FAKE_SF_REDACT = '1'; sfcli.resetRest();
      await sfcli.restPatch(sf, 'copado', '/services/data/v62.0/sobjects/Attachment/00P1', { Name: 'x' }, dir);
      // a CLI from before: the token from org display, as it was
      delete process.env.FAKE_SF_REDACT; sfcli.resetRest();
      await sfcli.restPatch(sf, 'copado', '/services/data/v62.0/sobjects/Attachment/00P1', { Name: 'x' }, dir);
      assert.deepStrictEqual(seen, ['Bearer 00Dfake!session.copado', 'Bearer 00D000000000001!fake']);
      assert.ok(!seen.some(x => /REDACTED/.test(x)), 'never the placeholder');
    } finally { delete process.env.FAKE_SF_REDACT; delete process.env.FAKE_SF_INSTANCE; require('../src/core/sf/sfcli').resetRest(); server.close(); rmTree(dir); }
  });

  ok('nothing waits for ever: a CLI command that never answers is stopped at its limit; Cancel stops it - and a request that never answers - at once', async () => {
    const http = require('http'), sfcli = require('../src/core/sf/sfcli'), cancel = require('../src/core/net/cancel');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cra hang '));
    const server = http.createServer(() => { /* never answers */ });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    try {
      const sf = h.fakeSf(dir);
      process.env.FAKE_SF_HANG = '1';
      // the limit: stopped, and said why
      const limited = await sfcli.run(sf, ['org', 'display', '--target-org', 'qa'], { cwd: dir, limitMs: 400 }).then(() => null, e => e);
      assert.ok(limited && /did not answer in/.test(limited.message), String(limited));
      // Cancel: a CLI command and a request, both waiting - stopped at once
      const waiting = sfcli.listMetadata(sf, { type: 'ApexClass', org: 'qa', cwd: dir }).then(() => 'answered', e => e);
      const asking = require('../src/core/net/http').request('http://127.0.0.1:' + server.address().port + '/x', { timeout: 60000 }).then(() => 'answered', e => e);
      await new Promise(r => setTimeout(r, 300));
      assert.ok(cancel.running() >= 2, 'both tracked while they wait: ' + cancel.running());
      const t0 = Date.now(); cancel.cancel();
      const [w, q] = await Promise.all([waiting, asking]);
      assert.ok(w && w.cancelled && q && q.cancelled && Date.now() - t0 < 3000, JSON.stringify([String(w), String(q)]));
      assert.strictEqual(cancel.running(), 0, 'nothing left tracked');
    } finally { delete process.env.FAKE_SF_HANG; server.close(); rmTree(dir); }
  });

  ok('B2.5 - the same but for spacing is the same: the target\u2019s kept; a real difference still the feature\u2019s', () => {
    const U = require('../src/core/merge/unionMerge');
    const t = '<PermissionSet xmlns="x">\n<<<<<<< HEAD\n    <description>Access for sales. Last updated: May\n    </description>\n=======\n    <description>Access for sales. Last updated: May</description>\n>>>>>>> f\n    <label>L</label>\n</PermissionSet>\n';
    const r = U.resolve(t, 'PermissionSet');
    assert.ok(/May\n    <\/description>/.test(r.text) && r.narrowed === 0, 'the target\u2019s version, as it was');
    assert.ok(/Last updated: June<\/description>/.test(U.resolve(t.replace('May</description>', 'June</description>'), 'PermissionSet').text));
  });

  ok('a joined file lined up from how the join built it: the target\u2019s entry beside its own conflict, never the next entry\u2019s - whose first lines are the same - and still after you edit', () => {
    const U = require('../src/core/merge/unionMerge'), CM = require('../src/core/merge/codeMerge'), MP = require('../src/core/merge/mergePanel'), { blocks } = require('../src/core/merge/codeChecks');
    const op = (o, all) => '    <objectPermissions>\n        <allowCreate>true</allowCreate>\n        <allowRead>true</allowRead>\n        <object>' + o + '</object>\n        <viewAllRecords>' + all + '</viewAllRecords>\n    </objectPermissions>\n';
    const head = '<PermissionSet xmlns="x">\n' + op('Alpha__c', 'true') + op('Beta__c', 'true');
    const c = head + '<<<<<<< HEAD\n' + op('Gamma__c', 'true') + '=======\n' + op('Gamma__c', 'false') + '>>>>>>> f\n' + op('Delta__c', 'true') + op('Epsilon__c', 'true') + '</PermissionSet>\n';
    const L = c.split(/(?<=\n)/); let T = [], i = 0; for (const b of blocks(c)) { T.push(...L.slice(i, b.b0), ...b.ours); i = b.b1; } T.push(...L.slice(i));
    const u = U.resolve(c, 'PermissionSet'), g = CM.fromConflictFile(u.text);
    assert.ok(u.kept && u.narrowed === 1, 'a record, checked');
    // F3 (5.9): the target's pane is the target as the join saw it - in Salesforce's order
    T = u.sides.ours.split(/(?<=\n)/);
    const o = { git: true, unionKind: 'narrowed', codeView: 'twoPanes', typeName: 'PermissionSet', target: T.join(''), incoming: '', unionKept: u.kept, unionBase: g.text, code: { conflicts: g.conflicts, reviewed: new Map() } };
    const gamma = [T.findIndex(l => l.includes('Gamma__c')) - 3, T.findIndex(l => l.includes('Gamma__c')) + 3];
    const placed = text => { const r = CM.marks({ text, conflicts: g.conflicts }).rows[0]; const p = MP.unionPieces(o, text).find(x => x.kind === 'removed'); return [p.a0, p.a1, p.b0 === r.at]; };
    assert.deepStrictEqual(placed(g.text), [gamma[0], gamma[1], true], 'Gamma\u2019s six lines, beside its conflict');
    // an edit elsewhere: still beside it
    const edited = g.text.replace('<object>Epsilon__c</object>', '<object>Epsilon__c</object>\n        <viewAllFields>true</viewAllFields>');
    assert.deepStrictEqual(placed(edited), [gamma[0], gamma[1], true], 'after an edit too');
  });

  ok('copies taken out side by side at one place: one row - N copies, Keep all - not one row each', () => {
    const U = require('../src/core/merge/unionMerge'), CM = require('../src/core/merge/codeMerge'), MP = require('../src/core/merge/mergePanel'), { blocks } = require('../src/core/merge/codeChecks');
    const fp = (f, ind) => ind + '<fieldPermissions>\n' + ind + '    <editable>false</editable>\n' + ind + '    <field>' + f + '</field>\n' + ind + '</fieldPermissions>\n';
    const c = '<PermissionSet xmlns="x">\n' + fp('A__c.One__c', '    ') + '<<<<<<< HEAD\n' + fp('A__c.One__c', '') + fp('A__c.One__c', '  ') + fp('A__c.One__c', '') + '    <fieldPermissions>\n=======\n    <fieldPermissions>\n>>>>>>> f\n        <editable>true</editable>\n        <field>A__c.Two__c</field>\n    </fieldPermissions>\n</PermissionSet>\n';
    const L = c.split(/(?<=\n)/); let T = [], i = 0; for (const b of blocks(c)) { T.push(...L.slice(i, b.b0), ...b.ours); i = b.b1; } T.push(...L.slice(i));
    const u = U.resolve(c, 'PermissionSet'), g = CM.fromConflictFile(u.text);
    assert.strictEqual(u.removedAt.length, 3, 'three copies the same but for spacing, taken out');
    const o = { git: true, unionKind: 'narrowed', codeView: 'onePane', typeName: 'PermissionSet', target: T.join(''), incoming: '', dupRemovedAt: u.removedAt, dupRemovedInfo: u.removedInfo, unionKept: u.kept, unionBase: g.text, code: { conflicts: g.conflicts, reviewed: new Map() } };
    const rows = MP.marksFor(o, g.text, 'order').dupRows;
    assert.deepStrictEqual(rows.map(d => [d.count, d.ghost.length]), [[3, 12]], 'one row, all three copies\u2019 lines');
  });

  ok('the page is never held busy by a notification: no action waits on a notification that can be closed unanswered - only modal dialogs are waited on', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'promotionUi.js'), 'utf8');
    const waits = src.split('\n').filter(l => /await \(?vscode\.window\.show(Information|Warning|Error)Message\b|= await \(?.*vscode\.window\.show(Information|Warning|Error)Message/.test(l) && !/modal: true/.test(l));
    assert.deepStrictEqual(waits, [], 'a wait on a notification: ' + waits.join(' | '));
  });

  ok('D4 - inside each group, files under their type, in one order, each collapsible; D16 - a ready file\u2019s panel uploads that file alone', () => {
    const page = runPage();
    const f = (folder, name, state) => ['force-app/main/default/' + folder + '/' + name, { state, kind: /\.xml$/.test(name) ? 'xml' : 'code', conflicts: state === 'review' ? 1 : 0 }];
    const files = Object.fromEntries([f('permissionsets', 'Sales.permissionset-meta.xml', 'resolved'), f('classes', 'A.cls', 'resolved'), f('flows', 'F.flow-meta.xml', 'review'), f('lwc/card', 'card.js', 'resolved'), f('classes', 'B.cls', 'review')]);
    const ready = Object.entries(files).filter(([, e]) => e.state === 'resolved').map(([rel]) => ({ rel, how: 'yours' }));
    const sel = 'force-app/main/default/permissionsets/Sales.permissionset-meta.xml';
    page.state({ copadoOrg: 'copado', recent: [], validation: null, current: { promotion: { id: 'P1', name: 'P0001', status: 'Merge Conflict' }, state: { name: 'P0001', from: 'qa', to: 'uat', syncedAt: new Date().toISOString(), events: [], files },
      plan: { ready, held: [], last: false, revised: 0, checks: { unresolved: [{ rel: 'x', why: '1 conflict' }], accessLost: [], copadoOnly: [], otherStories: [], recommit: [], precheck: { state: 'none' } } }, canUndo: false, health: [], flagged: {}, info: null, jobs: null } });
    page.click({ sel });
    // the list alone: To resolve - Apex, Flows; Ready - Apex, Lightning web components, Permission sets, in that order
    const list = (page.text().match(/To resolve \d+ [\s\S]*/) || [''])[0], at = (x, w, from) => x.indexOf(w, from || 0);
    const r0 = at(list, 'Ready to upload');
    assert.ok(r0 > 0 && at(list, 'Apex') < at(list, 'Flows') && at(list, 'Flows') < r0, list.slice(0, 300));
    assert.ok(at(list, 'Apex', r0) < at(list, 'Lightning web components', r0) && at(list, 'Lightning web components', r0) < at(list, 'Permission sets', r0), list.slice(r0, r0 + 300));
    // a heading's click folds or unfolds it: its files out or in, its heading and count kept
    const shown = () => /A\.cls/.test(page.text());
    const before = shown();
    page.click({ a: 'tfold', v: 'ready:Apex' });
    assert.ok(shown() === !before && /Apex/.test(page.text()), 'Apex in Ready folded or unfolded');
    // the panel: Upload this file - the same dialog, for that file
    assert.ok(/Upload this file Review/.test(page.text()), 'the main action first');
    page.click({ a: 'uploadOneAsk' });
    assert.ok(/Upload Sales\.permissionset-meta\.xml to P0001\?/.test(page.text()) && /After it/.test(page.text()) && /2 more ready, 1 to resolve/.test(page.text()), page.text().slice(-700));
    page.click({ a: 'upload' });
    assert.deepStrictEqual(page.posted.filter(m => m.name === 'upload').pop().payload, { status: false, recreate: false, only: sel });
  });

  ok('D18 - by default only the union types open in the custom editor; code, layouts, flows in VS Code\u2019s own - allFiles, every file in the custom editor', () => {
    const W = require('../src/core/copado/promotionWork');
    const ps = '<?xml version="1.0"?>\n<PermissionSet xmlns="x">\n<<<<<<< HEAD\n</PermissionSet>\n', lay = '<Layout xmlns="x">\n<<<<<<< HEAD\n</Layout>\n', flow = '<Flow xmlns="x"></Flow>\n', lab = '<CustomLabels xmlns="x"></CustomLabels>\n';
    const opens = choice => [['permissionsets/P.permissionset-meta.xml', ps], ['labels/CustomLabels.labels-meta.xml', lab], ['layouts/L.layout-meta.xml', lay], ['flows/F.flow-meta.xml', flow], ['classes/A.cls', 'class A {}'], ['lwc/c/c.js', 'x']]
      .map(([rel, t]) => W.opensInVsCode('force-app/main/default/' + rel, t, choice) ? 'vscode' : 'custom');
    assert.deepStrictEqual(opens('unionTypes'), ['custom', 'custom', 'vscode', 'vscode', 'vscode', 'vscode']);
    assert.deepStrictEqual(opens(undefined), opens('unionTypes'), 'the default');
    assert.deepStrictEqual(opens('allFiles'), ['custom', 'custom', 'custom', 'custom', 'custom', 'custom']);
    // the setting, declared: unionTypes by default
    const p = require('../package.json'), props = Object.assign({}, ...[].concat(p.contributes.configuration).map(g => g.properties));
    assert.deepStrictEqual([props['cmr.merge.editor'].default, props['cmr.merge.editor'].enum], ['unionTypes', ['unionTypes', 'allFilesCodeInVsCode', 'allFiles', 'vscode']], '6.5: one setting - and VS Code for everything');
  });

  ok('D19 - Upload all sends as many at once as it is given - cmr.upload.parallel, 5 by default (6.0), up to 10; one when nothing is given; every file still uploaded', async () => {
    const W = require('../src/core/copado/promotionWork'), P = require('../src/core/copado/promotion');
    const real = P.uploadResolution;
    let inFlight = 0, most = 0;
    P.uploadResolution = async (api, a, text) => { inFlight++; most = Math.max(most, inFlight); await new Promise(r => setTimeout(r, 20)); inFlight--; return { id: a.id, previousName: a.name, name: 'RESOLVED ' + a.name, bytes: text.length }; };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cra turns '));
    try {
      const s = W.store(dir);
      const files = {}; for (let i = 0; i < 6; i++) files['f' + i + '.xml'] = { state: 'resolved', attachmentId: 'A' + i, attachmentName: 'US-1 f' + i + '.xml' };
      s.save({ id: 'P1', name: 'P0001', files });
      const list = Object.keys(files).map(rel => ({ rel, entry: files[rel], text: '<a/>' }));
      const one = await W.uploadAll({}, s, list, {});
      assert.deepStrictEqual([most, one.uploaded.length], [1, 6], 'nothing given: one at a time, all six');
      most = 0;
      for (const f of Object.values(files)) f.state = 'resolved';
      s.save({ id: 'P1', name: 'P0001', files });
      const three = await W.uploadAll({}, s, list, { atOnce: 3 });
      assert.deepStrictEqual([most, three.uploaded.length], [3, 6], 'three at a time when set');
    } finally { P.uploadResolution = real; rmTree(dir); }
  });

  ok('Get files reads only what the commits list: an object is its own file - never its whole folder; a field listed is its own file; your resolutions go on top', async () => {
    const { buildWorkspace } = require('../src/core/repo/branchCheck');
    const files = { 'sfdx-project.json': JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }] }),
      'force-app/main/default/objects/Invoice__c/Invoice__c.object-meta.xml': '<CustomObject/>', 'force-app/main/default/objects/Invoice__c/fields/Region__c.field-meta.xml': '<CustomField/>' };
    // the object's folder holds much more than the commits changed
    for (let i = 0; i < 40; i++) files['force-app/main/default/objects/Invoice__c/fields/Other_' + i + '__c.field-meta.xml'] = '<CustomField/>';
    files['force-app/main/default/objects/Invoice__c/listViews/All.listView-meta.xml'] = '<ListView/>';
    const read = [];
    const host = { readFile: async (b, p) => { read.push(p); return files[p] != null ? Buffer.from(files[p]) : null; }, listFiles: async (b, f) => Object.keys(files).filter(p => p.startsWith(f + '/')) };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cra gf '));
    try {
      const r = await buildWorkspace(host, 'feature/x', new Map([['CustomObject', ['Invoice__c']], ['CustomField', ['Invoice__c.Region__c']]]), dir);
      const got = r.written.map(w => String(w).replace(/\\/g, '/')).filter(w => /objects\//.test(w)).map(w => w.slice(w.indexOf('objects/'))).sort();
      assert.deepStrictEqual(got, ['objects/Invoice__c/Invoice__c.object-meta.xml', 'objects/Invoice__c/fields/Region__c.field-meta.xml'], JSON.stringify(r.written));
      assert.ok(!read.some(p => /Other_|listViews/.test(p)), 'nothing else of the object read');
    } finally { rmTree(dir); }
  });

  ok('the Merge tab joins two versions entry by entry - its own two, saved where you choose; anything but a union type to Compare', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cra mt '));
    try {
      const vs = fakeCode(root, {});
      const out = path.join(root, 'Sales.merged.permissionset-meta.xml');
      vs.window.showSaveDialog = async () => vs.Uri.file(out);
      vs.workspace.workspaceFolders = [{ uri: vs.Uri.file(root) }];
      const [M] = loadWith(vs, ['../manualUi']);
      const started = [];
      M.activate({ subscriptions: [] }, { startSession: async (...a) => { started.push(a); }, storageDir: async sub => vs.Uri.file(path.join(root, '.copado', sub)) }, () => {});
      const fp = f => '    <fieldPermissions>\n        <editable>true</editable>\n        <field>' + f + '</field>\n    </fieldPermissions>\n';
      const T = '<?xml version="1.0" encoding="UTF-8"?>\n<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">\n' + fp('A__c.One__c') + '</PermissionSet>\n', F = T.replace(fp('A__c.One__c'), fp('A__c.One__c') + fp('A__c.Two__c'));
      await M.act('merge.set', { side: 'target', text: T, name: 'Sales.permissionset-meta.xml' });
      await M.act('merge.set', { side: 'incoming', text: F, name: 'Sales.permissionset-meta.xml' });
      const snap = M.snapshot();
      assert.deepStrictEqual([snap.merge.target.type, snap.merge.incoming.type, snap.target], ['PermissionSet', 'PermissionSet', null], 'its own two - not the Compare tab\u2019s');
      await M.act('merge.run', {});
      assert.strictEqual(started.length, 1);
      const o = started[0][3];
      assert.ok(o.conflictText.startsWith('<<<<<<< target\n<?xml') && o.conflictText.includes('A__c.Two__c') && o.applyToUri.fsPath === out && o.applyOnSave, 'the two whole, joined - saved where chosen');
      // a flow: to Compare
      await M.act('merge.set', { side: 'target', text: '<Flow xmlns="x"><label>A</label></Flow>\n' });
      await M.act('merge.set', { side: 'incoming', text: '<Flow xmlns="x"><label>B</label></Flow>\n' });
      await M.act('merge.run', {});
      assert.ok(started.length === 1 && vs.log.warn.some(m => /is compared with Compare files, under Tools/.test(m)), vs.log.warn.join(' | '));
    } finally { rmTree(root); }
  });

  ok('Set up: five steps checked - the CLI and its version, the Copado org logged in, each environment matched to a login; it opens by itself the first time', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cra su '));
    try {
      const vs = fakeCode(root, {});
      vs.workspace.getConfiguration('cmr').update('sf.path', h.fakeSf(root));
      const [S] = loadWith(vs, ['../setupUi']);
      S.activate({ subscriptions: [] }, { vscode: vs, showPage: async () => {}, environments: async () => ['QA', 'UAT'], hasToken: async () => null }, () => {});
      assert.strictEqual(S.needed(), true, 'no Copado org yet: needed');
      await S.check();
      const by = id => S.snapshot().steps.find(x => x.id === id);
      assert.ok(by('cli').state === 'ok' && /version \d+\.\d+\.\d+/.test(by('cli').found), JSON.stringify(by('cli')));
      assert.deepStrictEqual([by('copado').state, by('copado').found, by('envs').state], ['todo', 'not chosen yet', 'off']);
      await S.act('setup.copadoOrg', { org: 'copado' });
      assert.deepStrictEqual([S.needed(), by('copado').state, by('envs').state, by('envs').found], [false, 'ok', 'todo', '0 of 2 matched']);
      await S.act('setup.envOrg', { env: 'QA', org: 'qa' });
      assert.deepStrictEqual([by('envs').found, vs.config['cmr.copado.environmentOrgs']], ['1 of 2 matched', { QA: 'qa' }]);
      // the page: opens on Set up by itself, once; Done goes to Promotions
      const page = runPage();
      page.state({ copadoOrg: '', recent: [], current: null, validation: null, setup: { needed: true, checking: false, steps: S.snapshot().steps, orgs: [] } });
      assert.ok(/Set up Release Assistant/.test(page.text()) && /sf org login web --alias copado/.test(page.text()), page.text().slice(0, 300));
      page.click({ a: 'setupDone' });
      assert.ok(!/Set up Release Assistant/.test(page.text()), 'Done: Promotions');
    } finally { rmTree(root); }
  });

  ok('the pre-check finds labels, email templates, groups, notification types: a labels file with only the labels listed; a type it cannot read said as that, never as not on the branch', async () => {
    const { buildWorkspace } = require('../src/core/repo/branchCheck');
    const lab = n => '    <labels>\n        <fullName>' + n + '</fullName>\n        <value>' + n + '</value>\n    </labels>\n';
    const files = { 'sfdx-project.json': JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }] }),
      'force-app/main/default/labels/CustomLabels.labels-meta.xml': '<?xml version="1.0" encoding="UTF-8"?>\n<CustomLabels xmlns="http://soap.sforce.com/2006/04/metadata">\n' + lab('Trial_Expired') + lab('Other_Label') + lab('Trial_Reopen') + '</CustomLabels>\n',
      'force-app/main/default/email/unfiled$public/Trial_Reminder.email': 'Hello', 'force-app/main/default/email/unfiled$public/Trial_Reminder.email-meta.xml': '<EmailTemplate/>',
      'force-app/main/default/groups/Sales_Pod.group-meta.xml': '<Group/>', 'force-app/main/default/notificationtypes/Trial_Alert.notiftype-meta.xml': '<CustomNotificationType/>' };
    const host = { readFile: async (b, p) => files[p] != null ? Buffer.from(files[p]) : null, listFiles: async (b, f) => Object.keys(files).filter(p => p.startsWith(f + '/')) };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cra types '));
    try {
      const r = await buildWorkspace(host, 'feature/x', new Map([['CustomLabel', ['Trial_Expired', 'Trial_Reopen', 'Not_There']], ['EmailTemplate', ['unfiled$public/Trial_Reminder']], ['Group', ['Sales_Pod']],
        ['CustomNotificationType', ['Trial_Alert']], ['SomeNewType', ['X']]]), dir);
      const labels = fs.readFileSync(path.join(dir, 'force-app', 'main', 'default', 'labels', 'CustomLabels.labels-meta.xml'), 'utf8');
      assert.ok(/Trial_Expired/.test(labels) && /Trial_Reopen/.test(labels) && !/Other_Label/.test(labels) && /<\/CustomLabels>\n$/.test(labels), labels);
      assert.ok(['email/unfiled$public/Trial_Reminder.email', 'email/unfiled$public/Trial_Reminder.email-meta.xml', 'groups/Sales_Pod.group-meta.xml', 'notificationtypes/Trial_Alert.notiftype-meta.xml']
        .every(f => fs.existsSync(path.join(dir, 'force-app', 'main', 'default', ...f.split('/')))), JSON.stringify(r.written));
      assert.deepStrictEqual(r.missing.sort(), ['CustomLabel Not_There', 'SomeNewType X (type not supported)']);
    } finally { rmTree(dir); }
  });

  ok('D24 - your changes to the pre-check: edit, remove, undo; an edit saved as it started is no change', async () => {
    const W = require('../src/core/copado/promotionWork');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cra d24 '));
    try {
      const s = W.store(dir), rel = 'force-app/main/default/flows/F.flow-meta.xml';
      W.saveChanges(s, { files: { [rel]: 'edited' }, removed: ['force-app/main/default/classes/A.cls'] });
      for (const folder of ['files', 'base']) { const f = W.changeFile(s, folder, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, folder === 'files' ? '<Flow>mine</Flow>' : '<Flow/>'); }
      const run = W.changesFor(s);
      assert.deepStrictEqual([run.files.map(f => [f.rel, f.kind]), run.removed], [[[rel, 'edited']], ['force-app/main/default/classes/A.cls']]);
    } finally { rmTree(dir); }
  });

  ok('the Pre-check tab: what it validates by type - each type with its count, inside objects too; type, origin and search together; grouped, foldable; right under the run, the resolutions one line', () => {
    const page = runPage();
    const d = 'force-app/main/default/';
    const list = [[d + 'objects/Quote/validationRules/Must_Sync.validationRule-meta.xml', 'commit'], [d + 'objects/Quote/validationRules/Status_Control.validationRule-meta.xml', 'commit'],
      [d + 'objects/Order/validationRules/Order_Check.validationRule-meta.xml', 'commit'], [d + 'objects/Quote/fields/Region__c.field-meta.xml', 'commit'], [d + 'classes/QuoteService.cls', 'commit'],
      [d + 'permissionsets/Sales.permissionset-meta.xml', 'resolution']].map(([rel, origin]) => ({ rel, origin }));
    const used = [1, 2, 3, 4, 5].map(i => ({ rel: d + 'permissionsets/P' + i + '.permissionset-meta.xml', from: 'what you uploaded' }));
    const cur = { promotion: { id: 'P1', name: 'P0001', status: 'Merge Conflict' }, state: { name: 'P0001', from: 'qa', to: 'uat', syncedAt: new Date().toISOString(), events: [], files: {} },
      plan: { ready: [], held: [], last: false, revised: 0 }, canUndo: false, health: [], flagged: {}, info: null, jobs: null,
      precheck: { id: 'r1', at: new Date().toISOString(), state: 'running', steps: { gather: 'done', files: 'done', check: 'running', result: 'waiting' }, used, leftOut: [], files: {}, branches: ['feature/US-0000001'], log: [], target: { environment: 'uat' } },
      pc: { fetched: true, list, counts: { added: 0, edited: 0, removed: 0 } } };
    page.state({ copadoOrg: 'copado', recent: [], current: cur, validation: null });
    page.click({ tab: 'Pre-check' });
    let t = page.text();
    // right under the run's line - before its steps; the resolutions one line
    // the run first, as it always was - its steps, the resolutions one line; the list below it, folded until opened
    assert.ok(t.indexOf('Collect') < t.indexOf('What the pre-check validates') && /5 resolutions what you uploaded \u00b7 show/.test(t.replace(/\s+/g, ' ')) && !/P3\.permissionset/.test(t) && !/Must_Sync/.test(t), t.slice(0, 600));
    page.click({ a: 'pcOpen' });
    assert.ok(/Must_Sync/.test(page.text()), 'opened');
    page.click({ a: 'pcUsed' });
    assert.ok(/P3\.permissionset-meta\.xml/.test(page.text()), 'shown on request');
    // the type filter: each type with its count
    assert.ok(/All types \(6\)/.test(page.html) && /Validation rules \(3\)/.test(page.html) && /Fields \(1\)/.test(page.html) && /Apex \(1\)/.test(page.html) && /Permission sets \(1\)/.test(page.html), page.html.slice(page.html.indexOf('pctype'), page.html.indexOf('pctype') + 500));
    // grouped under each type
    t = page.text();
    assert.ok(/Validation rules\s*3/.test(t) && t.indexOf('Must_Sync') > t.indexOf('Validation rules'));
    // a heading folds
    page.click({ a: 'pcfold', v: 'Validation rules' });
    assert.ok(!/Must_Sync/.test(page.text()), 'folded');
  });

  ok('the repository, kept by branch and commit: unchanged, nothing asked again; a path the listing lacks never asked for; moved, read again', async () => {
    const { buildWorkspace } = require('../src/core/repo/branchCheck'), RC = require('../src/core/repo/repoCache');
    const files = { 'sfdx-project.json': JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }] }),
      'force-app/main/default/classes/A.cls': 'class A {}', 'force-app/main/default/classes/A.cls-meta.xml': '<ApexClass/>', 'force-app/main/default/flows/F.flow-meta.xml': '<Flow/>' };
    let head = 'c1', asked = [];
    const host = { headOf: async () => head, allFiles: async () => Object.keys(files),
      readFile: async (b, p) => { asked.push(p); return files[p] != null ? Buffer.from(files[p]) : null; }, listFiles: async (b, f) => { asked.push('list ' + f); return Object.keys(files).filter(p => p.startsWith(f + '/')); } };
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cra rc '));
    const run = async () => { const k = await RC.forBranch(host, 'feature/x', path.join(root, 'cache')); const d = fs.mkdtempSync(path.join(root, 'ws ')); await buildWorkspace(k.host, 'feature/x', new Map([['ApexClass', ['A']], ['Flow', ['F']]]), d); return k; };
    try {
      let k = await run();
      assert.ok(!k.reused && asked.length > 0 && !asked.some(p => /\/main\/default\/main|force-app\/classes\/A/.test(p)), 'read once - no request to a path the listing lacks: ' + asked.join(', '));
      asked = [];
      k = await run();
      assert.deepStrictEqual([k.reused, asked], [true, []], 'unchanged: nothing asked again');
      head = 'c2'; files['force-app/main/default/classes/A.cls'] = 'class A { void b() {} }';
      k = await run();
      assert.ok(!k.reused && asked.includes('force-app/main/default/classes/A.cls'), 'moved: read again');
    } finally { rmTree(root); }
  });

  ok('Copado: Set Up Release Assistant opens Set up - whatever the setup\u2019s state: the tab named reaches the page', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cra sp '));
    try {
      const vs = fakeCode(root, { 'cmr.copado.org': 'copado' }), posted = [];
      vs.window.createWebviewPanel = () => ({ webview: { html: '', options: {}, cspSource: 'x', asWebviewUri: u => u, onDidReceiveMessage: () => ({ dispose() {} }), postMessage: m => { posted.push(m); return Promise.resolve(true); } },
        onDidDispose: () => ({ dispose() {} }), reveal() {}, iconPath: null });
      const [page] = loadWith(vs, ['../releasePage']);
      page.activate({ subscriptions: { push() {} }, extensionUri: vs.Uri.file(os.tmpdir()), workspaceState: { get: () => null, update: async () => {} } },
        { onChange: () => {}, snapshot: async () => ({}), act: async () => {} }, (id, fn) => { vs.registered[id] = fn; });
      vs.registered['cmr.page.open']();
      posted.length = 0;
      // the page open: the tab named reaches it
      await vs.registered['cmr.page.open']('Setup');
      assert.ok(posted.some(m => m.type === 'nav' && m.nav === 'Setup'), JSON.stringify(posted.slice(0, 3)));
    } finally { rmTree(root); }
  });

  section('3.0: what is shipped');

  ok('the package: every command registered and contributed, every setting read, the Command Palette short, nothing removed left behind', () => {
    const root = path.join(__dirname, '..');
    const p = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const files = ['extension.js', 'release.js', 'promotionUi.js', 'releasePage.js', 'manualUi.js', 'setupUi.js'].concat((function walk(d) { return fs.readdirSync(path.join(root, d), { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(d + '/' + e.name) : [d + '/' + e.name]); })('src').map(f => f));
    const code = files.map(f => fs.readFileSync(path.join(root, f), 'utf8')).join('\n');
    const declared = p.contributes.commands.map(c => c.command);
    const registered = [...code.matchAll(/cmd\('(cmr\.[\w.]+)'/g)].map(m => m[1]);
    assert.deepStrictEqual(declared.filter(c => !registered.includes(c)), [], 'contributed but never registered');
    assert.deepStrictEqual(registered.filter(c => !declared.includes(c)), [], 'registered but not contributed');
    const menus = Object.values(p.contributes.menus).flat().map(m => m.command);
    assert.deepStrictEqual(menus.filter(c => !declared.includes(c)), [], 'a menu points at a command that does not exist');
    const page = fs.readFileSync(path.join(root, 'media', 'page.js'), 'utf8');
    assert.deepStrictEqual([...page.matchAll(/'(cmr\.[\w.]+)'/g)].map(m => m[1]).filter(c => !declared.includes(c)), [], 'the page calls a command that does not exist');
    const hidden = p.contributes.menus.commandPalette.filter(m => m.when === 'false').map(m => m.command);
    const visible = declared.filter(c => !hidden.includes(c));
    // the starting points: preparing, inspecting and validating a story are on its page, merging two files on the Manual tab
    // 6.2: Remove Repository Token and Clean Working Files are in the side bar's Connections, not the palette
    assert.deepStrictEqual(visible.sort(), ['cmr.openSettings', 'cmr.page.open', 'cmr.promotion.open', 'cmr.repo.connect', 'cmr.setup.open'],
      'the Command Palette keeps its starting points: ' + visible.join(', '));
    const settings = Object.assign({}, ...p.contributes.configuration.map(g => g.properties));
    const keys = Object.keys(settings).map(k => k.slice(4));
    // 6.0: read with .get, or through src/settings.js - read(config, 'k') or S('k'); remembered choices are not settings
    const used = new Set([...code.matchAll(/(?:\.get\(|\bS\(|\bread\([^,()]+, |\('cmr'\), )'([a-zA-Z]+\.[a-zA-Z.]+)'/g)].map(m => m[1]).filter(k => !['merge.codeView', 'merge.hideIdentical'].includes(k)));
    assert.deepStrictEqual(keys.filter(k => !used.has(k) && !code.includes("'cmr." + k + "'")), [], 'a setting nothing reads');
    assert.deepStrictEqual([...used].filter(k => !keys.includes(k) && !['lastTests', 'recentPromotions'].some(w => k.endsWith(w))), [], 'a setting read but not declared');
    for (const gone of ['cmr.selective.folder', 'cmr.selective.autoImport', 'cmr.selective.confirm', 'cmr.selective.import', 'cmr.selective.download', 'cmr.selective.undo']) {
      assert.ok(!(gone in settings) && !declared.includes(gone) && !code.includes("'" + gone.slice(4) + "'") && !code.includes("'" + gone + "'"), gone + ' is gone');
    }
    for (const k of ['cmr.http.proxy', 'cmr.http.caFile', 'cmr.repo.promotionBranch', 'cmr.merge.editor', 'cmr.checks.enable', 'cmr.precheck.testLevel']) assert.ok(k in settings, k);
    assert.strictEqual(Object.keys(settings).length, 24, '6.4: 21 settings, download and upload parallelism, and the merge engine');
    for (const gone of ['cmr.guard.environments', 'cmr.copado.watchSeconds', 'cmr.git.targetBranch', 'cmr.merge.customEditor']) assert.ok(!(gone in settings), gone + ' is gone');
    assert.ok(p.capabilities.untrustedWorkspaces.restrictedConfigurations.includes('cmr.http.proxy'), 'a proxy is not taken from a folder you have not trusted');
    assert.deepStrictEqual(p.activationEvents, ['onLanguage:xml', 'onLanguage:json', 'onStartupFinished']);
    assert.ok(/^\d+\.\d+\.\d+$/.test(p.version), 'major.minor.patch: ' + p.version);
    // what ships carries no one's real records: promotion and story numbers are only the extension's own examples
    const ignore = fs.readFileSync(path.join(root, '.vscodeignore'), 'utf8');
    const shipped = (function walk(d) { return fs.readdirSync(d, { withFileTypes: true }).flatMap(e => {
      const rel = path.relative(root, path.join(d, e.name)).split(path.sep).join('/');
      if (/^(\.git|node_modules|test|\.github)(\/|$)/.test(rel)) return [];
      return e.isDirectory() ? walk(path.join(d, e.name)) : /\.(js|json|md|css|txt|xml)$/.test(e.name) ? [rel] : [];
    }); })(root);
    assert.ok(/^test\/\*\*$/m.test(ignore), 'tests are not shipped');
    const examples = new Set(['P12345', 'US-0012345']);
    const real = [];
    for (const f of shipped) for (const m of fs.readFileSync(path.join(root, f), 'utf8').matchAll(/\b(P\d{5,}|US-\d{5,})\b/g)) if (!examples.has(m[1]) && !/^CHANGELOG\.md$/.test(f)) real.push(f + ': ' + m[1]);
    assert.deepStrictEqual(real, [], 'a real-looking promotion or story number in what ships');
    const css = fs.readFileSync(path.join(root, 'media', 'page.css'), 'utf8');
    assert.deepStrictEqual(css.match(/#[0-9a-fA-F]{3,8}\b/g), ['#fff'], 'only theme colours on the page');
  });

  section('5.0: safer uploads, the checklist, what to recommit, errors by cause');

  const cls5 = n => 'force-app/main/default/classes/' + n + '.cls';
  const block5 = (a, b) => 'class X {\n<<<<<<< HEAD\n  ' + a + '\n=======\n  ' + b + '\n>>>>>>> f\n}\n';

  ok('5.0 - every conflict file of a large promotion is fetched, never the first 500; one file in conflict for two stories says so', async () => {
    const W = require('../src/core/copado/promotionWork');
    const api = copado5();
    for (let i = 0; i < 520; i++) api.add('A' + i, 'US-0000001 ' + cls5('C' + i), block5('a();', 'b();'));
    api.add('B1', 'US-0000002 ' + cls5('C1'), block5('a();', 'c();'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cra 5 big '));
    try {
      const s = W.store(dir);
      const r = await W.sync(api, s, { id: 'P5', name: 'P0005' }, { autoResolve: false });
      assert.strictEqual(Object.keys(r.state.files).length, 520, 'all 520 files');
      const e = r.state.files[cls5('C1')];
      assert.deepStrictEqual([e.story, e.otherStories], ['US-0000002', ['US-0000001']], 'the newest conflict file is kept - and the other story named');
      assert.ok(!r.state.files[cls5('C2')].otherStories);
    } finally { rmTree(dir); }
  });

  ok('5.0 - the pre-check reads every story of the promotion, not only those with a conflict', () => {
    const W = require('../src/core/copado/promotionWork');
    assert.deepStrictEqual(W.precheckStories([{ name: 'US-0000101' }, { name: 'US-0000102' }], { a: { story: 'US-0000102' }, b: { story: 'US-0000109' }, c: {} }), ['US-0000101', 'US-0000102', 'US-0000109']);
    assert.deepStrictEqual(W.precheckStories(null, { a: { story: 'US-0000102' } }), ['US-0000102'], 'Copado unreadable: the conflict files\u2019 stories still');
  });

  ok('5.0 - an upload is saved file by file: a status that cannot be set, or a file Copado refuses, never loses what was uploaded', async () => {
    const W = require('../src/core/copado/promotionWork');
    const api = copado5({ failPatch: ['copado__Promotion__c'] });
    api.add('A1', 'US-0000001 ' + cls5('One'), block5('a();', 'b();'));
    api.add('A2', 'US-0000001 ' + cls5('Two'), block5('a();', 'b();'));
    api.add('A3', 'US-0000001 ' + cls5('Three'), block5('a();', 'b();'));
    api.fail.add('Attachment:A3');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cra 5 up '));
    try {
      const s = W.store(dir);
      await W.sync(api, s, { id: 'P5', name: 'P0005' }, { autoResolve: false });
      const st = s.load();
      const list = ['One', 'Two', 'Three'].map(n => ({ rel: cls5(n), entry: st.files[cls5(n)], text: 'class X {\n  b();\n}\n' }));
      // the last file of the promotion goes up only in the second batch: the first asks for the status once A3 is refused
      const r = await W.uploadAll(api, s, list, { status: true });
      assert.deepStrictEqual([r.uploaded.map(f => f.path.split('/').pop()).sort(), r.failed.map(f => f.rel.split('/').pop())], [['One.cls', 'Two.cls'], ['Three.cls']]);
      assert.deepStrictEqual(['One', 'Two', 'Three'].map(n => s.load().files[cls5(n)].state), ['uploaded', 'uploaded', 'code'], 'what went up is recorded');
      assert.strictEqual(W.lastBatch(s).files.length, 2, 'and can be undone');
      // the last file accepted now: the status change fails - the upload stands, said as a warning
      api.fail.delete('Attachment:A3');
      const r2 = await W.uploadAll(api, s, [list[2]], { status: true });
      assert.deepStrictEqual([r2.uploaded.length, /Copado said no/.test(r2.statusError || ''), s.load().files[cls5('Three')].state], [1, true, 'uploaded']);
      assert.strictEqual(api.promo.copado__Status__c, 'Merge Conflict');
    } finally { rmTree(dir); }
  });

  ok('5.0 - undo puts back what it can: a file Copado refuses stays in the batch, and Undo again tries just that one', async () => {
    const W = require('../src/core/copado/promotionWork');
    const api = copado5();
    api.add('A1', 'US-0000001 ' + cls5('One'), block5('a();', 'b();'));
    api.add('A2', 'US-0000001 ' + cls5('Two'), block5('a();', 'b();'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cra 5 undo '));
    try {
      const s = W.store(dir);
      await W.sync(api, s, { id: 'P5', name: 'P0005' }, { autoResolve: false });
      const st = s.load();
      await W.uploadAll(api, s, ['One', 'Two'].map(n => ({ rel: cls5(n), entry: st.files[cls5(n)], text: 'class X {\n  b();\n}\n' })), {});
      api.fail.add('Attachment:A2');
      const u1 = await W.undoBatch(api, s, W.lastBatch(s));
      assert.deepStrictEqual([u1.restored.map(r => r.split('/').pop()), u1.failed.map(f => f.rel.split('/').pop())], [['One.cls'], ['Two.cls']]);
      assert.deepStrictEqual([s.load().files[cls5('One')].state, s.load().files[cls5('Two')].state], ['resolved', 'uploaded'], 'each file says where it stands');
      assert.ok(/^US-/.test(api.atts.A1.Name) && /^RESOLVED /.test(api.atts.A2.Name));
      const left = W.lastBatch(s);
      assert.ok(left && !left.undone, 'the batch is not undone while a file of it is still up');
      api.fail.clear();
      const u2 = await W.undoBatch(api, s, left);
      assert.deepStrictEqual([u2.restored.map(r => r.split('/').pop()), u2.failed], [['Two.cls'], []], 'only the one left');
      assert.ok(/^US-/.test(api.atts.A2.Name) && !W.lastBatch(s), 'now undone');
    } finally { rmTree(dir); }
  });

  ok('5.0 - a save survives Windows holding the file for a moment: the rename is retried, then the content written in place', () => {
    const H = require('../src/core/copado/history');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cra 5 save '));
    const real = fs.renameSync;
    try {
      let tries = 0;
      fs.renameSync = () => { tries++; const e = new Error('EPERM: operation not permitted, rename'); e.code = 'EPERM'; throw e; };
      const f = path.join(dir, 'x.json');
      H.writeAtomic(f, '{"a":1}');
      assert.deepStrictEqual([fs.readFileSync(f, 'utf8'), tries > 1, fs.readdirSync(dir)], ['{"a":1}', true, ['x.json']], 'written, no temporary file left');
      fs.renameSync = () => { const e = new Error('ENOSPC'); e.code = 'ENOSPC'; throw e; };
      assert.throws(() => H.writeAtomic(f, 'x'), /ENOSPC/, 'other errors are not hidden');
      assert.deepStrictEqual(fs.readdirSync(dir), ['x.json']);
    } finally { fs.renameSync = real; rmTree(dir); }
  });

  ok('5.0 - what is missing, from more of Salesforce\u2019s messages: picklist values, record types, labels, custom permissions, metadata records, older classes', () => {
    const B = require('../src/core/copado/borrow');
    const got = B.missingFrom([
      { type: 'RecordType', fullName: 'Invoice__c.Export', problem: 'Picklist value: Export in picklist: Region__c not found' },
      { type: 'Layout', fullName: 'Invoice__c-Main', problem: 'Invalid record type: Invoice__c.Export' },
      { type: 'ApexPage', fullName: 'InvoicePdf', problem: '$Label.Invoice_Header does not exist' },
      { type: 'LightningComponentBundle', fullName: 'invoiceCard', problem: 'Invalid reference c.Invoice_Title of type label in file invoiceCard.js' },
      { type: 'PermissionSet', fullName: 'Ops', problem: 'Permission Approve_Refunds depends on custom permission(s): Refund_Admin' },
      { type: 'ApexClass', fullName: 'TaxService', problem: 'Invalid type: Schema.Tax_Rate__mdt' },
      { type: 'ApexClass', fullName: 'InvoiceController', problem: 'Method does not exist or incorrect signature: void total(Id) from the type InvoiceService' },
      { type: 'ApexClass', fullName: 'Y', problem: 'Method does not exist or incorrect signature: void foo() from the type System' }]);
    assert.deepStrictEqual(got.map(m => m.type + ' ' + m.name + (m.outdated ? ' (older)' : '')), ['CustomField Invoice__c.Region__c', 'RecordType Invoice__c.Export', 'CustomLabel Invoice_Header', 'CustomLabel Invoice_Title',
      'CustomPermission Refund_Admin', 'CustomObject Tax_Rate__mdt', 'ApexClass InvoiceService (older)']);
    // the errors grouped by what causes them; and the list to recommit, each once
    const g = B.byCause([{ fullName: 'A', problem: 'Invalid type: TaxCalculator' }, { fullName: 'B', problem: 'Invalid type: TaxCalculator' }, { fullName: 'C', problem: 'Some other problem' }]);
    assert.deepStrictEqual([g.causes.map(c => c.name + ' ' + c.failures.length), g.other.map(f => f.fullName)], [['TaxCalculator 2'], ['C']]);
    assert.deepStrictEqual(B.recommitList([{ type: 'ApexClass', name: 'TaxCalculator' }], [{ type: 'ApexClass', name: 'taxcalculator', needs: [] }, { type: 'CustomField', name: 'A__c.B__c', needs: ['layout X'] }]).map(x => x.name + ': ' + x.why),
      ['TaxCalculator: added to the pre-check from the source org', 'A__c.B__c: missing in the target']);
  });

  ok('5.0 - access changes in plain words: a conflict says what each version sets; a resolution granting less than the target is named before the upload', () => {
    const UM = require('../src/core/merge/unionMerge');
    const fp = (f, e) => '<fieldPermissions><editable>' + e + '</editable><field>' + f + '</field><readable>true</readable></fieldPermissions>';
    assert.strictEqual(UM.explainChange(fp('Account.Revenue__c', true), fp('Account.Revenue__c', false), 'PermissionSet'), 'Account.Revenue__c: Edit access true \u2192 false \u2013 the feature removes access');
    assert.strictEqual(UM.explainChange(fp('Account.Revenue__c', false), fp('Account.Revenue__c', true), 'PermissionSet'), 'Account.Revenue__c: Edit access false \u2192 true \u2013 the feature grants more access');
    assert.strictEqual(UM.explainChange('', fp('Account.New__c', true), 'PermissionSet'), 'Account.New__c: only the feature has it \u2013 Accept feature adds it');
    assert.strictEqual(UM.explainChange('class A {}', 'class B {}', null), null, 'code is not explained as settings');
    const ps = mid => '<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">' + mid + '<label>S</label></PermissionSet>';
    assert.deepStrictEqual(UM.accessLost(ps(fp('Account.A__c', true) + fp('Account.B__c', true)), ps(fp('Account.A__c', false) + fp('Account.B__c', true)), 'PermissionSet'), ['Account.A__c: Edit access true \u2192 false \u2013 removes access']);
    assert.deepStrictEqual(UM.accessLost('<Layout/>', '<Layout/>', 'Layout'), []);
    // the merge editor's rows carry the same words
    const CM = require('../src/core/merge/codeMerge');
    const conflict = ps('\n<<<<<<< HEAD\n' + fp('Account.A__c', true) + '\n=======\n' + fp('Account.A__c', false) + '\n>>>>>>> f\n');
    const g = CM.fromConflictFile(conflict);
    assert.strictEqual(CM.marks({ text: g.text, conflicts: g.conflicts, language: null, typeName: 'PermissionSet' }).rows[0].about, 'Account.A__c: Edit access true \u2192 false \u2013 the feature removes access');
  });

  ok('5.0 - the page: the upload checklist says what is unfinished, what access goes, a stale pre-check, what to recommit; errors grouped by their cause', () => {
    const page = runPage();
    const now = new Date().toISOString();
    const rel = 'force-app/main/default/permissionsets/Sales.permissionset-meta.xml', open = 'force-app/main/default/classes/B.cls';
    const checks = { unresolved: [{ rel: open, why: '2 conflicts to choose' }], accessLost: [{ rel, lines: ['Account.A__c: Edit access true \u2192 false \u2013 removes access'], more: 0 }], copadoOnly: [], duplicates: [], held: [],
      otherStories: [{ rel, story: 'US-0000002', others: ['US-0000001'] }], recommit: [{ type: 'ApexClass', name: 'TaxCalculator', why: 'missing in the target', needs: [] }], precheck: { state: 'passed', stale: true } };
    const failures = [{ type: 'ApexClass', fullName: 'InvoiceService', problem: 'Invalid type: TaxCalculator', cause: { type: 'ApexClass', name: 'TaxCalculator' } },
      { type: 'ApexClass', fullName: 'InvoiceBatch', problem: 'Invalid type: TaxCalculator', cause: { type: 'ApexClass', name: 'TaxCalculator' } }, { type: 'Flow', fullName: 'F', problem: 'Something else' }];
    const cur = { promotion: { id: 'P1', name: 'P0001', status: 'Merge Conflict', from: 'dev', to: 'uat' },
      state: { name: 'P0001', from: 'dev', to: 'uat', syncedAt: now, events: [], files: { [rel]: { state: 'resolved', kind: 'xml', story: 'US-0000002', otherStories: ['US-0000001'] },
        [open]: { state: 'code', kind: 'code', conflicts: 2, changes: ['Account.A__c: Edit access true \u2192 false \u2013 the feature removes access'] } } },
      plan: { ready: [{ rel, how: 'yours' }], held: [], last: false, revised: 0, checks }, canUndo: false, health: [], flagged: {}, info: null, jobs: null,
      precheck: { id: 'r', at: now, finishedAt: now, state: 'failed', steps: {}, log: [], used: [{ rel, from: 'your resolution' }], leftOut: [], target: null, files: null, branches: ['promotion/P0001', 'feature/US-0000002'],
        result: { success: false, failures, tests: [], coverage: [] }, missing: [{ type: 'ApexClass', name: 'TaxCalculator', needs: [] }] } };
    page.state({ copadoOrg: 'copado', recent: [], current: cur, validation: null });
    page.click({ a: 'uploadAsk' });
    let t = page.text();
    for (const w of ['Before you upload', 'ran before your latest changes', '1 file not resolved yet', 'B.cls (2 conflicts to choose)', 'grants less than uat has now', 'Account.A__c: Edit access true \u2192 false', 'in conflict for US-0000002 and US-0000001', '1 component still needed in uat', 'What goes up'])
      assert.ok(t.includes(w), w + ' | ' + t.slice(0, 600));
    page.click({ a: 'exportMissing' });
    assert.strictEqual(page.posted.pop().name, 'exportMissing');
    assert.ok(!/class="modal"/.test(page.html), 'leaving the checklist for the package.xml closes it');
    page.click({ tab: 'Pre-check' });
    t = page.text();
    assert.ok(/Apex class TaxCalculator is missing in uat \u2013 2 errors/.test(t) && /Commit it to a story in this promotion/.test(t) && /To commit to a story \u2013 1 component/.test(t) && /Something else/.test(t), t);
    assert.strictEqual((t.match(/Invalid type: TaxCalculator/g) || []).length, 2, 'each error once, under its cause');
    assert.ok(/taken from the first that has it/.test(t), 'where a component on two branches comes from');
    page.click({ a: 'copyMissing' });
    assert.strictEqual(page.posted.pop().name, 'copyMissing');
    // a file with choices left: each in plain words
    page.click({ sel: open, go: 'Files' });
    t = page.text();
    // 6.6: no section of the choices on the page - they are in the merge editor, where they are made
    assert.ok(!/What you are choosing between/.test(t), t.slice(0, 800));
    page.click({ sel: rel, go: 'Files' });
    assert.ok(/Also in conflict for US-0000001/.test(page.text()));
    page.click({ a: 'pageMenu' });
    assert.ok(/Save review to share/.test(page.text()));
  });

  // 5.1 - shapes taken from a real org's layouts, flows, Lightning pages, picklists and labels, names made up
  const NS51 = 'xmlns="http://soap.sforce.com/2006/04/metadata"';
  const conflict51 = (head, t, f, tail) => head + '<<<<<<< HEAD\n' + t + '=======\n' + f + '>>>>>>> origin/feature/US-0012345\n' + tail;

  ok('C9 - 5.1: a metadata conflict says where it is - the element around git\u2019s block - and what each version sets, in Setup\u2019s words', () => {
    const CM = require('../src/core/merge/codeMerge');
    const lay = conflict51('<Layout ' + NS51 + '>\n    <layoutSections>\n        <label>Case Information</label>\n        <layoutColumns>\n            <layoutItems>\n',
      '                <behavior>Required</behavior>\n', '                <behavior>Readonly</behavior>\n', '                <field>Dispute_Amount__c</field>\n            </layoutItems>\n        </layoutColumns>\n    </layoutSections>\n</Layout>\n');
    const c = CM.fromConflictFile(lay).conflicts[0];
    assert.strictEqual(c.about, 'Section Case Information \u203a field Dispute_Amount__c: Behavior Required \u2192 Readonly');
    assert.deepStrictEqual(c.sides, { target: 'Behavior Required', feature: 'Behavior Readonly' });
    // a Lightning page property: its name is outside the block; the value's tag says nothing
    const fx = conflict51('<FlexiPage ' + NS51 + '>\n    <flexiPageRegions>\n        <itemInstances>\n            <componentInstance>\n                <componentInstanceProperties>\n                    <name>hideChatterActions</name>\n',
      '                    <value>true</value>\n', '                    <value>false</value>\n', '                </componentInstanceProperties>\n                <componentName>force:highlightsPanel</componentName>\n                <identifier>force_highlightsPanel</identifier>\n            </componentInstance>\n        </itemInstances>\n        <name>header</name>\n        <type>Region</type>\n    </flexiPageRegions>\n</FlexiPage>\n');
    assert.strictEqual(CM.fromConflictFile(fx).conflicts[0].about, 'Component force_highlightsPanel \u203a property hideChatterActions: true \u2192 false');
    // a flow's decision rule: named by the decision and the rule; entities decoded
    const fl = conflict51('<Flow ' + NS51 + '>\n    <decisions>\n        <name>Check_Stage</name>\n        <rules>\n            <name>Closed_Won</name>\n            <conditions>\n                <rightValue>\n',
      '                    <stringValue>Won &amp; Closed</stringValue>\n', '                    <stringValue>Won &amp; Renewed</stringValue>\n', '                </rightValue>\n            </conditions>\n        </rules>\n    </decisions>\n</Flow>\n');
    assert.strictEqual(CM.fromConflictFile(fl).conflicts[0].about, 'Decision Check_Stage \u203a rule Closed_Won: Won & Closed \u2192 Won & Renewed');
    // a long value: each version from where they differ, short - never the whole text twice
    const long = 'Clears the routing tier and the current approver after the quote is reopened, then sets the approval status to Recalled';
    const fd = conflict51('<Flow ' + NS51 + '>\n', '    <description>' + long + ' (fix A)</description>\n', '    <description>' + long + ' (fix B)</description>\n', '</Flow>\n');
    const about = CM.fromConflictFile(fd).conflicts[0].about;
    assert.ok(about.length < 120 && /fix A\) \u2192 .*fix B\)$/.test(about), about);
    // lines inside a formula: the formula named, each version's first line
    const vr = conflict51('<ValidationRule ' + NS51 + '>\n    <errorConditionFormula>AND(\nISBLANK(BillingCity),\n', 'NOT($Permission.Bypass)\n', 'NOT(ISPICKVAL(Type, &quot;Prospect&quot;))\n', ')</errorConditionFormula>\n</ValidationRule>\n');
    assert.strictEqual(CM.fromConflictFile(vr).conflicts[0].about, 'Error condition formula: both stories changed it \u2013 NOT($Permission.Bypass) \u2192 NOT(ISPICKVAL(Type, "Prospect"))');
    // code is never explained as settings
    assert.strictEqual(CM.fromConflictFile('class A {\n<<<<<<< HEAD\n  Integer x = 1;\n=======\n  Integer x = 2;\n>>>>>>> f\n}\n').conflicts[0].about, undefined);
  });

  ok('B3.6 - 5.1: two stories each add their own entry at the same place - said so, and Accept both keeps the two, whole and valid', () => {
    const CM = require('../src/core/merge/codeMerge'), MP = require('../src/core/merge/mergePanel'), X = require('../src/core/xml/xmlParser');
    const val = n => '                <fullName>' + n + '</fullName>\n                <default>false</default>\n                <label>' + n + '</label>\n';
    // git lined up the two new values' wrapper tags: the block holds only their insides
    const f = conflict51('<CustomField ' + NS51 + '>\n    <fullName>Status__c</fullName>\n    <valueSet>\n        <valueSetDefinition>\n            <value>\n' + val('Open') + '            </value>\n            <value>\n',
      val('On Hold'), val('Escalated'), '            </value>\n        </valueSetDefinition>\n    </valueSet>\n</CustomField>\n');
    const g = CM.fromConflictFile(f), c = g.conflicts[0];
    assert.strictEqual(c.about, 'Both stories add here \u2013 the target adds value On Hold, the feature adds value Escalated. Accept both keeps the two');
    const o = { git: true, codeView: 'threePanes', typeName: 'CustomField', target: '', incoming: '', code: { conflicts: g.conflicts, reviewed: new Map() } };
    const row = MP.forPage(MP.marksFor(Object.assign({}, o, { codeView: 'onePane' }), g.text, 'order'), true, o).rows[0];
    assert.deepStrictEqual(row.actions.map(a => a.choice), ['target', 'feature', 'both']);
    // both: the two values whole - the file parses, each value once, in order
    const L = g.text.split(/(?<=\n)/); L.splice(c.at, 0, c.both);
    const out = L.join(''), d = X.parse(out);
    assert.ok(d.root && !(d.errors || []).length, 'valid XML');
    assert.deepStrictEqual((out.match(/<fullName>[^<]+<\/fullName>/g) || []).slice(1), ['<fullName>Open</fullName>', '<fullName>On Hold</fullName>', '<fullName>Escalated</fullName>']);
    // chosen, it is known as both
    assert.strictEqual(CM.marks({ text: out, conflicts: g.conflicts, typeName: 'CustomField' }).rows[0].chosen, 'both');
    assert.ok(MP.versionsOf(o)[c.id].both === c.both, 'the page gets what both puts in');
    // the same entry changed - not two entries: no both (B3.1)
    const same = conflict51('<CustomField ' + NS51 + '>\n    <valueSet>\n        <valueSetDefinition>\n            <value>\n                <fullName>Open</fullName>\n', '                <label>Open</label>\n', '                <label>Opened</label>\n', '            </value>\n        </valueSetDefinition>\n    </valueSet>\n</CustomField>\n');
    const gs = CM.fromConflictFile(same);
    assert.strictEqual(gs.conflicts[0].both, undefined);
    const os = { git: true, codeView: 'onePane', typeName: 'CustomField', target: '', incoming: '', code: { conflicts: gs.conflicts, reviewed: new Map() } };
    assert.deepStrictEqual(MP.forPage(MP.marksFor(os, gs.text, 'order'), true, os).rows[0].actions.map(a => a.choice), ['target', 'feature']);
    assert.strictEqual(gs.conflicts[0].about, 'Value Open: Label Open \u2192 Opened');
  });

  ok('B2.10 - 5.1: a label both stories changed, each its own way, is yours to choose - never the feature\u2019s silently; a change only one made is joined', async () => {
    const U = require('../src/core/merge/unionMerge'), W = require('../src/core/copado/promotionWork'), CM = require('../src/core/merge/codeMerge');
    const lab = (n, v) => '    <labels>\n        <fullName>' + n + '</fullName>\n        <language>en_US</language>\n        <protected>false</protected>\n        <shortDescription>' + n + '</shortDescription>\n        <value>' + v + '</value>\n    </labels>\n';
    const doc = mid => '<?xml version="1.0" encoding="UTF-8"?>\n<CustomLabels ' + NS51 + '>\n' + mid + '</CustomLabels>\n';
    const f = doc(lab('Help_Email', 'help@example.com').replace(/        <value>[^\n]+\n    <\/labels>\n$/, '') + '<<<<<<< HEAD\n        <value>support@example.com</value>\n=======\n        <value>crm-help@example.com</value>\n>>>>>>> origin/feature/US-0012345\n    </labels>\n' + lab('Other', 'Other'));
    const u = U.resolve(f, 'CustomLabels');
    assert.deepStrictEqual([u.ok, u.narrowed, u.values], [true, 1, 1]);
    for (const on of [false, true]) {
      const r = await W.autoResolve('force-app/main/default/labels/CustomLabels.labels-meta.xml', f, on);
      assert.deepStrictEqual([r.state, r.conflicts, r.suggestion], ['review', 1, false], 'never taken for you - auto ' + on);
      assert.strictEqual(r.note, '1 label or translation with a different value in the target and the feature - choose one; the rest joined');
      assert.deepStrictEqual(r.changes, ['Label Help_Email: Value support@example.com \u2192 crm-help@example.com']);
    }
    const g = CM.fromConflictFile(u.text);
    assert.ok(g.conflicts.length === 1 && /support@/.test(g.conflicts[0].target) && /crm-help@/.test(g.conflicts[0].feature));
    // with the common ancestor (diff3), a value only the feature changed is the feature's - nothing to choose
    const d3 = doc('<<<<<<< HEAD\n' + lab('Help_Email', 'help@example.com') + '||||||| base\n' + lab('Help_Email', 'help@example.com') + '=======\n' + lab('Help_Email', 'crm-help@example.com') + lab('New_One', 'New') + '>>>>>>> f\n');
    const j = U.resolve(d3, 'CustomLabels');
    assert.ok(j.ok && j.narrowed === 0 && /crm-help@/.test(j.text) && /New_One/.test(j.text), 'one story\u2019s change: joined');
    // a label only the feature adds: added, as before
    const add = doc(lab('A', 'a') + '<<<<<<< HEAD\n=======\n' + lab('B', 'b') + '>>>>>>> f\n');
    const a = U.resolve(add, 'CustomLabels');
    assert.ok(a.ok && a.narrowed === 0 && /<fullName>B<\/fullName>/.test(a.text));
    assert.strictEqual(W.RULES >= 5, true, 'results by older rules are worked out again');
  });

  ok('C10 - 5.1: a code conflict\u2019s row names what it is about - methods added, a module\u2019s constant, a tag\u2019s attribute - never a statement taken for a property', () => {
    const CM = require('../src/core/merge/codeMerge');
    const label = (text, language) => { const g = CM.fromConflictFile(text); return CM.marks({ text: g.text, conflicts: g.conflicts, language }).rows.map(r => r.label); };
    const cls = 'public class QuoteService {\n    public static void run() {\n    }\n<<<<<<< HEAD\n    public static Boolean isReady(Quote q) {\n        return q != null;\n    }\n=======\n    public static Integer count(List<Quote> qs) {\n        return qs == null ? 0 : qs.size();\n    }\n>>>>>>> f\n    public static void after() {\n    }\n}\n';
    assert.deepStrictEqual(label(cls, 'apex'), ['methods isReady(), count()']);
    const js = 'import { LightningElement } from "lwc";\nconst OPTIONS = [\n  { label: "First", value: "first" },\n<<<<<<< HEAD\n  { label: "Even", value: "even" }\n=======\n  { label: "Middle", value: "middle" }\n>>>>>>> f\n];\nexport default class Ramp extends LightningElement {\n  x = 1;\n}\n';
    assert.deepStrictEqual(label(js, 'javascript'), ['constant OPTIONS']);
    const html = '<template>\n    <lightning-input\n        type="date"\n<<<<<<< HEAD\n        label="Ramp start date"\n=======\n        label="Start"\n>>>>>>> f\n    ></lightning-input>\n</template>\n';
    assert.deepStrictEqual(label(html, 'html'), ['<lightning-input> label']);
  });
  ok('C11 - 5.1.1: a block git started inside an element is slid to whole elements - each side of the file the same, byte for byte; a block both changed stays where it is', () => {
    const CM = require('../src/core/merge/codeMerge'), { tidy } = require('../src/core/merge/blockShift'), { blocks } = require('../src/core/merge/codeChecks');
    const sidesOf = text => { const L = text.split(/(?<=\n)/), T = [], F = []; let i = 0; for (const b of blocks(text)) { T.push(...L.slice(i, b.b0), ...b.ours); F.push(...L.slice(i, b.b0), ...b.theirs); i = b.b1; } T.push(...L.slice(i)); F.push(...L.slice(i)); return [T.join(''), F.join('')]; };
    const item = f => '            <layoutItems>\n                <behavior>Edit</behavior>\n                <field>' + f + '</field>\n            </layoutItems>\n';
    // as Copado's file had it (Contact layout, P202852): the block opens inside mkto_si__Mkto_Lead_Score__c's item
    const lay = '<Layout xmlns="http://soap.sforce.com/2006/04/metadata">\n    <layoutSections>\n        <label>Marketo</label>\n        <layoutColumns>\n' + item('Lead_Source_History__c') +
      '            <layoutItems>\n                <behavior>Edit</behavior>\n<<<<<<< HEAD\n=======\n                <field>Acme_Person_Source__c</field>\n            </layoutItems>\n            <layoutItems>\n                <behavior>Edit</behavior>\n                <field>Acme_Person_Status__c</field>\n            </layoutItems>\n            <layoutItems>\n                <behavior>Edit</behavior>\n>>>>>>> feature/US-0236997\n                <field>mkto_si__Mkto_Lead_Score__c</field>\n            </layoutItems>\n        </layoutColumns>\n    </layoutSections>\n</Layout>\n';
    const t = tidy(lay);
    assert.deepStrictEqual(sidesOf(t), sidesOf(lay), 'both sides exactly as they were');
    assert.strictEqual(blocks(t)[0].theirs.join(''), item('Acme_Person_Source__c') + item('Acme_Person_Status__c'));
    const g = CM.fromConflictFile(lay), c = g.conflicts[0];
    assert.strictEqual(c.about, 'Section Marketo: only the feature has fields Acme_Person_Source__c, Acme_Person_Status__c \u2013 Accept feature adds it');
    const r = CM.marks({ text: g.text, conflicts: g.conflicts, language: null, typeName: 'Layout' }).rows[0];
    // accepted, the file is the feature's - the existing item whole after the two new ones
    const L = g.text.split(/(?<=\n)/), f = r.actions.find(a => a.choice === 'feature').op;
    L.splice(f.b0, f.b1 - f.b0, ...f.insert.split(/(?<=\n)/));
    assert.strictEqual(L.join(''), sidesOf(lay)[1]);
    // code: a method added after another - git's block opens at the brace closing the one before
    const cls = 'public class A {\n    void a() {\n        x();\n    }\n<<<<<<< HEAD\n=======\n    void b() {\n        y();\n    }\n>>>>>>> f\n}\n';
    const odd = 'public class A {\n    void a() {\n        x();\n<<<<<<< HEAD\n=======\n    }\n    void b() {\n        y();\n>>>>>>> f\n    }\n}\n';
    assert.strictEqual(tidy(odd), cls);
    assert.strictEqual(tidy(cls), cls, 'already whole: left as it is');
    // both changed, or the common ancestor had lines: where git put it
    const both = '<L>\n    <a>\n<<<<<<< HEAD\n        <b>1</b>\n=======\n        <b>2</b>\n>>>>>>> f\n    </a>\n</L>\n';
    assert.strictEqual(tidy(both), both);
    const base = '<L>\n    <a>\n        <x>1</x>\n<<<<<<< HEAD\n||||||| base\n        <y>0</y>\n    </a>\n    <a>\n=======\n>>>>>>> f\n        <x>2</x>\n    </a>\n</L>\n';
    assert.strictEqual(tidy(base), base);
  });
};
