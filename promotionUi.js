'use strict';

/**
 * The Promotion panel: one Copado promotion's conflicts, fetched at once into a
 * local workspace, resolved automatically where nothing needs deciding, reviewed
 * file by file where it does, uploaded in one go, and optionally validated
 * first. The logic lives in src/promotionWork.js; this is the VS Code side.
 */
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const W = require('./src/core/copado/promotionWork');
const P = require('./src/core/copado/promotion');
const L = require('./src/core/copado/lifecycle');
const J = require('./src/core/copado/jobs');
const X = require('./src/core/xml/xmlParser');
const libs = { X, duplicates: require('./src/core/metadata/duplicates'), rules: require('./src/core/metadata/rules') };

let h;          // helpers from the release module
let ctx;
let current = null;   // { s: store, promotion, info: { back, sides, login, pipelineId, sourceBranch }, jobs }
const changed = new vscode.EventEmitter();

// 6.2: several files at once, and a file's conflicts on demand - src/features/fileActions.js
let fileActions = null;
const actions = () => fileActions || (fileActions = require('./src/features/fileActions').create({ vscode, current: () => current, entry, setState, changed: () => changed.fire() }));

function activate(context, helpers) {
  h = helpers;
  ctx = context;
  // the deployment watch's timer stops with the extension
  context.subscriptions.push(changed);
  const cmd = h.cmd;
  // the one starting point here: everything else is on the page, so it opens there
  cmd('cmr.promotion.open', async () => { await vscode.commands.executeCommand('cmr.page.open'); return open(); });
  if (h.onValidation) context.subscriptions.push(h.onValidation(() => changed.fire()));
  // a code file finished in the editor moves to Ready by itself
  context.subscriptions.push(vscode.workspace.onDidSaveTextDocument(doc => {
    if (!current) return;
    pcSaved(doc.uri.fsPath);
    const rel = relInStore(doc.uri.fsPath, 'resolved');
    const st = current.s.load();
    if (!rel || !st || !st.files[rel]) return;
    const e = st.files[rel];
    if (['code', 'review', 'error', 'auto'].includes(e.state) && !P.hasMarkers(doc.getText())) {
      e.state = 'resolved'; e.note = 'resolved here';
      current.s.save(st); changed.fire();
    }
  }));
}

function relInStore(fsPath, folder) {
  if (!current) return null;
  const base = path.resolve(current.s.dir, folder) + path.sep;
  const p = path.resolve(fsPath);
  return p.toLowerCase().startsWith(base.toLowerCase()) ? p.slice(base.length).split(path.sep).join('/') : null;
}

/* ------------------------------------------------------------ open and refresh */

function needOrg() {
  const c = h.rc();
  if (c.copadoOrg) return c;
  vscode.window.showInformationMessage('Set the Copado org first - the alias of the org where Copado runs, logged in with the Salesforce CLI.', 'Open settings')
    .then(p => { if (p) vscode.commands.executeCommand('workbench.action.openSettings', 'cmr.copado.org'); });
  return null;
}

async function api(c) { return h.copadoApi(c, h.projectRoot(), (await h.apiVersion()) || '62.0'); }

/** The promotion: typed, pasted as a Copado link, or picked from the recent ones. */
async function askPromotion() {
  const recent = ctx.workspaceState.get('cmr.recentPromotions', []);
  const dir = (await h.deps.storageDir('promotions')).fsPath;
  prune(dir);
  let local = [];
  try { local = fs.readdirSync(dir).filter(n => fs.existsSync(path.join(dir, n, 'promotion.json'))); } catch (e) { /* none yet */ }
  const names = [...new Set(recent.concat(local))];
  if (names.length) {
    const pick = await vscode.window.showQuickPick([{ label: '$(search) Another promotion\u2026', other: true }].concat(names.map(n => ({ label: n, description: 'fetched before' }))),
      { title: 'Open a promotion from Copado', ignoreFocusOut: true });
    if (!pick) return null;
    if (!pick.other) return pick.label;
  }
  const v = await vscode.window.showInputBox({ title: 'Open a promotion from Copado', prompt: 'A promotion, a user story, or the promotion\u2019s Copado link',
    placeHolder: 'P12345, US-0012345 or https://\u2026/copado__Promotion__c/a0P\u2026/view', ignoreFocusOut: true,
    validateInput: x => promotionRef(x) ? null : 'A promotion such as P12345, a user story such as US-0012345, or a Copado link to a promotion' });
  return v ? promotionRef(v) : null;
}

/** Removes finished promotions - every file uploaded or resolved in Copado - not touched for the configured days. */
function prune(dir) {
  const days = Number(require('./src/platform/settings').read(vscode.workspace.getConfiguration('cmr'), 'storage.keepDays'));
  if (!(days > 0)) return;
  let names = [];
  try { names = fs.readdirSync(dir); } catch (e) { return; }
  for (const n of names) {
    const s = W.store(path.join(dir, n));
    const st = s.load();
    if (!st || !st.syncedAt || Date.now() - Date.parse(st.syncedAt) < days * 864e5) continue;
    if (Object.values(st.files).every(e => e.state === 'uploaded' || e.state === 'copado')) fs.rmSync(s.dir, { recursive: true, force: true });
  }
}

