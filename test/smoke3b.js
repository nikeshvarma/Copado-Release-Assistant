'use strict';

/** The 3.x tests, part 2 of 3 (from 3.0.10: Review in merge - what you save is your resolution). Their shared helpers are in helpers3.js. Registered by smoke.js. */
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
  section('3.0.10: Review in merge - what you save is your resolution');


  ok('reopened on a resolution you saved: the merge\u2019s conflicts are found again in it - the one you settled otherwise is not', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'extension.js'), 'utf8');
    const fn = new Function('return ' + /function remapConflicts\(marks, mergedText, startFrom\) \{[\s\S]*?\n\}/.exec(src)[0])();
    const merged = '<Layout>\n    <label>Feature label</label>\n    <showRunAssignmentRulesCheckbox>true</showRunAssignmentRulesCheckbox>\n</Layout>\n';
    const marks = [{ startLine: 1, endLine: 1, mark: { kind: 'conflict', conflict: { tag: 'label' } } }, { startLine: 2, endLine: 2, mark: { kind: 'conflict', conflict: { tag: 'showRunAssignmentRulesCheckbox' } } }, { startLine: 1, endLine: 1, mark: { kind: 'added' } }];
    const saved = '<Layout>\n    <fields>NEW</fields>\n    <label>Feature label</label>\n    <showRunAssignmentRulesCheckbox>false</showRunAssignmentRulesCheckbox>\n</Layout>\n';
    assert.deepStrictEqual(fn(marks, merged, saved).map(m => [m.mark.conflict.tag, m.startLine]), [['label', 2]], 'found by its text, a line further down; the checkbox you set otherwise is no longer a conflict');
  });

  ok('the Promotion tab opens Review in merge to save into the resolution, from what you saved, with the sides named - and offers no other choices', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cra rv '));
    const REL = 'force-app/main/default/layouts/Account-Account Layout.layout-meta.xml';
    const target = '<Layout xmlns="http://soap.sforce.com/2006/04/metadata">\n    <relatedLists>\n        <fields>QUOTE.TOTALPRICE</fields>\n    </relatedLists>\n</Layout>\n';
    const feature = target.replace('<fields>QUOTE.TOTALPRICE</fields>\n', '<fields>QUOTE.TOTALPRICE</fields>\n        <fields>QUOTE.SUBTOTAL</fields>\n');
    const conflict = '<Layout xmlns="http://soap.sforce.com/2006/04/metadata">\n<<<<<<< HEAD\n' + target.split('\n').slice(1, -2).join('\n') + '\n=======\n' + feature.split('\n').slice(1, -2).join('\n') + '\n>>>>>>> origin/feature/US-0000103\n</Layout>\n';
    const t = '2026-11-06T09:30:00.000+0000';
    const api = require('./fixtures/life-org').lifeOrg({ more: { Attachment: [{ Id: 'AK1', Name: 'US-0000103 ' + REL, ParentId: 'P4', BodyLength: 10, CreatedDate: t, LastModifiedDate: t }] }, moreFiles: { AK1: conflict } });
    // the custom editor for a layout: chosen for every file (D18 - by default, a layout opens in VS Code's own)
    const vs = fakeCode(root, { 'cmr.merge.customEditor': 'allFiles' });
    const [ui] = loadWith(vs, ['../promotionUi']);
    const sessions = [];
    ui.activate({ subscriptions: { push() {} }, workspaceState: { get: (k, d) => d, update: async () => {} } }, {
      output: { appendLine() {} }, rc: () => ({ copadoOrg: 'copado', sfPath: 'sf', environmentOrgs: {} }), cmd: (id, fn) => { vs.registered[id] = fn; },
      requireTrust() {}, projectRoot: () => root, apiVersion: async () => '62.0', copadoApi: () => api,
      deps: { storageDir: async sub => vs.Uri.file(path.join(root, '.copado', sub)), startSession: async (a, b, c, o) => { sessions.push(o); } },
      orgList: async () => [], credentialsFor: async () => [], orgForEnvironment: async () => null, runBranchCheck: async () => {}, validatePromotionBranch: async () => {},
      onValidation: () => ({ dispose() {} }), validationStatus: () => null, readinessReport: async () => {}, sfcli: { openPath: async () => {} }
    });
    try {
      await ui.act('open', { ref: 'P0004' });
      await ui.act('review', { rel: REL });
      let o = sessions.pop();
      assert.deepStrictEqual([o.applyOnSave, o.openAfterApply, o.startFrom, o.labels], [true, false, null, { target: 'Target branch (HEAD)', incoming: 'Feature branch (origin/feature/US-0000103)', ancestor: 'Common ancestor', merged: 'Your resolution (editable)' }],
        'a suggestion opens on the suggestion; saving applies it');
      // you save in the merge view: the file is yours, ready to upload
      const file = path.join(root, '.copado', 'promotions', 'P0004', 'resolved', ...REL.split('/'));
      fs.writeFileSync(file, target);
      o.onApplied();
      let snap = await ui.snapshot();
      assert.deepStrictEqual([snap.current.state.files[REL].state, snap.current.state.files[REL].note], ['resolved', 'your resolution from the merge view']);
      assert.ok(snap.current.plan.ready.some(x => x.rel === REL), 'ready to upload - here, the target exactly, with nothing added');
      // opened again: from what you saved
      await ui.act('review', { rel: REL });
      o = sessions.pop();
      assert.strictEqual(o.startFrom, target);
      await ui.act('compare', { rel: REL });
      assert.strictEqual(vs.log.commands.filter(x => x[0] === 'vscode.diff').pop()[3], 'Account-Account Layout.layout-meta.xml: Target branch (HEAD) \u2194 Feature branch (origin/feature/US-0000103)');
      // the page: no extra choices; the way on is Review in merge (or Accept for a suggestion)
      const page = runPage();
      page.state({ copadoOrg: 'copado', recent: [], current: snap.current, validation: null });
      const txt = page.text();
      assert.ok(!/Choose what to keep|Keep the target as it is|Change by change/.test(txt) && !/data-a="keep"|pickOpen/.test(page.html), 'none of the three options');
      assert.ok(/Review/.test(txt) && /Target branch HEAD Feature branch origin\/feature\/US-0000103/.test(txt), txt);
      snap.current.state.files[REL] = { state: 'review', suggestion: true, kind: 'xml', blocks: 1, labels: { ours: 'HEAD', theirs: 'origin/feature/US-0000103' } };
      page.state({ copadoOrg: 'copado', recent: [], current: snap.current, validation: null });
      // 6.6: one row of actions, Resolve first; accepting without opening beside it
      assert.ok(/Resolve (Upload this file )?Keep target file/.test(page.text()) && /Accept without opening/.test(page.text()), page.text());
      page.click({ a: 'fileMenu' });
      assert.ok(/Accept without opening/.test(page.text()) && /Compare sides/.test(page.text()) && /Reset to Copado\u2019s file/.test(page.text()), 'the rest under the menu');
    } finally { await ui.act('stopWatch', {}); rmTree(root); }
  });

  section('3.1.0: the sidebar only for what the page does not do; steadier');

  ok('the page runs only its own commands; busy stays on until every action is done', async () => {
    const vs = fakeCode(os.tmpdir(), {});
    let posted = [];
    let release;
    const gate = new Promise(r => { release = r; });
    vs.window.createWebviewPanel = () => ({ webview: { html: '', options: {}, cspSource: 'x', asWebviewUri: u => u, onDidReceiveMessage: fn => { vs.onMsg = fn; return { dispose() {} }; }, postMessage: m => { posted.push(m); return Promise.resolve(true); } },
      onDidDispose: () => ({ dispose() {} }), reveal() {}, iconPath: null });
    const [page] = loadWith(vs, ['../releasePage']);
    const ui = { onChange() {}, snapshot: async () => ({}), act: async n => { if (n === 'slow') await gate; }, openById: async () => {} };
    page.activate({ subscriptions: { push() {} }, extensionUri: vs.Uri.file(os.tmpdir()), workspaceState: { get: () => null, update: async () => {} } }, ui, (id, fn) => { vs.registered[id] = fn; });
    await vs.registered['cmr.page.open']();
    await vs.onMsg({ type: 'tool', id: 'workbench.action.files.delete' });
    await vs.onMsg({ type: 'tool', id: 'cmr.validate.run' });
    await vs.onMsg({ type: 'tool', id: 'workbench.action.openSettings' });
    assert.deepStrictEqual(vs.log.commands.map(c => c[0]).filter(c => /^cmr|^workbench/.test(c)), ['workbench.action.openSettings'], 'a command the page does not use is not run - 6.0: cmr.validate.run is gone');
    posted = [];
    const slow = vs.onMsg({ type: 'act', name: 'slow' });
    await vs.onMsg({ type: 'act', name: 'quick' });
    assert.ok(!posted.some(m => m.type === 'busy' && m.on === false), 'still busy while the slow one runs');
    release(); await slow;
    assert.ok(posted.some(m => m.type === 'busy' && m.on === false), 'and not after');
  });

  ok('one Copado action at a time: a second click while one runs is told so; an expired login while following a deployment shows on the tab', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cra one '));
    const api = require('./fixtures/failed-org').failedOrg();
    const vs = fakeCode(root, {});
    const [ui] = loadWith(vs, ['../promotionUi']);
    let loginOk = true;
    ui.activate({ subscriptions: { push() {} }, workspaceState: { get: (k, d) => d, update: async () => {} } }, {
      output: { appendLine() {} }, rc: () => ({ copadoOrg: 'copado', sfPath: 'sf', environmentOrgs: {} }), cmd: (id, fn) => { vs.registered[id] = fn; },
      requireTrust() {}, projectRoot: () => root, apiVersion: async () => '62.0', copadoApi: () => { if (!loginOk) throw new Error('Your Salesforce session expired - log in again with sf org login web'); return api; },
      deps: { storageDir: async sub => vs.Uri.file(path.join(root, '.copado', sub)), startSession: async () => {} },
      orgList: async () => [], credentialsFor: async () => [], orgForEnvironment: async () => null, runBranchCheck: async () => {}, validatePromotionBranch: async () => {},
      onValidation: () => ({ dispose() {} }), validationStatus: () => null, readinessReport: async () => {}, sfcli: { openPath: async () => {} }
    });
    const realTimeout = global.setTimeout;
    global.setTimeout = () => 0;
    try {
      // two opens at once: the second is told to wait, the first finishes
      const first = ui.act('open', { ref: 'P0042' });
      await ui.act('open', { ref: 'P0042' });
      assert.ok(vs.log.info.some(m => m === 'Still busy with opening the promotion.'), 'told so - with Cancel it');
      await first;
      assert.strictEqual((await ui.snapshot()).current.promotion.name, 'P0042');
      // the login runs out while following Copado's deployment: said on the tab, nothing thrown away
      loginOk = false;
      await ui.act('jobs', {});
      const j = (await ui.snapshot()).current.jobs;
      assert.ok(j && /session expired/.test(j.error) && !('watching' in j), JSON.stringify(j));
    } finally { global.setTimeout = realTimeout; await ui.act('stopWatch', {}); rmTree(root); }
  });

  section('3.2.0: simpler words');

  ok('results say "Validated successfully" or "Validation failed" - never "it would deploy" - in the page, notifications and logs', () => {
    const root = path.join(__dirname, '..');
    const said = ['media/page.js', 'release.js', 'promotionUi.js', 'extension.js'].map(f => [f, fs.readFileSync(path.join(root, f), 'utf8')]);
    const strings = ([f, src]) => [...src.matchAll(/'((?:[^'\\\n]|\\.)*)'/g)].map(m => [f, m[1]]);
    const left = said.flatMap(strings).filter(([, t]) => /would (not )?deploy/i.test(t));
    assert.deepStrictEqual(left, [], 'no "would deploy" left in what you read');
    const page = fs.readFileSync(path.join(root, 'media', 'page.js'), 'utf8');
    for (const w of ['Validated successfully', 'Validation failed', 'Validate again', 'Open file']) assert.ok(page.includes("'" + w) || page.includes(w + "'"), w);
  });

  section('3.3.0: XML compared element by element');

  // generic look-alikes of real metadata shapes - no names from any org
  const XC = () => require('../src/core/xml/xmlCompare');
  const kindsOf = r => r.list.map(c => [c.kind, c.bStart + 1, c.label || (c.added[0] || c.removed[0] || '').trim()]);
  const fieldBlock = (beh, f, id) => '        <itemInstances>\n            <fieldInstance>\n                <fieldInstanceProperties>\n                    <name>uiBehavior</name>\n                    <value>' + beh + '</value>\n                </fieldInstanceProperties>\n                <fieldItem>Record.' + f + '</fieldItem>\n                <identifier>Record' + id + '</identifier>\n            </fieldInstance>\n        </itemInstances>\n';
  const flexi = body => '<?xml version="1.0" encoding="UTF-8"?>\n<FlexiPage xmlns="http://soap.sforce.com/2006/04/metadata">\n    <flexiPageRegions>\n' + body + '        <name>main</name>\n    </flexiPageRegions>\n</FlexiPage>\n';
  /** Every change's action, applied to your resolution, must leave well-formed XML. */
  const actionsKeepXml = (mine, r) => {
    const W = require('../src/core/copado/promotionWork'), X = require('../src/core/xml/xmlParser');
    for (const c of r.list) {
      if (!c.undo) continue;
      const lines = mine.split(/(?<=\n)/);
      const at = lines.slice(c.undo.bStart, c.undo.bEnd).map(l => l.replace(/\r?\n$/, ''));
      assert.deepStrictEqual(at, c.undo.expect, 'the action finds its lines: ' + c.label);
      const after = lines.slice(0, c.undo.bStart).join('') + c.undo.insert + lines.slice(c.undo.bEnd).join('');
      assert.strictEqual(W.wellFormed(after, X), null, 'well-formed after "' + c.kind + ' ' + c.label + '"');
    }
  };

  ok('a deleted block is one change, where it was - not its lines paired with the next block\u2019s', () => {
    const T = flexi(fieldBlock('none', 'Team__c', 'Team_cField') + fieldBlock('readonly', 'Region__c', 'Region_cField') + fieldBlock('readonly', 'Data_App__c', 'Data_App_cField'));
    const mine = flexi(fieldBlock('none', 'Team__c', 'Team_cField') + fieldBlock('readonly', 'Data_App__c', 'Data_App_cField'));
    const r = XC().compare(T, T, mine, { type: 'FlexiPage' });
    assert.deepStrictEqual(kindsOf(r), [['removed', 14, 'fieldInstance RecordRegion_cField (10 lines)']]);
    assert.ok(require('../src/core/xml/linediff').changes(T, mine).length > 1, 'the line comparison splits it - which is why');
    actionsKeepXml(mine, r);
    const back = mine.split(/(?<=\n)/); back.splice(r.list[0].undo.bStart, 0, r.list[0].undo.insert);
    assert.strictEqual(back.join(''), T, 'Restore puts the block back exactly');
  });

  ok('a value changed in a property is one change, named by the property - and from the feature or yours', () => {
    const T = flexi(fieldBlock('none', 'Team__c', 'Team_cField') + fieldBlock('readonly', 'Region__c', 'Region_cField'));
    const F = flexi(fieldBlock('required', 'Team__c', 'Team_cField') + fieldBlock('readonly', 'Region__c', 'Region_cField'));
    assert.deepStrictEqual(kindsOf(XC().compare(T, F, F, { type: 'FlexiPage' })), [['changed-feature', 8, 'uiBehavior: none \u2192 required']]);
    const mine = F.replace('<value>required</value>', '<value>edit</value>');
    assert.deepStrictEqual(kindsOf(XC().compare(T, F, mine, { type: 'FlexiPage' })), [['changed-own', 8, 'uiBehavior: none \u2192 edit']]);
    actionsKeepXml(mine, XC().compare(T, F, mine, { type: 'FlexiPage' }));
  });

  ok('what the feature added and you left out is marked where it would go; kept, it is from the feature', () => {
    const T = flexi(fieldBlock('none', 'Team__c', 'Team_cField') + fieldBlock('readonly', 'Region__c', 'Region_cField'));
    const F = flexi(fieldBlock('none', 'Team__c', 'Team_cField') + fieldBlock('readonly', 'Region__c', 'Region_cField') + fieldBlock('edit', 'New__c', 'New_cField'));
    const r = XC().compare(T, F, T, { type: 'FlexiPage' });
    assert.deepStrictEqual(kindsOf(r), [['dropped', 24, 'fieldInstance RecordNew_cField (10 lines)']]);
    actionsKeepXml(T, r);
    assert.deepStrictEqual(kindsOf(XC().compare(T, F, F, { type: 'FlexiPage' })), [['feature', 24, 'fieldInstance RecordNew_cField (10 lines)']]);
  });

  ok('lists whose order is their meaning - layout columns, flow conditions - are matched in order, identical ones first', () => {
    const col = items => '            <layoutColumns>\n' + items.map(f => '                <layoutItems>\n                    <behavior>Edit</behavior>\n                    <field>' + f + '</field>\n                </layoutItems>\n').join('') + '            </layoutColumns>\n';
    const layout = (c1, c2) => '<Layout xmlns="http://soap.sforce.com/2006/04/metadata">\n    <layoutSections>\n        <label>Information</label>\n' + col(c1) + col(c2) + '    </layoutSections>\n</Layout>\n';
    const mine = layout(['Name'], ['Owner', 'Phone']);
    const r = XC().compare(layout(['Name', 'Phone'], ['Owner']), null, mine, { type: 'Layout' });
    assert.deepStrictEqual(kindsOf(r), [['removed', 9, 'layoutItems Phone (4 lines)'], ['own', 15, 'layoutItems Phone (4 lines)']], 'a column of one item is still a column, not that item');
    actionsKeepXml(mine, r);
    const cond = (l, v) => '            <conditions>\n                <leftValueReference>' + l + '</leftValueReference>\n                <operator>EqualTo</operator>\n                <rightValue>\n                    <stringValue>' + v + '</stringValue>\n                </rightValue>\n            </conditions>\n';
    const flow = cs => '<Flow xmlns="http://soap.sforce.com/2006/04/metadata">\n    <decisions>\n        <name>Check</name>\n        <rules>\n            <name>Yes</name>\n' + cs.join('') + '        </rules>\n    </decisions>\n</Flow>\n';
    const fm = flow([cond('$Record.A', '1'), cond('$Record.B', '2'), cond('$Record.C', '3')]);
    const fr = XC().compare(flow([cond('$Record.A', '1'), cond('$Record.C', '3')]), null, fm, { type: 'Flow' });
    assert.deepStrictEqual(kindsOf(fr), [['own', 13, 'conditions (7 lines)']], 'a condition inserted in the middle is one added condition');
    actionsKeepXml(fm, fr);
  });

  ok('long text inside one element - a formula, a JSON schema - is compared line by line within it', () => {
    const vr = f => '<ValidationRule xmlns="http://soap.sforce.com/2006/04/metadata">\n    <fullName>Rule_1</fullName>\n    <errorConditionFormula>AND(\n  NOT(ISNEW()),\n  ' + f + '\n)</errorConditionFormula>\n</ValidationRule>\n';
    const r = XC().compare(vr('ISCHANGED(Stage__c)'), null, vr('ISCHANGED(Scenario__c)'), { type: 'ValidationRule' });
    assert.deepStrictEqual(r.list.map(c => [c.kind, c.bStart + 1, c.added[0].trim(), c.context]), [['changed-own', 5, 'ISCHANGED(Scenario__c)', 'in errorConditionFormula']]);
    const schema = extra => '<ExternalServiceRegistration xmlns="http://soap.sforce.com/2006/04/metadata">\n    <label>Ctx</label>\n    <schema>{\n  &quot;type&quot;:&quot;object&quot;,\n  &quot;properties&quot;:{\n    &quot;id&quot;:{&quot;type&quot;:&quot;string&quot;},\n' + extra + '    &quot;name&quot;:{&quot;type&quot;:&quot;string&quot;}\n  }\n}</schema>\n</ExternalServiceRegistration>\n';
    const sf = schema('    &quot;region&quot;:{&quot;type&quot;:&quot;string&quot;},\n');
    const sr = XC().compare(schema(''), sf, sf, { type: 'ExternalServiceRegistration' });
    assert.deepStrictEqual(sr.list.map(c => [c.kind, c.bStart + 1, c.context]), [['feature', 7, 'in schema']], 'one line of a long schema, from the feature');
    assert.deepStrictEqual(XC().compare(sf, sf, sf.replace('  }\n}', '  }   \n}'), { type: 'ExternalServiceRegistration' }).list, [], 'spaces only: not a change');
    actionsKeepXml(sf, sr);
  });

  ok('keyed entries are matched by their key - a permission set\u2019s field permission, named by its field; quick on a big file', () => {
    const fp = (f, e) => '    <fieldPermissions>\n        <editable>' + e + '</editable>\n        <field>' + f + '</field>\n        <readable>true</readable>\n    </fieldPermissions>\n';
    const ps = n => '<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">\n' + Array.from({ length: n }, (_, i) => fp('Account.F' + i + '__c', 'true')).join('') + '</PermissionSet>\n';
    const big = ps(3600), mine = big.replace(/(<editable>)true(<\/editable>\n        <field>Account\.F7__c<)/, '$1false$2');
    const t0 = Date.now();
    const r = XC().compare(big, big, mine, { type: 'PermissionSet' });
    const ms = Date.now() - t0;
    assert.deepStrictEqual(kindsOf(r), [['changed-own', 38, 'Account.F7__c editable: true \u2192 false']]);
    assert.ok(ms < 3000, big.split('\n').length + ' lines compared in ' + ms + ' ms');
    // a value that is the entry's own key is not said twice
    const rl = '<Layout xmlns="http://soap.sforce.com/2006/04/metadata">\n    <relatedLists>\n        <relatedList>Quote.Account__c</relatedList>\n    </relatedLists>\n</Layout>\n';
    assert.deepStrictEqual(kindsOf(XC().compare(rl, null, rl.replace('Quote.Account__c', 'Quote.Opportunity__c'), { type: 'Layout' })), [['changed-own', 3, 'relatedList: Quote.Account__c \u2192 Quote.Opportunity__c']]);
  });

  ok('while your resolution is not valid XML the comparison holds', () => {
    const T = flexi(fieldBlock('none', 'Team__c', 'Team_cField'));
    assert.deepStrictEqual(XC().compare(T, T, T.replace('</fieldInstance>', ''), { type: 'FlexiPage' }), { hold: true, list: [], counts: {} });
  });

  section('3.4.0: the merge editor - our own panel, lined up element by element');

  const MA = () => require('../src/core/merge/mergeAlign');
  const fBlock = (beh, f, id) => '        <itemInstances>\n            <fieldInstance>\n                <fieldInstanceProperties>\n                    <name>uiBehavior</name>\n                    <value>' + beh + '</value>\n                </fieldInstanceProperties>\n                <fieldItem>Record.' + f + '</fieldItem>\n                <identifier>Record' + id + '</identifier>\n            </fieldInstance>\n        </itemInstances>\n';
  const fPage = body => '<?xml version="1.0" encoding="UTF-8"?>\n<FlexiPage xmlns="http://soap.sforce.com/2006/04/metadata">\n    <flexiPageRegions>\n' + body + '        <name>main</name>\n    </flexiPageRegions>\n</FlexiPage>\n';
  const TEAMb = (b = 'none') => fBlock(b, 'Team__c', 'Team_cField'), REGb = fBlock('readonly', 'Region__c', 'Region_cField'), APPb = fBlock('readonly', 'Data_App__c', 'Data_App_cField'), OWNb = fBlock('edit', 'Owner__c', 'Owner_cField');
  const T4 = fPage(TEAMb() + REGb + APPb + OWNb);
  /** Applies a button's line edits the way the page does: all at once, each only if its lines are still what was marked. */
  const applyOps = (text, ops) => {
    const L = text.split(/(?<=\n)/);
    for (const o of ops) assert.deepStrictEqual(L.slice(o.b0, o.b1).map(l => l.replace(/\r?\n$/, '')), o.expect, 'the lines are still what was marked');
    for (const o of [...ops].sort((p, q) => q.b0 - p.b0)) L.splice(o.b0, o.b1 - o.b0, ...(o.insert ? o.insert.split(/(?<=\n)/) : []));
    return L.join('');
  };
  /** The pieces cover your resolution - every line once, in order - and the left pane is their target lines. */
  const covers = (r, mine) => {
    assert.ok(r.ok, 'the pieces cover every line');
    let b = 0; for (const p of r.pieces) { assert.strictEqual(p.b0, b); b = p.b1; }
    assert.strictEqual(b, mine.split(/(?<=\n)/).length);
    assert.strictEqual(r.left, r.pieces.map(p => (p.left || []).join('')).join(''));
  };

  ok('a block moved and nothing else: removed from its place, added by you at the new one - linked, the left pane the target as it is, and either half puts it back in one step', () => {
    const mine = fPage(REGb + APPb + TEAMb() + OWNb);
    const r = MA().align(T4, T4, mine, { type: 'FlexiPage' });
    covers(r, mine);
    assert.deepStrictEqual(r.moves, [], 'no moves: what it is to the file');
    const ch = r.pieces.filter(p => p.kind !== 'same');
    assert.deepStrictEqual(ch.map(p => [p.kind, p.label.replace(/ \(\d+ lines\)$/, '')]).sort(), [['own', 'fieldInstance RecordTeam_cField'], ['removed', 'fieldInstance RecordTeam_cField']], 'yours: the feature branch did not move it');
    assert.strictEqual(r.left, T4, 'the left pane is the target, in its own order');
    const rem = ch.find(p => p.kind === 'removed'), add = ch.find(p => p.kind === 'own');
    assert.ok(rem.now > 0 && add.was > 0 && rem.now === add.b0 + 1 && add.was === rem.b0 + 1, 'linked: "now at line", "from line"');
    assert.strictEqual(applyOps(mine, rem.undo), T4, 'Restore: back, and the copy gone');
    assert.strictEqual(applyOps(mine, add.undo), T4, 'Undo: the same');
  });

  ok('moved and edited: removed from its place, added by you at the new one - not linked, as it is not the same - and undoing both gives the target', () => {
    const mine = fPage(REGb + TEAMb('required') + APPb + OWNb);
    const r = MA().align(T4, T4, mine, { type: 'FlexiPage' });
    covers(r, mine);
    const ch = r.pieces.filter(p => p.kind !== 'same');
    assert.deepStrictEqual(ch.map(p => p.kind).sort(), ['own', 'removed']);
    assert.ok(ch.every(p => p.now == null && p.was == null), 'not linked: it changed');
    const add = ch.find(p => p.kind === 'own');
    const once = applyOps(mine, add.undo);
    const r2 = MA().align(T4, T4, once, { type: 'FlexiPage' });
    assert.strictEqual(applyOps(once, r2.pieces.find(p => p.kind === 'removed').undo), T4);
  });

  ok('removed and left out: no lines on your side, the target\u2019s and the feature\u2019s shown where they were; Restore and Add it back put them back exactly', () => {
    const F = fPage(TEAMb() + REGb + APPb + OWNb + fBlock('edit', 'New__c', 'New_cField'));
    const mine = fPage(TEAMb() + REGb + APPb);
    const r = MA().align(T4, F, mine, { type: 'FlexiPage' });
    covers(r, mine);
    const gone = r.pieces.filter(p => p.kind !== 'same');
    assert.deepStrictEqual(gone.map(p => [p.kind, p.label, p.b1 - p.b0, (p.ghost || []).length]), [['removed', 'fieldInstance RecordOwner_cField (10 lines)', 0, 10], ['dropped', 'fieldInstance RecordNew_cField (10 lines)', 0, 10]]);
    assert.strictEqual(applyOps(mine, gone[0].undo), T4, 'Restore');
    assert.strictEqual(applyOps(mine, gone[1].undo), fPage(TEAMb() + REGb + APPb + fBlock('edit', 'New__c', 'New_cField')), 'Add it back');
    const kept = MA().align(T4, F, F, { type: 'FlexiPage' });
    assert.deepStrictEqual(kept.pieces.filter(p => p.kind !== 'same').map(p => p.kind), ['feature'], 'kept, it is from the feature');
  });

  ok('where order does not matter - a permission set\u2019s entries - a reorder is no move; literal order compares the target as it is; invalid XML holds', () => {
    const fp = f => '    <fieldPermissions>\n        <editable>true</editable>\n        <field>' + f + '</field>\n        <readable>true</readable>\n    </fieldPermissions>\n';
    const ps = fs_ => '<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">\n' + fs_.map(fp).join('') + '</PermissionSet>\n';
    const A = ps(['Account.A__c', 'Account.B__c', 'Account.C__c']), B = ps(['Account.C__c', 'Account.A__c', 'Account.B__c']);
    const r = MA().align(A, A, B, { type: 'PermissionSet' });
    covers(r, B);
    assert.deepStrictEqual([r.moves.length, r.pieces.filter(p => p.kind !== 'same').length], [0, 0]);
    const mine = fPage(REGb + APPb + TEAMb() + OWNb);
    const lit = MA().align(T4, T4, mine, { type: 'FlexiPage', mode: 'literal' });
    covers(lit, mine);
    assert.strictEqual(lit.left, T4, 'literal order: the target as it is');
    assert.ok(lit.pieces.some(p => p.kind !== 'same') && !lit.moves.length);
    assert.deepStrictEqual(MA().align(T4, T4, mine.replace('</fieldInstance>', ''), { type: 'FlexiPage' }), { hold: true });
  });

  ok('long text inside one element is lined up line by line; text that is not XML is compared by lines', () => {
    const vr = f => '<ValidationRule xmlns="http://soap.sforce.com/2006/04/metadata">\n    <fullName>Rule_1</fullName>\n    <errorConditionFormula>AND(\n  NOT(ISNEW()),\n  ' + f + '\n)</errorConditionFormula>\n</ValidationRule>\n';
    const mine = vr('ISCHANGED(Scenario__c)');
    const r = MA().align(vr('ISCHANGED(Stage__c)'), null, mine, { type: 'ValidationRule' });
    covers(r, mine);
    assert.deepStrictEqual(r.pieces.filter(p => p.kind !== 'same').map(p => [p.kind, p.b0 + 1, p.label, p.context]), [['changed-own', 5, 'ISCHANGED(Scenario__c)', 'in errorConditionFormula']]);
    const code = 'a\nb\nc\n';
    const c = MA().align(code, code, 'a\nB\nc\n', {});
    assert.strictEqual(c.mode, 'literal'); covers(c, 'a\nB\nc\n');
  });

  ok('Review in merge opens the merge editor: its own panel under a strict content policy, the pieces sent to it, compared again as you type; Save keeps it open, Save and close applies', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cra me '));
    try {
      const put = (n, t) => { const f = path.join(root, n); fs.writeFileSync(f, t); return f; };
      const T = '<?xml version="1.0" encoding="UTF-8"?>\n<Layout xmlns="http://soap.sforce.com/2006/04/metadata">\n    <relatedLists>\n        <fields>OPPORTUNITY.NAME</fields>\n        <fields>QUOTE.TOTALPRICE</fields>\n        <relatedList>Quote.Account__c</relatedList>\n    </relatedLists>\n</Layout>\n';
      const target = put('target.layout-meta.xml', T);
      const incoming = put('feature.layout-meta.xml', T.replace('<fields>QUOTE.TOTALPRICE</fields>\n', '<fields>QUOTE.TOTALPRICE</fields>\n        <fields>QUOTE.SUBTOTAL</fields>\n'));
      const resolved = put('resolved.layout-meta.xml', '');
      const mv = await realMergeView(root, {});
      const { vs } = mv;
      let applied = 0;
      const start = () => mv.deps().startSession(vs.Uri.file(target), vs.Uri.file(incoming), null, { labels: { target: 'Target branch (HEAD)', incoming: 'Feature branch', merged: 'Your resolution (editable)' },
        applyToUri: vs.Uri.file(resolved), applyOnSave: true, openAfterApply: false, theirs: 'the feature branch', onApplied: () => { applied++; } });
      await start();
      assert.strictEqual(mv.webviews.length, 1, 'the merge editor opened');
      assert.ok(!vs.log.commands.some(c => c[0] === 'vscode.diff'), 'in place of VS Code\u2019s diff view');
      assert.ok(!vs.log.commands.some(c => c[0] === 'setContext' && c[1] === 'cmr.activeMerge' && c[2] === true), 'the side bar\u2019s Merge view and its commands stay hidden: the panel is the one place for this merge');
      const w = mv.webviews[0];
      assert.strictEqual(w.title, 'Merge \u00b7 target.layout-meta.xml');
      const html = w.panel.webview.html;
      const policy = /Content-Security-Policy" content="([^"]+)"/.exec(html)[1];
      assert.ok(/default-src 'none'/.test(policy) && /script-src vscode-resource: 'nonce-[A-Za-z0-9]{24,}'/.test(policy) && !/unsafe-eval/.test(policy), policy);
      assert.ok(/monaco\/vs\/loader\.js/.test(html) && /merge\.js/.test(html) && /data-vs="vscode-resource:[^"]*monaco\/vs"/.test(html));
      await w.send({ type: 'ready' });
      const init = w.last('init');
      assert.ok(init && init.text.includes('QUOTE.SUBTOTAL'), 'it opens on the suggestion');
      assert.deepStrictEqual(init.marks.pieces.filter(p => p.kind !== 'same').map(p => [p.kind, p.label]), [['feature', 'fields QUOTE.SUBTOTAL']]);
      assert.deepStrictEqual([init.labels.target, init.theirs], ['Target branch (HEAD)', 'the feature branch']);
      assert.strictEqual(init.applyOnly, false, 'a promotion\u2019s merge saves as your resolution as you go');
      // you take the total out: compared again, with Restore
      const mine = init.text.replace('        <fields>QUOTE.TOTALPRICE</fields>\n', '');
      await w.send({ type: 'text', seq: 1, text: mine });
      const marks = w.last('marks');
      assert.strictEqual(marks.seq, 1);
      assert.deepStrictEqual(marks.marks.pieces.filter(p => p.kind !== 'same').map(p => [p.kind, p.label]), [['removed', 'fields QUOTE.TOTALPRICE'], ['feature', 'fields QUOTE.SUBTOTAL']]);
      assert.strictEqual(applyOps(mine, marks.marks.pieces.find(p => p.kind === 'removed').undo), init.text, 'Restore');
      await w.send({ type: 'text', seq: 2, text: mine.replace('</relatedLists>', '') });
      const held = w.last('marks');
      assert.deepStrictEqual([held.seq, held.hold, held.xmlError && held.xmlError.line > 0, typeof (held.xmlError && held.xmlError.message)], [2, true, true, 'string'], 'not valid XML: the marks hold, and it says where');
      await w.send({ type: 'dirty', dirty: true });
      assert.strictEqual(w.title, '\u25cf Merge \u00b7 target.layout-meta.xml', 'unsaved');
      // Save: your resolution written, the promotion told, the panel still open
      await w.send({ type: 'save', close: false, text: mine });
      assert.strictEqual(fs.readFileSync(resolved, 'utf8'), mine);
      assert.strictEqual(applied, 1);
      assert.deepStrictEqual([w.last('saved').ok, w.last('saved').message, w.disposed], [true, 'Saved as your resolution', false]);
      // the side bar's reveal reaches the panel
      // Save and close: applied, and the merge ends with its panel
      await w.send({ type: 'save', close: true, text: mine });
      assert.ok(w.disposed, 'closed');
      assert.strictEqual(fs.readFileSync(resolved, 'utf8'), mine);
      assert.strictEqual(applied, 2);
      // Discard: nothing written; closing the tab ends the merge too
      await start();
      const w2 = mv.webviews[1];
      await w2.send({ type: 'ready' });
      // discarding asks first
      vs.answers.warn.push({ re: /^Discard this merge\?/, v: 'Discard' });
      await w2.send({ type: 'discard' });
      assert.ok(w2.disposed);
      assert.strictEqual(fs.readFileSync(resolved, 'utf8'), mine, 'discarding writes nothing');
      // a plain merge: applied into the target once, as before - not saved as you go
      await mv.deps().startSession(vs.Uri.file(target), vs.Uri.file(incoming), null, {});
      const wp = mv.webviews[2];
      await wp.send({ type: 'ready' });
      assert.strictEqual(wp.last('init').applyOnly, true);
      wp.panel.dispose();
      await start();
      const w3 = mv.webviews[3];
      w3.panel.dispose();
      await start();
      assert.strictEqual(mv.webviews.length, 5, 'a closed panel ended its merge: the next one opens');
    } finally { rmTree(root); }
  });

  section('3.5.0: nothing merged behind your back - what the feature branch removed is shown');

  // the highlights panel's actions: the target has five, the feature branch removed two
  const hAct = (v, rule) => '                        <valueListItems>\n                            <value>' + v + '</value>\n' + (rule ? '                            <visibilityRule>\n                                <criteria>\n                                    <leftValue>{!Record.IsClosed}</leftValue>\n                                    <operator>EQUAL</operator>\n                                    <rightValue>false</rightValue>\n                                </criteria>\n                            </visibilityRule>\n' : '') + '                        </valueListItems>\n';
  const hPage = (acts, beh) => '<?xml version="1.0" encoding="UTF-8"?>\n<FlexiPage xmlns="http://soap.sforce.com/2006/04/metadata">\n    <flexiPageRegions>\n        <itemInstances>\n            <componentInstance>\n                <componentInstanceProperties>\n                    <name>actionNames</name>\n                    <valueList>\n' + acts.map(x => hAct(x[0], x[1])).join('') + '                    </valueList>\n                </componentInstanceProperties>\n                <componentInstanceProperties>\n                    <name>uiBehavior</name>\n                    <value>' + (beh || 'none') + '</value>\n                </componentInstanceProperties>\n                <componentName>force:highlightsPanel</componentName>\n                <identifier>force_highlightsPanel</identifier>\n            </componentInstance>\n        </itemInstances>\n        <name>header</name>\n    </flexiPageRegions>\n</FlexiPage>\n';
  const HT = hPage([['Edit'], ['NewCase', true], ['LogACall', true], ['Delete'], ['Clone']]), HF = hPage([['Edit'], ['Delete'], ['Clone']]);
  const engine = (t, f) => require('../src/core/merge/mergeJob').runMergeJob({ targetText: t, incomingText: f, ancestorText: null, merge: { dedupe: true, keep: 'first', keepTarget: [], winner: 'incoming' },
    format: { indent: 4, indentChar: ' ', eol: '\n', elementOrder: 'preserve', sortCollections: false, typeOrder: {}, leadingElements: {} }, normalize: true, rules: { enable: false } });

  ok('a page component the feature branch changed is merged inside it, matched by its identifier - never added a second time', () => {
    const job = engine(HT, HF);
    assert.strictEqual((job.mergedText.match(/<identifier>force_highlightsPanel</g) || []).length, 1, 'one highlights panel');
    assert.ok(/NewCase/.test(job.mergedText) && /LogACall/.test(job.mergedText), 'merging keeps what the target has - which is why it is marked');
  });

  ok('what the feature branch does not have, still in your resolution, is marked where order matters - Remove gives the feature branch\u2019s version', () => {
    const job = engine(HT, HF);
    let r = MA().align(job.targetText, job.incomingText, job.mergedText, { type: 'FlexiPage' });
    assert.deepStrictEqual(r.pieces.filter(p => p.kind !== 'same').map(p => [p.kind, p.label]), [['kept', 'valueListItems NewCase (10 lines)'], ['kept', 'valueListItems LogACall (10 lines)']]);
    assert.strictEqual(r.counts.kept, 2);
    let t = job.mergedText;
    for (let i = 0; i < 2; i++) { r = MA().align(job.targetText, job.incomingText, t, { type: 'FlexiPage' }); t = applyOps(t, r.pieces.find(p => p.kind === 'kept').undo); }
    assert.strictEqual(t, job.incomingText);
    // started from the feature branch: the target's two, not in it, struck through with Restore
    const ff = MA().align(job.targetText, job.incomingText, job.incomingText, { type: 'FlexiPage' });
    assert.deepStrictEqual(ff.pieces.filter(p => p.kind !== 'same').map(p => [p.kind, !!p.notInFeature]), [['removed', true], ['removed', true]]);
  });

  ok('a value the feature branch changed, where you have the target\u2019s, is marked - Use feature gives it', () => {
    const F = hPage([['Edit'], ['NewCase', true], ['LogACall', true], ['Delete'], ['Clone']], 'required');
    const r = MA().align(HT, F, HT, { type: 'FlexiPage' });
    const d = r.pieces.filter(p => p.kind !== 'same');
    assert.deepStrictEqual(d.map(p => [p.kind, p.label]), [['differs', 'uiBehavior: required (here: none)']]);
    assert.strictEqual(applyOps(HT, d[0].undo), F);
  });

  ok('where Salesforce sorts the entries itself - permission sets, profiles - an entry the feature file lacks is not marked: files are often retrieved in part', () => {
    const fp = f => '    <fieldPermissions>\n        <editable>true</editable>\n        <field>' + f + '</field>\n        <readable>true</readable>\n    </fieldPermissions>\n';
    const ps = l => '<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">\n' + l.map(fp).join('') + '</PermissionSet>\n';
    const r = MA().align(ps(['A.a', 'A.b', 'A.c']), ps(['A.a']), ps(['A.a', 'A.b', 'A.c']), { type: 'PermissionSet' });
    assert.deepStrictEqual(r.pieces.filter(p => p.kind !== 'same'), []);
  });

  ok('where your resolution starts: the merged result for permission sets, profiles, labels, translations, objects; the feature branch\u2019s file for everything else - or as set', () => {
    const { startFor } = require('../src/core/merge/mergeStart');
    // an object's own file is like any other: the feature's version - only access and translations add up
    assert.strictEqual(startFor('CustomObject', 'auto'), 'feature');
    for (const t of ['Profile', 'PermissionSet', 'MutingPermissionSet', 'CustomLabels', 'Translations', 'CustomObjectTranslation']) assert.strictEqual(startFor(t, 'auto'), 'merged', t);
    for (const t of ['FlexiPage', 'Layout', 'Flow', 'ValidationRule', 'ExpressionSetDefinitionVersion', null]) assert.strictEqual(startFor(t, 'auto'), 'feature', String(t));
    for (const k of ['feature', 'target', 'merged']) assert.strictEqual(startFor('FlexiPage', k), k);
    const pkg = require('../package.json').contributes.configuration;
    const all = Object.assign({}, ...(Array.isArray(pkg) ? pkg : [pkg]).map(c => c.properties));
    // no setting for it: a promotion starts from Copado's conflict file; this is for Branch conflicts only
    assert.strictEqual(all['cmr.merge.startFrom'], undefined);
  });

  ok('a merge of two branches\u2019 files (Branch conflicts) opens where the rule says - a page on the feature branch\u2019s file, a permission set on the merge; only where it started is sent, not every start\u2019s text', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cra sf '));
    try {
      const put = (n, t) => { const f = path.join(root, n); fs.writeFileSync(f, t); return f; };
      const mv = await realMergeView(root, {});
      const { vs } = mv;
      const open = async (name, t, f, extra) => {
        await mv.deps().startSession(vs.Uri.file(put('t-' + name, t)), vs.Uri.file(put('f-' + name, f)), null, Object.assign({ applyToUri: vs.Uri.file(put('r-' + name, '')), applyOnSave: true, openAfterApply: false, theirs: 'the feature branch' }, extra || {}));
        const w = mv.webviews[mv.webviews.length - 1];
        await w.send({ type: 'ready' });
        const init = w.last('init');
        w.panel.dispose();
        return init;
      };
      const page = await open('Case.flexipage-meta.xml', HT, HF);
      assert.strictEqual(page.start, 'feature');
      assert.ok(!/NewCase/.test(page.text), 'the feature branch\u2019s file: its removals count');
      assert.strictEqual(page.starts, undefined, 'no start to choose: their texts are not sent');
      assert.deepStrictEqual(page.marks.pieces.filter(p => p.kind !== 'same').map(p => [p.kind, !!p.notInFeature]), [['removed', true], ['removed', true]], 'the target\u2019s two shown, with Restore');
      const fp = f => '    <fieldPermissions>\n        <editable>true</editable>\n        <field>' + f + '</field>\n        <readable>true</readable>\n    </fieldPermissions>\n';
      const ps = l => '<?xml version="1.0" encoding="UTF-8"?>\n<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">\n' + l.map(fp).join('') + '</PermissionSet>\n';
      const perms = await open('Sales.permissionset-meta.xml', ps(['Account.A__c', 'Account.B__c']), ps(['Account.A__c', 'Account.C__c']));
      assert.strictEqual(perms.start, 'merged');
      assert.ok(['A__c', 'B__c', 'C__c'].every(f => perms.text.includes('Account.' + f)), 'both branches\u2019 permissions');
      // a resolution you saved before: where you left it
      const saved = await open('Saved.flexipage-meta.xml', HT, HF, { startFrom: HT.replace('Clone', 'CloneX') });
      assert.strictEqual(saved.start, 'saved');
      assert.ok(saved.text.includes('CloneX'));
    } finally { rmTree(root); }
  });

  section('3.5.2: CI on every system');

  ok('the VS Code tests find VS Code\u2019s program on macOS whatever the build names it; elsewhere, or where it is, the path stays', () => {
    const { vscodeExecutable } = require('./integration/vscodeExecutable');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cra exe '));
    try {
      const mac = path.join(root, 'Visual Studio Code.app', 'Contents', 'MacOS');
      fs.mkdirSync(mac, { recursive: true });
      const asked = path.join(mac, 'Electron');
      fs.writeFileSync(path.join(mac, 'Code'), '');
      assert.strictEqual(vscodeExecutable(asked, 'darwin'), path.join(mac, 'Code'), 'renamed: the program that is there');
      assert.strictEqual(vscodeExecutable(asked, 'linux'), asked, 'not macOS: as given');
      fs.writeFileSync(asked, '');
      assert.strictEqual(vscodeExecutable(asked, 'darwin'), asked, 'there: as given');
      fs.rmSync(asked); fs.rmSync(path.join(mac, 'Code')); fs.writeFileSync(path.join(mac, 'Something Else'), '');
      assert.strictEqual(vscodeExecutable(asked, 'darwin'), path.join(mac, 'Something Else'), 'one program: that one');
      fs.writeFileSync(path.join(mac, 'Another'), Buffer.alloc(4096));
      assert.strictEqual(vscodeExecutable(asked, 'darwin'), path.join(mac, 'Another'), 'several, none named for VS Code: the largest - the app\u2019s main program');
      fs.writeFileSync(path.join(mac, 'VSCodeHelper'), '');
      assert.strictEqual(vscodeExecutable(asked, 'darwin'), path.join(mac, 'VSCodeHelper'), 'one with Code in its name');
      assert.strictEqual(vscodeExecutable(path.join(root, 'nowhere', 'Electron'), 'darwin'), path.join(root, 'nowhere', 'Electron'));
    } finally { rmTree(root); }
  });

  ok('VS Code\u2019s user data goes in a short folder: its socket path stays under macOS\u2019s 103 characters', () => {
    const { userDataBase, userDataDir } = require('./integration/vscodeExecutable');
    // the choice, for every system - without making anything: /tmp exists only on macOS and Linux
    assert.strictEqual(userDataBase('darwin'), '/tmp', 'macOS: /tmp - its own temp folder is itself long');
    assert.strictEqual(userDataBase('win32'), os.tmpdir());
    assert.strictEqual(userDataBase('linux'), os.tmpdir());
    // the socket VS Code 1.146 opens there on macOS - versions give it a few characters more, still well under
    assert.ok(('/tmp/cra-ud-XXXXXX/1.146-main.sock').length < 104 - 20);
    // made, for the system this runs on
    const d = userDataDir();
    try {
      assert.ok(fs.existsSync(d) && path.basename(d).startsWith('cra-ud-'), d);
      assert.strictEqual(path.dirname(d), path.resolve(userDataBase()));
    } finally { rmTree(d); }
    const run = fs.readFileSync(path.join(__dirname, 'integration', 'runTest.js'), 'utf8');
    assert.ok(/'--user-data-dir=' \+ data/.test(run), 'the runner passes it to VS Code');
    assert.ok(/process\.exitCode = 1/.test(run) && !/process\.exit\(1\)/.test(run), 'a failed run still tidies up before exiting');
  });

  ok('temporary folders are removed patiently and a folder that will not go never fails a test', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cra rm '));
    fs.mkdirSync(path.join(root, 'a', 'b'), { recursive: true });
    fs.writeFileSync(path.join(root, 'a', 'b', 'f.xml'), 'x');
    rmTree(root);
    assert.ok(!fs.existsSync(root));
    rmTree(root);   // already gone: nothing to do
    const src = fs.readFileSync(path.join(__dirname, 'rmTree.js'), 'utf8');
    assert.ok(/maxRetries: 20/.test(src) && /catch \(e\)/.test(src));
    for (const f of fs.readdirSync(__dirname).filter(x => /^(smoke|helpers)\w*\.js$/.test(x))) assert.ok(!/fs\.rmSync\([^)]*recursive/.test(fs.readFileSync(path.join(__dirname, f), 'utf8')), f + ' cleans up through rmTree');
  });

  section('3.5.5: releases from CI');

  ok('a release: a push to main releases a version with no tag yet; a pushed tag must be the version; never without its notes', () => {
    const { decide, notesFor } = require('../scripts/release');
    const log = '# Changelog\n\n## 1.3.0\n\n- New thing.\n- Another.\n\n## 1.2.0\n\n- Older.\n';
    assert.deepStrictEqual(decide({ version: '1.3.0', ref: 'refs/heads/main', tags: ['v1.2.0'], changelog: log }),
      { release: true, tag: 'v1.3.0', version: '1.3.0', prerelease: false, why: 'v1.3.0 is not released yet' });
    const again = decide({ version: '1.3.0', ref: 'refs/heads/main', tags: ['v1.2.0', 'v1.3.0'], changelog: log });
    assert.deepStrictEqual([again.release, again.tag], [false, 'v1.3.0'], 'released already: a push without a new version does nothing');
    assert.strictEqual(decide({ version: '1.3.0', ref: 'refs/tags/v1.3.0', tags: ['v1.3.0'], changelog: log }).release, true, 'the tag pushed by hand');
    assert.throws(() => decide({ version: '1.3.0', ref: 'refs/tags/v1.3.1', tags: [], changelog: log }), /tag v1\.3\.1 does not match package\.json's version 1\.3\.0/);
    assert.throws(() => decide({ version: '1.4.0', ref: 'refs/heads/main', tags: [], changelog: log }), /no "## 1\.4\.0" section/);
    assert.throws(() => decide({ version: 'next', ref: 'refs/heads/main', tags: [], changelog: log }), /not a version/);
    assert.strictEqual(decide({ version: '2.0.0-beta.1', ref: 'refs/heads/main', tags: [], changelog: '## 2.0.0-beta.1\n\n- Try it.\n' }).prerelease, true);
    assert.strictEqual(notesFor(log, '1.3.0'), '- New thing.\n- Another.');
    assert.strictEqual(notesFor(log, '1.2.0'), '- Older.');
    assert.strictEqual(notesFor(log, '1.2'), null, 'the whole version, not a prefix');
    assert.strictEqual(notesFor(log.replace(/\n/g, '\r\n'), '1.2.0'), '- Older.', 'Windows line endings');
    // this repository: its version has its notes
    const pkg = require('../package.json');
    assert.ok(notesFor(fs.readFileSync(path.join(__dirname, '..', 'CHANGELOG.md'), 'utf8'), pkg.version), 'CHANGELOG.md has a section for ' + pkg.version);
  });

  ok('the release workflow: tests first - the whole test workflow - then the .vsix, the tag and the release; the test workflow runs on branches and is callable', () => {
    const wf = f => fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', f), 'utf8');
    const rel = wf('release.yml'), tst = wf('test.yml');
    assert.ok(/tags: \['v\*'\]/.test(rel) && /branches: \[main, master\]/.test(rel));
    assert.ok(/contents: write/.test(rel) && /cancel-in-progress: false/.test(rel));
    assert.ok(/uses: \.\/\.github\/workflows\/test\.yml/.test(rel), 'the release runs the whole test workflow');
    assert.ok(/needs: \[plan, test\]/.test(rel) && /if: needs\.plan\.outputs\.release == 'true'/.test(rel), 'and publishes only after it');
    for (const step of ['node scripts/release.js plan', 'npm run package', 'npm run package:check', 'node scripts/release.js notes', 'gh release create']) assert.ok(rel.includes(step), step);
    assert.ok(/workflow_call:/.test(tst) && /branches: \['\*\*'\]/.test(tst), 'callable, and not run twice for a tag');
    assert.ok(/group: test-\$\{\{ github\.workflow \}\}-\$\{\{ github\.ref \}\}/.test(tst), 'a release\u2019s tests are not cancelled by a push');
    assert.ok(!/\t/.test(rel + tst), 'YAML indented with spaces');
  });

  section('3.6.0: Hide identical');

  ok('Hide identical: the setting reaches the merge editor, and the toolbar\u2019s choice is kept in it for the next merge', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cra hide '));
    try {
      const put = (n, t) => { const f = path.join(root, n); fs.writeFileSync(f, t); return f; };
      const mv = await realMergeView(root, { 'cmr.merge.hideIdentical': true });
      const { vs } = mv;
      await mv.deps().startSession(vs.Uri.file(put('t.flexipage-meta.xml', HT)), vs.Uri.file(put('f.flexipage-meta.xml', HF)), null,
        { applyToUri: vs.Uri.file(put('r.flexipage-meta.xml', '')), applyOnSave: true, openAfterApply: false, theirs: 'the feature branch' });
      const w = mv.webviews[mv.webviews.length - 1];
      await w.send({ type: 'ready' });
      assert.strictEqual(w.last('init').hideIdentical, true, 'the setting reaches the editor');
      assert.ok(/id="viewBtn"/.test(w.panel.webview.html) && /id="viewMenu"/.test(w.panel.webview.html), 'in the toolbar\u2019s View menu');
      await w.send({ type: 'pref', hideIdentical: false });
      // 6.0 (D5): remembered, not a setting
      assert.strictEqual(mv.ctx.globalState.get('cmr.merge.hideIdentical'), false, 'kept for the next merge');
      w.panel.dispose();
      const pkg = require('../package.json');
      const all = Object.assign({}, ...pkg.contributes.configuration.map(c => c.properties));
      assert.ok(!('cmr.merge.hideIdentical' in all), 'not a setting any more');
    } finally { rmTree(root); }
  });

  section('3.7.0: names with special characters; what the stories committed');

  ok('a component whose name has special characters is found on the branch by its encoded file name - "[A] R&D Admin" is "%5BA%5D R%26D Admin" - whatever is encoded in it', async () => {
    const { buildWorkspace } = require('../src/core/repo/branchCheck');
    const files = {
      'sfdx-project.json': '{"packageDirectories":[{"path":"force-app","default":true}]}',
      'force-app/main/default/profiles/%5BA%5D R%26D System Administrator.profile-meta.xml': '<Profile/>',
      'force-app/main/default/profiles/Custom%3A Sales.profile-meta.xml': '<Profile/>',
      'force-app/main/default/profiles/Admin.profile-meta.xml': '<Profile/>',
      // something no rule in the list encodes - found by its decoded name anyway
      'force-app/main/default/profiles/Ops %7E Lead.profile-meta.xml': '<Profile/>',
      'force-app/main/default/layouts/Account-Sales %28New%29 Layout.layout-meta.xml': '<Layout/>'
    };
    let lists = 0;
    const host = { readFile: async (b, p) => files[p] != null ? Buffer.from(files[p]) : null, listFiles: async (b, f) => { lists++; return Object.keys(files).filter(p => p.startsWith(f + '/')); } };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cra bw '));
    try {
      const r = await buildWorkspace(host, 'feature/x', new Map([['Profile', ['[A] R&D System Administrator', '%5BA%5D R%26D System Administrator', 'Custom: Sales', 'Admin', 'Ops ~ Lead', 'Not There']], ['Layout', ['Account-Sales (New) Layout']]]), dir);
      assert.deepStrictEqual(r.missing, ['Profile Not There'], 'only what is not there');
      assert.deepStrictEqual(r.written.map(f => path.posix.basename(f)), ['Account-Sales %28New%29 Layout.layout-meta.xml', '%5BA%5D R%26D System Administrator.profile-meta.xml', 'Admin.profile-meta.xml', 'Custom%3A Sales.profile-meta.xml', 'Ops %7E Lead.profile-meta.xml'], 'each file once');
      assert.ok(fs.existsSync(path.join(dir, 'force-app', 'main', 'default', 'profiles', '%5BA%5D R%26D System Administrator.profile-meta.xml')), 'written under its own name');
      assert.ok(lists <= 4, 'a folder is listed once per branch and package folder, not once per component: ' + lists);
    } finally { rmTree(dir); }
    const { sourcePaths } = require('../src/core/metadata/manifest');
    assert.deepStrictEqual(sourcePaths('Profile', "[A] R&D's + Admin"), ["profiles/[A] R&D's + Admin.profile-meta.xml", 'profiles/%5BA%5D R%26D%27s %2B Admin.profile-meta.xml'], '& \u2019 and + encoded too');
  });

  ok('a file\u2019s component name is decoded - so a resolution matches the commit\u2019s component, and one not resolved yet is left out, not taken from the branch', () => {
    const W = require('../src/core/copado/promotionWork');
    assert.deepStrictEqual(W.componentOf('force-app/main/default/profiles/%5BA%5D R%26D System Administrator.profile-meta.xml'), { type: 'Profile', name: '[A] R&D System Administrator' });
    assert.deepStrictEqual(W.componentOf('force-app/main/default/layouts/Account-Sales %28New%29 Layout.layout-meta.xml'), { type: 'Layout', name: 'Account-Sales (New) Layout' });
    assert.strictEqual(W.decodeName('100% done'), '100% done', 'not encoding: as it is');
    const M = require('../src/core/metadata/manifest');
    const pkg = M.build(M.parseCommit(JSON.stringify([{ t: 'Profile', n: '%5BA%5D R%26D System Administrator', a: 'Add' }]), 'c'), {});
    assert.ok(pkg.deploy.get('Profile').has(W.componentOf('force-app/main/default/profiles/%5BA%5D R%26D System Administrator.profile-meta.xml').name), 'the file and the package name the same component');
    const rel = fs.readFileSync(path.join(__dirname, '..', 'release.js'), 'utf8');
    assert.ok(/for \(const rel of o\.exclude \|\| \[\]\) \{\s*const comp = require\('\.\/src\/core\/copado\/promotionWork'\)\.componentOf\(rel\)/.test(rel), 'the pre-check leaves out by the decoded name');
  });

  ok('what the stories committed: each component and where it stands - a conflict, resolved or not; from the branch; not on the branch', () => {
    const vs = fakeCode(os.tmpdir(), {});
    const [P] = loadWith(vs, ['../promotionUi']);
    const PRO = 'force-app/main/default/profiles/%5BA%5D R%26D System Administrator.profile-meta.xml', LAY = 'force-app/main/default/layouts/Account-Sales Layout.layout-meta.xml';
    const comps = { at: 1, source: 'promotion change list', rows: [
      { type: 'Profile', name: '[A] R&D System Administrator', action: 'Add', stories: ['US-0012345'] },
      { type: 'Layout', name: 'Account-Sales Layout', action: 'Add', stories: ['US-0012345'] },
      { type: 'ApexClass', name: 'OpsService', action: 'Add', stories: [] },
      { type: 'Profile', name: '[B] Other', action: 'Add', stories: [] }] };
    const st = { files: { [PRO]: { state: 'resolved' }, [LAY]: { state: 'review' } }, precheck: null };
    let v = P.componentsView(st, comps);
    assert.deepStrictEqual(v.rows.map(r => [r.name, r.where, r.rel]), [['[A] R&D System Administrator', 'conflict-resolved', PRO], ['Account-Sales Layout', 'conflict-open', LAY], ['OpsService', 'commit', null], ['[B] Other', 'commit', null]]);
    assert.deepStrictEqual([v.checked, v.counts], [false, { all: 4, conflicts: 2, missing: 0 }], 'no pre-check yet');
    st.precheck = { state: 'passed', files: { missing: ['Profile [B] Other'], branches: ['feature/US-0012345'] } };
    v = P.componentsView(st, comps);
    assert.deepStrictEqual(v.rows.map(r => r.where), ['conflict-resolved', 'conflict-open', 'branch', 'missing']);
    assert.deepStrictEqual([v.checked, v.branches, v.counts.missing], [true, ['feature/US-0012345'], 1]);
    assert.deepStrictEqual(P.componentsView(st, { loading: true }), { loading: true }, 'while it is read');
  });

  ok('the page\u2019s Components tab: read when first opened; filters with counts, a name filter; one line per component in columns; type groups that fold; a conflict opens its file', () => {
    const page = runPage();
    const PRO = 'force-app/main/default/profiles/%5BA%5D R%26D System Administrator.profile-meta.xml';
    const cur = { promotion: { id: 'P9', name: 'P12345', status: 'Merge Conflict', from: 'dev', to: 'qa' },
      state: { name: 'P12345', from: 'dev', to: 'qa', syncedAt: new Date().toISOString(), events: [], files: { [PRO]: { state: 'resolved', kind: 'xml', story: 'US-0012345', note: 'yours' } } },
      plan: { ready: [], held: [], last: false, revised: 0 }, canUndo: false, health: [], flagged: {}, info: null, jobs: null, components: null };
    const send = c => page.state({ copadoOrg: 'copado', recent: [], current: Object.assign({}, cur, { components: c }), validation: null });
    send(null);
    page.click({ tab: 'Components' });
    assert.ok(page.posted.some(m => m.type === 'act' && m.name === 'components'), 'read when first opened');
    const asked = page.posted.filter(m => m.name === 'components').length;
    send({ loading: true });
    assert.ok(/Reading what the stories committed/.test(page.text()));
    const rows = checked => [
      { type: 'Profile', name: '[A] R&D System Administrator', action: 'Add', stories: ['US-0012345'], where: 'conflict-resolved', rel: PRO },
      { type: 'Profile', name: '[B] Other', action: 'Add', stories: ['US-0012345'], where: checked ? 'missing' : 'commit', rel: null },
      { type: 'ApexClass', name: 'OpsService', action: 'SelectiveCommit', stories: ['US-0012346'], where: checked ? 'branch' : 'commit', rel: null },
      { type: 'Layout', name: 'Account-Sales Layout', action: 'Delete', stories: ['US-0012346'], where: 'conflict-open', rel: 'force-app/main/default/layouts/Account-Sales Layout.layout-meta.xml' }];
    send({ at: Date.now(), source: 'promotion change list', checked: false, branches: [], counts: { all: 4, conflicts: 2, missing: 0 }, rows: rows(false) });
    let t = page.text();
    assert.ok(/What the stories committed\s+4 components from promotion change list/.test(t), t.slice(0, 300));
    assert.ok(/Run Pre-check to see which components are on the stories\u2019 branches\.\s+Run Pre-check/.test(t), 'one line, with its button');
    assert.ok(/All\s+4\s+To resolve\s+1\s+Resolved\s+1\s+In the commit\s+2/.test(t) && !/On the branch/.test(t), 'filters with counts - the branch ones once a pre-check has run');
    assert.ok(/Component\s+Action\s+Story\s+Where it stands/.test(t), 'columns');
    assert.ok(/Profile\s+2\s+1 resolved/.test(t) && /Layout\s+1\s+1 to resolve/.test(t), 'each type, its count and what needs doing in it');
    assert.ok(/\[A\] R&D System Administrator\s+Add\s+US-0012345\s+Conflict \u00b7 resolved/.test(t) && /OpsService\s+Selective\s+US-0012346\s+In the commit/.test(t) && /Account-Sales Layout\s+Delete\s+US-0012346\s+Conflict \u00b7 to resolve/.test(t), t);
    assert.ok(/class="cact del">Delete/.test(page.html) && /class="cact sel">Selective/.test(page.html), 'the action as a tag');
    assert.ok(page.html.includes('class="crow opens" data-sel="' + PRO + '" data-go="Files"'), 'a conflict opens its file');
    assert.strictEqual(page.posted.filter(m => m.name === 'components').length, asked, 'read once, not on every redraw');
    send({ at: Date.now(), source: 'promotion change list', checked: true, branches: ['feature/US-0012345'], counts: { all: 4, conflicts: 2, missing: 1 }, rows: rows(true) });
    t = page.text();
    assert.ok(/On the branch\s+1\s+Not on the branch\s+1/.test(t) && /1 component was not found on feature\/US-0012345/.test(t), 'after a pre-check');
    page.click({ a: 'compFilter', v: 'open' });
    t = page.text();
    assert.ok(/Account-Sales Layout/.test(t) && !/OpsService/.test(t) && !/R&D System Administrator\s+Add/.test(t), 'filtered: to resolve');
    page.click({ a: 'compFilter', v: 'all' });
    page.click({ a: 'compFold', v: 'Profile' });
    assert.ok(!/\[B\] Other/.test(page.text()) && /class="cgrp folded"/.test(page.html), 'a type folds');
    page.click({ a: 'components' });
    assert.ok(page.posted.filter(m => m.name === 'components').length > asked, 'Read again');
  });

  section('3.8.0: the merge editor - duplicates, broken XML');

  ok('duplicates in the merge editor: found as you type with the line they repeat; only identical ones removed when the merge is prepared', () => {
    const D = require('../src/core/merge/mergeDuplicates');
    const it = v => '                        <valueListItems>\n                            <value>' + v + '</value>\n                        </valueListItems>\n';
    const pg = acts => '<?xml version="1.0" encoding="UTF-8"?>\n<FlexiPage xmlns="http://soap.sforce.com/2006/04/metadata">\n    <flexiPageRegions>\n        <itemInstances>\n            <componentInstance>\n                <componentInstanceProperties>\n                    <name>actionNames</name>\n                    <valueList>\n' + acts.map(it).join('') + '                    </valueList>\n                </componentInstanceProperties>\n                <identifier>hp</identifier>\n            </componentInstance>\n        </itemInstances>\n        <name>header</name>\n    </flexiPageRegions>\n</FlexiPage>\n';
    const t = pg(['Edit', 'Share', 'Edit']);
    assert.deepStrictEqual(D.inText(t), [{ b0: 14, b1: 17, sameAs: 9, label: 'Edit', identical: true }]);
    const d = D.dedupe(t);
    assert.strictEqual(d.text, pg(['Edit', 'Share']), 'the later copy, its whole lines');
    assert.deepStrictEqual(d.removed, ['<valueListItems><value>Edit</value></valueListItems>']);
    const fp = (f, e) => '    <fieldPermissions>\n        <editable>' + e + '</editable>\n        <field>' + f + '</field>\n        <readable>true</readable>\n    </fieldPermissions>\n';
    const ps = '<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">\n' + fp('A.x__c', 'true') + fp('A.x__c', 'false') + '</PermissionSet>\n';
    assert.strictEqual(D.inText(ps).length, 1, 'the same field twice, with different values: found');
    assert.deepStrictEqual([D.dedupe(ps).text, D.dedupe(ps).removed], [ps, []], 'and left - which to keep is your choice');
    assert.deepStrictEqual(D.inText('<a><b>'), [], 'not valid XML: nothing to say');
    // the editor's pieces: the duplicates, and where the XML breaks
    const MP = require('../src/core/merge/mergePanel');
    const m = MP.marksFor({ target: pg(['Edit', 'Share']), incoming: pg(['Edit', 'Share']), typeName: 'FlexiPage' }, t, 'order');
    assert.deepStrictEqual(m.dups.map(x => [x.b0, x.sameAs]), [[14, 9]]);
    const held = MP.marksFor({ target: t, incoming: t, typeName: 'FlexiPage' }, t.replace('</valueList>', ''), 'order');
    assert.ok(held.hold && held.xmlError.line > 0 && held.xmlError.column > 0 && /valueList/.test(held.xmlError.message), JSON.stringify(held.xmlError));
    // a duplicate removed from a start, then removed in the target too: its row says so
    const removed = new Set(d.removed);
    const two = MP.marksFor({ target: t, incoming: t, typeName: 'FlexiPage', removedDups: removed }, d.text, 'order');
    assert.deepStrictEqual(two.pieces.filter(p => p.kind !== 'same').map(p => [p.kind, !!p.dupRemoved]), [['removed', true]]);
  });

  ok('a merge that starts from a branch\u2019s file has its identical duplicates removed once, when it is prepared - and the merge editor is told how many', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cra dd '));
    try {
      const put = (n, t) => { const f = path.join(root, n); fs.writeFileSync(f, t); return f; };
      const it = v => '                        <valueListItems>\n                            <value>' + v + '</value>\n                        </valueListItems>\n';
      const pg = acts => '<?xml version="1.0" encoding="UTF-8"?>\n<FlexiPage xmlns="http://soap.sforce.com/2006/04/metadata">\n    <flexiPageRegions>\n        <itemInstances>\n            <componentInstance>\n                <componentInstanceProperties>\n                    <name>actionNames</name>\n                    <valueList>\n' + acts.map(it).join('') + '                    </valueList>\n                </componentInstanceProperties>\n                <identifier>hp</identifier>\n            </componentInstance>\n        </itemInstances>\n        <name>header</name>\n    </flexiPageRegions>\n</FlexiPage>\n';
      const mv = await realMergeView(root, {});
      await mv.deps().startSession(mv.vs.Uri.file(put('t.flexipage-meta.xml', pg(['Edit', 'Share']))), mv.vs.Uri.file(put('f.flexipage-meta.xml', pg(['Edit', 'Share', 'Clone', 'Clone']))), null,
        { applyToUri: mv.vs.Uri.file(put('r.flexipage-meta.xml', '')), applyOnSave: true, openAfterApply: false, theirs: 'the feature branch' });
      const w = mv.webviews[mv.webviews.length - 1];
      await w.send({ type: 'ready' });
      const init = w.last('init');
      assert.strictEqual(init.start, 'feature');
      assert.strictEqual((init.text.match(/<value>Clone</g) || []).length, 1, 'the feature branch\u2019s duplicate removed before you see it');
      assert.strictEqual(init.dupRemoved.feature, 1);
      assert.deepStrictEqual(init.marks.dups, [], 'nothing left to mark');
      w.panel.dispose();
    } finally { rmTree(root); }
  });

  section('3.8.0: the Manual tab');

  ok('Compare files, under Tools: two versions pasted or chosen, what each is, compared side by side; a package from a commit; shown while Copado is not connected, or always, or opened for a file', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cra man '));
    try {
      const vs = fakeCode(root, {});
      const [M] = loadWith(vs, ['../manualUi']);
      const started = [], packaged = [], pages = [];
      let org = '';
      const reg = {};
      M.activate({ subscriptions: [] }, { startSession: async (...a) => { started.push(a); }, generatePackage: async f => { packaged.push(f); },
        storageDir: async sub => vs.Uri.file(path.join(root, '.copado', sub)), copadoOrg: () => org, showPage: async nav => { pages.push(nav); } }, (id, fn) => { reg[id] = fn; });
      const T = '<?xml version="1.0" encoding="UTF-8"?>\n<Layout xmlns="http://soap.sforce.com/2006/04/metadata">\n    <fields>A</fields>\n</Layout>\n';
      assert.strictEqual(M.snapshot().show, true, 'always there, with or without Copado');
      await M.act('manual.set', { side: 'target', text: T, name: 'Account-Sales.layout-meta.xml' });
      const s1 = M.snapshot();
      assert.deepStrictEqual([s1.target.type, s1.target.lines, s1.target.valid, s1.target.head.length, s1.incoming], ['Layout', 4, true, 5, null]);
      await M.act('manual.merge');
      assert.strictEqual(started.length, 0, 'not without both versions');
      await M.act('manual.set', { side: 'incoming', text: '<Layout><fields>' });
      assert.deepStrictEqual([M.snapshot().incoming.valid, typeof M.snapshot().incoming.problem], [false, 'string'], 'not valid: said, and why');
      await M.act('manual.merge');
      assert.strictEqual(started.length, 0, 'not while one is not valid XML');
      await M.act('manual.set', { side: 'incoming', text: T.replace('<fields>A</fields>', '<fields>A</fields>\n    <fields>B</fields>') });
      await M.act('manual.swap');
      assert.ok(/B/.test(M.snapshot().target.head.join('')), 'swapped');
      await M.act('manual.swap');
      await M.act('manual.merge');
      assert.strictEqual(started.length, 1);
      const [tUri, iUri, anc, so] = started[0];
      assert.strictEqual(fs.readFileSync(tUri.fsPath, 'utf8'), T, 'the target, as pasted');
      assert.ok(/<fields>B<\/fields>/.test(fs.readFileSync(iUri.fsPath, 'utf8')));
      assert.deepStrictEqual([anc, so.manual, so.applyOnSave, path.basename(tUri.fsPath)], [null, true, false, 'Account-Sales.layout-meta.xml'], 'a manual merge: copied or saved as a file, never written over anything');
      assert.strictEqual(M.snapshot().last.type, 'Layout');
      await M.act('manual.again');
      assert.strictEqual(started.length, 2, 'Open again');
      // the same two versions: the same folder - unsaved changes can come back for exactly them
      assert.strictEqual(started[1][0].fsPath, started[0][0].fsPath);
      // new versions under the same file name: a folder of their own - an earlier merge's file is never read in their place
      const T2 = T.replace('<fields>A</fields>', '<fields>C</fields>');
      await M.act('manual.set', { side: 'target', text: T2, name: 'Account-Sales.layout-meta.xml' });
      await M.act('manual.merge');
      const [t3, i3] = started[2];
      assert.notStrictEqual(t3.fsPath, started[0][0].fsPath, 'another folder');
      assert.deepStrictEqual([path.basename(t3.fsPath), fs.readFileSync(t3.fsPath, 'utf8')], ['Account-Sales.layout-meta.xml', T2], 'the new target, exactly');
      assert.ok(/<fields>B<\/fields>/.test(fs.readFileSync(i3.fsPath, 'utf8')));
      // Clear both: the two sides at once
      await M.act('manual.clearBoth');
      assert.deepStrictEqual([M.snapshot().target, M.snapshot().incoming], [null, null]);
      // a package from a commit file
      await M.act('manual.commitSet', { text: JSON.stringify([{ t: 'ApexClass', n: 'OpsService', a: 'Add' }, { t: 'Layout', n: 'Account-Sales', a: 'Add' }]) });
      assert.strictEqual(M.snapshot().commit.components, 2);
      await M.act('manual.package');
      assert.strictEqual(packaged.length, 1);
      assert.ok(/OpsService/.test(fs.readFileSync(packaged[0][0].fsPath, 'utf8')));
      // Compare in Release Assistant: the file as the target, the tab opened whatever the setting
      const f = path.join(root, 'Case.layout-meta.xml'); fs.writeFileSync(f, T.replace('A', 'C'));
      await reg['cmr.manual.mergeWith'](vs.Uri.file(f));
      assert.deepStrictEqual([M.snapshot().target.name, pages], ['Case.layout-meta.xml', ['Manual']]);
      const pkg = require('../package.json');
      assert.ok(pkg.contributes.menus['explorer/context'].some(m => m.command === 'cmr.manual.mergeWith' && /\.xml/.test(m.when)), 'on an XML file\u2019s right-click');
      assert.strictEqual(pkg.contributes.commands.find(c => c.command === 'cmr.manual.mergeWith').title, 'Compare in Release Assistant\u2026');
    } finally { rmTree(root); }
  });

  ok('the page\u2019s Compare files, under Tools: only when shown; each version with what it is; Compare only with both valid; no banner', () => {
    const page = runPage();
    const base = { copadoOrg: '', recent: [], current: null, validation: null };
    page.state(Object.assign({}, base, { manual: { show: true } }));
    // 6.2: under Tools - always there, beside Merge files and Compare branches
    assert.ok(/data-nav="(Merge|Manual|Compare)">[^<]*<i class="ci[^"]*" aria-hidden="true"><\/i>Tools/.test(page.html) || /class="nav[^"]*" data-nav="(Merge|Manual|Compare)"/.test(page.html), 'Tools always in the tab bar');
    assert.ok(!/data-nav="Home"/.test(page.html), 'no Home tab: Promotions is the start');
    const side = (type, valid) => ({ name: 'Account.layout-meta.xml', type, lines: 412, valid, problem: valid ? null : 'Element <a> is never closed', head: ['<?xml version="1.0" encoding="UTF-8"?>', '<Layout>'] });
    page.state(Object.assign({}, base, { manual: { show: true, target: side('Layout', true), incoming: null, commit: null, last: null } }));
    page.click({ nav: 'Manual' });
    let t = page.text();
    assert.ok(/Compare two versions/.test(t) && /Target\s+the target branch\s+Layout \u00b7 412 lines \u00b7 valid/.test(t), t.slice(0, 400));
    assert.ok(page.html.includes('class="mpaste" data-side="incoming"'), 'the other side: paste here');
    assert.ok(/data-m="manual.merge" disabled/.test(page.html), 'not yet');
    assert.ok(!/isn\u2019t connected|not connected/.test(t), 'no banner');
    page.state(Object.assign({}, base, { manual: { show: true, target: side('Layout', true), incoming: side('Layout', true), commit: { name: 'commit.json', components: 3 }, last: { type: 'Layout', at: new Date().toISOString() } } }));
    t = page.text();
    assert.ok(!/data-m="manual.merge" disabled/.test(page.html) && /Last comparison\s+Layout \u00b7 just now/.test(t) && /commit\.json\s+3 components/.test(t));
    page.click({ m: 'manual.merge' });
    assert.deepStrictEqual(page.posted.pop(), { type: 'act', scope: 'manual', name: 'manual.merge', payload: {} });
    page.click({ m: 'manual.pick', side: 'incoming' });
    assert.deepStrictEqual(page.posted.pop(), { type: 'act', scope: 'manual', name: 'manual.pick', payload: { side: 'incoming' } });
    page.state(Object.assign({}, base, { manual: { show: true, target: side('Layout', false), incoming: null, commit: null, last: null } }));
    assert.ok(/not valid/.test(page.text()) && /Element <a> is never closed/.test(page.text()), 'not valid: and why');
  });

  section('3.8.2: Home - one box, recent work, tools');

  ok('the page\u2019s Promotion tab with nothing open: first; one box opens a promotion or a story; recent work; tools - Compare versions opens Compare files; set the Copado org first when there is none', () => {
    const page = runPage();
    const base = { copadoOrg: 'copado', recent: [{ name: 'P12340', status: 'Completed', from: 'int', to: 'qa', total: 2, done: 2 }], current: null, validation: null };
    page.state(Object.assign({}, base, { life: { story: {} } }));
    assert.ok(/class="nav on" data-nav="Promotions"/.test(page.html) && !/data-nav="Home"/.test(page.html), 'Promotions first - Home and Promotions are one');
    const t = page.text();
    assert.ok(/Open a promotion/.test(t) && /Recent promotions\s+P12340\s+Completed\s+int\s+qa\s+Open/.test(t) && /Tools\s+Merge two versions/.test(t) && !/Validate a deployment|Branch conflicts/.test(t) && /Compare versions/.test(t), t.slice(0, 400));
    page.click({ nav: 'Manual' });
    assert.ok(/class="nav on" data-nav="Manual"/.test(page.html) && /Compare two versions/.test(page.text()), 'Compare versions opens the Manual tab');
    page.click({ nav: 'Promotions' });
    page.click({ a: 'openRecent', ref: 'P12340' });
    assert.deepStrictEqual(page.posted.pop(), { type: 'act', name: 'open', payload: { ref: 'P12340' } }, 'opened like any promotion');
    page.state(Object.assign({}, base, { copadoOrg: '', recent: [], life: { story: {} } }));
    assert.ok(/Set the Copado org to open promotions and stories/.test(page.text()) && /Promotions you open appear here/.test(page.text()), 'not connected: what to do');
  });

  section('3.8.0: an open-source repository');

  ok('the README\u2019s badges point at the repository package.json names, and say the VS Code version it needs', () => {
    const root = path.join(__dirname, '..');
    const pkg = require('../package.json');
    const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
    const repo = /github\.com\/([^/]+\/[^/.]+)/.exec(pkg.repository.url)[1];
    // a badge in Markdown or HTML: by its name
    const badge = b => readme.includes('[![' + b + ']') || readme.includes('alt="' + b + '"');
    for (const b of ['Latest release', 'CI', 'MIT licence', 'Salesforce CLI v2']) assert.ok(badge(b), b);
    assert.ok(readme.includes('img.shields.io/github/v/release/' + repo) && readme.includes('github.com/' + repo + '/actions/workflows/test.yml/badge.svg'), 'the release and CI badges are for ' + repo);
    const min = /\^(\d+\.\d+)/.exec(pkg.engines.vscode)[1];
    assert.ok(badge('VS Code ' + min + ' or later') && /Requirements:\*\* VS Code /.test(readme) && readme.includes('VS Code ' + min + ' or later,'), 'VS Code ' + min);
    // the settings the README names are settings
    const all = Object.assign({}, ...pkg.contributes.configuration.map(c => c.properties));
    for (const k of [...readme.matchAll(/`(cmr\.[\w.]+)`/g)].map(m => m[1])) assert.ok(k in all, 'the README names a setting that does not exist: ' + k);
    // every picture it shows is there - and a picture it does not show, left in a clone, never ships
    const ship = require('../scripts/ship');
    const pics = [...ship.shown(root)];
    assert.ok(pics.length >= 5, 'the pictures it shows');
    for (const f of pics) assert.ok(fs.existsSync(path.join(root, f)), f);
    const keep = ship.keep(root);
    for (const f of fs.readdirSync(path.join(root, 'media', 'readme')).filter(f => f.endsWith('.png')).map(f => 'media/readme/' + f)) assert.strictEqual(keep(f), pics.includes(f), f + (pics.includes(f) ? ' ships' : ' is left over: it does not ship'));
    assert.deepStrictEqual([pkg.bugs.url, pkg.homepage], ['https://github.com/' + repo + '/issues', 'https://github.com/' + repo + '#readme']);
    for (const f of ['SECURITY.md', 'CONTRIBUTING.md', 'LICENSE', '.github/ISSUE_TEMPLATE/bug_report.md', '.github/ISSUE_TEMPLATE/feature_request.md', '.github/pull_request_template.md']) assert.ok(fs.existsSync(path.join(root, f)), f);
  });

  section('3.8.3: the merge editor\u2019s edges');

  ok('unsaved changes are never lost: a merge closed or replaced keeps them as a draft and offers them back; discarding or saving clears it', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cra draft '));
    try {
      const put = (n, t) => { const f = path.join(root, n); fs.writeFileSync(f, t); return f; };
      const T = '<?xml version="1.0" encoding="UTF-8"?>\n<Layout xmlns="http://soap.sforce.com/2006/04/metadata">\n    <relatedLists>\n        <fields>A</fields>\n    </relatedLists>\n</Layout>\n';
      const mv = await realMergeView(root, {});
      const { vs } = mv;
      const t = put('t.layout-meta.xml', T), f = put('f.layout-meta.xml', T.replace('<fields>A</fields>', '<fields>A</fields>\n        <fields>B</fields>')), r = put('r.layout-meta.xml', '');
      const start = () => mv.deps().startSession(vs.Uri.file(t), vs.Uri.file(f), null, { applyToUri: vs.Uri.file(r), applyOnSave: true, openAfterApply: false, theirs: 'the feature branch' });
      await start();
      let w = mv.webviews[mv.webviews.length - 1];
      await w.send({ type: 'ready' });
      const mine = w.last('init').text.replace('<fields>B</fields>', '<fields>B</fields>\n        <fields>MINE</fields>');
      await w.send({ type: 'text', seq: 1, text: mine });
      await w.send({ type: 'dirty', dirty: true });
      // the tab closed with that unsaved
      w.panel.dispose();
      await new Promise(res => setImmediate(res));
      assert.ok(vs.log.info.some(m => /unsaved changes to r\.layout-meta\.xml are kept/.test(m)), 'it says so');
      vs.answers.info.push({ re: /closed with changes you had not saved/, v: 'Restore my changes' });
      await start();
      w = mv.webviews[mv.webviews.length - 1];
      await w.send({ type: 'ready' });
      assert.strictEqual(w.last('init').text, mine, 'offered back, and restored');
      // another merge opened over it: kept again
      await w.send({ type: 'dirty', dirty: true });
      vs.answers.info.push({ re: /closed with changes you had not saved/, v: 'Start fresh' });
      await start();
      w = mv.webviews[mv.webviews.length - 1];
      await w.send({ type: 'ready' });
      assert.notStrictEqual(w.last('init').text, mine, 'start fresh: the merge as prepared');
      // discarded: nothing kept, nothing offered next time
      await w.send({ type: 'dirty', dirty: true });
      vs.answers.warn.push({ re: /^Discard this merge\?/, v: 'Discard' });
      await w.send({ type: 'discard' });
      const asked = vs.log.info.filter(m => /closed with changes you had not saved/.test(m)).length;
      await start();
      assert.strictEqual(vs.log.info.filter(m => /closed with changes you had not saved/.test(m)).length, asked, 'no draft after discarding');
      mv.webviews[mv.webviews.length - 1].panel.dispose();
    } finally { rmTree(root); }
  });

  ok('edges of the comparison: Windows line endings, an emptied file, comments between elements, identical blocks swapped, self-closing elements, CDATA, no XML declaration', () => {
    const lay = (fields, extra) => '<?xml version="1.0" encoding="UTF-8"?>\n<Layout xmlns="http://soap.sforce.com/2006/04/metadata">\n    <relatedLists>\n' + fields.map(f => '        <fields>' + f + '</fields>\n').join('') + (extra || '') + '        <relatedList>R</relatedList>\n    </relatedLists>\n</Layout>\n';
    // Windows line endings: lined up, and a button gives back exactly what was there
    const crlf = t => t.replace(/\n/g, '\r\n');
    const T1 = crlf(lay(['A', 'B', 'C'])), M1 = crlf(lay(['A', 'C']));
    const r1 = MA().align(T1, T1, M1, { type: 'Layout' });
    covers(r1, M1);
    const rm = r1.pieces.find(p => p.kind === 'removed');
    assert.ok(rm && applyOps(M1, rm.undo) === T1, 'Restore, CRLF kept');
    // an emptied file: held, and it says where
    const MP = require('../src/core/merge/mergePanel');
    const empty = MP.marksFor({ target: lay(['A']), incoming: lay(['A']), typeName: 'Layout' }, '', 'order');
    assert.ok(empty.hold && empty.xmlError, 'held: ' + JSON.stringify(empty.xmlError));
    // a comment between elements: Restore puts the block back with it, exactly
    const T3 = lay(['A', 'B'], '        <!-- kept for the sales team -->\n        <fields>C</fields>\n'), M3 = lay(['A', 'B']);
    const r3 = MA().align(T3, T3, M3, { type: 'Layout' });
    covers(r3, M3);
    assert.strictEqual(applyOps(M3, r3.pieces.find(p => p.kind === 'removed').undo), T3);
    // two identical blocks swapped: nothing moved, nothing changed
    const item = v => '        <valueListItems>\n            <value>' + v + '</value>\n        </valueListItems>\n';
    const fx = items => '<FlexiPage xmlns="http://soap.sforce.com/2006/04/metadata">\n    <flexiPageRegions>\n        <itemInstances>\n            <componentInstance>\n                <componentInstanceProperties>\n                    <name>actionNames</name>\n                    <valueList>\n' + items.map(item).join('') + '                    </valueList>\n                </componentInstanceProperties>\n                <identifier>hp</identifier>\n            </componentInstance>\n        </itemInstances>\n        <name>main</name>\n    </flexiPageRegions>\n</FlexiPage>\n';
    const r4 = MA().align(fx(['Edit', 'Share', 'Edit']), null, fx(['Edit', 'Edit', 'Share']), { type: 'FlexiPage' });
    assert.deepStrictEqual([r4.moves.length, r4.pieces.filter(p => p.kind !== 'same').map(p => p.kind).sort()], [0, ['own', 'removed']], 'one block taken out and added again - linked');
    assert.ok(r4.pieces.filter(p => p.kind !== 'same').every(p => p.now || p.was));
    // self-closing elements and attributes; a CDATA value changed; no XML declaration
    const T5 = '<CustomLabels xmlns="http://soap.sforce.com/2006/04/metadata">\n    <labels>\n        <fullName>Hello</fullName>\n        <categories/>\n        <value><![CDATA[Hi & welcome]]></value>\n    </labels>\n</CustomLabels>\n';
    const M5 = T5.replace('Hi & welcome', 'Hello & welcome');
    const r5 = MA().align(T5, T5, M5, { type: 'CustomLabels' });
    covers(r5, M5);
    const ch = r5.pieces.filter(p => p.kind !== 'same');
    assert.strictEqual(ch.length, 1, JSON.stringify(ch.map(p => [p.kind, p.label])));
    assert.strictEqual(applyOps(M5, ch[0].undo), T5, 'Use target gives the CDATA back exactly');
  });

  section('3.9.1: a page\u2019s actions and fields are their values');

  ok('an action or a field in a FlexiPage list is matched by its value: a shortened visibility rule is that rule\u2019s edit, a replaced field is one out and one in - never a move', () => {
    const crit = r => '                                <criteria>\n                                    <leftValue>{!Record.StageName}</leftValue>\n                                    <operator>EQUAL</operator>\n                                    <rightValue>' + r + '</rightValue>\n                                </criteria>\n';
    const item = (v, crits) => '                        <valueListItems>\n                            <value>' + v + '</value>\n' + (crits ? '                            <visibilityRule>\n                                <booleanFilter>1 OR 2 OR 3</booleanFilter>\n' + crits.map(crit).join('') + '                            </visibilityRule>\n' : '') + '                        </valueListItems>\n';
    const pg = items => '<FlexiPage xmlns="http://soap.sforce.com/2006/04/metadata">\n    <flexiPageRegions>\n        <itemInstances>\n            <componentInstance>\n                <componentInstanceProperties>\n                    <name>actionNames</name>\n                    <valueList>\n' + items.join('') + '                    </valueList>\n                </componentInstanceProperties>\n                <identifier>hp</identifier>\n            </componentInstance>\n        </itemInstances>\n        <name>header</name>\n    </flexiPageRegions>\n</FlexiPage>\n';
    const say = r => r.pieces.filter(p => p.kind !== 'same').map(p => [p.kind, p.label.replace(/ \(\d+ lines?\)$/, '')]);
    // the rule shortened, two actions not in the feature
    const T = pg([item('Share'), item('Early_Quote', ['1 - Qualification', '2 - Discovery', '3 - Product']), item('Clone_Without'), item('Clone_With')]);
    const M2 = pg([item('Share'), item('Early_Quote', ['1 - Qualification', '2 - Discovery'])]);
    const r2 = MA().align(T, T, M2, { type: 'FlexiPage' });
    covers(r2, M2);
    assert.deepStrictEqual(say(r2), [['removed', 'criteria: {!Record.StageName}, EQUAL, 3 - Product'], ['removed', 'valueListItems Clone_Without'], ['removed', 'valueListItems Clone_With']]);
    assert.deepStrictEqual(r2.moves, [], 'nothing moved');
    for (const p of r2.pieces.filter(x => x.kind === 'removed')) assert.ok(applyOps(M2, p.undo).length > M2.length, 'Restore puts it back');
    // a field replaced by another
    const T6 = pg([item('ORDERS.ORDER_NUMBER'), item('ORDERS.TOTAL_AMOUNT'), item('ORDERS.STATUS')]), M6 = pg([item('ORDERS.ORDER_NUMBER'), item('ORDERS.EXPIRY'), item('ORDERS.STATUS')]);
    const r6 = MA().align(T6, T6, M6, { type: 'FlexiPage' });
    assert.deepStrictEqual([say(r6), r6.moves.length], [[['removed', 'valueListItems ORDERS.TOTAL_AMOUNT'], ['own', 'valueListItems ORDERS.EXPIRY']], 0]);
    assert.strictEqual(applyOps(applyOps(M6, r6.pieces.find(p => p.kind === 'own').undo), r6.pieces.find(p => p.kind === 'removed').undo), T6, 'Undo and Restore give the target back');
    // actions reordered: one move
    const TR = pg([item('A'), item('B'), item('C')]), MR = pg([item('C'), item('A'), item('B')]);
    const rr = MA().align(TR, TR, MR, { type: 'FlexiPage' });
    assert.deepStrictEqual([rr.moves.length, rr.pieces.filter(p => p.kind !== 'same').map(p => p.kind).sort()], [0, ['own', 'removed']], 'reordered actions: one out, one in, linked');
    // the same action twice with different rules: a duplicate to decide, not removed
    const D = require('../src/core/merge/mergeDuplicates');
    const twice = pg([item('Share'), item('Share', ['1 - Qualification'])]);
    assert.deepStrictEqual([D.inText(twice).length, D.inText(twice)[0].identical, D.dedupe(twice).removed.length], [1, false, 0]);
  });

  section('3.9.2: the full width');

  ok('the page and the merge editor use the full width: VS Code\u2019s own padding on a webview\u2019s body is taken off', () => {
    for (const f of ['page.css', 'merge.css']) {
      const css = fs.readFileSync(path.join(__dirname, '..', 'media', f), 'utf8');
      const rule = /(?:^|\n)html, body \{([^}]*)\}/.exec(css);
      assert.ok(rule && /padding: 0/.test(rule[1]) && /margin: 0/.test(rule[1]), f + ': html, body { margin: 0; padding: 0 }');
    }
  });

  section('3.9.3: CI on every system');

  ok('the tests inside VS Code reach the extension\u2019s own modules through what it hands them - never by a path, which on Windows can name a second copy', async () => {
    const suite = fs.readFileSync(path.join(__dirname, 'integration', 'suite', 'extension.test.js'), 'utf8');
    assert.ok(!/require\(path\.join\([^)]*extensionPath/.test(suite), 'no module loaded by its path');
    assert.ok(/\(await vscode\.extensions\.getExtension\(ID\)\.activate\(\)\)\.manualUi/.test(suite));
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cra api '));
    try {
      const mv = await realMergeView(root, {});
      assert.ok(mv.api && typeof mv.api.manualUi.act === 'function' && typeof mv.api.manualUi.snapshot === 'function', 'activate hands over the Manual tab');
    } finally { rmTree(root); }
  });

  section('3.9.4: a clone with leftovers');

  ok('a clone still holding what the project removed: none of it ships, and npm run tidy deletes it - with git when it is a checkout', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cra tidy '));
    try {
      const put = (f, t) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), t); };
      put('scripts/removed.txt', '# removed\nquickMerge.js\nmedia/readme/banner.png\n');
      put('README.md', '![Shown](media/readme/merge-editor.png)\n');
      for (const f of ['quickMerge.js', 'media/readme/banner.png', 'media/readme/old-unlisted.png', 'media/readme/merge-editor.png', 'extension.js']) put(f, 'x');
      const ship = require('../scripts/ship');
      const keep = ship.keep(root);
      assert.deepStrictEqual(['quickMerge.js', 'media/readme/banner.png', 'media/readme/old-unlisted.png', 'media/readme/merge-editor.png', 'extension.js', 'media\\readme\\banner.png'].map(keep), [false, false, false, true, true, false]);
      assert.deepStrictEqual(ship.leftovers(root), ['media/readme/banner.png', 'media/readme/old-unlisted.png', 'quickMerge.js']);
      // tidy, in the copy: its own ship.js beside it
      put('scripts/ship.js', fs.readFileSync(path.join(__dirname, '..', 'scripts', 'ship.js'), 'utf8'));
      put('scripts/tidy.js', fs.readFileSync(path.join(__dirname, '..', 'scripts', 'tidy.js'), 'utf8'));
      const out = require('child_process').execFileSync(process.execPath, [path.join(root, 'scripts', 'tidy.js')], { encoding: 'utf8' });
      assert.ok(/3 file\(s\) removed/.test(out), out);
      assert.deepStrictEqual(['quickMerge.js', 'media/readme/banner.png', 'media/readme/old-unlisted.png', 'media/readme/merge-editor.png', 'extension.js'].map(f => fs.existsSync(path.join(root, f))), [false, false, false, true, true]);
      assert.ok(/nothing left over/.test(require('child_process').execFileSync(process.execPath, [path.join(root, 'scripts', 'tidy.js')], { encoding: 'utf8' })), 'then nothing');
    } finally { rmTree(root); }
    // this project's list names what it removed - a clone may still hold them: the package leaves them out
    const list = require('../scripts/ship').removed(path.join(__dirname, '..'));
    assert.ok(['quickMerge.js', 'treeView.js', 'src/liveMarks.js', 'media/readme/banner.png', 'media/readme/merge.png'].every(f => list.includes(f)), 'the removed files are listed');
    assert.ok(!list.some(f => /^(extension\.js|package\.json|README\.md|media\/readme\/(merge-editor|duplicates|promotion|precheck|manual|components)\.png)$/.test(f)), 'and nothing still used');
  });

  section('3.10.0: identities');

  ok('a list nothing identifies is paired by a name-like field unique on both sides - several changes at once read right; repeated values keep position', () => {
    const NS = 'xmlns="http://soap.sforce.com/2006/04/metadata"';
    const say = r => r.pieces.filter(p => p.kind !== 'same').map(p => p.kind + ': ' + p.label.replace(/ \(\d+ lines?\)$/, ''));
    // an Agentforce planner's topics (GenAiPlannerBundle): no rule - genAiPluginName inferred
    const gp = list => '<?xml version="1.0" encoding="UTF-8"?>\n<GenAiPlannerBundle ' + NS + '>\n' + list.map(([n, sc]) => '    <genAiPlugins>\n        <genAiPluginName>' + n + '</genAiPluginName>\n        <scope>' + sc + '</scope>\n    </genAiPlugins>\n').join('') + '    <masterLabel>Planner</masterLabel>\n</GenAiPlannerBundle>\n';
    const T = gp([['Billing', 'a'], ['Orders', 'b'], ['Returns', 'c']]), M = gp([['Billing', 'a2'], ['Returns', 'c2']]);
    const r = MA().align(T, T, M, { type: 'GenAiPlannerBundle' });
    covers(r, M);
    assert.deepStrictEqual(say(r).map(x => x.replace(/: .*?(scope)/, ': $1')), ['changed-own: scope: a \u2192 a2', 'removed: genAiPlugins: Orders, b', 'changed-own: scope: c \u2192 c2'], JSON.stringify(say(r)));
    // permission sets' newer lists: the documented identities
    const ps = (tag, key, list) => '<?xml version="1.0" encoding="UTF-8"?>\n<PermissionSet ' + NS + '>\n' + list.map(([v, e]) => '    <' + tag + '>\n        <' + key + '>' + v + '</' + key + '>\n        <enabled>' + e + '</enabled>\n    </' + tag + '>\n').join('') + '    <label>P</label>\n</PermissionSet>\n';
    for (const [tag, key] of [['agentAccesses', 'agentName'], ['genComputingSummaryDefAccess', 'configName'], ['emailRoutingAddressAccesses', 'name']]) {
      const TP = ps(tag, key, [['A', 'true'], ['B', 'true'], ['C', 'true']]), MP = ps(tag, key, [['A', 'false'], ['C', 'false']]);
      const rp = MA().align(TP, TP, MP, { type: 'PermissionSet' });
      assert.deepStrictEqual(say(rp), ['changed-own: A enabled: true \u2192 false', 'removed: ' + tag + ' B', 'changed-own: C enabled: true \u2192 false'], tag);
    }
    // two filters on one field (a list view's date range): nothing inferred - position is the identity, and right
    const lv = to => '<?xml version="1.0" encoding="UTF-8"?>\n<ListView ' + NS + '>\n    <fullName>Recent</fullName>\n    <filters>\n        <field>CREATED_DATE</field>\n        <operation>greaterOrEqual</operation>\n        <value>LAST_N_DAYS:30</value>\n    </filters>\n    <filters>\n        <field>CREATED_DATE</field>\n        <operation>lessOrEqual</operation>\n        <value>' + to + '</value>\n    </filters>\n    <label>Recent</label>\n</ListView>\n';
    assert.deepStrictEqual(say(MA().align(lv('TODAY'), lv('TODAY'), lv('YESTERDAY'), { type: 'ListView' })).map(x => x.replace(/: CREATED_DATE /, ': ')), ['changed-own: value: TODAY \u2192 YESTERDAY']);
  });

  section('3.10.0: no noise');

  ok('what is not a change is not shown: fields of an entry in another order, <x/> and <x></x>, &amp; and &#38;, line endings; order-free lists reordered', () => {
    const NS = 'xmlns="http://soap.sforce.com/2006/04/metadata"';
    const none = (T, M, type, what) => { const r = MA().align(T, T, M, { type }); covers(r, M); assert.deepStrictEqual(r.pieces.filter(p => p.kind !== 'same').map(p => p.label), [], what); };
    const ps = body => '<?xml version="1.0" encoding="UTF-8"?>\n<PermissionSet ' + NS + '>\n' + body + '    <label>P</label>\n</PermissionSet>\n';
    const fp = '    <fieldPermissions>\n        <editable>true</editable>\n        <field>A.x__c</field>\n        <readable>true</readable>\n    </fieldPermissions>\n';
    none(ps(fp), ps('    <fieldPermissions>\n        <field>A.x__c</field>\n        <editable>true</editable>\n        <readable>true</readable>\n    </fieldPermissions>\n'), 'PermissionSet', 'an entry\u2019s fields in another order');
    none(ps('    <description></description>\n' + fp), ps('    <description/>\n' + fp), 'PermissionSet', '<x></x> and <x/>');
    none(ps('    <description>R&amp;D</description>\n'), ps('    <description>R&#38;D</description>\n'), 'PermissionSet', 'entities');
    none(ps(fp), ps(fp).replace(/\n/g, '\r\n'), 'PermissionSet', 'line endings');
    // a flow\u2019s elements, and a component\u2019s properties, in another order
    const as = n => '    <assignments>\n        <name>' + n + '</name>\n        <label>' + n + '</label>\n    </assignments>\n';
    const fl = ns => '<?xml version="1.0" encoding="UTF-8"?>\n<Flow ' + NS + '>\n' + ns.map(as).join('') + '    <label>F</label>\n</Flow>\n';
    none(fl(['Set_A', 'Set_B']), fl(['Set_B', 'Set_A']), 'Flow', 'flow elements');
    const prop = (n, v) => '                    <componentInstanceProperties>\n                        <name>' + n + '</name>\n                        <value>' + v + '</value>\n                    </componentInstanceProperties>\n';
    const fx = props => '<?xml version="1.0" encoding="UTF-8"?>\n<FlexiPage ' + NS + '>\n    <flexiPageRegions>\n        <itemInstances>\n            <componentInstance>\n' + props.join('') + '                <componentName>force:relatedListSingleContainer</componentName>\n                <identifier>rl</identifier>\n            </componentInstance>\n        </itemInstances>\n        <name>main</name>\n        <type>Region</type>\n    </flexiPageRegions>\n    <masterLabel>P</masterLabel>\n</FlexiPage>\n';
    none(fx([prop('relatedListApiName', 'Orders'), prop('rowsToDisplay', '10')]), fx([prop('rowsToDisplay', '10'), prop('relatedListApiName', 'Orders')]), 'FlexiPage', 'component properties');
    // ...but a comment added inside an entry is a change, and where order is meaning it still counts
    const r = MA().align(ps(fp), ps(fp), ps(fp.replace('<editable>', '<!-- for the sales team -->\n        <editable>')), { type: 'PermissionSet' });
    assert.ok(r.pieces.some(p => p.kind !== 'same'), 'a comment added: a change');
  });

  ok('a flow element only dragged on the canvas is one quiet row - X and Y together, counted apart, undone alone', () => {
    const NS = 'xmlns="http://soap.sforce.com/2006/04/metadata"';
    const fl = (x, y, l) => '<?xml version="1.0" encoding="UTF-8"?>\n<Flow ' + NS + '>\n    <assignments>\n        <name>Set_A</name>\n        <label>' + l + '</label>\n        <locationX>' + x + '</locationX>\n        <locationY>' + y + '</locationY>\n    </assignments>\n    <label>F</label>\n</Flow>\n';
    const T = fl(176, 134, 'Set A'), M = fl(352, 290, 'Set A2');
    const r = MA().align(T, null, M, { type: 'Flow' });
    covers(r, M);
    const ch = r.pieces.filter(p => p.kind !== 'same');
    assert.deepStrictEqual(ch.map(p => p.kind), ['changed-own', 'position']);
    assert.strictEqual(ch[1].label, 'locationX: 176 \u2192 352, locationY: 134 \u2192 290');
    assert.deepStrictEqual([r.counts.position, r.counts.own], [1, 1]);
    assert.strictEqual(applyOps(M, ch[1].undo), fl(176, 134, 'Set A2'), 'Use target: the position, not the label');
  });

  section('3.10.0: decomposed formats and Winter \u201927 lists');

  ok('decomposed permission sets, custom labels and workflow rules; Flow groups (68.0); a duplicated agent access', () => {
    const D = require('../src/core/merge/mergeDuplicates');
    const NS = 'xmlns="http://soap.sforce.com/2006/04/metadata"';
    const say = r => r.pieces.filter(p => p.kind !== 'same').map(p => p.kind + ': ' + p.label.replace(/ \(\d+ lines?\)$/, ''));
    const check = (name, got, ok) => assert.ok(ok, name + ': ' + JSON.stringify(got));
    // a decomposed permission set: objectSettings/Account.objectSettings-meta.xml - a PermissionSet root with one object's entries
    const os = (ed, extra) => '<?xml version="1.0" encoding="UTF-8"?>\n<PermissionSet ' + NS + '>\n    <fieldPermissions>\n        <editable>' + ed + '</editable>\n        <field>Account.Region__c</field>\n        <readable>true</readable>\n    </fieldPermissions>\n' + (extra || '') + '    <objectPermissions>\n        <allowCreate>true</allowCreate>\n        <allowDelete>false</allowDelete>\n        <allowEdit>true</allowEdit>\n        <allowRead>true</allowRead>\n        <modifyAllRecords>false</modifyAllRecords>\n        <object>Account</object>\n        <viewAllRecords>false</viewAllRecords>\n    </objectPermissions>\n</PermissionSet>\n';
    let r = MA().align(os('true'), null, os('false'), { type: 'PermissionSet' });
    check('decomposed objectSettings: one access changed', say(r), JSON.stringify(say(r)) === JSON.stringify(['changed-own: Account.Region__c editable: true \u2192 false']));
    r = MA().align(os('true'), null, os('true', '    <fieldPermissions>\n        <editable>true</editable>\n        <field>Account.Tier__c</field>\n        <readable>true</readable>\n    </fieldPermissions>\n'), { type: 'PermissionSet' });
    check('decomposed objectSettings: a field added', say(r), say(r).length === 1 && /own: fieldPermissions Account\.Tier__c/.test(say(r)[0]));
    // a decomposed custom label (labels/Greeting.label-meta.xml)
    const lab = v => '<?xml version="1.0" encoding="UTF-8"?>\n<CustomLabel ' + NS + '>\n    <fullName>Greeting</fullName>\n    <language>en_US</language>\n    <protected>false</protected>\n    <shortDescription>Greeting</shortDescription>\n    <value>' + v + '</value>\n</CustomLabel>\n';
    r = MA().align(lab('Hello'), null, lab('Hi'), { type: 'CustomLabel' });
    check('decomposed CustomLabel: its value changed', say(r), JSON.stringify(say(r)) === JSON.stringify(['changed-own: value: Hello \u2192 Hi']));
    // a decomposed workflow rule: two criteria on one field (a range), the second changed
    const wr = v => '<?xml version="1.0" encoding="UTF-8"?>\n<WorkflowRule ' + NS + '>\n    <fullName>Big_Deal</fullName>\n    <active>true</active>\n    <criteriaItems>\n        <field>Opportunity.Amount</field>\n        <operation>greaterThan</operation>\n        <value>1000</value>\n    </criteriaItems>\n    <criteriaItems>\n        <field>Opportunity.Amount</field>\n        <operation>lessThan</operation>\n        <value>' + v + '</value>\n    </criteriaItems>\n    <triggerType>onCreateOnly</triggerType>\n</WorkflowRule>\n';
    r = MA().align(wr('5000'), null, wr('9000'), { type: 'WorkflowRule' });
    check('decomposed WorkflowRule: the second of two criteria on one field', say(r), say(r).length === 1 && /value: 5000 \u2192 9000/.test(say(r)[0]));
    // Flow lists from 61.0 to 68.0: named, order-free
    const grp = ns => '<?xml version="1.0" encoding="UTF-8"?>\n<Flow ' + NS + '>\n' + ns.map(([n, l]) => '    <groups>\n        <name>' + n + '</name>\n        <label>' + l + '</label>\n    </groups>\n').join('') + '    <label>F</label>\n</Flow>\n';
    r = MA().align(grp([['G1', 'One'], ['G2', 'Two']]), null, grp([['G2', 'Two'], ['G1', 'Uno']]), { type: 'Flow' });
    check('Flow groups (68.0): reordered, one relabelled', say(r), say(r).length === 1 && /label: One \u2192 Uno/.test(say(r)[0]));
    // duplicates on a newly identified list
    const ag = list => '<?xml version="1.0" encoding="UTF-8"?>\n<PermissionSet ' + NS + '>\n' + list.map(([a, e]) => '    <agentAccesses>\n        <agentName>' + a + '</agentName>\n        <enabled>' + e + '</enabled>\n    </agentAccesses>\n').join('') + '    <label>P</label>\n</PermissionSet>\n';
    const d = D.inText(ag([['Sales_Agent', 'true'], ['Service_Agent', 'true'], ['Sales_Agent', 'false']]));
    check('agentAccesses: the same agent twice is a duplicate', d, d.length === 1 && d[0].identical === false);
  });

  section('3.10.1: translations, component configurations, sets');

  ok('translations pair by what they translate; a component\u2019s configurations by their targets, its properties by name; attribute changes say what changed; sets are order-free', () => {
    const NS = 'xmlns="http://soap.sforce.com/2006/04/metadata"';
    const X = (root, body) => '<?xml version="1.0" encoding="UTF-8"?>\n<' + root + ' ' + NS + '>\n' + body + '</' + root + '>\n';
    const say = (T, M, type) => { const r = MA().align(T, null, M, { type }); covers(r, M); return r.pieces.filter(p => p.kind !== 'same').map(p => p.kind + ': ' + p.label.replace(/ \(\d+ lines?\)$/, '')); };
    // 1 value-set and picklist translations: by masterLabel
    const vt = list => list.map(([m, t]) => '    <valueTranslation>\n        <masterLabel>' + m + '</masterLabel>\n        <translation>' + t + '</translation>\n    </valueTranslation>\n').join('');
    for (const type of ['GlobalValueSetTranslation', 'StandardValueSetTranslation']) {
      const g = say(X(type, vt([['Hot', 'Chaud'], ['Warm', 'Tiede'], ['Cold', 'Froid']])), X(type, vt([['Hot', 'Heiss'], ['Cold', 'Kalt']])), type);
      assert.ok(g.length === 3 && g.some(x => /^removed: .*Warm/.test(x)) && !g.some(x => /masterLabel/.test(x)), type + ': ' + JSON.stringify(g));
    }
    const pv = list => '    <label>Region</label>\n    <name>Region__c</name>\n' + list.map(([m, t]) => '    <picklistValues>\n        <masterLabel>' + m + '</masterLabel>\n        <translation>' + t + '</translation>\n    </picklistValues>\n').join('');
    const gf = say(X('CustomFieldTranslation', pv([['North', 'Nord'], ['South', 'Sud'], ['East', 'Est']])), X('CustomFieldTranslation', pv([['North', 'Norden'], ['East', 'Osten']])), 'CustomFieldTranslation');
    assert.ok(gf.length === 3 && gf.some(x => /^removed: .*South/.test(x)), JSON.stringify(gf));
    // 2 a layout section translation: by its section
    const secs = list => '    <layouts>\n        <layout>Account Layout</layout>\n' + list.map(([sec, t]) => '        <sections>\n            <label>' + t + '</label>\n            <section>' + sec + '</section>\n        </sections>\n').join('') + '    </layouts>\n';
    const gs = say(X('CustomObjectTranslation', secs([['Info', 'Infos'], ['System', 'Systeme'], ['Address', 'Adresse']])), X('CustomObjectTranslation', secs([['Info', 'Information'], ['Address', 'Anschrift']])), 'CustomObjectTranslation');
    assert.ok(gs.length === 3 && gs.filter(x => /^changed-own/.test(x)).length === 2 && gs.some(x => /^removed: sections System/.test(x)), JSON.stringify(gs));
    // 3 a quick action translation: by name and aspect
    const qa = list => list.map(([n, asp, l]) => '    <quickActions>\n' + (asp ? '        <aspect>' + asp + '</aspect>\n' : '') + '        <label>' + l + '</label>\n        <name>' + n + '</name>\n    </quickActions>\n').join('');
    const gq = say(X('CustomObjectTranslation', qa([['New_Case', null, 'Neuer Fall'], ['New_Case', 'Description', 'Einen Fall anlegen']])), X('CustomObjectTranslation', qa([['New_Case', 'Description', 'Fall anlegen']])), 'CustomObjectTranslation');
    assert.deepStrictEqual(gq, ['removed: quickActions New_Case', 'changed-own: New_Case / Description label: Einen Fall anlegen \u2192 Fall anlegen']);
    // 4, 5 a component's configurations: by their targets (a set), properties by name; attribute changes named
    const lwc = o => '<?xml version="1.0" encoding="UTF-8"?>\n<LightningComponentBundle ' + NS + '>\n    <apiVersion>68.0</apiVersion>\n    <targets>\n        <target>lightning__RecordPage</target>\n        <target>lightning__AppPage</target>\n    </targets>\n    <targetConfigs>\n' + o.map(([t, d]) => '        <targetConfig targets="' + t + '">\n            <property name="title" type="String" default="' + d + '"/>\n        </targetConfig>\n').join('') + '    </targetConfigs>\n</LightningComponentBundle>\n';
    assert.deepStrictEqual(say(lwc([['lightning__RecordPage', 'Record'], ['lightning__AppPage, lightning__HomePage', 'App']]), lwc([['lightning__HomePage,lightning__AppPage', 'Application'], ['lightning__RecordPage', 'Record']]), 'LightningComponentBundle'),
      ['changed-own: property title default: App \u2192 Application'], 'swapped, targets in another order: only the default');
    assert.deepStrictEqual(say(lwc([['lightning__RecordPage', 'Record']]), lwc([['lightning__RecordPage, lightning__AppPage', 'Record']]), 'LightningComponentBundle').map(x => x.replace(/\u2026$/, '')),
      ['changed-own: targetConfig targets: lightning__RecordPage \u2192 lightning__RecordPage, lightning__AppPa']);
    assert.deepStrictEqual(say(lwc([['lightning__RecordPage', 'Record']]), lwc([['lightning__RecordPage', 'Record']]).replace('<target>lightning__RecordPage</target>\n        <target>lightning__AppPage</target>', '<target>lightning__AppPage</target>\n        <target>lightning__RecordPage</target>'), 'LightningComponentBundle'), [], 'targets: a set');
    // 6, 7 a dependent picklist's mappings, and each mapping's controlling values: sets
    const vs = list => '    <fullName>Region__c</fullName>\n    <valueSet>\n' + list.map(([v, cs]) => '        <valueSettings>\n' + cs.map(c => '            <controllingFieldValue>' + c + '</controllingFieldValue>\n').join('') + '            <valueName>' + v + '</valueName>\n        </valueSettings>\n').join('') + '    </valueSet>\n';
    assert.deepStrictEqual(say(X('CustomField', vs([['North', ['UK', 'IE']], ['South', ['UK']]])), X('CustomField', vs([['South', ['UK']], ['North', ['IE', 'UK']]])), 'CustomField'), [], 'mappings and controlling values in another order');
    assert.deepStrictEqual(say(X('CustomField', vs([['North', ['UK']]])), X('CustomField', vs([['North', ['UK', 'IE']]])), 'CustomField').length, 1, 'a controlling value added: one change');
    // concluded right as they were: a login range is both its addresses; approval steps run in order
    const ip = list => list.map(([s1, e]) => '    <loginIpRanges>\n        <endAddress>' + e + '</endAddress>\n        <startAddress>' + s1 + '</startAddress>\n    </loginIpRanges>\n').join('');
    const gi = say(X('Profile', ip([['10.0.0.0', '10.0.0.255'], ['192.168.0.0', '192.168.0.255']])), X('Profile', ip([['10.0.0.0', '10.0.0.127'], ['192.168.0.0', '192.168.0.255']])), 'Profile');
    assert.ok(gi.length >= 1 && gi.every(x => /10\.0\.0/.test(x)), 'only the range that changed: ' + JSON.stringify(gi));
    const ap = steps => steps.map(n => '    <approvalStep>\n        <label>' + n + '</label>\n        <name>' + n + '</name>\n    </approvalStep>\n').join('');
    assert.strictEqual(say(X('ApprovalProcess', ap(['Manager', 'Director'])), X('ApprovalProcess', ap(['Director', 'Manager'])), 'ApprovalProcess').length, 2, 'steps swapped: their order is the approval\u2019s');
  });

  section('3.10.2: the Node versions tested are the ones VS Code runs the extension on');

  ok('the oldest Node.js tested is the one the oldest supported VS Code runs extensions on - and none older', () => {
    const pkg = require('../package.json');
    const wf = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'test.yml'), 'utf8');
    const tested = /node: \[([^\]]+)\]/.exec(wf)[1].split(',').map(n => +n.trim());
    // VS Code's own Node.js: 1.85-1.89 run extensions on Node 18, 1.90 on Node 20, the releases from 2025 on Node 22
    const minor = +/\^1\.(\d+)/.exec(pkg.engines.vscode)[1];
    const oldest = minor >= 101 ? 22 : minor >= 90 ? 20 : 18;
    assert.strictEqual(Math.min(...tested), oldest, 'VS Code 1.' + minor + ' runs extensions on Node ' + oldest + '; CI tests ' + tested.join(', '));
    assert.ok(tested.includes(22), 'and today\u2019s VS Code\u2019s');
  });

  section('3.11.0: the common ancestor');

  ok('with the common ancestor, what each branch did since: the target\u2019s own later addition or change is no mark; what the feature removed or changed says so', () => {
    const it = v => '                        <valueListItems>\n                            <value>' + v + '</value>\n                        </valueListItems>\n';
    const pg = items => '<FlexiPage xmlns="http://soap.sforce.com/2006/04/metadata">\n    <flexiPageRegions>\n        <itemInstances>\n            <componentInstance>\n                <componentInstanceProperties>\n                    <name>actionNames</name>\n                    <valueList>\n' + items.map(it).join('') + '                    </valueList>\n                </componentInstanceProperties>\n                <identifier>hp</identifier>\n            </componentInstance>\n        </itemInstances>\n        <name>header</name>\n    </flexiPageRegions>\n</FlexiPage>\n';
    const say = (T, F, M, anc) => MA().align(T, F, M, { type: 'FlexiPage', ancestor: anc }).pieces.filter(p => p.kind !== 'same').map(p => p.kind + (p.byFeature ? ' by the feature' : ''));
    const T = pg(['Edit', 'Share', 'Clone']), F = pg(['Edit', 'Share']);
    assert.deepStrictEqual(say(T, F, T, null), ['kept'], 'no ancestor: not in the feature, kept');
    assert.deepStrictEqual(say(T, F, T, pg(['Edit', 'Share'])), [], 'the target added it since: keeping it is right - no mark');
    assert.deepStrictEqual(say(T, F, T, pg(['Edit', 'Share', 'Clone'])), ['kept by the feature'], 'the feature removed it: kept, and it says so');
    assert.deepStrictEqual(say(T, F, F, pg(['Edit', 'Share', 'Clone'])), ['removed by the feature'], 'removed, as the feature did');
    assert.deepStrictEqual(say(T, F, F, pg(['Edit', 'Share'])), ['removed'], 'the target\u2019s own addition removed: a plain removal');
    // values: the target changed it since - no mark; the feature changed it - says so
    const lv = (v) => pg(['Edit']).replace('<name>header</name>', '<name>' + v + '</name>');
    assert.deepStrictEqual(say(lv('header2'), lv('header'), lv('header2'), lv('header')), [], 'the target\u2019s own change kept: no mark');
    const d = MA().align(lv('header'), lv('top'), lv('header'), { type: 'FlexiPage', ancestor: lv('header') }).pieces.filter(p => p.kind !== 'same');
    assert.deepStrictEqual(d.map(p => [p.kind, !!p.byFeature]), [['differs', true]], 'the feature changed it, you kept the target\u2019s: it says so');
  });

  ok('renamed: gone and come back alike but for its name is one change - not when only flags are alike, nor when it was only its name', () => {
    const NS = 'xmlns="http://soap.sforce.com/2006/04/metadata"';
    const say = (T, M, type) => { const r = MA().align(T, null, M, { type }); covers(r, M); return r.pieces.filter(p => p.kind !== 'same').map(p => p.kind + ': ' + p.label.replace(/ \(\d+ lines?\)$/, '')); };
    const lab = list => '<?xml version="1.0" encoding="UTF-8"?>\n<CustomLabels ' + NS + '>\n' + list.map(([n, v]) => '    <labels>\n        <fullName>' + n + '</fullName>\n        <language>en_US</language>\n        <protected>false</protected>\n        <shortDescription>' + v + '</shortDescription>\n        <value>' + v + '</value>\n    </labels>\n').join('') + '</CustomLabels>\n';
    assert.deepStrictEqual(say(lab([['Bye', 'Bye'], ['Greeting', 'Hello'], ['Thanks', 'Thanks']]), lab([['Bye', 'Bye'], ['Thanks', 'Thanks'], ['Welcome', 'Hello']]), 'CustomLabels'), ['changed-own: Renamed labels: Greeting \u2192 Welcome']);
    assert.deepStrictEqual(say(lab([['Bye', 'Bye'], ['Greeting', 'Hello']]), lab([['Bye', 'Bye'], ['Welcome', 'Hi']]), 'CustomLabels'), ['removed: labels Greeting', 'own: labels Welcome'], 'renamed and changed: another label');
    const fp = f => '    <fieldPermissions>\n        <editable>true</editable>\n        <field>' + f + '</field>\n        <readable>true</readable>\n    </fieldPermissions>\n';
    const ps = b => '<?xml version="1.0" encoding="UTF-8"?>\n<PermissionSet ' + NS + '>\n' + b + '    <label>P</label>\n</PermissionSet>\n';
    assert.deepStrictEqual(say(ps(fp('A.a__c') + fp('A.b__c')), ps(fp('A.a__c') + fp('A.c__c')), 'PermissionSet'), ['removed: fieldPermissions A.b__c', 'own: fieldPermissions A.c__c'], 'only flags alike: two fields, not a rename');
  });

  section('3.11.0: code');

  ok('a promotion\u2019s code is Copado\u2019s conflict file as git merged it: no markers, each conflict left out until one of its versions is accepted, named by what it is about', () => {
    const CM = require('../src/core/merge/codeMerge'), M = MA();
    const f = 'public with sharing class InvoiceService {\n    private static final String SOURCE = \'Billing\';\n<<<<<<< HEAD\n    private static final Decimal TAX_RATE = 0.21;\n=======\n    private static final Decimal TAX_RATE = 0.20;\n    private static final Decimal MAX_DISCOUNT = 0.15;\n>>>>>>> feature/US-0012345\n    public static void refund(Id invoiceId) { issueCredit(invoiceId); }\n    public static Decimal total(Decimal amount) {\n<<<<<<< HEAD\n        return amount * (1 + TAX_RATE);\n=======\n        return (amount - discountOf(amount)) * 1.2;\n>>>>>>> feature/US-0012345\n    }\n}\n';
    const g = CM.fromConflictFile(f);
    assert.ok(!/^(<{7}|={7}|>{7})/m.test(g.text), 'no markers');
    assert.ok(!g.text.includes('TAX_RATE = 0.2') && !g.text.includes('discountOf') && g.text.includes('refund'), 'neither version in - git\u2019s merge kept');
    const look = t => CM.marks({ text: t, conflicts: g.conflicts, language: 'apex' });
    const k = look(g.text);
    assert.deepStrictEqual(k.rows.map(r => [r.label, r.chosen, r.needs, r.ghosts.map(x => x.title)]), [['properties TAX_RATE, MAX_DISCOUNT', 'none', true, ['Target', 'Feature']], ['method total(Decimal)', 'none', true, ['Target', 'Feature']]]);
    assert.deepStrictEqual([k.counts.needs, k.counts.conflicts], [2, 2]);
    assert.deepStrictEqual(k.rows[0].actions.map(a => a.label), ['Accept target', 'Accept feature', 'Accept both']);
    // accepted: that version in, ordinary text; the name stays; edited - yours
    const t1 = applyOps(g.text, [k.rows[1].actions[1].op]);
    assert.ok(t1.includes('discountOf(amount)) * 1.2;') && !t1.includes('TAX_RATE);'), 'the feature\u2019s lines');
    const t2 = applyOps(t1, [look(t1).rows[0].actions[2].op]);
    assert.deepStrictEqual(look(t2).rows.map(r => [r.label, r.chosen]), [['properties TAX_RATE, MAX_DISCOUNT', 'both'], ['method total(Decimal)', 'feature']]);
    assert.deepStrictEqual([look(t2).counts.needs, look(t2.replace('* 1.2;', '* 1.25;')).rows[1].chosen], [0, 'edited']);
    assert.deepStrictEqual(look(g.text).rows.map(r => r.chosen), ['none', 'none'], 'undone: to resolve again');
    // found again by what is either side - and where - not by the first '}' or '/**' that looks the same
    let many = 'public class B {\n';
    for (let i = 0; i < 6; i++) many += '    /**\n     * m' + i + '\n     */\n    void m' + i + '() {\n<<<<<<< HEAD\n        a' + i + '();\n=======\n        b' + i + '();\n>>>>>>> feature\n    }\n\n';
    const gm = CM.fromConflictFile(many + '}\n');
    const km = CM.marks({ text: gm.text, conflicts: gm.conflicts, language: 'apex' });
    assert.deepStrictEqual(km.rows.map(r => r.label + ' ' + r.chosen), ['method m0() none', 'method m1() none', 'method m2() none', 'method m3() none', 'method m4() none', 'method m5() none']);
    const t4 = applyOps(gm.text, [km.rows[3].actions[1].op]);
    assert.deepStrictEqual(CM.marks({ text: t4, conflicts: gm.conflicts, language: 'apex' }).rows.map(r => r.chosen), ['none', 'none', 'none', 'feature', 'none', 'none'], 'only the one accepted');
    // one version empty - Accept feature and Accept both are the same text: the one clicked is the one shown
    const ge = CM.fromConflictFile('public class C {\n<<<<<<< HEAD\n=======\n    // Setup helpers\n>>>>>>> feature\n    void a() {\n    }\n}\n');
    const ke = CM.marks({ text: ge.text, conflicts: ge.conflicts, language: 'apex' });
    assert.strictEqual(CM.marks({ text: applyOps(ge.text, [ke.rows[0].actions[1].op]), conflicts: ge.conflicts, language: 'apex' }).rows[0].chosen, 'feature');
    // an empty version accepted: remembered - resolved, the other's lines struck through
    const gz = CM.fromConflictFile('public class D {\n    void a() {\n<<<<<<< HEAD\n        retry();\n=======\n>>>>>>> feature\n    }\n}\n');
    const kz = CM.marks({ text: gz.text, conflicts: gz.conflicts, language: 'apex', reviewed: new Map([[gz.conflicts[0].id, 'feature']]) });
    assert.deepStrictEqual([kz.rows[0].chosen, kz.rows[0].needs, kz.rows[0].ghosts.map(x => x.cls + ':' + x.lines.join('').trim())], ['feature', false, ['struck:retry();']]);
    // a comparison: duplicates only where entries add up - a permission set's, never a page's
    const MP0 = require('../src/core/merge/mergePanel');
    const dupPs = '<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">\n    <userPermissions>\n        <enabled>true</enabled>\n        <name>ViewSetup</name>\n    </userPermissions>\n    <userPermissions>\n        <enabled>true</enabled>\n        <name>ViewSetup</name>\n    </userPermissions>\n</PermissionSet>\n';
    assert.deepStrictEqual([MP0.marksFor({ plain: true, typeName: 'PermissionSet', target: dupPs }, dupPs, 'order').dups.length > 0, MP0.marksFor({ plain: true, typeName: 'FlexiPage', target: dupPs }, dupPs, 'order').dups.length], [true, 0]);
    // unresolved, the code is not whole: no bracket problems until it is
    const MP = require('../src/core/merge/mergePanel');
    const open = MP.marksFor({ language: 'apex', target: '', incoming: '', code: { conflicts: gm.conflicts } }, gm.text, 'order');
    assert.deepStrictEqual([open.counts.needs, open.problems], [6, []]);
    // the members read - they name conflicts: methods by name and parameter types, overloads apart; a banner apart from a member
    const cls = ms => 'public class A {\n' + ms.join('') + '}\n', m = (sig, body) => '    void ' + sig + ' {\n        ' + body + '\n    }\n';
    assert.deepStrictEqual(M.units(cls([m('f(Integer a)', ''), m('f(String a)', '')]), 'apex').members.map(u => u.id), ['f(Integer)', 'f(String)']);
    const banner = 'public class B {\n    // ======\n    // Setup helpers\n    // ======\n\n    /** Makes one. */\n    static void make() {\n        x();\n    }\n}\n';
    assert.deepStrictEqual(M.units(banner, 'apex').members.map(u => [u.id, u.l0, u.l1]), [['comment Setup helpers', 1, 5], ['make()', 5, 9]]);
    assert.strictEqual(CM.memberDiffs(cls([m('a()', 'x();')]), cls([m('a()', 'y();'), m('b()', '')]), 'apex'), 2, 'Compare: members that differ');
  });

  ok('code checks: conflict markers left, brackets that do not balance (strings, comments, template literals skipped), a member defined twice; conflict blocks with both sides', () => {
    const C = require('../src/core/merge/codeChecks');
    const conflict = 'public class A {\n<<<<<<< HEAD\n    Integer x = 1;\n=======\n    Integer x = 2;\n>>>>>>> feature/US-0012345\n}\n';
    assert.deepStrictEqual(C.blocks(conflict).map(b => [b.b0, b.b1, b.ours.join('').trim(), b.theirs.join('').trim()]), [[1, 6, 'Integer x = 1;', 'Integer x = 2;']]);
    assert.deepStrictEqual(C.problems(conflict, 'apex').map(p => [p.line, p.severity, /Conflict markers left/.test(p.message)]), [[2, 'error', true]]);
    assert.deepStrictEqual(C.problems('public class A {\n    void f() {\n    }\n    }\n}\n', 'apex').map(p => [p.line, p.message]), [[5, 'A closing } with nothing open']]);
    assert.deepStrictEqual(C.problems('public class A {\n    void f() {\n        String s = "}";\n}\n', 'apex').map(p => [p.line, p.message]), [[1, 'This { is never closed']], 'the brace in a string is not one');
    assert.deepStrictEqual(C.problems('public class A {\n    void f(Integer a) {\n    }\n    void f(Integer b) {\n    }\n}\n', 'apex').map(p => [p.line, p.severity]), [[4, 'warning']]);
    assert.deepStrictEqual(C.problems('export default class X {\n    // } not a brace\n    get t() { return `${this.a} }`; }\n}\n', 'javascript'), []);
    assert.deepStrictEqual(C.problems('<template><p>{x}</p></template>\n', 'html'), [], 'templates: no bracket checks');
  });

  ok('a promotion\u2019s code opens on Copado\u2019s conflict file - the conflict to resolve in one panel, two or three; saving with it unresolved warns first', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cra code '));
    try {
      const put = (n, t) => { const f = path.join(root, n); fs.writeFileSync(f, t); return f; };
      const T = 'public class A {\n    Integer x = 1;\n}\n', F = 'public class A {\n    Integer x = 2;\n}\n';
      const conflict = 'public class A {\n<<<<<<< HEAD\n    Integer x = 1;\n=======\n    Integer x = 2;\n>>>>>>> feature/US-0012345\n}\n';
      const mv = await realMergeView(root, {});
      const r = put('r.cls', conflict);
      await mv.deps().startSession(mv.vs.Uri.file(put('t.cls', T)), mv.vs.Uri.file(put('f.cls', F)), null, { applyToUri: mv.vs.Uri.file(r), applyOnSave: true, openAfterApply: false, theirs: 'the feature branch', startFrom: conflict });
      const w = mv.webviews[mv.webviews.length - 1];
      await w.send({ type: 'ready' });
      const init = w.last('init');
      assert.deepStrictEqual([init.language, init.text, init.marks.git, init.marks.rows.map(x => x.label + ' ' + x.chosen), init.marks.counts.needs], ['apex', 'public class A {\n}\n', true, ['property x none'], 1]);
      // two panels: the same conflict, the same count - and the choice is the setting
      await w.send({ type: 'codeView', view: 'twoPanes', seq: 5, text: init.text });
      const two = w.last('marks').marks;
      assert.deepStrictEqual([two.single, two.left, two.rows.length, two.counts.needs, mv.ctx.globalState.get('cmr.merge.codeView')], [false, T, 1, 1, 'twoPanes']);
      await w.send({ type: 'codeView', view: 'onePane', seq: 6, text: init.text });
      // Save & Close with it unresolved: warned first - and No keeps it open
      mv.vs.answers.warn.push({ re: /not resolved yet/, v: undefined });
      await w.send({ type: 'save', close: true, text: init.text });
      assert.strictEqual(fs.readFileSync(r, 'utf8'), conflict, 'nothing written');
      // the feature's accepted: saved
      await w.send({ type: 'save', close: true, text: F });
      assert.strictEqual(fs.readFileSync(r, 'utf8'), F, 'saved');
    } finally { rmTree(root); }
  });

  section('3.11.2: blank lines');

  ok('blank lines and trailing spaces are no difference - in a comparison of code, and in metadata', () => {
    const cls = body => 'public class A {\n' + body + '}\n', f = (n, b) => '    void ' + n + '() {\n        ' + b + '\n    }\n';
    const T2 = cls(f('x', 'a();') + f('y', 'b();'));
    for (const Y of [T2.replace('a();', 'a();   '), cls(f('x', 'a();') + '\n' + f('y', 'b();'))]) assert.deepStrictEqual(MA().align(T2, null, Y, { type: null, mode: 'literal' }).pieces.filter(p => p.kind !== 'same' && p.kind !== 'blank'), []);
    const ps = '<?xml version="1.0" encoding="UTF-8"?>\n<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">\n    <fieldPermissions>\n        <editable>true</editable>\n        <field>Account.Region__c</field>\n        <readable>true</readable>\n    </fieldPermissions>\n    <label>P</label>\n</PermissionSet>\n';
    assert.deepStrictEqual(MA().align(ps, ps, ps.replace(/>\n/g, '>   \n'), { type: 'PermissionSet' }).pieces.filter(p => p.kind !== 'same'), [], 'trailing spaces in XML');
  });

  section('3.13.0: Clean Working Files');

  ok('Clean Working Files: what the working folder holds listed, promotions with resolutions not uploaded named, emptied only when you say - its .gitignore kept; not while a merge is open', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cra clean '));
    try {
      const st = path.join(root, '.copado');
      const put = (f, t) => { fs.mkdirSync(path.dirname(path.join(st, f)), { recursive: true }); fs.writeFileSync(path.join(st, f), t); };
      put('.gitignore', '*\n'); put('manual/abc123def456/target/x.xml', '<a/>'); put('reports/r.md', 'report');
      put('promotions/P12345/promotion.json', JSON.stringify({ files: { 'a.xml': { state: 'resolved' }, 'b.xml': { state: 'uploaded' } } }));
      const mv = await realMergeView(root, {});
      const run = mv.vs.registered['cmr.storage.clean'];
      // No: nothing removed - and it said what is there, and what would be lost
      mv.vs.answers.warn.push({ re: /Empty .copado\?/, v: undefined });
      await run();
      const asked = mv.vs.log.warn.find(w => /Empty .copado\?/.test(w));
      assert.ok(asked, 'asked first: ' + JSON.stringify(mv.vs.log.warn));
      assert.ok(/manual \(1 file/.test(asked) && /promotions/.test(asked), asked);
      assert.ok((mv.vs.log.details || []).some(d => /not uploaded to Copado yet will be lost: P12345 \(1\)/.test(d)), 'the promotion named');
      assert.ok(fs.existsSync(path.join(st, 'reports', 'r.md')), 'nothing removed');
      // Empty it: everything but its .gitignore
      mv.vs.answers.warn.push({ re: /Empty .copado\?/, v: 'Empty it' });
      await run();
      assert.deepStrictEqual(fs.readdirSync(st), ['.gitignore']);
    } finally { rmTree(root); }
  });

  section('3.13.0: Compare');

  ok('the branches, and what differs between two of them - for each provider, from the connected repository', async () => {
    const R = require('../src/core/repo/repoHost');
    const changed = [{ path: 'force-app/main/default/permissionsets/Sales_Ops.permissionset-meta.xml', kind: 'changed' }, { path: 'force-app/main/default/classes/New.cls', kind: 'added' }, { path: 'force-app/main/default/flexipages/Old.flexipage-meta.xml', kind: 'removed' }];
    const g = await h.fakeGitHosts({ branches: ['feature/US-0012345', 'uat', 'main'], changed });
    try {
      for (const [provider, url, token] of [['azure', g.base + '/org/Proj/_git/repo', 'az-token'], ['github', g.base + '/owner/repo', 'gh-token'],
        ['gitlab', g.base + '/group/repo', 'gl-token'], ['bitbucket', g.base + '/ws/repo', 'me@example.com:bb-token']]) {
        const host = R.createHost(R.parseRepoUrl(url, provider), token);
        assert.deepStrictEqual(await host.listBranches(), ['feature/US-0012345', 'main', 'uat'], provider + ': the branches');
        assert.deepStrictEqual((await host.changedFiles('feature/US-0012345', 'uat')).map(f => f.kind + ' ' + f.path.split('/').pop()), ['changed Sales_Ops.permissionset-meta.xml', 'added New.cls', 'removed Old.flexipage-meta.xml'], provider);
      }
    } finally { g.server.close(); }
    // Azure DevOps a page at a time - two changes a page here, a folder among them: every page read, nothing missing
    const many = []; for (let i = 0; i < 7; i++) many.push({ path: 'force-app/main/default/' + (i < 5 ? 'objects/O' + i + '.object-meta.xml' : 'profiles/P' + i + '.profile-meta.xml'), kind: 'changed' });
    const g2 = await h.fakeGitHosts({ changed: many, azurePage: 2 });
    try {
      const az = R.createHost(R.parseRepoUrl(g2.base + '/org/Proj/_git/repo', 'azure'), 'az-token');
      const got = await az.changedFiles('feature/US-0012345', 'uat');
      assert.deepStrictEqual([got.length, got.incomplete, got.filter(f => /profiles/.test(f.path)).length], [7, undefined, 2], 'the profiles at the end are there');
    } finally { g2.server.close(); }
    // GitHub's first 300 files only: the list said to be cut short
    const lots = []; for (let i = 0; i < 300; i++) lots.push({ path: 'force-app/main/default/classes/C' + i + '.cls', kind: 'changed' });
    const g3 = await h.fakeGitHosts({ changed: lots });
    try { assert.strictEqual((await R.createHost(R.parseRepoUrl(g3.base + '/owner/repo', 'github'), 'gh-token').changedFiles('a', 'b')).incomplete, true); } finally { g3.server.close(); }
  });

  ok('a file\u2019s type and name from its folder; only the project\u2019s metadata; what differs, in a few words', () => {
    const CB = require('../src/core/repo/compareBranches');
    const d = 'force-app/main/default/';
    assert.deepStrictEqual([d + 'permissionsets/Sales_Ops.permissionset-meta.xml', d + 'objects/Account/fields/Region__c.field-meta.xml', d + 'classes/TaxHelper.cls', d + 'lwc/opsCard/opsCard.js', d + 'objects/Account/Account.object-meta.xml'].map(CB.groupOf),
      [{ type: 'Permission sets', name: 'Sales_Ops' }, { type: 'Custom fields', name: 'Account.Region__c' }, { type: 'Apex classes', name: 'TaxHelper.cls' }, { type: 'Lightning web components', name: 'opsCard \u00b7 opsCard.js' }, { type: 'Objects', name: 'Account' }]);
    assert.deepStrictEqual([CB.inProject(d + 'classes/A.cls'), CB.inProject('README.md'), CB.inProject('src/x.cls', ['src'])], [true, false, true]);
    const fp = f => '    <fieldPermissions>\n        <editable>true</editable>\n        <field>' + f + '</field>\n        <readable>true</readable>\n    </fieldPermissions>\n';
    const ps = b => '<?xml version="1.0" encoding="UTF-8"?>\n<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">\n' + b + '    <label>P</label>\n</PermissionSet>\n';
    assert.strictEqual(CB.summarize('x.permissionset-meta.xml', ps(fp('A.a__c')), ps(fp('A.a__c') + fp('A.b__c') + fp('A.a__c'))), '2 elements differ \u00b7 1 duplicate');
    assert.strictEqual(CB.summarize('x.permissionset-meta.xml', ps(fp('A.b__c') + fp('A.a__c')), ps(fp('A.a__c') + fp('A.b__c'))), 'only spacing or order differs', 'Salesforce sorts them');
    assert.strictEqual(CB.summarize('T.cls', 'public class T {\n    void a() {\n        x();\n    }\n}\n', 'public class T {\n    void a() {\n        y();\n    }\n}\n'), '1 member differs');
    assert.deepStrictEqual([CB.summarize('a.xml', null, '<a/>'), CB.summarize('a.xml', '<a/>', null)], ['only in the From branch', 'only in the To branch']);
    // only spacing, or order where it does not count: the same file
    assert.deepStrictEqual(['only spacing differs', 'only spacing or order differs', '1 element differs', '2 members differ', null].map(CB.same), [true, true, false, false, false]);
    assert.ok(CB.same(CB.summarize('x.permissionset-meta.xml', ps(fp('A.a__c')), ps(fp('A.a__c')).replace(/>\n/g, '>   \n').replace(/^    </gm, '  <'))), 'spacing only: the same');
  });

  ok('Compare branches: the branches read, two compared, the files grouped with what differs; one opened in the merge editor - the To branch read-only, a copy of the From to work on; one only on one side opened to read', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cra cmp '));
    try {
      const vs = fakeCode(root, {});
      const opened = [];
      vs.workspace.openTextDocument = async o => { opened.push(o); return { uri: vs.Uri.file(path.join(root, 'x')), getText: () => o.content }; };
      vs.window.showTextDocument = async () => ({});
      const [C] = loadWith(vs, ['../compareUi']);
      const d = 'force-app/main/default/';
      const T = '<?xml version="1.0" encoding="UTF-8"?>\n<CustomLabels xmlns="http://soap.sforce.com/2006/04/metadata">\n    <labels>\n        <fullName>A</fullName>\n        <value>Hello</value>\n    </labels>\n</CustomLabels>\n';
      const files = { uat: { [d + 'labels/CustomLabels.labels-meta.xml']: T, [d + 'flexipages/Old.flexipage-meta.xml']: '<FlexiPage/>' }, 'feature/US-0012345': { [d + 'labels/CustomLabels.labels-meta.xml']: T.replace('Hello', 'Hi'), [d + 'classes/New.cls']: 'public class New {\n}\n' } };
      let host = null;
      const started = [];
      C.activate({ subscriptions: [] }, { host: async () => host, packageDirs: () => ['force-app'], storageDir: async sub => vs.Uri.file(path.join(root, '.copado', sub)), startSession: async (...a) => { started.push(a); } });
      // nothing connected: said, nothing asked
      await C.act('compare.load');
      assert.deepStrictEqual([C.snapshot().connected, C.snapshot().branches], [false, []]);
      host = { listBranches: async () => ['feature/US-0012345', 'main', 'uat'], readFile: async (b, p) => files[b][p] == null ? null : Buffer.from(files[b][p]),
        changedFiles: async () => [{ path: d + 'labels/CustomLabels.labels-meta.xml', kind: 'changed' }, { path: d + 'classes/New.cls', kind: 'added' }, { path: d + 'flexipages/Old.flexipage-meta.xml', kind: 'removed' }, { path: 'README.md', kind: 'changed' }] };
      await C.act('compare.refresh');
      assert.deepStrictEqual(C.snapshot().branches, ['feature/US-0012345', 'main', 'uat']);
      await C.act('compare.set', { side: 'from', value: 'feature/US-0012345' });
      await C.act('compare.set', { side: 'to', value: 'uat' });
      await C.act('compare.run');
      // removed or changed first, then what is new; a summary only once its row is shown and asked for
      assert.deepStrictEqual(C.snapshot().files.map(f => [f.type, f.name, f.kind, f.summary]), [['Lightning pages', 'Old', 'removed', null], ['Custom labels', 'CustomLabels', 'changed', null], ['Apex classes', 'New.cls', 'added', null]], 'README.md is not metadata');
      await C.act('compare.summaries', { paths: [d + 'labels/CustomLabels.labels-meta.xml'] });
      assert.deepStrictEqual([C.snapshot().files[1].summary, C.snapshot().files[1].same], ['1 element differs', false]);
      // opened: the merge editor, the To branch on the left, a copy of the From to work on
      await C.act('compare.open', { path: d + 'labels/CustomLabels.labels-meta.xml' });
      const [to, from, anc, so] = started[0];
      assert.deepStrictEqual([fs.readFileSync(to.fsPath, 'utf8'), fs.readFileSync(from.fsPath, 'utf8'), anc, so.compare, so.manual, so.applyOnSave, so.startFrom, so.labels.target], [T, T.replace('Hello', 'Hi'), null, true, true, false, T.replace('Hello', 'Hi'), 'uat']);
      // only on one side: opened to read
      await C.act('compare.open', { path: d + 'classes/New.cls' });
      assert.deepStrictEqual([opened.length, opened[0].content, started.length], [1, 'public class New {\n}\n', 1]);
      // Reset: the branches and what was found, at once
      await C.act('compare.reset');
      assert.deepStrictEqual([C.snapshot().from, C.snapshot().to, C.snapshot().files], [null, null, null]);
      await C.act('compare.set', { side: 'from', value: 'feature/US-0012345' });
      // a list the repository cut short: said
      const short = Object.assign([{ path: d + 'labels/CustomLabels.labels-meta.xml', kind: 'changed' }], { incomplete: true });
      const was = host.changedFiles; host.changedFiles = async () => short;
      await C.act('compare.set', { side: 'to', value: 'uat' });
      await C.act('compare.run');
      assert.ok(/listed only the first 1 changed files/.test(C.snapshot().error), C.snapshot().error);
      host.changedFiles = was;
      // the same branch twice: not compared
      await C.act('compare.set', { side: 'to', value: 'feature/US-0012345' });
      await C.act('compare.run');
      assert.strictEqual(C.snapshot().error, 'Choose two different branches.');
    } finally { rmTree(root); }
  });

  ok('the page\u2019s Compare branches: branches searched, Reset; the files grouped - removed or changed first - one chip, icon and button style; a Types filter with its own search; Search by name; nothing connected - Connect repository', () => {
    const page = runPage();
    const d = 'force-app/main/default/', CB = require('../src/core/repo/compareBranches');
    const F = (p, kind, summary) => Object.assign({ path: d + p, kind, summary }, CB.groupOf(d + p));
    page.state({ copadoOrg: 'copado', recent: [], current: null, compare: { connected: false } });
    page.message({ type: 'nav', nav: 'Compare' });
    assert.ok(/No repository connected/.test(page.text()) && /data-c="compare.connect"/.test(page.html), 'nothing connected');
    const files = [F('classes/TaxHelper.cls', 'changed', '2 members differ'), F('permissionsets/Billing.permissionset-meta.xml', 'added', null), F('permissionsets/Sales_Ops.permissionset-meta.xml', 'changed', '4 elements differ \u00b7 1 duplicate'), F('objects/Account/fields/Old__c.field-meta.xml', 'removed', null)];
    page.state({ copadoOrg: 'copado', recent: [], current: null, compare: { connected: true, branches: ['feature/US-0012345', 'uat'], from: 'feature/US-0012345', to: 'uat', files } });
    const t = page.text();
    for (const w of ['Compare branches', '1 removed', '2 changed', '1 new', '1 with duplicates', 'Removed or changed', 'New in feature/US-0012345', 'Apex classes', 'Permission sets', 'Custom fields', '4 elements differ \u00b7 1 duplicate', 'All types', 'Reset']) assert.ok(t.includes(w), w);
    assert.ok(!/only in /.test(t) && !/Every file the From branch/.test(t), 'no detail a developer does not need');
    assert.ok(t.indexOf('Removed or changed') < t.indexOf('New in feature/US-0012345'), 'removed or changed first');
    assert.ok(/data-cq="to" value="uat"/.test(page.html) && /placeholder="Search"/.test(page.html), 'the branches in their search boxes; Search by name');
    assert.strictEqual((page.html.match(/data-c="compare.open"/g) || []).length, 4);
    assert.strictEqual((page.html.match(/class="btn secondary small" data-c="compare.open"/g) || []).length, 4, 'Compare and Open: the same button');
    // the Types filter: its list, with its own search; one type chosen - only it
    page.click({ ctopen: '1' });
    assert.ok(/placeholder="Search types"/.test(page.html) && /data-ctype="Permission sets"/.test(page.html));
    page.click({ ctype: 'Permission sets' });
    const t2 = page.text();
    assert.ok(t2.includes('Sales_Ops') && t2.includes('Billing') && !t2.includes('TaxHelper.cls'), 'only permission sets');
    page.click({ ctclear: '1' });
    assert.ok(page.text().includes('TaxHelper.cls'), 'all types again');
    page.click({ c: 'compare.reset' });
    assert.deepStrictEqual(page.posted.filter(m => m.scope === 'compare').pop(), { type: 'act', scope: 'compare', name: 'compare.reset', payload: {} });
  });

  ok('comparing code - Compare files, Compare branches: the two versions side by side, nothing merged, no conflicts, no choices', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cra cmpc '));
    try {
      const put = (n, t) => { const f = path.join(root, n); fs.writeFileSync(f, t); return f; };
      const T = 'public class A {\n    Integer x = 1;\n}\n', F = 'public class A {\n    Integer x = 2;\n}\n';
      const mv = await realMergeView(root, {});
      await mv.deps().startSession(mv.vs.Uri.file(put('t.cls', T)), mv.vs.Uri.file(put('f.cls', F)), null, { manual: true, compare: true, applyOnSave: false, openAfterApply: false, theirs: 'feature/US-0012345', startFrom: F, labels: { target: 'uat', incoming: 'feature/US-0012345', merged: 'feature/US-0012345' } });
      const w = mv.webviews[mv.webviews.length - 1];
      await w.send({ type: 'ready' });
      const init = w.last('init');
      assert.deepStrictEqual([init.plain, init.text, init.marks.plain, init.marks.counts.differs, init.marks.rows, init.marks.left], [true, F, true, 1, [], T]);
      // the other side edited: compared again
      await w.send({ type: 'text', side: 'left', seq: 3, text: F });
      assert.strictEqual(w.last('marks').marks.counts.differs, 0, 'the same now');
    } finally { rmTree(root); }
  });

  section('3.13.1: working files kept only so long');

  ok('old working files removed by themselves - never a promotion with resolutions not uploaded, never what is in use, never the history; 0 days: never', () => {
    const R = require('../src/core/copado/retention');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cra keep '));
    try {
      const put = (f, t, daysAgo) => { const p = path.join(root, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t || 'x'); const when = new Date(Date.now() - daysAgo * 86400000); fs.utimesSync(p, when, when); fs.utimesSync(path.dirname(p), when, when); };
      put('compare/aaa/to/x.xml', '', 30);
      put('compare/bbb/to/x.xml', '', 2);
      put('promotions/P10001/promotion.json', JSON.stringify({ files: { 'a.xml': { state: 'uploaded' } } }), 40);
      put('promotions/P10002/promotion.json', JSON.stringify({ files: { 'a.xml': { state: 'resolved' } } }), 40);
      put('manual/ccc/target/x.xml', '', 30);
      put('history/v.json', '[]', 400);
      for (const d of ['compare/aaa', 'promotions/P10001', 'promotions/P10002', 'manual/ccc']) { const when = new Date(Date.now() - 30 * 86400000); fs.utimesSync(path.join(root, d), when, when); }
      assert.deepStrictEqual(R.prune(root, { days: 0 }), [], '0: never');
      const busy = p => p === path.join(root, 'manual', 'ccc');
      assert.deepStrictEqual(R.prune(root, { days: 14, busy }).sort(), ['compare/aaa', 'promotions/P10001']);
      for (const f of ['compare/bbb', 'promotions/P10002', 'manual/ccc', 'history/v.json']) assert.ok(fs.existsSync(path.join(root, f)), f + ' kept');
    } finally { rmTree(root); }
  });

  section('3.16.6: the README in VS Code');

  ok('the packaged README links its pictures over https from the repository - VS Code\u2019s extension page shows no picture from the extension\u2019s folder', () => {
    const { readmeForPackage } = require('../scripts/ship');
    const repo = { type: 'git', url: 'https://github.com/owner/repo.git' };
    const md = '![The editor](media/readme/code.png)\n![Badge](https://img.shields.io/badge/a-b-blue)\n<img src="./media/readme/x.png" alt="x">\n[Features](#features)\n';
    assert.strictEqual(readmeForPackage(md, repo), '![The editor](https://github.com/owner/repo/raw/HEAD/media/readme/code.png)\n![Badge](https://img.shields.io/badge/a-b-blue)\n<img src="https://github.com/owner/repo/raw/HEAD/media/readme/x.png" alt="x">\n[Features](#features)\n');
    assert.throws(() => readmeForPackage(md, { url: 'git@github.com:owner/repo.git' }), /must be https:\/\/github\.com/);
    // this project's own README: every picture it shows is in the repository, and none left relative once packaged
    const own = readmeForPackage(fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8'), require('../package.json').repository);
    const pics = [...own.matchAll(/!\[[^\]]*\]\(([^)\s]+)/g)].map(m => m[1]);
    assert.ok(pics.length >= 8 && pics.every(u => /^https:\/\//.test(u)), JSON.stringify(pics.filter(u => !/^https/.test(u))));
    for (const u of pics.filter(u => /\/raw\/HEAD\//.test(u))) assert.ok(fs.existsSync(path.join(__dirname, '..', u.split('/raw/HEAD/')[1])), u);
  });

  section('3.17.0: everything from Copado\u2019s conflict file');

  const fp = (f, e) => '    <fieldPermissions>\n        <editable>' + e + '</editable>\n        <field>' + f + '</field>\n        <readable>true</readable>\n    </fieldPermissions>\n';
  const psConflict = '<?xml version="1.0" encoding="UTF-8"?>\n<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">\n<<<<<<< HEAD\n' + fp('Invoice__c.Region__c', 'false') + fp('Invoice__c.Legacy_Total__c', 'true') + '    <label>Sales Ops</label>\n=======\n' + fp('Invoice__c.Region__c', 'true') + fp('Invoice__c.Tax_Rate__c', 'true') + '    <label>Sales Operations</label>\n>>>>>>> feature/US-0012345\n</PermissionSet>\n';

  ok('a permission set from Copado\u2019s conflict file: in each block the target\u2019s entries as they are, the feature\u2019s added beside their kind or applied - a block git cut through an entry joined the same way, the whole file at once', () => {
    const U = require('../src/core/merge/unionMerge');
    const r = U.resolve(psConflict, 'PermissionSet');
    assert.ok(r.ok);
    const lines = r.text.split('\n').map(l => l.trim()).filter(l => /<field>|<editable>|<label>/.test(l));
    // F3 (5.9): both sides in Salesforce's order first - field permissions by their field
    assert.deepStrictEqual(lines, ['<editable>true</editable>', '<field>Invoice__c.Legacy_Total__c</field>', '<editable>true</editable>', '<field>Invoice__c.Region__c</field>', '<editable>true</editable>', '<field>Invoice__c.Tax_Rate__c</field>', '<label>Sales Operations</label>'],
      'the feature\u2019s change applied, the target\u2019s entry kept, the feature\u2019s added with its kind, one label - the feature\u2019s');
    assert.ok(!/^(<{7}|={7}|>{7})/m.test(r.text), 'no markers');
    const cut = '<PermissionSet>\n<<<<<<< HEAD\n    <fieldPermissions>\n        <editable>false</editable>\n=======\n    <fieldPermissions>\n        <editable>true</editable>\n>>>>>>> feature\n        <field>A.b__c</field>\n    </fieldPermissions>\n</PermissionSet>\n';
    // git cut through the entry: the two sides joined whole - the feature's editable (more access) applied, the entry once
    const rc = U.resolve(cut, 'PermissionSet');
    assert.ok(rc.ok && rc.narrowed === 0 && !/^(<{7}|={7}|>{7})/m.test(rc.text) && /<editable>true<\/editable>/.test(rc.text) && (rc.text.match(/<field>A\.b__c<\/field>/g) || []).length === 1, JSON.stringify(rc));
  });

  ok('a promotion\u2019s metadata opens on Copado\u2019s conflict file: no merge of ours - a page\u2019s blocks conflicts to choose, beside the target; a permission set\u2019s resolved as the target and the feature; no branch read', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cra copado '));
    try {
      const put = (n, t) => { const f = path.join(root, n); fs.writeFileSync(f, t); return f; };
      const item = (v, f) => '    <valueListItems>\n        <value>' + v + '</value>\n        <visibilityRule>\n            <booleanFilter>' + f + '</booleanFilter>\n        </visibilityRule>\n    </valueListItems>\n';
      const page = '<?xml version="1.0" encoding="UTF-8"?>\n<FlexiPage xmlns="http://soap.sforce.com/2006/04/metadata">\n' + item('A', '1') + '    <valueListItems>\n        <value>CustomButton.Quote.Create_Agreement</value>\n        <visibilityRule>\n<<<<<<< HEAD\n            <booleanFilter>1 OR 2</booleanFilter>\n=======\n            <booleanFilter>(1 OR 2) AND 3</booleanFilter>\n>>>>>>> feature/US-0012345\n        </visibilityRule>\n    </valueListItems>\n</FlexiPage>\n';
      const sides = t => [t.replace(/<<<<<<< HEAD\n([\s\S]*?)=======\n[\s\S]*?>>>>>>> [^\n]*\n/g, '$1'), t.replace(/<<<<<<< HEAD\n[\s\S]*?=======\n([\s\S]*?)>>>>>>> [^\n]*\n/g, '$1')];
      const mv = await realMergeView(root, {});
      const [T, F] = sides(page), r = put('r.xml', page);
      await mv.deps().startSession(mv.vs.Uri.file(put('t.xml', T)), mv.vs.Uri.file(put('f.xml', F)), null, { applyToUri: mv.vs.Uri.file(r), applyOnSave: true, openAfterApply: false, theirs: 'the feature branch', copado: true, conflictText: page, startFrom: null });
      const w = mv.webviews[mv.webviews.length - 1];
      await w.send({ type: 'ready' });
      const init = w.last('init');
      assert.ok(!/^(<{7}|={7}|>{7})/m.test(init.text) && init.text.includes('Create_Agreement') && !init.text.includes('booleanFilter>1 OR 2') && !init.text.includes('AND 3'), 'git\u2019s merge, the block taken out - neither version in');
      assert.strictEqual((init.text.match(/<valueListItems>/g) || []).length, 2, 'no duplicate: nothing merged again');
      // three panels by default - Copado's: both branches' sides beside the resolution, each named as Copado's file names it
      assert.deepStrictEqual([init.marks.git, init.marks.three, init.marks.left, init.marks.feat, init.marks.rows.map(x => x.kind + (x.needs ? ' needs you' : '')), init.marks.counts.needs, init.gitLabels], [true, true, T, F, ['conflict needs you'], 1, { ours: 'HEAD', theirs: 'feature/US-0012345' }]);
      // Accept feature: its line in, resolved - saved as it is
      const withF = init.text.replace('        <visibilityRule>\n        </visibilityRule>', '        <visibilityRule>\n            <booleanFilter>(1 OR 2) AND 3</booleanFilter>\n        </visibilityRule>');
      await w.send({ type: 'text', seq: 7, text: withF });
      assert.deepStrictEqual(w.last('marks').marks.rows.map(x => x.kind + ' ' + x.chosen), ['conflict feature']);
      await w.send({ type: 'save', close: true, text: withF });
      assert.strictEqual(fs.readFileSync(r, 'utf8'), withF, 'saved');
      // a permission set: the target as it is, the feature added - nothing to resolve
      const [PT, PF] = sides(psConflict), pr = put('p.xml', psConflict);
      await mv.deps().startSession(mv.vs.Uri.file(put('pt.xml', PT)), mv.vs.Uri.file(put('pf.xml', PF)), null, { applyToUri: mv.vs.Uri.file(pr), applyOnSave: true, openAfterApply: false, theirs: 'the feature branch', copado: true, conflictText: psConflict, startFrom: null });
      const w2 = mv.webviews[mv.webviews.length - 1];
      await w2.send({ type: 'ready' });
      const i2 = w2.last('init');
      assert.strictEqual(i2.text, require('../src/core/merge/unionMerge').resolve(psConflict, 'PermissionSet').text);
      assert.ok(!i2.marks.git && i2.marks.pieces.some(x => x.kind !== 'same'), 'the feature\u2019s changes marked, each undoable');
      assert.ok(!(i2.marks.rows || []).some(x => x.kind === 'conflict'), 'nothing to resolve');
      // a permission set git cut through an entry: joined the same way - nothing to choose
      // (a value inside one entry is whole: the feature's applied in it - a cut leaves an entry open on a side)
      const cut = '<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">\n<<<<<<< HEAD\n    <fieldPermissions>\n        <editable>false</editable>\n=======\n    <fieldPermissions>\n        <editable>true</editable>\n>>>>>>> feature\n        <field>A.b__c</field>\n    </fieldPermissions>\n</PermissionSet>\n';
      const [CT, CF] = sides(cut);
      const before = mv.webviews.length;
      await mv.deps().startSession(mv.vs.Uri.file(put('ct.xml', CT)), mv.vs.Uri.file(put('cf.xml', CF)), null, { applyToUri: mv.vs.Uri.file(put('c.xml', cut)), applyOnSave: true, openAfterApply: false, copado: true, conflictText: cut, startFrom: null });
      assert.strictEqual(mv.webviews.length, before + 1, 'opened: ' + JSON.stringify(mv.vs.log.error));
      const w3 = mv.webviews[mv.webviews.length - 1];
      await w3.send({ type: 'ready' });
      assert.ok(!w3.last('init').marks.git && !(w3.last('init').marks.rows || []).some(x => x.kind === 'conflict'), 'joined: nothing to choose');
    } finally { rmTree(root); }
  });

  ok('the promotion page never merges two rebuilt sides: a permission set\u2019s suggestion is the target with the feature added; a page\u2019s conflicts are yours - never suggested, never resolved automatically', async () => {
    const W = require('../src/core/copado/promotionWork');
    const ps = await W.autoResolve('force-app/main/default/permissionsets/P.permissionset-meta.xml', psConflict, false);
    assert.deepStrictEqual([ps.kind, ps.state, ps.suggestion, ps.conflicts, ps.merged], ['xml', 'review', true, 0, require('../src/core/merge/unionMerge').resolve(psConflict, 'PermissionSet').text]);
    assert.strictEqual((await W.autoResolve('force-app/main/default/permissionsets/P.permissionset-meta.xml', psConflict, true)).state, 'auto', 'with resolving automatically on: resolved');
    const page = '<FlexiPage xmlns="http://soap.sforce.com/2006/04/metadata">\n<<<<<<< HEAD\n    <a>1</a>\n=======\n    <a>2</a>\n>>>>>>> feature\n</FlexiPage>\n';
    for (const on of [false, true]) {
      const r = await W.autoResolve('force-app/main/default/flexipages/P.flexipage-meta.xml', page, on);
      assert.deepStrictEqual([r.kind, r.state, r.suggestion, r.conflicts, r.merged], ['xml', 'review', false, 1, page], 'a page: its conflict yours - auto ' + on);
    }
  });

  ok('borrowing for the pre-check: what the target lacks, read from Salesforce\u2019s own messages - custom names only, never a guess; a manifest for them; what a retrieve wrote, at its project path', async () => {
    const B = require('../src/core/copado/borrow');
    const got = B.missingFrom([
      { type: 'ApexClass', fullName: 'InvoiceService', problem: 'Variable does not exist: Region__c' },
      { type: 'ApexClass', fullName: 'InvoiceService', problem: 'Invalid type: TaxCalculator' },
      { type: 'Layout', fullName: 'Invoice__c-Invoice Layout', problem: 'In field: field - no CustomField named Invoice__c.Region__c found' },
      { type: 'Flow', fullName: 'Invoice_Approval', problem: 'The field "Tax_Rate__c" for the object "Invoice__c" doesn\u2019t exist.' },
      { type: 'ApexClass', fullName: 'X', problem: 'Invalid type: String' },
      { type: 'Layout', fullName: 'Account-A', problem: 'In field: field - no CustomField named Account.Industry found' },
      { type: 'PermissionSet', fullName: 'Ops', problem: 'Entity of type \'ApexClass\' named \'RefundService\' cannot be found' }]);
    assert.deepStrictEqual(got.map(m => m.type + ' ' + m.name + ' <- ' + m.needs.join(', ')), ['ApexClass TaxCalculator <- class InvoiceService', 'CustomField Invoice__c.Region__c <- layout Invoice__c-Invoice Layout', 'CustomField Invoice__c.Tax_Rate__c <- flow Invoice_Approval', 'ApexClass RefundService <- permission set Ops'],
      'an ambiguous message, a standard field, a standard type: none taken for missing');
    assert.ok(/<members>Invoice__c\.Region__c<\/members>\n        <members>Invoice__c\.Tax_Rate__c<\/members>\n        <name>CustomField<\/name>/.test(B.manifestFor(got, '62.0')));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cra borrow '));
    try {
      fs.mkdirSync(path.join(dir, 'force-app', 'main', 'default', 'classes'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'force-app', 'main', 'default', 'classes', 'TaxCalculator.cls'), 'x');
      assert.deepStrictEqual(B.collect(dir, 'force-app').map(f => f.rel), ['force-app/main/default/classes/TaxCalculator.cls']);
      // the source org's components of a type, through the CLI
      const sf = h.fakeSf(dir);
      assert.deepStrictEqual(await require('../src/core/sf/sfcli').listMetadata(sf, { type: 'CustomField', org: 'qa', cwd: dir }), ['Invoice__c.Due_Date__c', 'Invoice__c.Region__c', 'Invoice__c.Tax_Rate__c']);
    } finally { rmTree(dir); }
  });

  ok('a promotion\u2019s file lined up from its conflicts - the same as comparing every line, whatever was chosen or edited, and fast on 30,000 lines', () => {
    const CM = require('../src/core/merge/codeMerge'), MP = require('../src/core/merge/mergePanel');
    const f = 'public class A {\n    void a() {\n<<<<<<< HEAD\n        old();\n=======\n        nw();\n        more();\n>>>>>>> f\n    }\n    void b() {\n        x();\n    }\n<<<<<<< HEAD\n    // gone\n=======\n>>>>>>> f\n    void c() {\n    }\n}\n';
    const sides = t => [t.replace(/<<<<<<< HEAD\n([\s\S]*?)=======\n[\s\S]*?>>>>>>> [^\n]*\n/g, '$1'), t.replace(/<<<<<<< HEAD\n[\s\S]*?=======\n([\s\S]*?)>>>>>>> [^\n]*\n/g, '$1')];
    const [T, F] = sides(f), g = CM.fromConflictFile(f);
    const choose = (t, c) => { const k = CM.marks({ text: t, conflicts: g.conflicts, language: 'apex' }); return applyOps(t, k.rows.map((r, i) => c[i] ? r.actions.find(a => a.choice === c[i]).op : null).filter(Boolean)); };
    const o = { target: T, incoming: F, code: { conflicts: g.conflicts } };
    for (const t of [g.text, choose(g.text, ['target', 'target']), choose(g.text, ['feature', 'feature']), choose(g.text, ['both', null]), g.text.replace('        x();\n', '        x();\n        mine();\n')]) {
      const rows = CM.marks({ text: t, conflicts: g.conflicts, language: 'apex' }).rows;
      assert.deepStrictEqual(MP.fromConflicts(o, t, rows).segs, MP.threeWay(T, t, F), JSON.stringify(t).slice(0, 80));
    }
    // 30,000 lines: from the conflicts, not by comparing them all
    const fp = i => '    <fieldPermissions>\n        <editable>true</editable>\n        <field>Obj__c.F' + i + '__c</field>\n        <readable>true</readable>\n    </fieldPermissions>\n';
    let body = ''; for (let i = 0; i < 6000; i++) body += fp(i);
    const big = '<PermissionSet>\n<<<<<<< HEAD\n    <label>A</label>\n=======\n    <label>B</label>\n>>>>>>> f\n' + body + '<<<<<<< HEAD\n    <description>x</description>\n=======\n>>>>>>> f\n</PermissionSet>\n';
    const [BT, BF] = sides(big), bg = CM.fromConflictFile(big);
    const t0 = Date.now();
    const m = MP.marksFor({ git: true, codeView: 'threePanes', target: BT, incoming: BF, code: { conflicts: bg.conflicts, reviewed: new Map() } }, bg.text, 'order');
    assert.ok(Date.now() - t0 < 1500 && m.segs.length === 2, (Date.now() - t0) + ' ms, ' + m.segs.length + ' places');
  });

  ok('npm run tidy -- --check: what earlier versions removed, if a clone still has it, named - and CI fails on it; nothing deleted', () => {
    const { execFileSync } = require('child_process');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cra tidy '));
    try {
      execFileSync('git', ['archive', '--format=tar', '-o', path.join(dir, 'a.tar'), 'HEAD'], { cwd: path.join(__dirname, '..') });
      execFileSync('tar', ['-xf', 'a.tar'], { cwd: dir });
      fs.copyFileSync(path.join(__dirname, '..', 'scripts', 'tidy.js'), path.join(dir, 'scripts', 'tidy.js'));
      const run = () => { try { return { code: 0, out: execFileSync(process.execPath, ['scripts/tidy.js', '--check'], { cwd: dir, stdio: 'pipe' }).toString() }; } catch (e) { return { code: e.status, out: String(e.stderr) }; } };
      assert.deepStrictEqual(run(), { code: 0, out: 'nothing left over\n' });
      fs.writeFileSync(path.join(dir, 'src', 'liveMarks.js'), 'module.exports = {};\n');
      const r = run();
      assert.ok(r.code === 1 && /src\/liveMarks\.js/.test(r.out) && /npm run tidy/.test(r.out), JSON.stringify(r));
      assert.ok(fs.existsSync(path.join(dir, 'src', 'liveMarks.js')), 'nothing deleted');
      for (const wf of ['test.yml', 'release.yml']) assert.ok(/npm run tidy -- --check/.test(fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', wf), 'utf8')), wf);
    } finally { rmTree(dir); }
  });

  ok('the anonymiser: a file\u2019s shape kept - every line, the markers where they are, element names, the language\u2019s words - every other name replaced the same way everywhere, long numbers too', () => {
    const { anonymise } = require('../src/core/util/anonymise');
    const cls = '/** Acme Billing helper - US-0012345 */\npublic class AcmeBillingService {\n    public static List<AcmeInvoiceOption> load(Id acmeId) {\n<<<<<<< HEAD\n        return [SELECT Id FROM Acme_Invoice__c WHERE Ticket__c = \'12223645\'];\n=======\n        return null;\n>>>>>>> origin/feature/US-0012345\n    }\n}\n';
    const a = anonymise(cls);
    assert.ok(!/Acme|Billing|Invoice|Ticket|12223645|0012345/i.test(a.text), a.text);
    assert.deepStrictEqual(a.text.split('\n').map(l => /^(<{7}|={7}|>{7})/.test(l)), cls.split('\n').map(l => /^(<{7}|={7}|>{7})/.test(l)), 'the markers where they were');
    assert.ok(/public class X\d+ \{/.test(a.text) && /List<X\d+>/.test(a.text) && /__c WHERE/.test(a.text) && /^<<<<<<< HEAD$/m.test(a.text) && /^>>>>>>> origin\/feature\/anonymised$/m.test(a.text));
    const xml = '<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">\n    <fieldPermissions>\n        <field>Acme_Invoice__c.Region__c</field>\n    </fieldPermissions>\n</PermissionSet>\n';
    const ax = anonymise(xml).text;
    assert.ok(/<fieldPermissions>/.test(ax) && /<field>X\d+__c\.X\d+__c<\/field>/.test(ax) && !/Acme|Region/.test(ax), ax);
    assert.strictEqual(anonymise(cls).text, a.text, 'the same file, the same names');
  });

  // every case in test/corpus - shapes of real conflict files, anonymised (npm run corpus -- add) - against the engine
  for (const name of fs.existsSync(path.join(__dirname, 'corpus')) ? fs.readdirSync(path.join(__dirname, 'corpus')).sort() : []) {
    ok('the corpus: ' + name + ' - every conflict found, each version recognised once accepted, the panes lined up exactly as by comparing every line', () => {
      const CM = require('../src/core/merge/codeMerge'), MP = require('../src/core/merge/mergePanel'), U = require('../src/core/merge/unionMerge');
      const text = fs.readFileSync(path.join(__dirname, 'corpus', name), 'utf8');
      const sides = t => [t.replace(/<<<<<<< [^\n]*\n([\s\S]*?)=======\n[\s\S]*?>>>>>>> [^\n]*\n/g, '$1'), t.replace(/<<<<<<< [^\n]*\n[\s\S]*?=======\n([\s\S]*?)>>>>>>> [^\n]*\n/g, '$1')];
      const [T, F] = sides(text), g = CM.fromConflictFile(text);
      assert.ok(!/^(<{7}|={7}|>{7})/m.test(g.text), 'no markers left');
      const lang = /\.(cls|trigger)$/.test(name) ? 'apex' : /\.js$/.test(name) ? 'javascript' : null;
      const look = t => CM.marks({ text: t, conflicts: g.conflicts, language: lang, reviewed: new Map() });
      const k0 = look(g.text);
      assert.deepStrictEqual([k0.rows.length, k0.counts.needs], [g.conflicts.length, g.conflicts.length], 'every conflict found, every one to choose');
      // each version, accepted one conflict at a time: recognised as that one - and lined up as by comparing every line
      for (const choice of ['target', 'feature', 'both']) {
        let t = g.text;
        for (let i = 0; i < g.conflicts.length; i++) { const r = look(t).rows[i]; t = applyOps(t, [r.actions.find(x => x.choice === choice).op]); }
        const rows = look(t).rows;
        assert.ok(rows.every(r => r.chosen === choice || r.q === r.p || r.b0 === r.b1 || (choice === 'both' && (r.chosen === 'target' || r.chosen === 'feature'))), choice + ': ' + rows.map(r => r.chosen).join());
        // lined up from the conflicts - each one's place exactly its two versions, none overlapping, none out of order
        // (comparing every line can pair a repeated line differently: a valid diff, but not the block as Copado made it)
        const fast = MP.fromConflicts({ target: T, incoming: F, code: { conflicts: g.conflicts } }, t, rows);
        assert.ok(fast, choice + ': lined up from the conflicts');
        for (const c of g.conflicts) {
          const nT = c.target.split(/(?<=\n)/).filter(Boolean).length, nF = c.feature.split(/(?<=\n)/).filter(Boolean).length;
          if (c.target !== c.feature) assert.ok(fast.segs.some(x => x.l1 - x.l0 === nT && x.f1 - x.f0 === nF), choice + ': a place for ' + c.id);
        }
        fast.segs.forEach((x, i) => { const y = fast.segs[i + 1]; if (y) assert.ok(x.l1 <= y.l0 && x.r1 <= y.r0 && x.f1 <= y.f0, choice + ': in order'); });
      }
      const type = (/<([A-Za-z]\w*)[\s>]/.exec(text.replace(/<\?[\s\S]*?\?>/, '')) || [])[1];
      if (type && require('../src/core/merge/mergeStart').ADDITIVE.has(type)) { const u = U.resolve(text, type); assert.ok(u.ok ? !/^(<{7}|={7}|>{7})/m.test(u.text) : /not whole entries/.test(u.reason), JSON.stringify(u).slice(0, 120)); }
    });
  }

  ok('Save diagnostics: what the merge is, and Copado\u2019s conflict file and your resolution with every name replaced alike - saved in the working folder, opened for you to review', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cra diag '));
    try {
      const put = (n, t) => { const f = path.join(root, n); fs.writeFileSync(f, t); return f; };
      const conflict = 'public class AcmeBilling {\n<<<<<<< HEAD\n    Integer acmeTotal = 1;\n=======\n    Integer acmeTotal = 2;\n>>>>>>> origin/feature/US-0012345\n}\n';
      const T = 'public class AcmeBilling {\n    Integer acmeTotal = 1;\n}\n', F = T.replace('= 1', '= 2');
      const mv = await realMergeView(root, {});
      await mv.deps().startSession(mv.vs.Uri.file(put('t.cls', T)), mv.vs.Uri.file(put('f.cls', F)), null, { applyToUri: mv.vs.Uri.file(put('r.cls', conflict)), applyOnSave: true, openAfterApply: false, theirs: 'the feature branch', copado: true, conflictText: conflict, startFrom: null });
      const w = mv.webviews[mv.webviews.length - 1];
      await w.send({ type: 'ready' });
      await w.send({ type: 'diagnostics', text: w.last('init').text });
      const dir = path.join(root, '.copado', 'diagnostics'), files = fs.readdirSync(dir);
      assert.strictEqual(files.length, 1);
      const d = fs.readFileSync(path.join(dir, files[0]), 'utf8');
      assert.ok(/a promotion\u2019s file - Copado\u2019s conflict file, apex/.test(d) && /conflicts 1, to resolve 1/.test(d), d.slice(0, 400));
      assert.ok(!/Acme|acmeTotal|0012345/i.test(d), 'no name left: ' + d);
      const cls = /public class (X\d+) \{/.exec(d);
      assert.ok(cls && (d.match(new RegExp('public class ' + cls[1] + ' \\{', 'g')) || []).length === 2, 'the same name in both texts');
      assert.ok(/^<<<<<<< HEAD$/m.test(d) && /^>>>>>>> origin\/feature\/anonymised$/m.test(d), 'the markers kept');
      assert.ok(mv.vs.log.opened.some(u => /diagnostics-/.test(String(u && ((u.uri && u.uri.fsPath) || u.fsPath || u)))), 'opened for you to review');
    } finally { rmTree(root); }
  });

  ok('a promotion\u2019s file of 60,000 lines with conflicts of 13,000 and 18,000: each large text goes to the page once - every update after it a few kilobytes - and accepting still works', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cra huge '));
    try {
      const fp = i => '    <fieldPermissions>\n        <editable>true</editable>\n        <field>Obj__c.F' + i + '__c</field>\n        <readable>true</readable>\n    </fieldPermissions>\n';
      const run = (a, b) => { let t = ''; for (let i = a; i < b; i++) t += fp(i); return t; };
      // git set most of the file against a few lines - twice, the second cut through an entry
      // a layout - its conflicts are yours (a permission set's would join)
      const conflict = '<?xml version="1.0" encoding="UTF-8"?>\n<Layout xmlns="http://soap.sforce.com/2006/04/metadata">\n<<<<<<< HEAD\n' + run(0, 2680) + '=======\n    <label>A</label>\n>>>>>>> origin/feature/US-0012345\n' +
        run(2680, 4000) + '<<<<<<< HEAD\n    <fieldPermissions>\n' + run(4000, 7750) + '=======\n    <fieldPermissions>\n        <editable>false</editable>\n>>>>>>> origin/feature/US-0012345\n        <field>Obj__c.Z__c</field>\n    </fieldPermissions>\n</Layout>\n';
      const sides = t => [t.replace(/<<<<<<< [^\n]*\n([\s\S]*?)=======\n[\s\S]*?>>>>>>> [^\n]*\n/g, '$1'), t.replace(/<<<<<<< [^\n]*\n[\s\S]*?=======\n([\s\S]*?)>>>>>>> [^\n]*\n/g, '$1')];
      const [T, F] = sides(conflict), put = (n, t) => { const f = path.join(root, n); fs.writeFileSync(f, t); return f; };
      const mv = await realMergeView(root, {});
      const r = put('r.xml', conflict);
      await mv.deps().startSession(mv.vs.Uri.file(put('t.xml', T)), mv.vs.Uri.file(put('f.xml', F)), null, { applyToUri: mv.vs.Uri.file(r), applyOnSave: true, openAfterApply: false, copado: true, conflictText: conflict, startFrom: null });
      const w = mv.webviews[mv.webviews.length - 1];
      await w.send({ type: 'ready' });
      const init = w.last('init'), size = x => JSON.stringify(x).length;
      assert.ok(T.split('\n').length > 38000 && init.marks.counts.needs === 2, 'two conflicts to resolve: ' + JSON.stringify(init.marks.counts));
      assert.deepStrictEqual(Object.keys(init.versions).length, 2, 'each conflict\u2019s versions, once');
      assert.ok(init.marks.rows.every(x => x.actions.every(a => a.op.insert == null && a.op.expect == null) && x.ghosts.every(g => !g.lines)), 'the rows name their versions - they do not carry them');
      // an edit: a few kilobytes back, not megabytes
      await w.send({ type: 'text', seq: 3, text: init.text + '\n' });
      const upd = w.last('marks');
      assert.ok(size(upd) < 50000 && upd.marks.left === undefined && upd.marks.feat === undefined, size(upd) + ' bytes for one edit');
      // the feature's version accepted, as the page builds it from the table: saved
      const row = init.marks.rows[0], v = init.versions[row.id];
      const L = init.text.split(/(?<=\n)/); L.splice(row.actions[1].op.b0, row.actions[1].op.b1 - row.actions[1].op.b0, v.feature);
      await w.send({ type: 'text', seq: 4, text: L.join('') });
      assert.deepStrictEqual(w.last('marks').marks.rows.map(x => x.chosen), ['feature', 'none']);
    } finally { rmTree(root); }
  });

  ok('a permission set git cut through: joined whole - the target\u2019s kept, the feature\u2019s added after its kind, the same once, more access applied; less access a conflict, for each kind of setting; a muting permission set the other way; a label\u2019s value applied', () => {
    const U = require('../src/core/merge/unionMerge');
    const fp = (f, e, r) => '    <fieldPermissions>\n        <editable>' + e + '</editable>\n        <field>' + f + '</field>\n        <readable>' + r + '</readable>\n    </fieldPermissions>\n';
    const ca = (c, on) => '    <classAccesses>\n        <apexClass>' + c + '</apexClass>\n        <enabled>' + on + '</enabled>\n    </classAccesses>\n';
    const tab = (t, v) => '    <tabSettings>\n        <tab>' + t + '</tab>\n        <visibility>' + v + '</visibility>\n    </tabSettings>\n';
    const doc = (root, b) => '<?xml version="1.0" encoding="UTF-8"?>\n<' + root + ' xmlns="http://soap.sforce.com/2006/04/metadata">\n' + b + '</' + root + '>\n';
    const cut = '    <fieldPermissions>\n        <editable>true</editable>\n';
    const conflict = (root, ours, theirs) => doc(root, '<<<<<<< HEAD\n' + ours + cut + '=======\n' + theirs + cut + '>>>>>>> origin/feature/US-0012345\n        <field>A__c.Cut__c</field>\n        <readable>true</readable>\n    </fieldPermissions>\n');
    const r = U.resolve(conflict('PermissionSet',
      fp('A__c.Only_target__c', 'true', 'true') + fp('A__c.Same__c', 'true', 'true') + fp('A__c.Wider__c', 'false', 'true') + fp('A__c.Narrower__c', 'true', 'true') + ca('Svc', 'true') + tab('Tab_A', 'Visible') + '    <label>Old</label>\n',
      fp('A__c.Same__c', 'true', 'true') + fp('A__c.Wider__c', 'true', 'true') + fp('A__c.Narrower__c', 'false', 'true') + fp('A__c.Only_feature__c', 'true', 'true') + ca('Svc', 'false') + tab('Tab_A', 'None') + '    <label>New</label>\n'), 'PermissionSet');
    assert.ok(r.ok && r.narrowed === 3, JSON.stringify(r).slice(0, 300));
    const blocks = r.text.split(/^<{7}[^\n]*\n/m).slice(1).map(b => b.split(/^={7}\n/m)[0]);
    assert.deepStrictEqual(blocks.map(b => (/<(field|apexClass|tab)>([^<]+)</.exec(b) || [])[2]), ['Svc', 'A__c.Narrower__c', 'Tab_A'], 'F3 (5.9): in Salesforce\u2019s order - less access - editable, enabled, a tab\u2019s visibility - each a conflict, the target\u2019s entry against the feature\u2019s');
    const resolved = r.text.replace(/^<{7}[^\n]*\n[\s\S]*?^>{7}[^\n]*\n/gm, '');
    const fields = [...resolved.matchAll(/<field>([^<]+)<\/field>/g)].map(m => m[1]);
    assert.deepStrictEqual(fields, ['A__c.Cut__c', 'A__c.Only_feature__c', 'A__c.Only_target__c', 'A__c.Same__c', 'A__c.Wider__c'], 'F3 (5.9): the target\u2019s kept, the same once, the feature\u2019s added in its place - all in Salesforce\u2019s order');
    assert.ok(/<field>A__c\.Wider__c<\/field>/.test(resolved) && /<editable>true<\/editable>\n        <field>A__c\.Wider__c/.test(resolved), 'more access: applied');
    assert.ok(/<label>New<\/label>/.test(resolved) && !/<label>Old<\/label>/.test(resolved), 'a label: the feature\u2019s');
    // a muting permission set mutes with true: turning one on takes access away - that is the conflict there
    const m = U.resolve(conflict('MutingPermissionSet', ca('Svc', 'false') + ca('Other', 'true'), ca('Svc', 'true') + ca('Other', 'false')), 'MutingPermissionSet');
    assert.ok(m.ok && m.narrowed === 1 && /<apexClass>Svc<\/apexClass>[\s\S]*?^={7}/m.test(m.text), 'muting: true is less access');
    // labels grant nothing - but a value the two branches hold differently is yours to choose (B2.10, 5.1)
    const lb = U.resolve(doc('CustomLabels', '<<<<<<< HEAD\n    <labels>\n        <fullName>A</fullName>\n        <value>Old</value>\n=======\n    <labels>\n        <fullName>A</fullName>\n        <value>New</value>\n>>>>>>> f\n    </labels>\n'), 'CustomLabels');
    assert.ok(lb.ok && lb.narrowed === 1 && lb.values === 1 && /<value>Old<\/value>[^=]*\n={7}\n[\s\S]*<value>New<\/value>/.test(lb.text), lb.text);
    // a side that is not valid XML: not joined - said
    assert.deepStrictEqual(U.resolve(doc('PermissionSet', '<<<<<<< HEAD\n    <label>A</label>\n</PermissionSet>\n=======\n    <label>B</label>\n>>>>>>> f\n'), 'PermissionSet').ok, false);
  });

  ok('a permission set that grants less opens with only those choices - no Accept both, one entry twice would be a duplicate; one that does not join has no Accept feature, said; the promotion page never takes either for you', async () => {
    const W = require('../src/core/copado/promotionWork'), MP = require('../src/core/merge/mergePanel'), CM = require('../src/core/merge/codeMerge');
    const fp = (f, e) => '    <fieldPermissions>\n        <editable>' + e + '</editable>\n        <field>' + f + '</field>\n        <readable>true</readable>\n    </fieldPermissions>\n';
    const narrow = '<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">\n<<<<<<< HEAD\n' + fp('A__c.X__c', 'true') + '    <fieldPermissions>\n=======\n' + fp('A__c.X__c', 'false') + fp('A__c.New__c', 'true') + '    <fieldPermissions>\n>>>>>>> f\n        <editable>true</editable>\n        <field>A__c.Cut__c</field>\n        <readable>true</readable>\n    </fieldPermissions>\n</PermissionSet>\n';
    for (const on of [false, true]) {
      const r = await W.autoResolve('force-app/main/default/permissionsets/P.permissionset-meta.xml', narrow, on);
      assert.deepStrictEqual([r.state, r.suggestion, r.conflicts], ['review', false, 1], 'less access: never taken for you - auto ' + on);
      assert.ok(/1 access change to choose/.test(r.note), r.note);
    }
    // the editor: only that choice - target or feature, never both
    const u = require('../src/core/merge/unionMerge').resolve(narrow, 'PermissionSet'), g = CM.fromConflictFile(u.text);
    const o = { git: true, unionKind: 'narrowed', codeView: 'threePanes', typeName: 'PermissionSet', target: '', incoming: '', code: { conflicts: g.conflicts, reviewed: new Map() } };
    const m = MP.forPage(MP.marksFor(o, g.text, 'order'), true, o);
    assert.deepStrictEqual([m.counts.needs, m.rows[0].actions.map(a => a.choice)], [1, ['target', 'feature']]);
    // did not join: every choice but the feature's
    const f = MP.forPage(MP.marksFor(Object.assign({}, o, { unionKind: 'fallback' }), g.text, 'order'), true, Object.assign({}, o, { unionKind: 'fallback' }));
    assert.deepStrictEqual(f.rows[0].actions.map(a => a.choice), ['target', 'both']);
  });

  ok('large files compared in little memory: 4 lines against 18,000 at once, and the same as lineDiff on small ones', () => {
    const MP = require('../src/core/merge/mergePanel'), { lineDiff } = require('../src/core/merge/mergeAlign');
    const big = []; for (let i = 0; i < 18000; i++) big.push('    <x>' + (i % 7) + '</x>\n');
    const anchor = n => '<a' + n + '/>\n';
    const A = [anchor(1)].concat(['    <x>1</x>\n', '    <y/>\n', '    <x>3</x>\n', '    <z/>\n'], [anchor(2)]), B = [anchor(1)].concat(big, [anchor(2)]);
    const t0 = Date.now(), p = MP.linesApart(A.concat(new Array(4000).fill('    <pad/>\n')), B.concat(new Array(4000).fill('    <pad/>\n')));
    assert.ok(Date.now() - t0 < 3000 && p.length > 0, (Date.now() - t0) + ' ms');
    const small1 = ['a\n', 'b\n', 'c\n', 'd\n'], small2 = ['a\n', 'x\n', 'c\n', 'd\n', 'e\n'];
    assert.deepStrictEqual(MP.linesApart(small1, small2), lineDiff(small1, small2, 0));
  });

};
