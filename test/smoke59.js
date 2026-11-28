'use strict';

/**
 * The tests of 5.9: the union pipeline, version two - both sides in Salesforce's order before they are compared (F3),
 * a layout assignment by its record type (B1), what the feature took out a choice (B2) - and what changed in Copado
 * since a fetch (B10).
 */
const assert = require('assert');

module.exports = (ok, section) => {
  section('5.9: the union pipeline, version two');
  const U = require('../src/core/merge/unionMerge');
  const W = require('../src/core/copado/promotionWork');
  const PS = 'force-app/main/default/permissionsets/Ops.permissionset-meta.xml';
  const PR = 'force-app/main/default/profiles/Sales.profile-meta.xml';
  const fp = (f, e) => '    <fieldPermissions>\n        <editable>' + e + '</editable>\n        <field>' + f + '</field>\n        <readable>true</readable>\n    </fieldPermissions>\n';
  const la = (l, rt) => '    <layoutAssignments>\n        <layout>' + l + '</layout>\n' + (rt ? '        <recordType>' + rt + '</recordType>\n' : '') + '    </layoutAssignments>\n';
  const file = (root, before, ours, theirs, base, after) => '<?xml version="1.0" encoding="UTF-8"?>\n<' + root + ' xmlns="http://soap.sforce.com/2006/04/metadata">\n' + (before || '') +
    '<<<<<<< HEAD\n' + ours + (base != null ? '||||||| base\n' + base : '') + '=======\n' + theirs + '>>>>>>> feature\n' + (after || '') + '</' + root + '>\n';

  ok('F3 - two versions that differ only in order: no conflict, and the file is ready as the target', async () => {
    const a = fp('Account.A__c', true) + fp('Account.B__c', true) + fp('Account.C__c', false);
    const b = fp('Account.C__c', false) + fp('Account.A__c', true) + fp('Account.B__c', true);
    const text = file('PermissionSet', '', a, b);
    const u = U.resolve(text, 'PermissionSet');
    assert.strictEqual(u.narrowed, 0);
    const r = await W.autoResolve(PS, text, false);
    assert.deepStrictEqual([r.state, !!r.sameAsTarget], ['auto', true]);
  });

  ok('F3 - both sides and the result in Salesforce\u2019s order; an entry only the feature has sits among its kind, in all three', () => {
    const text = file('PermissionSet', '', fp('Account.D__c', true) + fp('Account.A__c', true), fp('Account.A__c', true) + fp('Account.B__c', true) + fp('Account.D__c', true));
    const u = U.resolve(text, 'PermissionSet');
    const fields = t => [...String(t).matchAll(/<field>([^<]+)<\/field>/g)].map(m => m[1]);
    assert.deepStrictEqual(fields(u.sides.ours), ['Account.A__c', 'Account.D__c'], 'the target, sorted');
    assert.deepStrictEqual(fields(u.sides.theirs), ['Account.A__c', 'Account.B__c', 'Account.D__c'], 'the feature, sorted');
    assert.deepStrictEqual(fields(u.text), ['Account.A__c', 'Account.B__c', 'Account.D__c'], 'the feature\u2019s B__c between A and D');
    assert.strictEqual(U.sortSide(u.text, 'PermissionSet'), u.text, 'the result is already in order');
  });

  ok('F3 - the promotion\u2019s reference files are the sorted sides, so the panes line up; a side that is not XML is left as it is', async () => {
    const text = file('PermissionSet', '', fp('Account.D__c', true) + fp('Account.A__c', true), fp('Account.A__c', true) + fp('Account.D__c', false));
    const r = await W.autoResolve(PS, text, false);
    assert.ok(r.sides.ours.indexOf('Account.A__c') < r.sides.ours.indexOf('Account.D__c'));
    assert.strictEqual(U.sortSide('<PermissionSet><broken>', 'PermissionSet'), '<PermissionSet><broken>');
  });

  ok('B1 - a profile\u2019s record type gets one layout: the feature\u2019s other layout for it is a choice, never a second assignment', async () => {
    const text = file('Profile', '    <custom>true</custom>\n', la('Account-Layout A', 'Account.Sales'), la('Account-Layout B', 'Account.Sales'), null, '    <userLicense>Salesforce</userLicense>\n');
    const u = U.resolve(text, 'Profile');
    assert.strictEqual(u.narrowed, 1, 'one choice');
    const resolved = u.text.replace(/^<{7}[^\n]*\n[\s\S]*?^>{7}[^\n]*\n/gm, '');
    assert.strictEqual((resolved.match(/<layoutAssignments>/g) || []).length, 0, 'the assignment is in the choice, not twice');
    assert.strictEqual((u.text.match(/<recordType>Account.Sales<\/recordType>/g) || []).length, 2, 'target\u2019s and feature\u2019s, one each side');
    // with the ancestor showing only the feature changed it: the feature's, no question
    const base = file('Profile', '    <custom>true</custom>\n', la('Account-Layout A', 'Account.Sales'), la('Account-Layout B', 'Account.Sales'), la('Account-Layout A', 'Account.Sales'), '    <userLicense>Salesforce</userLicense>\n');
    const u2 = U.resolve(base, 'Profile');
    assert.strictEqual(u2.narrowed, 0);
    assert.ok(/Account-Layout B/.test(u2.text) && !/Account-Layout A/.test(u2.text), 'only the feature changed it: taken');
    // two assignments for one record type in a profile are an error the checks name
    const X = require('../src/core/xml/xmlParser');
    const two = '<Profile xmlns="x">\n' + la('Account-Layout A', 'Account.Sales') + la('Account-Layout B', 'Account.Sales') + '</Profile>\n';
    assert.ok(require('../src/core/metadata/rules').check(X.parse(two), {}).some(v => v.id === 'layoutAssignment.oneLayoutPerRecordType'));
  });

  ok('B2 - what the ancestor had and the target still has, and the feature took out: a choice - keep or remove - never kept silently', async () => {
    const text = file('PermissionSet', '', fp('Account.Old__c', true) + fp('Account.T__c', true), fp('Account.F__c', true), fp('Account.Old__c', true));
    const u = U.resolve(text, 'PermissionSet');
    assert.strictEqual(u.removedByFeature, 1);
    const g = require('../src/core/merge/codeMerge').fromConflictFile(u.text);
    const c = g.conflicts.find(x => /Old__c/.test(x.target));
    assert.ok(c && !String(c.feature).trim(), 'the target\u2019s entry against nothing');
    const r = await W.autoResolve(PS, text, false);
    assert.deepStrictEqual([r.state, r.conflicts], ['review', 1]);
    assert.ok(/took out/.test(r.note), r.note);
    // without the ancestor it cannot be known: the target's kept, as before
    assert.strictEqual(U.resolve(file('PermissionSet', '', fp('Account.Old__c', true), fp('Account.F__c', true)), 'PermissionSet').removedByFeature, 0);
  });

  ok('B10 - what changed in Copado since the fetch, in words: more or fewer conflict files, one changed, stories added', () => {
    const was = { attachments: 12, newest: '2026-11-01T00:00:00Z', stories: 4 };
    assert.deepStrictEqual(W.signatureChanges(was, { attachments: 12, newest: '2026-11-01T00:00:00Z', stories: 4 }), []);
    assert.deepStrictEqual(W.signatureChanges(was, { attachments: 13, newest: '2026-11-02T00:00:00Z', stories: 5 }), ['13 conflict files now, 12 when fetched', '5 stories now, 4 when fetched']);
    assert.deepStrictEqual(W.signatureChanges(was, { attachments: 12, newest: '2026-11-03T00:00:00Z' }), ['a conflict file changed']);
    assert.deepStrictEqual(W.signatureOf([{ Name: 'US-1 force-app/main/default/classes/A.cls', LastModifiedDate: 'b' }, { Name: 'notes.txt', LastModifiedDate: 'z' }, { Name: 'RESOLVED US-2 force-app/x/B.cls', LastModifiedDate: 'a' }]),
      { attachments: 2, newest: 'b' }, 'only conflict files count');
  });
};