function promotionRef(v) {
  const s = String(v || '').trim();
  const link = /copado__Promotion__c\/([a-zA-Z0-9]{15,18})/.exec(s);
  if (link) return link[1];
  if (/^(P-?\d+|(US-?)?\d+|[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?)$/i.test(s)) return s;
  return null;
}

async function open() {
  h.requireTrust('Opening a promotion runs the Salesforce CLI');
  const c = needOrg();
  if (!c) return;
  const ref = await askPromotion();
  if (!ref) return;
  return openRef(ref);
}

/** Opens a promotion by number, story, record id or Copado link - for the command and the page. */
async function openRef(input) {
  h.requireTrust('Opening a promotion runs the Salesforce CLI');
  const c = needOrg();
  if (!c) return;
  const ref = promotionRef(input) || String(input || '').trim();
  if (!ref) return;
  // fetched before: opened from this machine - Copado asked only by Refresh
  if (await openKept(ref)) return;
  const a = await api(c);
  let found;
  await withCancel({ title: 'Looking for ' + ref + ' in Copado' }, async () => {
    found = await P.promotionConflicts(a, ref);
  });
  const inConflict = p => p.conflicts.some(x => !x.resolution) || (/conflict/i.test(p.status || '') && !/resolved/i.test(p.status || ''));
  const list = found.promotions.slice().sort((a, b) => (inConflict(b) ? 1 : 0) - (inConflict(a) ? 1 : 0));
  if (!list.length) { vscode.window.showInformationMessage('No promotion found for ' + ref + '.'); return; }
  const promotion = list.length === 1 ? list[0] : ((await vscode.window.showQuickPick(list.map(p => ({ label: p.name, description: (p.status || '') + (inConflict(p) ? ' \u00b7 ' + p.conflicts.filter(x => !x.resolution).length + ' conflict file(s)' : ''),
    detail: (p.from || '?') + ' \u2192 ' + (p.to || '?'), p })), { title: 'Which promotion?', ignoreFocusOut: true })) || {}).p;
  if (!promotion) return;
  await load(promotion, c, a);
  ctx.workspaceState.update('cmr.recentPromotions', [promotion.name].concat(ctx.workspaceState.get('cmr.recentPromotions', []).filter(n => n !== promotion.name)).slice(0, 10));
}

/** A promotion fetched before, opened from what is kept: no Copado call - Refresh asks Copado again. */
async function openKept(ref) {
  if (!/^P\d+$/i.test(ref)) return false;
  const dir = path.join((await h.deps.storageDir('promotions')).fsPath, ref.toUpperCase().replace(/[^\w.-]/g, '_'));
  const s = W.store(dir), st = fs.existsSync(dir) ? s.load() : null;
  if (!st || !st.promotionRec || !st.syncedAt || !Object.keys(st.files || {}).length) return false;
  current = { s, promotion: st.promotionRec, info: st.infoRec || null, jobs: current && current.promotion.id === st.promotionRec.id ? current.jobs : null, components: current && current.promotion.id === st.promotionRec.id ? current.components : null };
  W.logEvent(st, 'fetch', 'Opened from this machine', 'as fetched ' + new Date(st.syncedAt).toLocaleString() + ' \u2013 Refresh asks Copado');
  s.save(st);
  // B10: in the background, two cheap questions to Copado - has anything changed since the fetch? - said with Refresh
  staleCheck(s, st.promotionRec.id).catch(() => { /* offline: what is here is what you get */ });
  // Re-create promotion branch ticked by the extension: unticked once Copado has validated - read on open and on Refresh
  if (st.recreate && vscode.workspace.isTrusted) readJobs({ notify: false, once: true }).catch(() => {});
  ctx.workspaceState.update('cmr.recentPromotions', [st.promotionRec.name].concat(ctx.workspaceState.get('cmr.recentPromotions', []).filter(n => n !== st.promotionRec.name)).slice(0, 10));
  changed.fire();
  return true;
}

async function staleCheck(s, promotionId) {
  const c = h.rc();
  if (!c.copadoOrg || !vscode.workspace.isTrusted) return;
  const a = await api(c);
  const now = await W.copadoSignature(a, promotionId);
  const st = s.load();
  if (!st || !current || current.s.dir !== s.dir) return;
  const what = W.signatureChanges(st.copadoSig, now);
  if (st.copadoSig && st.copadoSig.stories == null && now.stories != null) { st.copadoSig.stories = now.stories; s.save(st); }
  if (!what.length) return;
  W.logEvent(st, 'fetch', 'Changed in Copado since the fetch', what.join('; '));
  s.save(st);
  changed.fire();
  // never waited on: a notification closed unanswered must not hold anything
  vscode.window.showInformationMessage(st.name + ' changed in Copado since it was fetched: ' + what.join('; ') + '.', 'Refresh')
    .then(go => { if (go === 'Refresh' && current && current.s.dir === s.dir) return refresh(); }, () => {});
}

async function load(promotion, c, a) {
  const dir = path.join((await h.deps.storageDir('promotions')).fsPath, promotion.name.replace(/[^\w.-]/g, '_'));
  const s = W.store(dir);
  current = { s, promotion, info: (current && current.promotion.id === promotion.id && current.info) || null, jobs: current && current.promotion.id === promotion.id ? current.jobs : null, components: current && current.promotion.id === promotion.id ? current.components : null };
  const t0 = Date.now();
  let r;
  await withCancel({ title: 'Opening ' + promotion.name }, async progress => {
    progress.report({ message: autoOn() ? 'Getting the conflicts and settling the easy ones for you' : 'Getting the conflicts - nothing is resolved without you' });
    const [synced, info] = await Promise.all([W.sync(a, s, promotion, { copadoOrg: c.copadoOrg, autoResolve: autoOn() }), facts(promotion, c, a).catch(e => { h.output.appendLine('copado: ' + e.message); return null; })]);
    r = synced;
    if (info) current.info = info;
  });
  // 6.4: engine 2 - the conflicts from the branches, Copado's conflict still winning
  if (require('./src/platform/settings').read(vscode.workspace.getConfiguration('cmr'), 'merge.engine') === 'branches') await branchesEngine(a, s, promotion);
  const f = Object.values(s.load().files);
  const st0 = s.load();
  W.logEvent(st0, 'fetch', r.fetched ? 'Got ' + r.fetched + ' conflict file' + (r.fetched === 1 ? '' : 's') + ' from Copado' : f.length ? 'Checked Copado for updates' : 'Opened from Copado',
    r.fetched ? 'in ' + ((Date.now() - t0) / 1000).toFixed(1) + ' seconds' : f.length ? 'nothing changed in Copado meanwhile' : 'no conflicts on this promotion');
  const autoN = f.filter(e => e.state === 'auto').length;
  if (r.fetched && autoN) W.logEvent(st0, 'auto', autoN + ' resolved automatically', 'no decision needed');
  if (r.returned) W.logEvent(st0, 'reset', r.returned + ' file' + (r.returned === 1 ? '' : 's') + ' back to you to review', 'resolving automatically is off - their merge is now a suggestion');
  // kept with it, for the next time it opens - without asking Copado
  st0.promotionRec = promotion; st0.infoRec = current.info || null;
  s.save(st0);
  changed.fire();
  const count = st => f.filter(e => st.includes(e.state)).length;
  h.output.appendLine('copado: ' + promotion.name + ' - ' + r.fetched + ' file' + (r.fetched === 1 ? '' : 's') + ' fetched in ' + ((Date.now() - t0) / 1000).toFixed(1) + 's: ' +
    count(['auto']) + ' resolved automatically, ' + count(['review']) + ' to review, ' + count(['code', 'error']) + ' code, ' + count(['uploaded', 'copado']) + ' done');
  // a pre-check left running when VS Code closed is not running any more
  const left = current.s.load();
  if (left && left.precheck && left.precheck.state === 'running' && (!activeRun || activeRun.id !== left.precheck.id)) {
    Object.assign(left.precheck, { state: 'stopped', message: 'Stopped - VS Code was closed while it ran.', finishedAt: left.precheck.finishedAt || new Date().toISOString() });
    current.s.save(left);
  }
  // the box as Copado has it: ticked there by anyone counts from now; unticked there, nothing to wait for
  const pending = current.s.load();
  const rc = current.info && current.info.recreate;
  if (pending && rc && !rc.missing) {
    if (rc.value && !pending.recreate) { pending.recreate = { setAt: new Date().toISOString(), field: rc.field, noticed: true }; W.logEvent(pending, 'status', rc.label + ' is ticked in Copado', 'it is unticked by itself once Copado validates the promotion successfully'); current.s.save(pending); }
    else if (!rc.value && pending.recreate) { delete pending.recreate; current.s.save(pending); }
  }
  if (pending && pending.recreate) readJobs({ notify: false }).catch(() => {});
  if (!f.length) { vscode.window.showInformationMessage(promotion.name + ' (' + (promotion.status || '?') + ') has no conflicts - validate its promotion branch, or follow its deployment, from the page.'); return; }
  // what there is - a count of nothing is not said
  const parts = [[count(['auto']), ' resolved automatically'], [count(['review']), ' to review'], [count(['code', 'error']), count(['code', 'error']) === 1 ? ' code file to resolve' : ' code files to resolve'], [count(['uploaded', 'copado']), ' done']]
    .filter(([n]) => n).map(([n, w]) => n + w);
  vscode.window.showInformationMessage(promotion.name + ': ' + (parts.length ? parts.join(', ') : 'no conflicts') + '.');
}

/**
 * What the page shows besides the files: a back-promotion or not (Copado's
 * flag, else the pipeline's direction), what each side of a conflict is, the
 * destination's login, and the branches.
 */
async function facts(promotion, c, a) {
  const p = await L.promotionById(a, promotion.id) || promotion;
  const pid = await L.pipelineIdFor(a, { pipelineId: p.pipelineId, toId: promotion.toId, fromId: promotion.fromId });
  const map = pid ? await L.pipeline(a, pid).catch(() => null) : null;
  const back = L.isBackPromotion(Object.assign({}, promotion, { backFlag: p.backFlag }), map);
  let localOrgs = [];
  try { localOrgs = await h.orgList(c, h.projectRoot()); } catch (e) { /* none */ }
  const logins = promotion.toId ? await L.logins(a, [{ id: promotion.toId, name: promotion.to }], localOrgs, c.environmentOrgs || {}) : {};
  const env = id => map && map.envs[id];
  const recreate = await recreateInfo(a, promotion.id).catch(() => ({ missing: true }));
  return { back, pipelineId: pid, recreate, pipeline: map ? map.name : null, sides: { ours: 'Target branch', theirs: back ? 'Back-promoted from ' + (promotion.from || 'the source') : 'Feature branch' },
    login: logins[promotion.toId] || null, sourceBranch: env(promotion.fromId) ? env(promotion.fromId).branch : null, destinationBranch: env(promotion.toId) ? env(promotion.toId).branch : null,
    promotionBranch: String(vscode.workspace.getConfiguration('cmr').get('repo.promotionBranch', 'promotion/{promotion}')).split('{promotion}').join(promotion.name),
    production: !!(map && promotion.toId && map.productionId === promotion.toId) };
}

/** 6.4: engine 2 on the promotion just fetched - its notes in the Output panel, its count in the promotion's log. */
async function branchesEngine(a, s, promotion) {
  const info = current.info || {};
  const targetBranch = info.back ? info.sourceBranch && info.destinationBranch : info.destinationBranch;
  try {
    const conn = await h.ensureRepo({ api: a, pipelineId: info.pipelineId, toId: promotion.toId, fromId: promotion.fromId, quiet: true });
    if (!conn) { h.output.appendLine('branches: no repository connected - Copado\u2019s conflict files are shown'); return; }
    const host = require('./src/core/repo/repoHost').createHost(conn.repo, conn.token);
    const pattern = vscode.workspace.getConfiguration('cmr').get('repo.featureBranch', 'feature/{story}');
    const r = await withCancel({ title: 'Merging ' + promotion.name + '\u2019s stories from the branches' }, () => require('./src/features/branchEngine').run({ api: a, store: s, host, targetBranch, pattern,
      promotionId: promotion.id, onNote: t => h.output.appendLine('branches: ' + t) }));
    const st = s.load();
    W.logEvent(st, 'fetch', 'Merged from the branches: ' + r.files + ' file' + (r.files === 1 ? '' : 's') + ' of ' + r.stories + ' stor' + (r.stories === 1 ? 'y' : 'ies'),
      r.conflicts + ' in conflict, ' + r.merged + ' merged cleanly' + (r.extra.length ? '; ' + r.extra.length + ' in conflict that Copado merged without one' : ''));
    s.save(st);
    for (const n of r.notes) h.output.appendLine('branches: ' + n);
  } catch (e) { h.output.appendLine('branches: ' + e.message + ' - Copado\u2019s conflict files are shown'); vscode.window.showWarningMessage('The branches could not be merged: ' + e.message + ' Copado\u2019s conflict files are shown.'); }
}

async function refresh() {
  if (!current) return open();
  const c = needOrg();
  if (!c) return;
  const a = await api(c);
  const found = await withCancel({ title: 'Checking ' + current.promotion.name + ' for updates' },
    () => P.promotionConflicts(a, current.promotion.id));
  const p = found.promotions[0] || current.promotion;
  await load(p, c, a);
}

/* ------------------------------------------------------------ working on files */

function entry(rel) { const st = current && current.s.load(); return st && rel ? st.files[rel] : null; }

function setState(rel, state, note) {
  const st = current.s.load();
  if (!st.files[rel]) return;
  st.files[rel].state = state;
  if (note) st.files[rel].note = note;
  W.logEvent(st, state === 'resolved' ? 'accept' : 'reset', path.basename(rel) + ' ' + (state === 'resolved' ? (note || 'resolved') : 'reset'), '');
  current.s.save(st);
  changed.fire();
}

async function review(rel) {
  const e = entry(rel);
  if (!e) return;
  // B4.1: neither code nor XML - resolved in Copado, never opened here
  if (e.kind === 'copado' || !W.isCode(rel) && !/\.xml$/i.test(rel)) { vscode.window.showInformationMessage(path.basename(rel) + ' is resolved in Copado \u2013 it is not merged here.'); return; }
  const s = current.s;
  if (e.revising) { await vscode.window.showTextDocument(vscode.Uri.file(s.file('resolved', rel)), { preview: false }); return; }
  // D18: union types in the custom editor; with the default, every other file in VS Code's own - with allFiles, code
  // there too unless VS Code's own conflict view is chosen for it (cmr.merge.editor)
  const native = opensNatively(rel);
  const codeHere = e.kind !== 'xml' && mergeEditor() !== 'allFilesCodeInVsCode' && mergeEditor() !== 'vscode';
  // 6.5: a permission set in VS Code's own editor, as asked: said once what it goes without
  if (native && !warnedUnionNative && W.isUnion(rel, s.read('conflicted', rel) || '')) { warnedUnionNative = true; vscode.window.showInformationMessage(path.basename(rel) + ' opens in VS Code\u2019s own editor, as the setting says: without the entry-by-entry join, and without the protection against removing the target\u2019s access.'); }
  if (!native && (e.kind === 'xml' || codeHere) && fs.existsSync(s.file('promotion', rel)) && fs.existsSync(s.file('feature', rel))) {
    const lb = e.labels || {};
    // everything from Copado's conflict file - no branch is read: its two sides for reference, the file itself the start
    await h.deps.startSession(vscode.Uri.file(s.file('promotion', rel)), vscode.Uri.file(s.file('feature', rel)), null, {
        labels: { target: 'Target branch' + (lb.ours ? ' (' + lb.ours + ')' : ''), incoming: theirsLabel() + (lb.theirs ? ' (' + lb.theirs + ')' : ''), ancestor: 'Common ancestor', merged: 'Your resolution (editable)' },
        applyToUri: vscode.Uri.file(s.file('resolved', rel)),
        // what you save in the merge view is your resolution: saving moves the file on, nothing else to choose
        applyOnSave: true, openAfterApply: false, theirs: current.info && current.info.back ? (current.promotion.from || 'the source') : 'the feature branch',
        // Copado's conflict file as git merged it - and what you resolved, when you have
        // 6.4.1: the start - Copado's file; or Copado's file cut one choice per element; or the branches' merge: its
        // choices when it has some, else the merge itself to check - never joined again, the panes the two branches
        copado: true, conflictText: branchStart(e, s, rel).conflictText, startFrom: e.state === 'resolved' ? s.read('resolved', rel) : branchStart(e, s, rel).startFrom,
        appliedMessage: path.basename(rel) + ' is ready to upload - what you saved is your resolution.',
        why: whyHere(rel),
        // F2: Keep target file / Use feature file from the editor's menu - asked, written, the merge closed
        wholeFile: side => useSide(rel, side),
        // the first save makes it yours; saving again only refreshes the page - no new entry each time
        onApplied: () => { const f = entry(rel); if (f && f.state === 'resolved' && f.note === 'your resolution from the merge view') changed.fire(); else setState(rel, 'resolved', 'your resolution from the merge view'); }
      });
  } else {
    await vscode.window.showTextDocument(vscode.Uri.file(s.file('resolved', rel)), { preview: false });
    if (P.hasMarkers(s.read('resolved', rel) || '')) vscode.window.setStatusBarMessage('Resolve each block with Accept Current / Incoming / Both, then save - the file moves to Ready.', 8000);
  }
}

// ---- D24: what the pre-check validates - added, edited, removed by you; kept, applied every run ----
const contentOf = rel => (((current && current.s.load()) || {}).pcContents || []).find(x => x.rel === rel);
const isResolution = rel => !!(current && current.s.load().files[rel]);
/** Where a file goes in the project: from its own path when it has a package folder in it, otherwise asked once. */
async function placeOf(file) {
  const norm = file.replace(/\\/g, '/'), m = /(?:^|\/)((?:force-app|src|[\w-]+-app)\/.+)$/.exec(norm), md = /\/(main\/default\/.+)$/.exec(norm);
  const guess = m ? m[1] : md ? 'force-app/' + md[1] : 'force-app/main/default/' + path.basename(norm);
  return vscode.window.showInputBox({ title: 'Where this file goes in the project', prompt: 'Its path in source format - the folder decides its type', value: guess, valueSelection: [guess.lastIndexOf('/') + 1, guess.length] });
}
async function pcAddFile() {
  if (!current) return;
  const f = await vscode.window.showOpenDialog({ title: 'A file to add to the pre-check - from anywhere', canSelectMany: false, openLabel: 'Add to the pre-check' });
  if (!f || !f[0]) return;
  const rel = await placeOf(f[0].fsPath);
  if (!rel) return;
  const c = W.changes(current.s);
  for (const [src, r] of [[f[0].fsPath, rel], [f[0].fsPath + '-meta.xml', rel + '-meta.xml']]) {
    if (!fs.existsSync(src)) continue;
    const to = W.changeFile(current.s, 'files', r); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(src, to);
    c.files[r] = 'added'; c.removed = c.removed.filter(x => x !== r);
  }
  W.saveChanges(current.s, c); changed.fire();
}
async function pcEdit(rel) {
  if (!current || !rel) return;
  // a resolution: the one copy - the Files tab's too
  if (isResolution(rel)) return vscode.window.showTextDocument(vscode.Uri.file(current.s.file('resolved', rel)), { preview: false });
  const mine = W.changeFile(current.s, 'files', rel);
  if (!fs.existsSync(mine)) {
    const x = contentOf(rel);
    if (!x || !x.file || !fs.existsSync(x.file)) { vscode.window.showInformationMessage('Get the files first - ' + path.basename(rel) + ' is not fetched yet.'); return; }
    for (const folder of ['files', 'base']) { const to = W.changeFile(current.s, folder, rel); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(x.file, to); }
  }
  await vscode.window.showTextDocument(vscode.Uri.file(mine), { preview: false });
}
async function pcDiff(rel) {
  const base = W.changeFile(current.s, 'base', rel), mine = W.changeFile(current.s, 'files', rel);
  if (fs.existsSync(base) && fs.existsSync(mine)) await vscode.commands.executeCommand('vscode.diff', vscode.Uri.file(base), vscode.Uri.file(mine), path.basename(rel) + ': as committed \u2194 yours');
}
function pcChange(rel, how) {
  if (!current || !rel) return;
  const c = W.changes(current.s);
  if (how === 'remove') { if (c.files[rel] === 'added') { delete c.files[rel]; } else if (!c.removed.includes(rel)) c.removed.push(rel); }
  else { delete c.files[rel]; c.removed = c.removed.filter(x => x !== rel); for (const folder of ['files', 'base']) fs.rmSync(W.changeFile(current.s, folder, rel), { force: true }); }
  W.saveChanges(current.s, c); changed.fire();
}
/** An edit saved: yours when it differs from where it started, back to the commits' when it does not. */
function pcSaved(fsPath) {
  if (!current) return;
  const root = path.join(current.s.dir, 'precheck', 'files') + path.sep;
  if (!fsPath.startsWith(root)) return;
  const rel = fsPath.slice(root.length).split(path.sep).join('/'), c = W.changes(current.s);
  if (c.files[rel] === 'added') return;
  const base = W.changeFile(current.s, 'base', rel);
  const same = fs.existsSync(base) && fs.readFileSync(base, 'utf8') === fs.readFileSync(fsPath, 'utf8');
  if (same) delete c.files[rel]; else c.files[rel] = 'edited';
  W.saveChanges(current.s, c); changed.fire();
}
const carried = () => { const c = W.changes(current.s); return Object.entries(c.files).filter(([rel]) => !isResolution(rel)); };
async function pcSaveFiles() {
  if (!current) return;
  const list = carried();
  if (!list.length) { vscode.window.showInformationMessage('No added or edited files to save.'); return; }
  const d = await vscode.window.showOpenDialog({ title: 'A folder for the files to recommit - their paths kept', canSelectFiles: false, canSelectFolders: true, openLabel: 'Save them here' });
  if (!d || !d[0]) return;
  for (const [rel] of list) { const to = path.join(d[0].fsPath, ...rel.split('/')); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(W.changeFile(current.s, 'files', rel), to); }
  vscode.window.showInformationMessage(list.length + ' file' + (list.length === 1 ? '' : 's') + ' saved in ' + d[0].fsPath + ', each at its project path.');
}
async function pcPackage() {
  if (!current) return;
  const comps = new Map();
  for (const [rel] of carried()) { const k = W.componentOf(rel); if (k) (comps.get(k.type) || comps.set(k.type, new Set()).get(k.type)).add(k.name); }
  if (!comps.size) { vscode.window.showInformationMessage('No added or edited components.'); return; }
  const xml = require('./src/core/metadata/manifest').toPackageXml(comps, '62.0');
  const doc = await vscode.workspace.openTextDocument({ language: 'xml', content: xml });
  await vscode.window.showTextDocument(doc, { preview: false });
}
async function pcCopyRemoved() {
  if (!current) return;
  const c = W.changes(current.s);
  const lines = c.removed.map(rel => { const k = W.componentOf(rel); return (k ? k.type + ' ' + k.name + ' \u2013 ' : '') + rel; });
  await vscode.env.clipboard.writeText(lines.join('\n'));
  vscode.window.setStatusBarMessage(lines.length + ' removed - copied.', 3000);
}
async function pcReport() {
  if (!current) return;
  const st = current.s.load(), c = W.changes(current.s);
  const sect = (t, rows) => rows.length ? ['## ' + t, ''].concat(rows.map(r => '- `' + r + '`'), ['']) : [];
  const added = Object.keys(c.files).filter(r => c.files[r] === 'added'), edited = Object.keys(c.files).filter(r => c.files[r] === 'edited');
  const body = ['# ' + st.name + ' \u2013 your pre-check changes', '', (st.precheck && st.precheck.state ? 'The last pre-check: ' + st.precheck.state + '.' : ''), '']
    .concat(sect('Added', added), sect('Edited \u2013 a resolution: upload it from the Files tab', edited.filter(isResolution)), sect('Edited \u2013 to recommit', edited.filter(r => !isResolution(r))), sect('Removed \u2013 left out of the validation', c.removed)).join('\n');
  const dir = path.join(h.projectRoot() || current.s.dir, '.copado', 'reports');
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, st.name + '-precheck-changes.md'); fs.writeFileSync(f, body);
  await vscode.window.showTextDocument(vscode.Uri.file(f), { preview: false });
}

/** D18: whether a file of this promotion opens in VS Code's own editor - the setting, and the file's type. */
// 6.0 (D5): one setting - union types only, every file, or every file with code in VS Code's own view
const mergeEditor = () => require('./src/platform/settings').read(vscode.workspace.getConfiguration('cmr'), 'merge.editor');
const editorChoice = () => mergeEditor() === 'unionTypes' ? 'unionTypes' : mergeEditor() === 'vscode' ? 'vscode' : 'allFiles';
// 6.5: where a file opens, and why - said in the merge editor, with the setting one click away
const WHERE = { unionTypes: 'Merge editor for permission sets, profiles, labels, translations', allFilesCodeInVsCode: 'Merge editor for all metadata', allFiles: 'Merge editor for everything', vscode: 'VS Code\u2019s own editor for everything' };
const whyHere = rel => W.isUnion(rel, current && current.s.read('conflicted', rel) || '') && mergeEditor() !== 'vscode' ? 'Opened here: permission sets, profiles, labels and translations open in the merge editor unless the setting is \u201c' + WHERE.vscode + '\u201d.' : 'Opened here: the setting is \u201c' + (WHERE[mergeEditor()] || mergeEditor()) + '\u201d.';
let warnedUnionNative = false;
/** Where a promotion file's merge starts, per the engine that prepared it. */
function branchStart(e, s, rel) {
  const merged = s.read('merged', rel);
  if (e.engine === 'branches' && merged != null) return P.hasMarkers(merged) ? { conflictText: merged, startFrom: null } : { conflictText: null, startFrom: merged };
  if (e.perElement && merged != null) return { conflictText: merged, startFrom: null };
  return { conflictText: s.read('conflicted', rel), startFrom: null };
}

function opensNatively(rel) { return !!current && W.opensInVsCode(rel, current.s.read('conflicted', rel) || '', editorChoice()); }

/** Resolving automatically: off unless the setting turns it on. */
const autoOn = () => require('./src/platform/settings').read(vscode.workspace.getConfiguration('cmr'), 'promotion.autoResolve') === true;

/**
 * F2: one side of Copado's conflict file, whole - what its Promotion or Feature pane shows. Git's merge outside the
 * conflicts stays; inside them that side wins. Use feature file is never offered for a file joined entry by entry.
 * Asks first, naming what the other side loses, unless it loses nothing. Returns the note, or null when nothing changed.
 */
async function useSide(rel, side) {
  const e = entry(rel);
  if (!e) return null;
  const name = path.basename(rel);
  if (e.kind === 'copado' || ['copadoOnly', 'copado', 'uploaded'].includes(e.state) || e.revising) {
    vscode.window.showInformationMessage(name + ': ' + (e.state === 'uploaded' ? 'already uploaded \u2013 Undo the upload first.' : 'not resolved here.'));
    return null;
  }
  const conflicted = current.s.read('conflicted', rel) || '';
  if (side === 'feature' && W.isUnion(rel, conflicted)) {
    vscode.window.showInformationMessage(name + ' is joined entry by entry \u2013 Use feature file is not offered for permission sets, profiles, labels or translations. Keep target file is.');
    return null;
  }
  const text = current.s.read(side === 'feature' ? 'feature' : 'promotion', rel);
  if (text == null || P.hasMarkers(text)) { vscode.window.showErrorMessage(name + ': the ' + (side === 'feature' ? 'feature' : 'target') + ' side of Copado\u2019s file could not be read \u2013 Refresh, then try again.'); return null; }
  const loss = W.wholeFileLoss(conflicted, side).filter(l => l.lines);
  if (loss.length) {
    const other = side === 'feature' ? 'target' : 'feature';
    const lines = loss.reduce((n, l) => n + l.lines, 0);
    const go = await vscode.window.showWarningMessage((side === 'feature' ? 'Use the feature version of ' : 'Keep the target version of ') + name + '?', { modal: true,
      detail: 'Your resolution becomes the ' + (side === 'feature' ? 'feature' : 'target') + ' side of Copado\u2019s conflict file. In ' + loss.length + ' conflict' + (loss.length === 1 ? '' : 's') + ', ' + lines + ' line' + (lines === 1 ? '' : 's') + ' of the ' + other + ' are left out:\n\n' +
        loss.slice(0, 12).map(l => '\u2022 ' + l.about + ' (' + l.lines + ' line' + (l.lines === 1 ? '' : 's') + ')').join('\n') + (loss.length > 12 ? '\n\u2022 and ' + (loss.length - 12) + ' more' : '') +
        '\n\nEverything git merged outside the conflicts stays. Reset puts Copado\u2019s file back.' }, side === 'feature' ? 'Use feature file' : 'Keep target file');
    if (!go) return null;
  }
  current.s.write('resolved', rel, text);
  const note = side === 'feature' ? 'feature file used' : 'target file kept';
  const st = current.s.load();
  if (st && st.files[rel]) { st.files[rel].whole = side; current.s.save(st); }
  setState(rel, 'resolved', note);
  return note;
}

async function accept(rel) {
  const e = entry(rel);
  if (!e) return;
  if (P.hasMarkers(current.s.read('resolved', rel) || '')) { vscode.window.showWarningMessage(path.basename(rel) + ' still has conflict markers - resolve them first.'); return; }
  setState(rel, 'resolved', e.suggestion ? 'you accepted the suggested merge' : e.state === 'review' ? 'accepted as merged (the feature\u2019s value where both changed)' : 'accepted');
}

async function compare(rel) {
  const e = entry(rel) || {};
  if (!entry(rel)) return;
  const s = current.s;
  await vscode.commands.executeCommand('vscode.diff', vscode.Uri.file(s.file('promotion', rel)), vscode.Uri.file(s.file('feature', rel)),
    path.basename(rel) + ': Target branch' + ((e.labels || {}).ours ? ' (' + e.labels.ours + ')' : '') + ' \u2194 ' + theirsLabel() + ((e.labels || {}).theirs ? ' (' + e.labels.theirs + ')' : ''));
}

/** Copado's "Re-create promotion branch" checkbox on this promotion: { field, label, value } or { missing: true }. */
async function recreateInfo(a, promotionId) {
  const override = '';   // 6.0 (D5): the checkbox is found by its name or label
  const f = await P.recreateBranchField(a, override);
  if (!f) return { missing: true, override: override || null };
  return Object.assign(f, { value: await P.promotionFlag(a, promotionId, f.field) });
}

/**
 * Ticks or unticks Re-create promotion branch in Copado - read back, and
 * logged. A tick by the extension is remembered, so it can be unticked once
 * Copado has validated the promotion successfully.
 */
async function setRecreate(value, why) {
  if (!current) return;
  const c = needOrg();
  if (!c) return;
  const a = await api(c);
  const info = current.info && current.info.recreate && !current.info.recreate.missing ? current.info.recreate : await recreateInfo(a, current.promotion.id);
  if (info.missing) {
    vscode.window.showInformationMessage('This Copado version has no Re-create promotion branch checkbox on the promotion' + (info.override ? ' named ' + info.override : '') + '. If it has one by another name, set Copado \u203a Re-create branch field.');
    return;
  }
  const r = await withCancel({ title: (value ? 'Turning on ' : 'Turning off ') + (info.label || 'Re-create promotion branch') + ' in Copado' },
    () => P.setPromotionFlag(a, current.promotion.id, info.field, value));
  const st = current.s.load();
  if (value) st.recreate = { setAt: new Date().toISOString(), field: info.field };
  else delete st.recreate;
  if (!r.unchanged) W.logEvent(st, 'status', (value ? 'Ticked ' : 'Unticked ') + info.label + ' in Copado', why || (value ? 'Copado rebuilds the promotion branch from the stories next time' : 'read back'));
  current.s.save(st);
  current.info = Object.assign({}, current.info, { recreate: Object.assign({}, info, { value }) });
  h.output.appendLine('copado: ' + current.promotion.name + ' ' + info.field + ' = ' + value + ' (read back)' + (why ? ' - ' + why : ''));
  changed.fire();
}

/** Once Copado has validated the promotion successfully after the tick, the box is unticked again. */
async function untickIfValidated(snap) {
  const st = current && current.s.load();
  if (!st || !st.recreate) return;
  const v = J.validationSince(snap, st.recreate.setAt);
  if (v.state !== 'done') return;
  await setRecreate(false, 'Copado validated it successfully (' + v.run.name + ')');
  vscode.window.showInformationMessage(current.promotion.name + ': Copado validated it successfully - Re-create promotion branch is unticked again.');
}

/**
 * Edit again: a resolution already in Copado - uploaded from here or made in
 * Copado's editor - is fetched as it is there now and opened, to change after
 * a validation found a problem in it. Uploading replaces it in Copado.
 */
async function revise(rel) {
  if (!current) return;
  const c = needOrg();
  if (!c) return;
  const a = await api(c);
  const r = await withCancel({ title: 'Getting the latest ' + path.basename(rel) + ' from Copado' },
    () => W.startRevision(a, current.s, rel));
  const st = current.s.load();
  W.logEvent(st, 'reset', 'Editing ' + path.basename(rel) + ' again', r.changedInCopado ? 'it changed in Copado since your upload - starting from the version there' : 'starting from the resolution in Copado');
  current.s.save(st);
  changed.fire();
  await vscode.window.showTextDocument(vscode.Uri.file(current.s.file('resolved', rel)), { preview: false });
  vscode.window.setStatusBarMessage('Change the file and save it - then Upload replaces the resolution in Copado.', 8000);
}

/** The incoming side of this promotion's conflicts: a story's feature branch, or the environment a back-promotion comes from. */
function theirsLabel() { return current && current.info && current.info.sides ? current.info.sides.theirs : 'Feature branch'; }

async function reset(rel) {
  const e = entry(rel);
  if (!e) return;
  if (e.revising) {
    W.cancelRevision(current.s, rel);
    const st = current.s.load();
    W.logEvent(st, 'reset', path.basename(rel) + ': changes discarded', 'the resolution in Copado is unchanged');
    current.s.save(st);
    changed.fire();
    return;
  }
  // D6: worked out again from Copado's file, by the current rules - never a stored result of older ones
  const conflicted = current.s.read('conflicted', rel);
  if (conflicted == null) return;
  const r = await W.autoResolve(rel, conflicted, autoOn());
  const merged = r.merged != null ? r.merged : conflicted;
  current.s.write('merged', rel, merged);
  current.s.write('resolved', rel, merged);
  const st = current.s.load();
  Object.assign(st.files[rel], { kind: r.kind || e.kind, conflicts: r.conflicts || 0, suggestion: !!r.suggestion, rules: r.rules, note: r.note, sameAsTarget: r.sameAsTarget ? true : undefined, whole: undefined });
  current.s.save(st);
  setState(rel, r.state, 'reset to Copado\u2019s file' + (r.note ? ' \u2013 ' + r.note : ''));
}

/** The promotion's state for a bug report - each file's state and note, the rules' version - every name replaced; saved for you to review. */
async function pageDiagnostics() {
  if (!current) return;
  const A = require('./src/core/util/anonymise'), shared = { map: new Map(), n: 0 }, anon = t => A.anonymise(String(t || ''), shared).text;
  const st = current.s.load() || {};
  const rows = Object.entries(st.files || {}).map(([rel, e]) => '| ' + anon(path.basename(rel)) + ' | ' + (e.kind || '') + ' | ' + (e.state || '') + (e.revising ? ' (revising)' : '') + ' | ' + (e.conflicts || 0) + ' | ' + (e.rules || '\u2014') + ' | ' + anon(e.note || '') + ' |');
  const body = ['# Release Assistant \u2013 promotion diagnostics', '', '- Release Assistant ' + require('./package.json').version + ', VS Code ' + vscode.version + ', ' + process.platform + ', rules ' + W.RULES,
    '- ' + plural(rows.length, 'file') + '; every name replaced \u2013 review before sharing', '', '| File | Kind | State | Conflicts | Rules | Note |', '|---|---|---|---|---|---|'].concat(rows).join('\n') + '\n';
  const dir = path.join(h.projectRoot() || current.s.dir, '.copado', 'diagnostics');
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'promotion-' + new Date().toISOString().replace(/[:.]/g, '-') + '.md');
  fs.writeFileSync(f, body);
  await vscode.window.showTextDocument(vscode.Uri.file(f), { preview: false });
}
const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');

/* ------------------------------------------------------------ before the upload: everything to know, in one place */

/** What the pre-check checked, as a fingerprint: each file's content and what was borrowed - a change after it makes the result stale. */
function precheckInputs(s, st, ready) {
  const parts = [];
  for (const x of ready) parts.push(x.rel + '=' + P.sha(x.text));
  for (const [rel, e] of Object.entries(st.files)) {
    if (e.state === 'uploaded') parts.push(rel + '=' + (e.uploadedSha || ''));
    else if (e.state === 'copado') parts.push(rel + '=copado:' + (e.attachmentId || '') + ':' + (e.modified || ''));
  }
  for (const b of (st.borrow && st.borrow.items) || []) parts.push('borrowed:' + b.type + ':' + b.name);
  return P.sha(parts.sort().join('\n'));
}

const typeOfXml = text => (/<([A-Za-z][\w]*)[\s>]/.exec(String(text || '').replace(/<\?[\s\S]*?\?>|<!--[\s\S]*?-->/g, '')) || [])[1] || null;

/**
 * The checklist before an upload: what is not finished, what the upload takes away, what Copado must resolve, what
 * the promotion still needs in the target, and whether the pre-check still stands for what goes up.
 */
function uploadChecks(s, st, ready, held) {
  const UM = require('./src/core/merge/unionMerge');
  const unresolved = Object.entries(st.files).filter(([, e]) => ['review', 'code', 'error'].includes(e.state))
    .map(([rel, e]) => ({ rel, why: e.state === 'error' ? (e.note || 'could not be read') : e.suggestion ? 'a suggestion not accepted yet' : e.conflicts ? plural(e.conflicts, 'conflict') + ' to choose' : 'not resolved yet' }));
  const accessLost = [];
  for (const x of ready) {
    if (!/\.xml$/i.test(x.rel)) continue;
    const lost = UM.accessLost(s.read('promotion', x.rel), x.text, typeOfXml(x.text));
    if (lost.length) accessLost.push({ rel: x.rel, lines: lost.slice(0, 8), more: Math.max(0, lost.length - 8) });
  }
  const copadoOnly = Object.entries(st.files).filter(([, e]) => e.state === 'copadoOnly').map(([rel]) => rel);
  const duplicates = ready.filter(x => x.warn).map(x => ({ rel: x.rel, why: x.warn }));
  const otherStories = Object.entries(st.files).filter(([, e]) => e.otherStories && e.otherStories.length).map(([rel, e]) => ({ rel, story: e.story, others: e.otherStories }));
  const pc = st.precheck;
  const recommit = Borrow.recommitList((st.borrow && st.borrow.items) || [], pc && pc.result && !pc.result.success ? pc.missing || [] : []);
  const precheck = !pc ? { state: 'none' } : { state: pc.state, at: pc.finishedAt || pc.at, stale: pc.state !== 'running' && !!pc.inputs && pc.inputs !== precheckInputs(s, st, ready) };
  return { unresolved, accessLost, copadoOnly, duplicates, held, otherStories, recommit, precheck };
}

/** The checklist in plain lines, for VS Code's own confirmation and the review report. */
function checkLines(k) {
  const out = [];
  if (k.unresolved.length) out.push('\u2717 ' + plural(k.unresolved.length, 'file') + ' not resolved yet - they stay as conflicts in Copado: ' + k.unresolved.map(x => path.basename(x.rel) + ' (' + x.why + ')').join(', '));
  for (const a of k.accessLost) out.push('\u26a0 ' + path.basename(a.rel) + ' grants less than the target has now: ' + a.lines.join('; ') + (a.more ? ' (+' + a.more + ' more)' : ''));
  if (k.copadoOnly.length) out.push('\u2192 ' + plural(k.copadoOnly.length, 'file') + ' to resolve in Copado itself: ' + k.copadoOnly.map(r => path.basename(r)).join(', '));
  for (const o of k.otherStories) out.push('\u26a0 ' + path.basename(o.rel) + ' is in conflict for ' + [o.story].concat(o.others).join(' and ') + ' - only ' + o.story + '\u2019s conflict file is resolved here; check the others in Copado');
  if (k.recommit.length) out.push('\u2192 ' + plural(k.recommit.length, 'component') + ' the promotion still needs in the target - commit them to a story: ' + k.recommit.map(x => x.type + ' ' + x.name).join(', '));
  out.push(k.precheck.state === 'none' ? '\u2022 No pre-check yet - nothing has validated these resolutions' : k.precheck.stale ? '\u26a0 The pre-check (' + k.precheck.state + ') ran before your latest changes - run it again to be sure'
    : k.precheck.state === 'passed' ? '\u2713 The pre-check passed with these resolutions' : '\u26a0 The last pre-check ' + k.precheck.state + ' - see the Pre-check tab');
  return out;
}

/** The list of components to recommit: copied as text, or written as a package.xml and opened. */
async function recommitItems() {
  const st = current.s.load();
  const pc = st.precheck;
  return Borrow.recommitList((st.borrow && st.borrow.items) || [], pc && pc.result && !pc.result.success ? pc.missing || [] : []);
}
async function copyMissing() {
  if (!current) return;
  const items = await recommitItems();
  if (!items.length) { vscode.window.showInformationMessage('Nothing to recommit - no component was found missing or added to the pre-check.'); return; }
  await vscode.env.clipboard.writeText(items.map(x => x.type + '\t' + x.name + '\t' + x.why + (x.needs.length ? ' - used by ' + x.needs.join(', ') : '')).join('\n') + '\n');
  vscode.window.setStatusBarMessage('Copied ' + plural(items.length, 'component') + ' to recommit', 4000);
}
async function exportMissing() {
  if (!current) return;
  const items = await recommitItems();
  if (!items.length) { vscode.window.showInformationMessage('Nothing to recommit - no component was found missing or added to the pre-check.'); return; }
  const st = current.s.load();
  const dir = path.join(current.s.dir, 'recommit');
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'package.xml');
  fs.writeFileSync(f, '<!-- ' + st.name + ': components the promotion still needs in ' + (st.to || 'the target') + ' - commit them to a story in Copado (Commit Changes, or a selective commit), then refresh. -->\n' +
    Borrow.manifestFor(items, (await h.apiVersion()) || '62.0').replace(/^<\?xml[^>]*>\n/, ''));
  await vscode.window.showTextDocument(vscode.Uri.file(f), { preview: false });
  vscode.window.showInformationMessage(plural(items.length, 'component') + ' to commit to a story, in one package.xml. Commit them all at once, then refresh the promotion.');
}

/** A review of the promotion to share: each file and how it was resolved, what the upload changes, the pre-check, what to recommit. */
async function reviewReport() {
  if (!current) return;
  const st = current.s.load();
  const { ready, held } = W.readyFiles(current.s, st, libs);
  const k = uploadChecks(current.s, st, ready, held);
  const cell = t => String(t == null ? '' : t).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  const STATE = { auto: 'resolved automatically', resolved: 'resolved here', review: 'to review', code: 'to resolve', error: 'could not be read', uploaded: 'uploaded', copado: 'resolved in Copado', copadoOnly: 'to resolve in Copado' };
  const pc = st.precheck;
  const lines = ['# ' + st.name + ' \u2013 conflict review', '',
    '- ' + (st.from || '?') + ' \u2192 ' + (st.to || '?') + (st.status ? ', status ' + st.status : ''),
    '- Written ' + new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC by Copado Release Assistant ' + require('./package.json').version, '',
    '## Before uploading', ''].concat(checkLines(k).map(l => '- ' + l), ['',
    '## Files', '', '| File | Story | State | What happened |', '|---|---|---|---|'],
    Object.entries(st.files).sort((a, b) => a[0].localeCompare(b[0])).map(([rel, e]) => '| ' + cell(rel) + ' | ' + cell(e.story) + ' | ' + cell((STATE[e.state] || e.state) + (e.revising ? ' (editing again)' : '')) + ' | ' + cell(e.note) + (e.changes && e.changes.length ? '<br>' + e.changes.slice(0, 5).map(cell).join('<br>') : '') + ' |'));
  if (k.accessLost.length) lines.push('', '## Access the upload removes', '', ...k.accessLost.flatMap(a => ['- **' + path.basename(a.rel) + '**', ...a.lines.map(l => '  - ' + l)]));
  lines.push('', '## Pre-check', '');
  if (!pc) lines.push('Not run.');
  else {
    lines.push('- ' + pc.state + (pc.finishedAt ? ' at ' + pc.finishedAt.replace('T', ' ').slice(0, 16) + ' UTC' : '') + (pc.target && pc.target.environment ? ' against ' + pc.target.environment : '') + (k.precheck.stale ? ' \u2013 **stale: files changed after it ran**' : ''));
    lines.push('- Checked: ' + pc.used.map(u => path.basename(u.rel) + ' (' + u.from + ')').join(', '));
    if (pc.leftOut.length) lines.push('- Left out: ' + pc.leftOut.map(u => path.basename(u.rel) + ' (' + u.reason + ')').join(', '));
    if (pc.branches && pc.branches.length) lines.push('- The rest from: ' + pc.branches.join(', '));
    if (pc.result && !pc.result.success) {
      const g = Borrow.byCause(pc.result.failures);
      for (const c of g.causes) lines.push('', '### ' + c.type + ' ' + c.name + (c.outdated ? ' is older in the target' : ' is missing in the target') + ' \u2013 ' + plural(c.failures.length, 'error'), '', ...c.failures.map(f => '- ' + f.type + ' ' + f.fullName + ': ' + f.problem));
      if (g.other.length) lines.push('', '### Other errors', '', ...g.other.map(f => '- ' + f.type + ' ' + f.fullName + (f.line ? ' (line ' + f.line + ')' : '') + ': ' + f.problem));
      for (const t of pc.result.tests || []) lines.push('- Test ' + t.name + (t.method ? '.' + t.method : '') + ': ' + t.message);
    }
  }
  if (k.recommit.length) lines.push('', '## To commit to a story', '', '| Type | Component | Why | Used by |', '|---|---|---|---|', ...k.recommit.map(x => '| ' + cell(x.type) + ' | ' + cell(x.name) + ' | ' + cell(x.why) + ' | ' + cell(x.needs.join(', ')) + ' |'));
  const dir = path.join(h.projectRoot() || current.s.dir, '.copado', 'reports');
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, st.name.replace(/[^\w.-]/g, '_') + '-review-' + new Date().toISOString().replace(/[:.]/g, '-') + '.md');
  fs.writeFileSync(f, lines.join('\n') + '\n');
  await vscode.window.showTextDocument(vscode.Uri.file(f), { preview: false });
}

async function copy(rel) {
  if (!current || !rel) { vscode.window.showInformationMessage('Pick a file in the Promotion panel first.'); return; }
  const text = current.s.read('resolved', rel) || '';
  if (P.hasMarkers(text)) { vscode.window.showWarningMessage(path.basename(rel) + ' still has conflict markers.'); return; }
  await vscode.env.clipboard.writeText(text);
  vscode.window.setStatusBarMessage('Copied the resolution of ' + path.basename(rel), 4000);
}

/* ------------------------------------------------------------ upload, undo */

async function uploadAll(opts) {
  if (!current) return;
  const confirmed = opts && opts.confirmed;
  h.requireTrust('Uploading to Copado runs the Salesforce CLI');
  const c = needOrg();
  if (!c) return;
  const st = current.s.load();
  const all = W.readyFiles(current.s, st, libs);
  // one file: that file alone - the status only when it is the last one (D16)
  const only = opts && opts.only;
  const ready = only ? all.ready.filter(x => x.rel === only) : all.ready, held = only ? all.held.filter(x => x.rel === only) : all.held;
  if (only && opts.status && Object.entries(st.files).some(([rel, e]) => rel !== only && !['uploaded', 'copado', 'copadoOnly'].includes(e.state))) opts = Object.assign({}, opts, { status: false });
  if (!ready.length) {
    vscode.window.showInformationMessage('Nothing ready to upload' + (held.length ? ' - ' + held.map(x => path.basename(x.rel) + ': ' + x.reason).join('; ') : '') + '.');
    return;
  }
  const open = Object.values(st.files).filter(e => !['uploaded', 'copado'].includes(e.state)).length;
  const revised = ready.filter(x => x.entry.revising).length;
  const last = open === ready.length && !revised;
  const rc = current.info && current.info.recreate;
  const offerRecreate = revised > 0 && rc && !rc.missing && !rc.value;
  // B3.4: duplicate entries said first - Copado may reject some when it deploys
  const warned = ready.filter(x => x.warn);
  const checks = checkLines(uploadChecks(current.s, st, ready, held));
  const detail = (checks.length ? 'Before you upload:\n' + checks.join('\n') + '\n\n' : '') +
    (warned.length ? '\u26a0 ' + warned.length + ' with duplicate entries \u2013 uploaded as they are; Copado\u2019s deployment may reject some:\n' + warned.map(x => '   ' + x.rel + ' \u2013 ' + x.warn).join('\n') + '\n\n' : '') +
    ready.map(x => (x.entry.revising ? '\u21bb replace ' : x.entry.state === 'auto' ? '\u2713 auto   ' : '\u2713 yours  ') + x.rel).join('\n') +
    (held.length ? '\n\nHeld back:\n' + held.map(x => '\u2717 ' + x.rel + ' - ' + x.reason).join('\n') : '') +
    '\n\nEach conflict attachment is renamed "RESOLVED \u2026" with the resolved content, as Copado\u2019s editor does; when all are up, their names and sizes in Copado are checked in one query.' +
    (revised ? '\n\n' + revised + ' replace' + (revised === 1 ? 's a resolution' : ' resolutions') + ' already in Copado - only if Copado still holds the one you started from.' : '') +
    (offerRecreate ? '\n\nCopado uses changed resolutions only when it rebuilds the promotion branch: tick Re-create promotion branch.' : '') +
    (last ? '\n\nThese are the last conflicts: Copado\u2019s editor would now set the promotion\u2019s status to "Conflicts Resolved".' : '');
  const pick = confirmed ? (opts.status && last ? 'Upload and set the status' : opts.recreate && offerRecreate ? 'Upload and tick Re-create branch' : 'Upload') :
    await vscode.window.showWarningMessage('Upload ' + ready.length + ' resolution' + (ready.length === 1 ? '' : 's') + ' to ' + st.name + '?', { modal: true, detail },
      ...(last ? ['Upload and set the status', 'Upload only'] : offerRecreate ? ['Upload and tick Re-create branch', 'Upload only'] : ['Upload']));
  if (!pick) return;
  const a = await api(c);
  let r;
  await withCancel({ title: 'Saving your resolutions to Copado' }, async () => {
    try { r = await W.uploadAll(a, current.s, ready, { status: pick === 'Upload and set the status', atOnce: require('./src/platform/settings').read(vscode.workspace.getConfiguration('cmr'), 'upload.parallel'),
      // 6.1: the page follows the upload, file by file
      onProgress: x => { if (current) { current.uploading = x; changed.fire(); } } });
    } finally { if (current) { current.uploading = null; changed.fire(); } }
  });
  const st2 = current.s.load();
  const replaced = r.batch.files.filter(f => f.revised).length;
  W.logEvent(st2, 'upload', (replaced === r.uploaded.length && replaced ? 'Replaced ' + replaced + ' resolution' + (replaced === 1 ? '' : 's') + ' in Copado' : 'Uploaded ' + r.uploaded.length + ' resolution' + (r.uploaded.length === 1 ? '' : 's') + ' to Copado' + (replaced ? ' (' + replaced + ' replaced)' : '')) +
    (r.failed.length ? ', ' + r.failed.length + ' failed' : ''), 'names and sizes checked in Copado');
  if (r.batch.statusChange) W.logEvent(st2, 'status', 'Status: ' + r.batch.statusChange.to, 'from ' + r.batch.statusChange.from);
  current.s.save(st2);
  changed.fire();
  for (const f of r.uploaded) h.output.appendLine('copado: uploaded ' + f.path + ' to ' + st.name + ' as "' + f.name + '" (' + f.bytes + ' bytes, name and size checked in Copado)');
  for (const f of r.failed) h.output.appendLine('copado: NOT uploaded ' + f.rel + ' - ' + f.reason);
  if (r.batch.statusChange) h.output.appendLine('copado: ' + st.name + ' status "' + r.batch.statusChange.from + '" \u2192 "' + r.batch.statusChange.to + '" (read back)');
  if (r.statusError) h.output.appendLine('copado: the files are uploaded, but the status was not changed - ' + r.statusError);
  const left = Object.values(current.s.load().files).filter(e => !['uploaded', 'copado'].includes(e.state)).length;
  const msg = r.uploaded.length + ' uploaded to ' + st.name + (r.failed.length ? ', ' + r.failed.length + ' failed (see the output)' : '') +
    (r.batch.statusChange ? '. Status: ' + r.batch.statusChange.to + '. Continue the promotion in Copado.' : left ? '. ' + left + ' still to resolve.' : '.') +
    (r.statusError ? ' The status could not be set to Conflicts Resolved (' + r.statusError + ') \u2013 the uploads are saved; set it in Copado.' : '');
  if (pick === 'Upload and tick Re-create branch' && r.uploaded.length) await setRecreate(true, 'the resolutions changed after a validation');
  // said, never waited on: a notification closed or left in the list must not hold the page busy for ever
  (r.failed.length || r.statusError ? vscode.window.showWarningMessage : vscode.window.showInformationMessage)(msg, 'Open in Copado').then(next => { if (next) openInCopado(); });
}

async function undoUpload() {
  if (!current) { vscode.window.showInformationMessage('Open the promotion first.'); return; }
  const b = W.lastBatch(current.s);
  if (!b) { vscode.window.showInformationMessage('There is no upload to undo for ' + current.promotion.name + '.'); return; }
  const todo = b.files.filter(f => !f.restored);
  const ok = await vscode.window.showWarningMessage('Undo the upload of ' + todo.length + ' file' + (todo.length === 1 ? '' : 's') + ' to ' + b.promotion.name + '?', { modal: true,
    detail: todo.map(f => f.path).join('\n') + (todo.length < b.files.length ? '\n\n' + (b.files.length - todo.length) + ' of this upload ' + (b.files.length - todo.length === 1 ? 'is' : 'are') + ' already back as ' + (b.files.length - todo.length === 1 ? 'it was' : 'they were') + '.' : '') +
      '\n\nEach attachment is renamed back with its conflicted content' + (b.statusChange && !b.statusRestored ? '; the status goes back to "' + b.statusChange.from + '" if it is still "' + b.statusChange.to + '"' : '') + '.' }, 'Undo');
  if (ok !== 'Undo') return;
  const c = Object.assign({}, h.rc(), { copadoOrg: b.copadoOrg || h.rc().copadoOrg });
  let r;
  await withCancel({ title: 'Putting ' + (todo.length === 1 ? 'the file' : 'the ' + todo.length + ' files') + ' back as ' + (todo.length === 1 ? 'it was' : 'they were') + ' in Copado' },
    async () => { r = await W.undoBatch(await api(c), current.s, b); });
  const st3 = current.s.load();
  W.logEvent(st3, 'undo', 'Undid the upload of ' + plural(r.restored.length, 'file') + (r.failed.length ? ', ' + r.failed.length + ' not undone' : ''), b.statusChange && !r.statusError ? 'status back to ' + b.statusChange.from : '');
  current.s.save(st3);
  changed.fire();
  h.output.appendLine('copado: undid the upload of ' + r.restored.length + ' file(s) to ' + b.promotion.name);
  for (const f of r.failed) h.output.appendLine('copado: NOT undone ' + f.rel + ' - ' + f.reason);
  if (r.statusError) h.output.appendLine('copado: the status was not put back - ' + r.statusError);
  if (r.failed.length || r.statusError) {
    vscode.window.showWarningMessage('Undone: ' + r.restored.length + ' of ' + todo.length + '.' + (r.failed.length ? ' ' + plural(r.failed.length, 'file') + ' could not be put back (' + r.failed.map(f => path.basename(f.rel)).join(', ') + ') \u2013 Undo upload again tries just ' + (r.failed.length === 1 ? 'it' : 'those') + '.' : '') +
      (r.statusError ? ' The status was not put back: ' + r.statusError + '.' : ''));
  } else vscode.window.showInformationMessage('Undone: ' + r.restored.length + ' file' + (r.restored.length === 1 ? ' is a conflict' : 's are conflicts') + ' again in Copado, still resolved here.');
}

/* ------------------------------------------------------------ the pre-check */

/**
 * The pre-check: the promotion as it would be with your resolutions, checked
 * with Salesforce before anything goes to Copado. Every conflict file is used
 * as resolved - your resolved file, what you uploaded, or the resolution made
 * in Copado's editor (fetched first) - on top of the stories' branches for the
 * rest. A file not resolved yet is left out of the check, never taken from a
 * branch in its place. The page follows the run step by step; the Output
 * panel is not opened.
 */
let activeRun = null;

// ---- borrowing for the pre-check: what the target lacks, from the source org, read-only - for the pre-check alone ----
const Borrow = require('./src/core/copado/borrow');
// rounds of adding missing components: the first pre-check is round 1, each addition starts the next - at most ROUNDS in all
const ROUNDS = 5;
const borrowDir = () => path.join(current.s.dir, 'borrowed');
const pkgDir = () => { try { const j = JSON.parse(fs.readFileSync(path.join(h.projectRoot(), 'sfdx-project.json'), 'utf8')); const d = (j.packageDirectories || []).find(x => x.default) || (j.packageDirectories || [])[0]; return (d && d.path) || 'force-app'; } catch (e) { return 'force-app'; } };
/** The source org's login - cmr.borrow.sourceOrg when set; otherwise asked for once, then kept for this promotion. */
async function sourceOrg(c) {
  // the one set in Settings, when there is one - nothing to ask
  const set = String(vscode.workspace.getConfiguration('cmr').get('borrow.sourceOrg', '') || '').trim();
  if (set) return set;
  const st = current.s.load();
  if (st.borrow && st.borrow.org) return st.borrow.org;
  const a = await api(c);
  let localOrgs = []; try { localOrgs = await h.orgList(c, h.projectRoot()); } catch (e) { /* asked */ }
  const creds = await h.credentialsFor(a, [st.fromId].filter(Boolean), localOrgs);
  const org = await h.orgForEnvironment(c, { credentials: creds }, st.fromId, st.from, localOrgs, 'source - components borrowed for the pre-check, read-only');
  return org && (org.alias || org.username || org);
}
async function borrow(items) {
  const c = needOrg(); if (!c || !items || !items.length) return;
  h.requireTrust('Borrowing runs the Salesforce CLI');
  const st = current.s.load();
  const bw = st.borrow || { items: [], round: 1, org: null, prev: [] };
  if (bw.round >= ROUNDS) { vscode.window.showWarningMessage('Already ' + ROUNDS + ' rounds of the pre-check with added components - what is still missing is probably more than a few components. Export the list of missing components, commit them to the story, or promote the story that has them.', 'Export the list').then(x => { if (x) exportMissing(); }); return; }
  const org = await sourceOrg(c);
  if (!org) { vscode.window.showWarningMessage('Not borrowed: no Salesforce login chosen for ' + (st.from || 'the source org') + '.'); return; }
  const all = bw.items.concat(items.filter(i => !bw.items.some(b => b.type === i.type && b.name.toLowerCase() === i.name.toLowerCase())).map(i => ({ type: i.type, name: i.name })));
  // a scratch project of its own, never the open one: the source org's versions, retrieved, read-only
  const dir = borrowDir(), root = pkgDir();
  const version = (await h.apiVersion()) || '62.0';
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(path.join(dir, 'manifest'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'sfdx-project.json'), JSON.stringify({ packageDirectories: [{ path: root, default: true }], sourceApiVersion: version }, null, 2));
  // the package folder it names, there: the CLI refuses a project whose package folder does not exist
  fs.mkdirSync(path.join(dir, ...String(root).split(/[\\/]/).filter(Boolean)), { recursive: true });
  // its own .forceignore: without one the CLI climbs to the open project's, judges these files by a path through
  // .copado - a dot-folder - and skips every one: the retrieve says it worked, and nothing arrives
  fs.writeFileSync(path.join(dir, '.forceignore'), '# the borrow\'s own scratch project: the CLI uses this file, not a parent folder\'s\n');
  fs.writeFileSync(path.join(dir, 'manifest', 'package.xml'), Borrow.manifestFor(all, version));
  let got = null;
  try {
    got = await withCancel({ title: 'Borrowing ' + all.length + ' component' + (all.length === 1 ? '' : 's') + ' from ' + (st.from || org) }, () =>
      h.sfcli.retrieve(c.sfPath, { manifest: path.join('manifest', 'package.xml'), org, cwd: dir }));
  } catch (e) { vscode.window.showErrorMessage('Could not borrow from ' + (st.from || org) + ': ' + e.message); return; }
  const files = Borrow.collect(dir, root);
  // the CLI said it retrieved files, and none arrived: said as that - never as the org not having them
  if (got && got.files > 0 && !files.length) {
    vscode.window.showErrorMessage('The Salesforce CLI retrieved ' + got.files + ' file' + (got.files === 1 ? '' : 's') + ' from ' + (st.from || org) + ', but none arrived in ' + root + ' - see the Output pane. Nothing was borrowed.');
    return;
  }
  // each component: the files it came as - one the source org does not have either is said, and left out
  const kept = [], notThere = [];
  for (const b of all) {
    const tail = b.type === 'CustomField' ? '/objects/' + b.name.split('.')[0] + '/fields/' + b.name.split('.').slice(1).join('.') + '.' : '/' + b.name.split('.').pop() + '.';
    const mine = files.filter(f => f.rel.includes(tail) || f.rel.includes('/' + b.name + '/')).map(f => f.rel);
    if (mine.length) kept.push(Object.assign(b, { files: mine })); else notThere.push(b.name);
  }
  if (notThere.length) vscode.window.showWarningMessage((st.from || org) + ' does not have ' + notThere.join(', ') + ' either - left out.');
  const prev = st.precheck && st.precheck.result ? st.precheck.result.failures.map(f => f.problem) : [];
  const s2 = current.s.load();
  s2.borrow = { items: kept, round: (st.borrow ? bw.round + 1 : 2), org, prev };
  W.logEvent(s2, 'precheck', 'Borrowed for the pre-check', kept.map(b => b.name).join(', ') + ' from ' + (st.from || org) + ' - for the pre-check only, never deployed');
  current.s.save(s2); changed.fire();
  if (kept.length) await precheck();
}
function unborrow(key) {
  const s2 = current.s.load(); if (!s2.borrow) return;
  s2.borrow.items = s2.borrow.items.filter(b => b.type + ':' + b.name !== key);
  if (!s2.borrow.items.length) { s2.borrow = null; fs.rmSync(borrowDir(), { recursive: true, force: true }); }
  current.s.save(s2); changed.fire();
}
function unborrowAll() { const s2 = current.s.load(); s2.borrow = null; fs.rmSync(borrowDir(), { recursive: true, force: true }); current.s.save(s2); changed.fire(); }
/** For the picker: a type's components in the source org, each said if the target has it already. */
const listed = new Map();
async function borrowList(type, q) {
  const c = needOrg(); if (!c || !Borrow.TYPES.includes(type)) return;
  const st = current.s.load();
  const org = await sourceOrg(c);
  if (!org) return;
  const target = st.precheck && st.precheck.target && st.precheck.target.alias;
  const key = org + '|' + target + '|' + type;
  if (!listed.has(key)) {
    const [mine, theirs] = await Promise.all([h.sfcli.listMetadata(c.sfPath, { type, org }), target ? h.sfcli.listMetadata(c.sfPath, { type, org: target }).catch(() => []) : Promise.resolve([])]);
    listed.set(key, { mine, theirs: new Set(theirs.map(n => n.toLowerCase())) });
  }
  const l = listed.get(key), ql = String(q || '').toLowerCase();
  const hits = l.mine.filter(n => !ql || n.toLowerCase().includes(ql));
  current.borrowList = { type, q: q || '', from: st.from || org, total: hits.length, items: hits.slice(0, 100).map(n => ({ name: n, inTarget: l.theirs.has(n.toLowerCase()) })) };
  changed.fire();
}

async function precheck(fetchOnly) {
  if (!current) return;
  h.requireTrust('The pre-check runs the Salesforce CLI');
  const c = needOrg();
  if (!c) return;
  if (activeRun && activeRun.state === 'running') { vscode.window.showInformationMessage('A pre-check is already running - see the Pre-check tab.'); return; }
  const st = current.s.load();
  const { ready, held } = W.readyFiles(current.s, st, libs);
  const readySet = new Set(ready.map(x => x.rel));
  const used = [], leftOut = [];
  for (const [rel, e] of Object.entries(st.files)) {
    if (readySet.has(rel)) used.push({ rel, from: e.revising ? 'your changed version' : e.state === 'auto' ? 'resolved automatically' : 'your resolution', file: current.s.file('resolved', rel) });
    else if (e.state === 'uploaded') used.push({ rel, from: 'what you uploaded', file: current.s.read('uploaded', rel) != null ? current.s.file('uploaded', rel) : current.s.file('resolved', rel) });
    else if (e.state === 'copado') used.push({ rel, from: 'resolved in Copado', copado: true });
    else leftOut.push({ rel, reason: (held.find(x => x.rel === rel) || {}).reason || (e.state === 'review' ? 'not reviewed yet' : 'not resolved yet') });
  }
  if (!used.length) { vscode.window.showInformationMessage('Resolve some files first - the pre-check checks your resolved files.'); return; }
  const run = activeRun = { id: Date.now().toString(36), at: new Date().toISOString(), state: 'running', promotion: st.name, steps: { gather: 'running', files: '', check: '', result: '' },
    phase: null, log: [], used: used.map(u => ({ rel: u.rel, from: u.from })), leftOut, target: null, files: null, result: null, message: null, finishedAt: null,
    // what it checks: a file changed after it - or a component added or removed - makes its result stale
    inputs: precheckInputs(current.s, st, ready) };
  const say = (text, kind) => { run.log.push({ at: new Date().toISOString(), text, kind: kind || 'info' }); if (run.log.length > 80) run.log.splice(0, run.log.length - 80); };
  const save = () => { const s2 = current && current.s.load(); if (!s2 || s2.id !== st.id) return; s2.precheck = run; current.s.save(s2); changed.fire(); };
  const finish = (state, message) => {
    if (run.state !== 'running') return;
    run.state = state; run.message = message || null; run.finishedAt = new Date().toISOString();
    for (const k of Object.keys(run.steps)) if (run.steps[k] === 'running') run.steps[k] = state === 'passed' ? 'done' : 'failed';
    if (message) say(message, state === 'passed' ? 'ok' : 'bad');
  };
  say('Started: ' + used.length + ' resolved file' + (used.length === 1 ? '' : 's') + (leftOut.length ? ', ' + leftOut.length + ' left out' : ''));
  save();
  const s2 = current.s.load();
  W.logEvent(s2, 'precheck', 'Pre-check started', used.length + ' resolved file' + (used.length === 1 ? '' : 's') + ' checked' + (leftOut.length ? ', ' + leftOut.length + ' left out (not resolved yet)' : ''));
  current.s.save(s2);
  const conflictOf = f => {
    const rels = Object.keys(st.files);
    if (f.file && rels.includes(f.file)) return f.file;
    return rels.find(rel => { const comp = W.componentOf(rel); return comp && comp.type.toLowerCase() === String(f.type).toLowerCase() && comp.name.toLowerCase() === W.decodeName(f.fullName).toLowerCase(); }) || null;
  };
  const onEvent = ev => {
    if (run.state !== 'running') return;
    if (ev.step === 'files' && ev.state === 'running') { run.steps.gather = 'done'; run.steps.files = 'running'; say(ev.message); }
    else if (ev.step === 'files' && ev.state === 'done') {
      run.steps.files = 'done';
      run.files = { fromBranches: ev.fromBranches, resolved: ev.resolved, leftOut: ev.leftOut, missing: ev.missing, branches: ev.branches };
      // the branches that were there: the promotion branch is read only once Copado has made it
      if (ev.branches && ev.branches.length) run.branches = ev.branches;
      say('Prepared: ' + ev.message);
    } else if (ev.step === 'check' && ev.state === 'running') {
      run.steps.gather = run.steps.gather || 'done'; run.steps.files = run.steps.files === 'running' || !run.steps.files ? 'done' : run.steps.files; run.steps.check = 'running';
      run.target = { environment: ev.environment, alias: ev.target, username: ev.username, tests: ev.tests };
      say(ev.message);
    } else if (ev.step === 'check' && ev.phase) { run.phase = ev.phase; say(ev.phase); }
    else if (ev.step === 'done') {
      run.steps.check = 'done';
      run.steps.result = ev.success ? 'done' : 'failed';
      run.result = { success: ev.success, failures: ev.failures.map(f => Object.assign({}, f, { resolution: conflictOf(f) })), tests: ev.tests, coverage: ev.coverage, coverageRule: ev.coverageRule, cliError: ev.cliError };
      // each error a missing component causes says which: the page shows the cause once, with the errors under it
      for (const g of Borrow.byCause(run.result.failures).causes) for (const f of g.failures) f.cause = { type: g.type, name: g.name, outdated: !!g.outdated };
      // what the target lacks, read from the errors - less what is borrowed already; and what went since the last round
      const bw = (current.s.load() || {}).borrow || null;
      const isBorrowed = x => !!(bw && bw.items.some(b => b.type === x.type && b.name.toLowerCase() === x.name.toLowerCase()));
      run.missing = Borrow.missingFrom(run.result.failures).filter(x => !isBorrowed(x));
      run.borrowed = bw ? bw.items.map(b => ({ type: b.type, name: b.name })) : [];
      run.gone = bw && bw.prev ? bw.prev.filter(p => !run.result.failures.some(f => f.problem === p)).length : 0;
      run.round = bw ? bw.round : 1;
      const n = ev.failures.length + ev.tests.length;
      finish(ev.success ? 'passed' : 'failed', ev.success ? 'Validated successfully.' :
        'Validation failed: ' + (ev.cliError ? ev.cliError : n + ' error' + (n === 1 ? '' : 's')) + '.');
    } else if (ev.step === 'error') finish('failed', ev.message);
    save();
  };
  try {
    const a = await api(c);
    const info = current.info || {};
    let rows = [], branches = [], stories = [], localOrgs = [], creds = [], shared = [];
    // what Copado said at this fetch - the promotion's changes, its stories and branches, the logins: kept until Refresh
    const kept = st.pcFacts && st.pcFacts.syncedAt === st.syncedAt && Array.isArray(st.pcFacts.rows) ? st.pcFacts : null;
    if (kept) {
      rows = kept.rows.slice(); branches = kept.branches.slice(); stories = (kept.stories || []).slice(); creds = kept.creds || []; shared = (kept.shared || []).slice();
      try { localOrgs = await h.orgList(c, h.projectRoot()); } catch (e) { /* asked below */ }
      // a resolution made in Copado's editor: the copy kept, read again only when none is
      for (const u of used.filter(x => x.copado)) { const e = st.files[u.rel], f = current.s.file('incopado', u.rel); u.file = fs.existsSync(f) ? f : current.s.write('incopado', u.rel, Buffer.from(await a.download('Attachment', e.attachmentId)).toString('utf8')); }
      say('Using what Copado said at the last fetch \u2013 Refresh asks again');
    } else {
    await withCancel({ title: 'Getting ready for the pre-check of ' + st.name }, async () => {
        // the promotion's own component list, if Copado attached one
        try {
          const links = await a.query("SELECT ContentDocument.Title, ContentDocument.LatestPublishedVersionId, ContentDocument.CreatedDate FROM ContentDocumentLink WHERE LinkedEntityId = '" +
            String(st.id).replace(/[^A-Za-z0-9]/g, '') + "'");
          const list = links.map(l => l.ContentDocument || {}).filter(d => /promotion changes/i.test(d.Title || '')).sort((x, y) => String(y.CreatedDate).localeCompare(String(x.CreatedDate)));
          if (list[0]) rows = JSON.parse((await a.download('ContentVersion', list[0].LatestPublishedVersionId)).toString('utf8'));
        } catch (e) { h.output.appendLine('copado: no promotion change list (' + e.message + ') - checking the resolved files on their own'); }
        if (!Array.isArray(rows)) rows = [];
        for (const u of used) {
          const comp = W.componentOf(u.rel);
          if (comp && !rows.some(r => r.t === comp.type && W.decodeName(r.n) === comp.name)) rows.push({ t: comp.type, n: comp.name, a: 'Add' });
        }
        // a resolution made in Copado's editor is used as Copado holds it
        for (const u of used.filter(x => x.copado)) {
          const e = st.files[u.rel];
          u.file = current.s.write('incopado', u.rel, Buffer.from(await a.download('Attachment', e.attachmentId)).toString('utf8'));
        }
        // the rest of the promotion: every story promoted in it - not only those with conflicts - for a back-promotion, the source environment's.
        // Never the promotion branch: while the promotion is in conflict it can still hold the target's version of what a story changed
        const known = await L.promotionStories(a, st.id).catch(() => []);
        stories = W.precheckStories(known, st.files);
        // B7: what more than one story of the promotion changed - each is read from one story's branch, which the run says
        try { shared = L.forecast(await L.storyComponents(a, known, [])).map(x => ({ t: x.type, n: x.name, stories: x.stories })); } catch (e) { shared = []; }
        const pattern = vscode.workspace.getConfiguration('cmr').get('repo.featureBranch', 'feature/{story}');
        if (info.back && info.sourceBranch) branches = [info.sourceBranch];
        else {
          for (const name of stories) {
            const rec = known.find(k => k.name === name);
            const fb = rec ? await L.featureBranch(a, rec, pattern).catch(() => null) : null;
            const b = fb ? fb.branch : pattern.split('{story}').join(name);
            if (!branches.includes(b)) branches.push(b);
          }
        }
        try { localOrgs = await h.orgList(c, h.projectRoot()); } catch (e) { /* asked below */ }
        creds = await h.credentialsFor(a, [st.toId].filter(Boolean), localOrgs);
      });
      const now = current.s.load(); now.pcFacts = { syncedAt: st.syncedAt, rows: rows.slice(), branches: branches.slice(), stories: (stories || []).slice(), creds, shared }; current.s.save(now);
    }
    run.steps.gather = 'done';
    run.branches = branches;
    say('Collected ' + rows.length + ' committed component' + (rows.length === 1 ? '' : 's') + ' \u2013 only their own files are read, from ' + (branches.join(', ') || 'the stories\u2019 branches') + ', your resolutions on top');
    save();
    // only the files - no validation: no org to validate against is asked for
    const target = fetchOnly ? null : await h.orgForEnvironment(c, { credentials: creds }, st.toId, st.to, localOrgs, 'target - validated against, nothing is deployed');
    if (!target && !fetchOnly) { finish('stopped', 'Not checked: no Salesforce login chosen for ' + (st.to || 'the destination') + '.'); save(); return; }
    // borrowed from the source org, for this pre-check only: in its package, never in the story or the promotion
    const bw = st.borrow && st.borrow.items && st.borrow.items.length ? st.borrow : null;
    if (bw) for (const b of bw.items) if (!rows.some(r => r.t === b.type && W.decodeName(r.n) === b.name)) rows.push({ t: b.type, n: b.name, a: 'Add' });
    const borrowedFiles = bw ? bw.items.flatMap(b => (b.files || []).map(rel => ({ rel, file: path.join(borrowDir(), rel) }))).filter(x => fs.existsSync(x.file)) : [];
    await h.runBranchCheck({ rows, branches, name: st.name + '-precheck', api: a, pipelineId: info.pipelineId, toId: st.toId, fromId: st.fromId, environment: st.to,
      overlay: used.map(u => ({ rel: u.rel, file: u.file })).concat(borrowedFiles), exclude: leftOut.map(x => x.rel), target, quiet: true, onEvent, shared,
      // D24: your changes on top; what is validated kept for the page's list; only the files when asked
      changes: W.changesFor(current.s), fetchOnly: !!fetchOnly,
      onContents: list => { const now = current.s.load(); now.pcContents = list; current.s.save(now); },
      label: 'pre-check of ' + st.name + (leftOut.length ? ' (' + leftOut.length + ' not resolved yet, left out)' : '') + (bw ? ' with ' + bw.items.length + ' borrowed from ' + (st.from || 'the source') : ''),
      meta: { source: 'pre-check', promotion: st.name, stories } });
    finish('stopped', 'Validation stopped before Salesforce answered.');
  } catch (e) {
    finish('failed', e.message);
  } finally {
    save();
    if (current) {
      const s3 = current.s.load();
      if (s3 && s3.id === st.id && run.state !== 'running') { W.logEvent(s3, 'precheck', run.state === 'passed' ? 'Pre-check: validated successfully' : run.state === 'failed' ? 'Pre-check: validation failed' : 'Pre-check: validation stopped', run.message || ''); current.s.save(s3); changed.fire(); }
    }
  }
}

/** Validates the promotion branch - what Copado deploys - once no conflict is open. */
async function validateBranch() {
  if (!current) { vscode.window.showInformationMessage('Open the promotion first.'); return; }
  const st = current.s.load() || {};
  const open = Object.values(st.files || {}).filter(e => !['uploaded', 'copado'].includes(e.state)).length;
  if (open) {
    const go = await vscode.window.showWarningMessage(st.name + ' still has ' + open + ' conflict file(s) open - the promotion branch does not have their resolutions yet.', { modal: true,
      detail: 'The pre-check validates the feature branches with your resolutions on top instead.' }, 'Pre-check instead', 'Validate the branch anyway');
    if (go === 'Pre-check instead') return precheck();
    if (go !== 'Validate the branch anyway') return;
  }
  const p = current.promotion;
  const st5 = current.s.load();
  if (st5) { W.logEvent(st5, 'precheck', 'Promotion branch validation started', (current.info && current.info.promotionBranch) || ''); current.s.save(st5); changed.fire(); }
  await h.validatePromotionBranch({ id: p.id, name: p.name, to: p.to, toId: p.toId, from: p.from, fromId: p.fromId, pipelineId: current.info && current.info.pipelineId });
}

/* ------------------------------------------------------------ Copado's deployment, followed */

let jobTrees = null, jobTreesOrg = null;

/** Reads the promotion's job records once; keeps polling, read-only, while a job runs. */
/**
 * What the promotion's stories committed: Copado's promotion change list, else each story's commit
 * (src/lifecycle.js) - with the story each came from. Read once, read-only; where each stands is worked
 * out with the page's state (componentsView), so it follows the conflicts and the pre-check as they change.
 */
/** The Components tab: what Copado said, kept until Refresh - not asked again each time the tab opens. */
async function readComponents(p) {
  if (!current) return;
  const st = current.s.load(), c0 = current.components;
  if (!(p && p.force) && c0 && !c0.loading && !c0.error && c0.syncedAt && c0.syncedAt === st.syncedAt) return;
  await readComponentsNow();
  if (current && current.components && !current.components.loading && !current.components.error) current.components.syncedAt = st.syncedAt;
}
async function readComponentsNow() {
  if (!current) return;
  const c = needOrg();
  if (!c) return;
  const at = current;
  at.components = { loading: true };
  changed.fire();
  try {
    const a = await api(c);
    const notes = [];
    const stories = await L.promotionStories(a, at.promotion.id);
    const [all, per] = await Promise.all([L.promotionComponents(a, at.promotion.id, stories, notes), L.storyComponents(a, stories, notes).catch(() => ({}))]);
    const byStory = new Map();
    for (const st of stories) for (const r of (per[st.id] || {}).rows || []) {
      const k = (r.t + '|' + W.decodeName(r.n)).toLowerCase();
      (byStory.get(k) || byStory.set(k, new Set()).get(k)).add(st.name);
    }
    const seen = new Map();
    for (const r of all.rows || []) {
      const name = W.decodeName(r.n), k = (r.t + '|' + name).toLowerCase();
      if (!seen.has(k)) seen.set(k, { type: r.t, name, action: r.a || 'Add', stories: [...(byStory.get(k) || [])].sort() });
    }
    at.components = { at: Date.now(), source: all.source, notes, rows: [...seen.values()].sort((x, y) => x.type.localeCompare(y.type) || x.name.localeCompare(y.name)) };
    h.output.appendLine('copado: ' + at.promotion.name + ' - ' + at.components.rows.length + ' component(s) from ' + (all.source || 'nowhere') + (notes.length ? ' (' + notes.join('; ') + ')' : ''));
  } catch (e) {
    at.components = { error: e.message };
  }
  if (current === at) changed.fire();
}

/** Each committed component and where it stands: a conflict (resolved or not), from the branch, not on the branch. */
function componentsView(st, comps) {
  if (!comps || !comps.rows) return comps || null;
  const conflicts = new Map();
  for (const [rel, e] of Object.entries(st.files)) { const c = W.componentOf(rel); if (c) conflicts.set((c.type + '|' + c.name).toLowerCase(), { rel, state: e.state }); }
  const pre = st.precheck && st.precheck.files ? st.precheck : null;
  const notOnBranch = new Set(((pre && pre.files.missing) || []).map(m => m.toLowerCase().replace(/ \(type not supported\)$/, '').replace(/^(\S+) /, '$1|')));
  const rows = comps.rows.map(r => {
    const k = (r.type + '|' + r.name).toLowerCase(), cf = conflicts.get(k);
    const where = cf ? (['uploaded', 'copado'].includes(cf.state) ? 'conflict-uploaded' : ['resolved', 'auto'].includes(cf.state) ? 'conflict-resolved' : 'conflict-open')
      : notOnBranch.has(k) ? 'missing' : pre && pre.state !== 'running' ? 'branch' : 'commit';
    return Object.assign({}, r, { where, rel: cf ? cf.rel : null });
  });
  const count = w => rows.filter(r => r.where === w).length;
  return { at: comps.at, source: comps.source, rows, checked: !!pre, branches: pre ? pre.files.branches || [] : [],
    counts: { all: rows.length, conflicts: rows.filter(r => r.where.startsWith('conflict')).length, missing: count('missing') } };
}

async function readJobs(opts) {
  if (!current) return;
  const c = needOrg();
  if (!c) return;
  const id = current.promotion.id;
  // asked for: a notification at the bottom; the polling while a job runs stays quiet
  const quietly = fn => fn();
  const shown = fn => withCancel({ title: 'Checking how ' + current.promotion.name + ' is going in Copado' }, fn);
  try {
    // inside the try: an expired login while following is said on the tab, not lost
    const a = await api(c);
    const { snap, errors } = await ((opts && opts.notify) ? shown : quietly)(async () => {
      if (!jobTrees || jobTreesOrg !== c.copadoOrg) { jobTrees = await J.discover(a); jobTreesOrg = c.copadoOrg; }
      const sn = await J.snapshot(a, id, jobTrees);
      return { snap: sn, errors: sn.failed ? await J.errorsOf(a, sn) : [] };
    });
    if (!current || current.promotion.id !== id) return;
    current.jobs = { at: new Date().toISOString(), snap, errors: withResolutions(errors), objects: jobTrees.map(t => t.obj), error: null };
    await untickIfValidated(snap).catch(e => h.output.appendLine('copado: could not untick Re-create promotion branch - ' + e.message));
  } catch (e) {
    if (current) current.jobs = { at: new Date().toISOString(), snap: null, errors: [], objects: [], error: e.message };
  }
  // 6.0 (D8): read once - for Re-create promotion branch - never followed
  changed.fire();
}

/** Each component error with the promotion's conflict file for that component, when there is one - the resolution to look at. */
function withResolutions(errors) {
  const st = current && current.s.load();
  if (!st) return errors;
  const byComp = new Map();
  for (const rel of Object.keys(st.files)) { const c = W.componentOf(rel); if (c) byComp.set((c.type + '|' + c.name).toLowerCase(), rel); }
  return errors.map(e => Object.assign({}, e, { resolution: byComp.get((e.type + '|' + W.decodeName(e.fullName)).toLowerCase()) || null }));
}

/* ------------------------------------------------------------ Copado */

async function openInCopado() {
  if (!current) return;
  const c = h.rc();
  await h.sfcli.openPath(c.sfPath, (current.s.load() || {}).copadoOrg || c.copadoOrg, '/lightning/r/copado__Promotion__c/' + current.promotion.id + '/view', h.projectRoot());
}

async function close() {
  if (!current) return;
  const name = current.promotion.name;
  const ok = await vscode.window.showWarningMessage('Close ' + name + ' and delete its local files?', { modal: true,
    detail: 'Removes .copado/promotions/' + name + ' - the fetched files, your resolutions and the upload log. Nothing in Copado changes.' }, 'Close and delete');
  if (ok !== 'Close and delete') return;
  fs.rmSync(current.s.dir, { recursive: true, force: true });
  current = null;
  changed.fire();
}

/** Everything the page shows, in one object. */
async function snapshot() {
  const dir = (await h.deps.storageDir('promotions')).fsPath;
  let recent = [];
  try {
    const names = [...new Set(ctx.workspaceState.get('cmr.recentPromotions', []).concat(fs.readdirSync(dir)))];
    recent = names.map(n => ({ n, st: W.store(path.join(dir, n.replace(/[^\w.-]/g, '_'))).load() })).filter(x => x.st).slice(0, 8).map(({ st }) => {
      const files = Object.values(st.files);
      const c = k => files.filter(e => k.includes(e.state)).length;
      return { name: st.name, status: st.status || '', from: st.from, to: st.to, total: files.length, ready: c(['auto', 'resolved']), review: c(['review']), code: c(['code', 'error']), done: c(['uploaded', 'copado']), syncedAt: st.syncedAt };
    });
  } catch (e) { /* nothing yet */ }
  const c = h.rc();
  const out = { copadoOrg: c.copadoOrg || '', recent, current: null, validation: h.validationStatus ? h.validationStatus() : null, autoResolve: autoOn() };
  if (current) {
    const st = current.s.load();
    if (st) {
      const { ready, held } = W.readyFiles(current.s, st, libs);
      const open = Object.values(st.files).filter(e => !['uploaded', 'copado'].includes(e.state)).length;
      out.current = { promotion: Object.assign({}, current.promotion, { status: current.promotion.status }), state: st, info: current.info || null, precheck: st.precheck || null, borrow: st.borrow || null, borrowList: current.borrowList || null,
        jobs: current.jobs ? { at: current.jobs.at, error: current.jobs.error, objects: current.jobs.objects, errors: current.jobs.errors, mapped: current.jobs.mapped || null,
          jobs: current.jobs.snap ? current.jobs.snap.jobs.map(slim) : [], running: current.jobs.snap ? current.jobs.snap.running : false, failed: current.jobs.snap ? current.jobs.snap.failed : false, finished: current.jobs.snap ? current.jobs.snap.finished : false } : null,
        plan: { ready: ready.map(x => ({ rel: x.rel, how: x.entry.revising ? 'replaces the one in Copado' : x.entry.state === 'auto' ? 'auto' : 'yours', revising: !!x.entry.revising, warn: x.warn || null })), held,
          last: open === ready.length && ready.length > 0 && !ready.some(x => x.entry.revising), revised: ready.filter(x => x.entry.revising).length,
          checks: uploadChecks(current.s, st, ready, held) },
        // D24: what the pre-check validates - each file where it came from, your changes over it
        pc: (() => { const c = W.changes(current.s), seen = new Set(), list = [];
          for (const x of st.pcContents || []) { if (x.origin === 'removed') continue; seen.add(x.rel); list.push({ rel: x.rel, origin: c.removed.includes(x.rel) ? 'removed' : c.files[x.rel] || x.origin }); }
          for (const [rel, kind] of Object.entries(c.files)) if (!seen.has(rel)) { seen.add(rel); list.push({ rel, origin: kind }); }
          for (const rel of c.removed) if (!seen.has(rel)) list.push({ rel, origin: 'removed' });
          return { fetched: !!(st.pcContents && st.pcContents.length), list, counts: { added: Object.values(c.files).filter(k => k === 'added').length, edited: Object.values(c.files).filter(k => k === 'edited').length, removed: c.removed.length } }; })(),
        // D18: the files that open in VS Code's own editor - their panel says so
        native: Object.keys(st.files).filter(rel => !['copado', 'copadoOnly'].includes(st.files[rel].kind === 'copado' ? 'copado' : st.files[rel].state) && opensNatively(rel)),
        // resolutions in Copado that a deployment would trip on: not well-formed, or named by Copado's latest errors
        health: W.uploadedHealth(current.s, st, libs),
        flagged: (current.jobs && current.jobs.errors || []).filter(e => e.resolution).reduce((m, e) => { (m[e.resolution] = m[e.resolution] || []).push(e.problem); return m; }, {}),
        canUndo: !!W.lastBatch(current.s), uploading: current.uploading || null,
        components: componentsView(st, current.components) };
    }
  }
  return out;
}

// 6.3: what the side bar draws - src/features/sideState.js
let sideMod = null;
const sideState = () => (sideMod || (sideMod = require('./src/features/sideState').create({ current: () => current, h: () => h, ctx: () => ctx }))).sideState();

/** A job record for the page: what it is, how far, any error - and its children the same way. */
function slim(x) {
  return { id: x.id, name: x.name, kind: x.kind, status: x.status, state: x.state, progress: x.progress, error: x.error ? String(x.error).slice(0, 400) : '', type: x.type, created: x.created, modified: x.modified,
    children: (x.children || []).map(slim) };
}

/** A long action's notification has Cancel: whatever it is waiting on - the CLI, Copado - is stopped. */
function withCancel(o, fn) {
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: o.title, cancellable: true }, (progress, token) => {
    if (token && token.onCancellationRequested) token.onCancellationRequested(() => require('./src/core/net/cancel').cancel());
    return fn(progress, token);
  });
}

/** The page's actions. */
/*
 * One Copado action at a time: a second click while one runs - Upload twice,
 * say - is told so instead of starting it again. Quick local actions are not
 * held up.
 */
const ONE_AT_A_TIME = { pcFetch: 'getting the pre-check\u2019s files', open: 'opening the promotion', refresh: 'checking for updates', upload: 'saving to Copado', undo: 'undoing the upload',
  validateBranch: 'validating the promotion branch', revise: 'getting the resolution from Copado', recreate: 'changing Re-create promotion branch', readiness: 'the readiness report' };
let busyWith = null;

async function act(name, p) {
  if (ONE_AT_A_TIME[name]) {
    if (busyWith) {
      // still running - its notification closed, perhaps: Cancel here too
      const what = busyWith;
      vscode.window.showInformationMessage('Still busy with ' + what + '.', 'Cancel it').then(c => {
        if (c !== 'Cancel it') return;
        // stopped what it waits on - or, nothing to stop, the page freed: it can always be cleared
        if (!require('./src/core/net/cancel').cancel() && busyWith === what) busyWith = null;
      });
      return;
    }
    busyWith = ONE_AT_A_TIME[name];
    try { return await actOnce(name, p); }
    catch (e) { if (e && e.cancelled) { vscode.window.showInformationMessage('Cancelled ' + busyWith + '.'); return; } throw e; }
    finally { busyWith = null; }
  }
  return actOnce(name, p);
}

async function actOnce(name, p) {
  const rel = p && p.rel;
  switch (name) {
    case 'open': return openRef(p.ref);
    case 'refresh': return refresh();
    case 'review': return review(rel);
    case 'accept': return accept(rel);
    case 'useFeature': return useSide(rel, 'feature');
    case 'keepTarget': return useSide(rel, 'target');
    case 'acceptMany': return actions().acceptMany(Array.isArray(p.rels) ? p.rels.map(String) : []);
    case 'useSideMany': return actions().useSideMany(Array.isArray(p.rels) ? p.rels.map(String) : [], p.side === 'feature' ? 'feature' : 'target');
    case 'compare': return compare(rel);
    case 'reset': return reset(rel);
    case 'copy': return copy(rel);
    case 'undo': return undoUpload();
    case 'precheck': return precheck();
    case 'pcFetch': return precheck(true);
    // D24: what the pre-check validates - your changes
    case 'pcAddFile': return pcAddFile();
    case 'pcEdit': return pcEdit(String(p.rel || ''));
    case 'pcDiff': return pcDiff(String(p.rel || ''));
    case 'pcRemove': return pcChange(String(p.rel || ''), 'remove');
    case 'pcUndo': return pcChange(String(p.rel || ''), 'undo');
    case 'pcSaveFiles': return pcSaveFiles();
    case 'pcPackage': return pcPackage();
    case 'pcCopyRemoved': return pcCopyRemoved();
    case 'pcReport': return pcReport();
    case 'borrow': return borrow(p.items || []);
    case 'unborrow': return unborrow(String(p.key || ''));
    case 'unborrowAll': return unborrowAll();
    case 'borrowList': return borrowList(String(p.type || ''), String(p.q || ''));
    case 'validateBranch': return validateBranch();
    case 'components': return readComponents(p);
    case 'revise': return revise(rel);
    case 'recreate': return setRecreate(!!p.value);
    case 'upload': return uploadAll({ confirmed: true, status: !!p.status, recreate: !!p.recreate, only: p.only ? String(p.only) : null });
    case 'copyMissing': return copyMissing();
    case 'exportMissing': return exportMissing();
    case 'reviewReport': return reviewReport();
    case 'readiness': return current && h.readinessReport({ promotion: Object.assign({}, current.promotion) });
    case 'openInCopado': return openInCopado();
    // the page's own menu: Settings, a diagnostics file, Clean working files (D3)
    case 'openSettings': return vscode.commands.executeCommand('cmr.openSettings');
    case 'cleanStorage': return vscode.commands.executeCommand('cmr.storage.clean');
    case 'pageDiagnostics': return pageDiagnostics();
    case 'close': return close();
    case 'home': current = null; changed.fire(); return;
    // 6.0 (D8): Copado's jobs, read once - to untick Re-create promotion branch once Copado has validated; never followed
    case 'jobs': return readJobs({ notify: true, once: true });
    default: return;
  }
}

/** The working folders in use: the promotion open on the page. */
function openDirs() { return current && current.s && current.s.dir ? [current.s.dir] : []; }

module.exports = { sideState, openDirs, activate, promotionRef, snapshot, act, onChange: f => changed.event(f), fire: () => changed.fire(), componentsView };
