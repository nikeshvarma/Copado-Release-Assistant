'use strict';

const vscode = require('vscode');
const manual = require('./manualUi');
const path = require('path');
const fs = require('fs');
const compare = require('./compareUi');
const manifest = require('./src/core/metadata/manifest');
const lifecycle = require('./src/core/copado/lifecycle');
const history = require('./src/core/copado/history');
const httpx = require('./src/core/net/http');
const inspectLib = require('./src/core/copado/copadoInspect');
const promotionLib = require('./src/core/copado/promotion');
const { createClient } = require('./src/core/copado/copadoClient');
const repoHost = require('./src/core/repo/repoHost');
const branchCheck = require('./src/core/repo/branchCheck');
const { redact } = require('./src/core/util/redact');
const sfcli = require('./src/core/sf/sfcli');
const fixes = require('./src/core/metadata/fixes');
const { forCli } = require('./src/core/util/paths');

let deps;
let secrets = null;
let ctx;
let output;
let deployDiagnostics;
let repository;   // the repository: src/features/repository.js
let packageXml;   // package.xml: src/features/packageXml.js
const pkgXml = () => packageXml || (packageXml = require('./src/features/packageXml').create({ vscode, rc, apiVersion: (...a) => apiVersion(...a), projectOrFolder: () => projectOrFolder(), output, state }));

const state = {
  pkg: null,          // last generated package
  branch: null,       // last branch analysis
  validation: null    // last validation run
};

function activate(context, d) {
  deps = d;
  secrets = context.secrets;
  ctx = context;
  output = d.output;
  repository = require('./src/features/repository').create({ vscode, secrets, output, rc, projectRoot });
  deployDiagnostics = vscode.languages.createDiagnosticCollection('copadoDeploy');
  context.subscriptions.push(deployDiagnostics);

  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(e => {
    if (e.affectsConfiguration('cmr.sf.path')) { cliCache.version = null; cliCache.orgs = null; }
    if (e.affectsConfiguration('cmr.http') || e.affectsConfiguration('http.proxy') || e.affectsConfiguration('http.proxyStrictSSL')) configureNetwork();
  }));
  configureNetwork();

  const cmd = (id, fn) => context.subscriptions.push(vscode.commands.registerCommand(id, guard(fn)));
  cmd('cmr.package.fromCommit', (...a) => pkgXml().cmdPackage(...a));
  cmd('cmr.repo.connect', p => repository.cmdConnectRepo(p));
  cmd('cmr.repo.forget', () => repository.cmdForgetRepo());
  const helpers = { cliVersionNow: () => cliVersion(rc()), output, deps, rc, cmd, requireTrust, projectRoot, apiVersion, copadoApi, cmdValidate, runBranchCheck, orgForEnvironment, orgList, sfcli, needCopado,
    credentialsFor, validatePromotionBranch, onValidation, validationStatus, readinessReport, ensureRepo: o => repository.ensureRepo(o) };
  exported.helpers = helpers;
  require('./promotionUi').activate(context, helpers);
  // the promotion open on the page is in use: never removed by the clean-up
  if (deps.inUse) deps.inUse(() => require('./promotionUi').openDirs());
  const page = require('./releasePage');
  manual.activate(context, { startSession: (...a) => deps.startSession(...a), generatePackage: (...a) => pkgXml().generatePackage(...a), storageDir: sub => deps.storageDir(sub), showPage: nav => page.show(nav) }, cmd);
  // Compare branches: the connected repository only - it never asks for a token
  compare.activate(context, { host: () => repository.connectedHost(), packageDirs: () => repository.packageDirs(), storageDir: sub => deps.storageDir(sub), startSession: (...a) => deps.startSession(...a) });
  // Set up: the first-time steps - Copado's environments read with the org chosen, the repository's token looked up
  const setup = require('./setupUi');
  setup.activate(context, { vscode, showPage: nav => vscode.commands.executeCommand('cmr.page.open', nav),
    environments: async () => { const c = rc(); const a = copadoApi(c, projectRoot(), (await apiVersion()) || '62.0'); const rows = await a.query('SELECT Name FROM copado__Environment__c ORDER BY Name'); return rows.map(r => r.Name).filter(Boolean); },
    hasToken: async () => { const u = String(vscode.workspace.getConfiguration('cmr').get('repo.url', '') || ''); if (!u) return null; try { return !!(await repository.tokenOf(repoHost.parseRepoUrl(u, vscode.workspace.getConfiguration('cmr').get('repo.provider', 'auto')))); } catch (e) { return null; } } }, cmd);
  page.activate(context, require('./promotionUi'), cmd, manual, compare, setup);
  // 6.0: the side bar - the promotion, its files, the pre-check, recent work, the tools, the connections
  require('./src/features/sidebar').activate(context, { vscode, ui: require('./promotionUi'), cmd });
}

/** Turns thrown errors into a readable message instead of a silent failure. */
function guard(fn) {
  return async (...args) => {
    try { return await fn(...args); } catch (e) {
      const msg = (e && e.message) || String(e);
      output.appendLine('Error: ' + msg);
      const actions = e && e.setting ? ['Open settings', 'Show output'] : ['Show output'];
      vscode.window.showErrorMessage(msg, ...actions).then(p => {
        if (p === 'Open settings') vscode.commands.executeCommand('workbench.action.openSettings', e.setting);
        else if (p) output.show(true);
      });
    }
  };
}

function rc() {
  const c = vscode.workspace.getConfiguration('cmr');
  const S = k => require('./src/platform/settings').read(c, k);
  return {
    // 6.0 (D5): built in - what these settings were by default
    outputFolder: 'manifest', apiVersion: '', actions: manifest.DEFAULT_ACTIONS, warnStandardFields: true, openAfterGenerate: true,
    confirmOrgs: false, testLevelWithoutApex: 'NoTestRun', testPattern: 'Test$', defaultTests: [], revealOutput: true, progressInterval: 0, skipSourceTracking: true,
    sfPath: S('sf.path') || 'sf',
    targetOrg: '',
    testLevel: S('precheck.testLevel'),
    waitMinutes: S('validate.waitMinutes'),
    warnOnProduction: S('validate.warnOnProduction'),
    copadoOrg: S('copado.org'),
    repoUrl: S('repo.url'),
    repoProvider: S('repo.provider'),
    featureBranch: S('repo.featureBranch'),
    environmentOrgs: S('copado.environmentOrgs'),
    maskIdentities: S('output.maskIdentities'),
    promotionBranch: S('repo.promotionBranch')
  };
}

/**
 * The Salesforce project to work in, as found by the shared resolver
 * (cmr.project.path, the open file's project, the open folder, or the one
 * project inside it). Throws a message with a way to fix it.
 */
function projectRoot() {
  const p = deps.resolveProject();
  if (p.root) return p.root;
  const e = new Error(p.error || 'Open your Salesforce project folder first.');
  e.setting = 'cmr.project.path';
  throw e;
}

/** The project if there is one, else the open folder - for features that do not need sfdx-project.json. */
function projectOrFolder() {
  const p = deps.resolveProject();
  const r = p.root || p.fallback;
  if (!r) throw new Error('Open your project folder first.');
  return r;
}


/** Org and git commands only run in a folder VS Code trusts. */
/** The pre-check's workspace: each file or folder renamed as the CLI would name it - "%5BA%5D" as "[A]". */
function renameForCli(dir, emit) {
  const { cliFileName } = require('./src/core/util/paths');
  const renamed = [];
  const walk = d => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'manifest' || e.name.startsWith('.')) continue;
      let name = e.name;
      if (/%[0-9A-Fa-f]{2}/.test(name)) {
        const to = cliFileName(name);
        if (to !== name && !fs.existsSync(path.join(d, to))) { fs.renameSync(path.join(d, name), path.join(d, to)); renamed.push(name + ' \u2192 ' + to); name = to; }
      }
      if (e.isDirectory()) walk(path.join(d, name));
    }
  };
  try { walk(dir); } catch (e) { output.appendLine('pre-check: a file could not be renamed for the CLI - ' + e.message); }
  if (renamed.length) { output.appendLine('pre-check: named as the Salesforce CLI names them: ' + renamed.join('; ')); if (emit) emit({ step: 'files', state: 'running', message: renamed.length + ' file name' + (renamed.length === 1 ? '' : 's') + ' with encoded characters named as the Salesforce CLI names them' }); }
  return renamed;
}

function requireTrust(what) {
  if (vscode.workspace.isTrusted === false) {
    const e = new Error(what + ', so it is turned off until you trust this folder (Manage Workspace Trust).');
    throw e;
  }
}

/** Read-only access to the Copado org through the Salesforce CLI. */
const clients = new Map();
function copadoApi(c, root, version) {
  if (deps.copadoApi) return deps.copadoApi(c, root, version);   // the tests' stand-in Copado org
  const key = c.copadoOrg + '|' + version + '|' + root;
  if (!clients.has(key)) {
    const folder = require('./src/core/util/paths').insideProject(vscode.workspace.getConfiguration('cmr').get('storage.folder', '.copado'), '.copado');
    // downloads as many at once as cmr.download.parallel says - Salesforce limits only requests running past 20 seconds
    const parallel = require('./src/platform/settings').read(vscode.workspace.getConfiguration('cmr'), 'download.parallel');
    clients.set(key, createClient({ sfcli, sfPath: c.sfPath, org: c.copadoOrg, cwd: root, version, parallel,
      cacheFile: path.join(root, folder, 'cache', 'copado-describe.json'), onNote: t => output.appendLine('copado: ' + t) }));
  }
  return clients.get(key);
}

/** True when the Copado org is set; otherwise says how to set it. */
function needCopado(c) {
  if (c.copadoOrg) return true;
  vscode.window.showInformationMessage('Set the Copado org first - the alias of the org where Copado runs, logged in with the Salesforce CLI.', 'Open settings')
    .then(p => { if (p) vscode.commands.executeCommand('workbench.action.openSettings', 'cmr.copado.org'); });
  return false;
}

/**
 * The CLI org for a Copado environment: a remembered choice first, then the
 * org credential's username among your logins; otherwise you pick once and it
 * is remembered for this workspace.
 */
async function orgForEnvironment(c, r, envId, envName, localOrgs, role) {
  if (!envName) return null;
  const remembered = c.environmentOrgs && c.environmentOrgs[envName];
  if (remembered) return remembered;
  const cred = (r.credentials || []).find(x => x.localAlias && (x.environmentId === envId || x.environment === envName));
  if (cred) return cred.localAlias;
  if (!localOrgs.length) {
    vscode.window.showWarningMessage('No Salesforce CLI login for the Copado environment ' + envName + '. Log in with: sf org login web --alias <name>');
    return null;
  }
  const pick = await vscode.window.showQuickPick(localOrgs.map(o => ({ label: o.alias || o.username, description: o.alias ? o.username : '', org: o })),
    { title: 'Which of your orgs is the Copado environment "' + envName + '"? (' + role + ')', placeHolder: 'Remembered for this workspace', ignoreFocusOut: true });
  if (!pick) return null;
  const value = pick.org.alias || pick.org.username;
  const all = Object.assign({}, c.environmentOrgs, { [envName]: value });
  await vscode.workspace.getConfiguration('cmr').update('copado.environmentOrgs', all, vscode.workspace.workspaceFolders ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global);
  return value;
}

/** The Copado environment a CLI org stands for, from cmr.copado.environmentOrgs. */
function environmentOf(c, org) {
  const hit = Object.entries(c.environmentOrgs || {}).find(([, v]) => v && org && String(v).toLowerCase() === String(org).toLowerCase());
  return hit ? hit[0] : null;
}

/** The org credentials of some environments, each matched to a CLI login by username. */
async function credentialsFor(api, envIds, localOrgs) {
  const ids = envIds.filter(Boolean);
  if (!ids.length) return [];
  const rows = await inspectLib.robustQuery(api, ['Name', 'copado__Username__c', 'copado__Environment__c', 'copado__Environment__r.Name'], 'copado__Org__c',
    'copado__Environment__c IN (' + ids.map(i => "'" + String(i).replace(/[^A-Za-z0-9]/g, '') + "'").join(', ') + ')', 'LIMIT 200', []);
  return rows.map(r => {
    const user = r.copado__Username__c;
    const local = (localOrgs || []).find(l => user && l.username && l.username.toLowerCase() === String(user).toLowerCase());
    return { name: r.Name, environment: (r.copado__Environment__r || {}).Name, environmentId: r.copado__Environment__c, username: user, localAlias: local ? (local.alias || local.username) : null };
  });
}

/* ---------------------------------------------------------- the repository */

/**
 * Validates exactly what a promotion deploys: its components, read from the
 * promotion branch Copado builds (promotion/{promotion}), check-only against
 * its destination org. p: { id, name, to, toId, from, fromId, pipelineId }.
 */
async function validatePromotionBranch(p) {
  requireTrust('Validating the promotion branch runs the Salesforce CLI');
  const c = rc();
  if (!needCopado(c)) return;
  const root = projectRoot();
  const api = copadoApi(c, root, (await apiVersion()) || '62.0');
  const branch = String(c.promotionBranch || 'promotion/{promotion}').split('{promotion}').join(p.name);
  let stories = [], comp, localOrgs = [];
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Getting the changes of ' + p.name + ' from Copado' }, async () => {
    try { localOrgs = await orgList(c, root); } catch (e) { /* asked below */ }
    stories = await lifecycle.promotionStories(api, p.id);
    comp = await lifecycle.promotionComponents(api, p.id, stories);
  });
  if (!comp.rows.length) throw new Error('No component list for ' + p.name + ': Copado attaches "Copado Promotion changes" to a promotion, and none of its stories has a commit file.');
  output.appendLine('promotion branch: ' + p.name + ' - ' + branch + ', ' + comp.rows.length + ' component row(s) from the ' + comp.source);
  const creds = await credentialsFor(api, [p.toId], localOrgs);
  const target = await orgForEnvironment(c, { credentials: creds }, p.toId, p.to, localOrgs, 'target - validated against, nothing is deployed');
  await runBranchCheck({ rows: comp.rows, branches: [branch], name: p.name + '-branch', target, label: 'promotion branch of ' + p.name, environment: p.to,
    api, pipelineId: p.pipelineId, toId: p.toId, fromId: p.fromId, requireBranch: true,
    missingBranch: branch + ' is not in the repository yet - Copado creates it when the promotion merges its stories. The branch name comes from Repository \u203a Promotion branch (now "' + c.promotionBranch + '").',
    meta: { source: 'promotion branch', promotion: p.name, stories: stories.map(s => s.name) } });
}

/**
 * Builds a check workspace from one or more branches - each component from the
 * first branch that has it - puts any given files on top, and validates it
 * check-only. Shared by the story route, the promotion branch and the pre-check.
 * o: { rows, branches, name, overlay: [{ rel, file }], target, label, environment, api, pipelineId, toId, requireBranch, missingBranch, meta }
 */
// B3: one validation at a time - a second one, from anywhere, waits for the first rather than taking over its result
let validationBusy = null;
function refuseWhileBusy() {
  if (!validationBusy) return false;
  vscode.window.showInformationMessage('A validation is already running (' + validationBusy + ') \u2013 wait for it to finish, or cancel it from its notification.');
  return true;
}
async function runBranchCheck(o) {
  if (refuseWhileBusy()) return;
  validationBusy = o.label || 'a pre-check';
  // the page follows the whole run - the files read from the branch too, not only the check with Salesforce
  const prevHooks = runHooks, prevQuiet = runQuiet;
  if (o.onEvent) { runHooks = o.onEvent; runQuiet = !!o.quiet; }
  try { return await branchCheckOnce(o); }
  finally { runHooks = prevHooks; runQuiet = prevQuiet; validationBusy = null; }
}

async function branchCheckOnce(o) {
  const c = rc();
  const root = projectRoot();
  const version = (await apiVersion()) || '62.0';
  const conn = await repository.ensureRepo({ api: o.api || (c.copadoOrg ? copadoApi(c, root, version) : null), pipelineId: o.pipelineId, toId: o.toId, fromId: o.fromId, envId: o.envId });
  if (!conn) return;
  const { repo, token } = conn;
  const host = repoHost.createHost(repo, token);
  // the branch already holds the committed versions: selective commits deploy as they are; retrieve-only items are not deployed
  const result = manifest.build(manifest.parseCommit(JSON.stringify(o.rows), 'commit'), { actions: Object.assign({}, c.actions, { SelectiveCommit: 'deploy', RetrieveOnly: 'ignore' }) });
  const dir = path.join((await deps.storageDir('branch-check')).fsPath, o.name.replace(/[^\w.-]/g, '_'));
  let fallback = null;
  try { fallback = fs.readFileSync(path.join(root, 'sfdx-project.json'), 'utf8'); } catch (e) { /* default */ }
  const written = [];
  let remaining = result.deploy;
  const decodeName = n => { try { return decodeURIComponent(String(n)); } catch (e) { return String(n); } };
  const sharedKeys = new Map((o.shared || []).map(x => [x.t + '|' + x.n, x])), readFrom = new Map();
  const absent = [];
  // types the pre-check cannot read yet - said as that, never as missing from a branch
  const unsupported = new Set();
  // only what the stories' commits list - each component's own files - with Cancel: its requests stopped at once
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Getting the files the commits changed', cancellable: true }, async (progress, token) => {
    if (token && token.onCancellationRequested) token.onCancellationRequested(() => require('./src/core/net/cancel').cancel());
    let first = true;
    for (let i = 0; i < o.branches.length && remaining.size; i++) {
      progress.report({ message: 'Reading ' + o.branches[i] });
      emit({ step: 'files', state: 'running', message: 'Reading the files of ' + [...remaining.values()].reduce((n, s) => n + s.size, 0) + ' committed components from ' + o.branches[i] });
      let exists = true;
      try { exists = await host.branchExists(o.branches[i]); } catch (e) { output.appendLine('branch check: could not look up ' + o.branches[i] + ' - ' + e.message); }
      if (!exists) { absent.push(o.branches[i]); continue; }
      // kept by branch and commit: unchanged since the last read, read from this machine - else listed once, then read
      const kc = await require('./src/core/repo/repoCache').forBranch(host, o.branches[i], path.join((await deps.storageDir('repo-cache')).fsPath));
      emit({ step: 'files', state: 'running', message: kc.reused ? 'Using the files kept for ' + o.branches[i] + ' at ' + String(kc.head).slice(0, 7) + ' \u2013 unchanged since they were read' : 'Reading the committed files from ' + o.branches[i] + (kc.listed ? ' (one listing of the branch)' : '') });
      const b = await branchCheck.buildWorkspace(kc.host, o.branches[i], remaining, dir, { fallbackProject: fallback, keep: !first });
      { const t = kc.stats(); if (t.asked || t.served) emit({ step: 'files', state: 'running', message: (t.served ? t.served + ' kept' : '') + (t.served && t.asked ? ', ' : '') + (t.asked ? t.asked + ' read from the repository' : '') }); }
      first = false;
      written.push(...b.written);
      // B7: which story's branch each component more than one story changed was read from
      for (const [t, ns] of remaining) for (const n of ns) { const k = t + '|' + decodeName(n); if (sharedKeys.has(k) && !b.missing.includes(t + ' ' + n) && !readFrom.has(k)) readFrom.set(k, o.branches[i]); }
      const left = new Map();
      for (const m of b.missing) { if (/ \(type not supported\)$/.test(m)) { unsupported.add(m.replace(/ \(type not supported\)$/, '')); continue; } const k = m.indexOf(' '); const t = m.slice(0, k), n = m.slice(k + 1); (left.get(t) || left.set(t, new Set()).get(t)).add(n); }
      remaining = left;
    }
  });
  if (absent.length) output.appendLine('branch check: not in ' + repo.repo + ': ' + absent.join(', '));
  if (absent.length === o.branches.length) {
    throw new Error(o.missingBranch || (absent.join(', ') + ' ' + (absent.length === 1 ? 'is' : 'are') + ' not in ' + repo.repo + '. Check Repository \u203a Feature branch (now "' + c.featureBranch + '").'));
  }
  if (o.requireBranch && absent.length) throw new Error(o.missingBranch || absent.join(', ') + ' is not in ' + repo.repo + '.');
  // files to put on top - the pre-check's resolutions
  fs.mkdirSync(dir, { recursive: true });
  for (const f of o.overlay || []) {
    const to = path.join(dir, ...f.rel.split('/'));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(f.file, to);
    const comp = require('./src/core/copado/promotionWork').componentOf(f.rel);
    if (comp && remaining.get(comp.type)) { remaining.get(comp.type).delete(comp.name); if (!remaining.get(comp.type).size) remaining.delete(comp.type); }
  }
  // B7: a component more than one story changed, with no conflict to resolve: read from one story's branch - so the
  // others' change to it is not in this check. Said, by name; a resolution on top has both and is not named
  {
    const resolvedKeys = new Set((o.overlay || []).map(f => { const c = require('./src/core/copado/promotionWork').componentOf(f.rel); return c ? c.type + '|' + c.name : null; }).filter(Boolean));
    const one = [...readFrom].filter(([k]) => !resolvedKeys.has(k)).map(([k, b]) => { const x = sharedKeys.get(k); return x.n + ' (' + x.t + ') from ' + b + ' \u2013 also changed by ' + x.stories.filter(s => !b.includes(s)).join(', '); });
    if (one.length) {
      emit({ step: 'files', state: 'running', message: one.length + ' component' + (one.length === 1 ? ' was' : 's were') + ' changed by more than one story without a conflict, each read from one story\u2019s branch, so the other stories\u2019 changes to ' + (one.length === 1 ? 'it are' : 'them are') + ' not in this check: ' + one.slice(0, 10).join('; ') + (one.length > 10 ? '; and ' + (one.length - 10) + ' more' : '') });
      output.appendLine('branch check: changed by more than one story, read from one branch: ' + one.join('; '));
    }
  }
  // files not resolved yet are left out of the check entirely - never taken from a branch in their place
  const leftOut = [];
  for (const rel of o.exclude || []) {
    const comp = require('./src/core/copado/promotionWork').componentOf(rel);
    if (!comp) continue;
    const set = result.deploy.get(comp.type);
    if (set && set.delete(comp.name)) { leftOut.push(comp.type + ' ' + comp.name); if (!set.size) result.deploy.delete(comp.type); }
    if (remaining.get(comp.type)) { remaining.get(comp.type).delete(comp.name); if (!remaining.get(comp.type).size) remaining.delete(comp.type); }
  }
  // D24: your changes - kept with the promotion, applied on top every run: files added or edited, files removed
  const yours = o.changes || { files: [], removed: [] }, W5 = require('./src/core/copado/promotionWork');
  for (const f of yours.files || []) {
    const to = path.join(dir, ...f.rel.split('/'));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(f.file, to);
    const comp = W5.componentOf(f.rel);
    if (comp) {
      (result.deploy.get(comp.type) || result.deploy.set(comp.type, new Set()).get(comp.type)).add(comp.name);
      if (remaining.get(comp.type)) { remaining.get(comp.type).delete(comp.name); if (!remaining.get(comp.type).size) remaining.delete(comp.type); }
    }
  }
  for (const rel of yours.removed || []) {
    for (const r of [rel, rel + '-meta.xml']) fs.rmSync(path.join(dir, ...r.split('/')), { force: true });
    const comp = W5.componentOf(rel);
    if (!comp) continue;
    const set = result.deploy.get(comp.type);
    if (set) { set.delete(comp.name); if (!set.size) result.deploy.delete(comp.type); }
    if (remaining.get(comp.type)) { remaining.get(comp.type).delete(comp.name); if (!remaining.get(comp.type).size) remaining.delete(comp.type); }
  }
  // what is validated, each file where it came from - for the page's list
  if (o.onContents) {
    const from = new Map([...(o.overlay || []).map(f => [f.rel, 'resolution']), ...(yours.files || []).map(f => [f.rel, f.kind || 'added'])]);
    const walk = (d, rel) => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? (rel === '' && e.name === 'manifest' ? [] : walk(path.join(d, e.name), rel + e.name + '/')) : [rel + e.name]);
    const all = walk(dir, '').filter(r => !/^(sfdx-project\.json|\.forceignore)$/.test(r));
    o.onContents(all.map(rel => ({ rel, origin: from.get(rel) || 'commit', file: path.join(dir, ...rel.split('/')) })).concat((yours.removed || []).map(rel => ({ rel, origin: 'removed', file: null }))));
  }
  for (const u of unsupported) { const k = u.indexOf(' '), t = u.slice(0, k), n = u.slice(k + 1); if (remaining.get(t)) { remaining.get(t).delete(n); if (!remaining.get(t).size) remaining.delete(t); } }
  const missing = [...remaining].flatMap(([t, ns]) => [...ns].map(n => t + ' ' + n)).sort();
  const notRead = [...unsupported].sort();
  emit({ step: 'files', state: 'done', fromBranches: written.length, resolved: (o.overlay || []).length, leftOut, missing, branches: o.branches.filter(b => !absent.includes(b)),
    message: written.length + ' file' + (written.length === 1 ? '' : 's') + ' from the branch' + ((o.overlay || []).length ? ', ' + o.overlay.length + ' resolved' : '') + (leftOut.length ? ', ' + leftOut.length + ' left out' : '') });
  const used = o.branches.filter(b => !absent.includes(b));
  output.appendLine('branch check: ' + o.label + ' - ' + written.length + ' file(s) from ' + repo.repo + ' (' + used.join(', ') + ')' +
    ((o.overlay || []).length ? ', ' + o.overlay.length + ' resolved file(s) on top' : '') + (missing.length ? '; not on the branch: ' + missing.join(', ') : ''));
  if (!written.length && !(o.overlay || []).length) throw new Error('Nothing of ' + o.label + ' was found on ' + used.join(', ') + '. Check Repository \u203a Feature branch (now "' + c.featureBranch + '").');
  if (missing.length || notRead.length) {
    const go = await vscode.window.showWarningMessage((missing.length ? missing.length + ' component(s) are not on ' + used.join(', ') : '') + (missing.length && notRead.length ? '; ' : '') + (notRead.length ? notRead.length + ' of a type the pre-check cannot read yet' : '') + '.',
      { modal: true, detail: (missing.length ? 'Not on the branch:\n' + missing.join('\n') + '\n\n' : '') + (notRead.length ? 'A type the pre-check cannot read yet - not looked for:\n' + notRead.join('\n') + '\n\n' : '') + 'Validate the rest?' }, 'Validate the rest');
    if (go !== 'Validate the rest') return;
    for (const [t, ns] of remaining) { const set = result.deploy.get(t); if (set) { ns.forEach(n => set.delete(n)); if (!set.size) result.deploy.delete(t); } }
  }
  // 6.6.2: every file named as the Salesforce CLI names it, so it reads each as the component the package.xml names
  renameForCli(dir, emit);
  fs.mkdirSync(path.join(dir, 'manifest'), { recursive: true });
  const deployFile = path.join(dir, 'manifest', 'package.xml');
  fs.writeFileSync(deployFile, manifest.toPackageXml(result.deploy, version));
  let destructive = null;
  if (result.destructive.size) { destructive = path.join(dir, 'manifest', 'destructiveChanges.xml'); fs.writeFileSync(destructive, manifest.toPackageXml(result.destructive, version)); }
  result.counts.deploy = [...result.deploy.values()].reduce((n, x) => n + x.size, 0);
  // the files fetched, your changes on top - and no validation: the page's list filled before a run
  if (o.fetchOnly) { emit({ step: 'files', state: 'done', message: 'Files ready \u2013 not validated' }); return { fetchedOnly: true }; }
  if (!result.counts.deploy) throw new Error('The package for ' + o.label + ' is empty - nothing in it can be deployed. Check the commit or promotion change list.');
  output.appendLine('branch check: package.xml with ' + result.counts.deploy + ' component(s) - ' + [...result.deploy].map(([t, n]) => t + ' ' + n.size).join(', '));
  const pkg = { result, version, sources: [], folder: vscode.Uri.file(path.dirname(deployFile)), changed: false, workspace: dir,
    files: { deploy: vscode.Uri.file(deployFile), retrieve: vscode.Uri.file(deployFile), destructive: destructive ? vscode.Uri.file(destructive) : null } };
  await cmdValidate({ inBranchCheck: true, root: dir, pkg, mode: 'workspace', targetOrg: o.target, label: o.label, environment: o.environment, meta: Object.assign({ branches: used }, o.meta || {}), onEvent: o.onEvent, quiet: o.quiet });
}

async function apiVersion() {
  const c = rc();
  if (c.apiVersion) return String(c.apiVersion);
  try {
    const p = path.join(projectOrFolder(), 'sfdx-project.json');
    const v = manifest.apiVersionFrom(await fs.promises.readFile(p, 'utf8'));
    if (v) return v;
  } catch (e) { /* no project file */ }
  return '62.0';
}

/* ============================================================ validation */

async function cmdValidate(options) {
  const o = options || {};
  // inside a branch check the lock is already held, and its hooks are this run's
  const nested = !!o.inBranchCheck;
  if (!nested && refuseWhileBusy()) return;
  if (!nested) validationBusy = o.label || 'a validation';
  const prevHooks = runHooks, prevQuiet = runQuiet;
  runHooks = o.onEvent || (nested ? runHooks : null);
  runQuiet = !!o.quiet;
  try { return await validateOnce(o); }
  finally { runHooks = nested ? prevHooks : null; runQuiet = nested ? prevQuiet : false; if (!nested) validationBusy = null; }
}

async function validateOnce(options) {
  requireTrust('Validation runs the Salesforce CLI in this folder');
  const c = rc();
  const root = options.root || projectRoot();
  const rerun = options.rerun && state.validation;
  if (rerun && !state.validation.pkg) {
    vscode.window.showInformationMessage('Re-validate repeats a validation run from here - this result came from ' + (state.validation.params.label || 'Copado') + '.');
    return;
  }
  const params = rerun ? Object.assign({}, state.validation.params) : {};
  // re-validating checks the project as it is now - it never retrieves over your fixes
  if (rerun) params.mode = 'workspace';
  if (!rerun) { params.root = options.root || null; params.label = options.label || null; params.environment = options.environment || null; params.meta = options.meta || null; }

  // The CLI is slow to start, so its checks begin now, in the background,
  // while you answer the first questions.
  const cliCheck = cliVersion(c);
  if (!rerun) orgList(c, root).catch(() => { /* reported when the picker needs it */ });

  if (!rerun) params.mode = 'workspace';

  const cli = await busy(cliCheck, 'Making sure the Salesforce CLI is ready');
  if (!cli) {
    const p = await vscode.window.showErrorMessage(
      'The Salesforce CLI was not found (' + c.sfPath + '). Install it, or set its path in settings.', 'Open settings');
    if (p) vscode.commands.executeCommand('workbench.action.openSettings', 'cmr.sf.path');
    return;
  }

  // 6.0 (D1): only the pre-check and the promotion branch validate - each brings its own package
  const pkg = options.pkg || (rerun ? state.validation.pkg : null);
  if (!pkg) throw new Error('Nothing to validate - run the pre-check from the promotion.');
  if (!pkg.result.counts.deploy && !pkg.result.counts.destructive) throw new Error('Nothing to deploy in this package.');

  if (!rerun) {
    const load = refresh => orgList(c, root, refresh);
    params.targetOrg = await pickOrg(load, options.targetOrg || c.targetOrg, 'Target org - validated against, nothing is deployed' + (params.environment ? ' (Copado environment ' + params.environment + ')' : ''), c.confirmOrgs);
    if (!params.targetOrg) return;
    if (!params.environment) params.environment = environmentOf(c, params.targetOrg);
    const orgs = await load(false);
    const t = orgs.find(o => o.username === params.targetOrg || o.alias === params.targetOrg);
    if (t && !t.isSandbox && c.warnOnProduction) {
      const go = await vscode.window.showWarningMessage(
        (t.alias || t.username) + ' does not look like a sandbox. Validation is check-only - nothing is deployed - but tests will run there.',
        { modal: true }, 'Validate');
      if (go !== 'Validate') return;
    }
    const tests = await chooseTests(pkg);
    if (!tests) return;
    params.testLevel = tests.level;
    params.tests = tests.tests;
  }

  if (!(await saveBeforeValidating(root))) return;
  announce({ running: true, label: params.label || 'the project', target: params.targetOrg, username: params.username, environment: params.environment, at: new Date().toISOString() });
  let run;
  try {
    run = await vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification, title: 'Validating against ' + (params.environment || params.targetOrg) + (params.testLevel === 'NoTestRun' ? '' : ', with tests'), cancellable: true
    }, (progress, token) => execute(pkg, params, progress, token));
  } catch (e) { announce(null); throw e; }
  if (!run) { announce(null); return; }

  state.validation = Object.assign(run, { params, pkg });
  pkg.changed = false;
  publish(run);
  await record(run, pkg, params);
  const r = run.result, below = run.coverageCheck ? run.coverageCheck.below : [];
  emit({ step: 'done', success: !!r.success && !below.length,
    // every error kept - a promotion of 200 components can fail in hundreds of places
    failures: run.failures.slice(0, MAX_ERRORS).map(f => ({ type: f.type, fullName: f.fullName, problem: f.problem, line: f.line || null, file: f.fileUri ? path.relative(params.root || projectRoot(), f.fileUri.fsPath).split(path.sep).join('/') : null,
      fixes: (f.suggestions || []).map(x => x.title) })),
    tests: r.testFailures.slice(0, MAX_ERRORS).map(t => ({ name: t.name || '', method: t.methodName || t.method || '', message: t.message || '' })),
    coverage: below.map(x => ({ name: x.name, percent: x.percent })), coverageRule: run.coverageCheck ? run.coverageCheck.rule : null,
    cliError: !r.success && !run.failures.length && !r.testFailures.length ? (cliError(run) || r.message || 'Salesforce could not run the check') : null });
}

/** The run, kept in the project's validation history for the readiness report. */
async function record(run, pkg, params) {
  const r = run.result, m = params.meta || {};
  try {
    history.add((await deps.storageDir('history')).fsPath, {
      label: params.label || 'the project', source: m.source || (params.root ? 'check workspace' : 'project'), branches: m.branches || [], stories: m.stories || [], promotion: m.promotion || null,
      environment: params.environment || null, targetOrg: params.targetOrg, username: params.username || null, testLevel: params.testLevel, success: !!r.success && !(run.coverageCheck && run.coverageCheck.below.length),
      cliSuccess: !!r.success, deployId: r.id || null, components: pkg.result.counts.deploy, componentErrors: run.failures.length, testFailures: r.testFailures.length,
      coverage: (r.coverage || []).map(x => ({ name: x.name, percent: x.percent })), coverageRule: params.coverageRule, belowCoverage: run.coverageCheck ? run.coverageCheck.below : []
    });
  } catch (e) { output.appendLine('history: not recorded - ' + e.message); }
}

/* ---- a run the page follows step by step (the pre-check): its events, and no Output panel popping up */

let runHooks = null, runQuiet = false;
const MAX_ERRORS = 5000;
function emit(ev) { if (runHooks) { try { runHooks(Object.assign({ at: new Date().toISOString() }, ev)); } catch (e) { /* the listener */ } } }

/* ---- what the page shows about the latest validation */

const listeners = new Set();
let latest = null;
function announce(v) { latest = v; for (const f of listeners) { try { f(v); } catch (e) { /* a listener */ } } }
function onValidation(fn) { listeners.add(fn); return { dispose: () => listeners.delete(fn) }; }
function validationStatus() { return latest; }

/**
 * Org picker that opens straight away. While the CLI is still listing orgs it
 * shows a busy bar and a "loading" row; the list fills in when it arrives.
 * The last row reloads the list, for an org you have just logged in to.
 */
async function pickOrg(load, preferred, placeHolder, confirm) {
  if (preferred && !confirm) {
    const orgs = await busy(load(false), 'Getting your Salesforce logins');
    const match = orgs.find(o => o.alias === preferred || o.username === preferred);
    if (match) return match.alias || match.username;
  }
  const qp = vscode.window.createQuickPick();
  qp.placeholder = placeHolder;
  qp.matchOnDescription = true;
  qp.ignoreFocusOut = true;
  const waiting = [{ label: '$(sync~spin) Loading orgs from the Salesforce CLI\u2026', alwaysShow: true, inert: true }];

  return new Promise(resolve => {
    let done = false;
    const finish = v => { if (done) return; done = true; resolve(v); qp.hide(); };
    const fill = refresh => {
      qp.busy = true;
      qp.items = waiting;
      load(refresh).then(orgs => {
        if (done) return;
        const match = preferred && orgs.find(o => o.alias === preferred || o.username === preferred);
        const items = orgs.map(o => ({
          label: (o.isSandbox ? '$(beaker) ' : '$(warning) ') + (o.alias || o.username),
          description: (o.alias ? o.username : '') + (match && o === match ? '  \u00b7  from settings' : ''),
          detail: o.isSandbox ? undefined : 'not a sandbox',
          value: o.alias || o.username,
          first: match && o === match
        })).sort((a, b) => (b.first ? 1 : 0) - (a.first ? 1 : 0));
        if (!items.length) items.push({ label: '$(info) No orgs are authorised - run "sf org login web", then reload', alwaysShow: true, inert: true });
        items.push({ label: '$(refresh) Reload the org list', alwaysShow: true, reload: true });
        qp.items = items;
        qp.busy = false;
      }, err => {
        if (done) return;
        qp.items = [{ label: '$(error) ' + err.message, alwaysShow: true, inert: true }, { label: '$(refresh) Try again', alwaysShow: true, reload: true }];
        qp.busy = false;
      });
    };
    qp.onDidAccept(() => {
      const sel = qp.selectedItems[0];
      if (!sel || sel.inert) return;
      if (sel.reload) { fill(true); return; }
      finish(sel.value);
    });
    qp.onDidHide(() => { if (!done) { done = true; resolve(null); } qp.dispose(); });
    fill(false);
    qp.show();
  });
}

/* ---- the CLI is slow to start, so its answers are kept for the session */

const cliCache = { version: null, orgs: null };

function cliVersion(c) {
  if (!cliCache.version) {
    cliCache.version = sfcli.version(c.sfPath).then(v => { if (!v) cliCache.version = null; return v; });
  }
  return cliCache.version;
}

function orgList(c, root, refresh) {
  if (refresh || !cliCache.orgs) {
    cliCache.orgs = sfcli.listOrgs(c.sfPath, root).catch(e => { cliCache.orgs = null; throw e; });
  }
  return cliCache.orgs;
}

/** Waits for work already under way, showing a notification only if it is not done yet. */
async function busy(promise, title) {
  let settled = false;
  promise.then(() => { settled = true; }, () => { settled = true; });
  await new Promise(r => setTimeout(r, 50));
  if (settled) return promise;
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title }, () => promise);
}

async function chooseTests(pkg) {
  const c = rc();
  const hasApex = pkg.result.hasApex;
  if (!hasApex) return { level: c.testLevelWithoutApex || 'NoTestRun', tests: [] };
  if (c.testLevel === 'RunLocalTests' || c.testLevel === 'NoTestRun') return { level: c.testLevel, tests: [] };

  const remembered = ctx.workspaceState.get('cmr.lastTests', []);
  const suggested = Array.from(new Set([].concat(pkg.result.testClasses, c.defaultTests || [])));
  if (c.testLevel === 'RunSpecifiedTests' && suggested.length) return { level: 'RunSpecifiedTests', tests: suggested };

  const names = Array.from(new Set(suggested.concat(remembered)));
  let picked = [];
  if (names.length) {
    const sel = await vscode.window.showQuickPick(names.map(n => ({
      label: n,
      description: pkg.result.testClasses.indexOf(n) !== -1 ? 'in this package' : (remembered.indexOf(n) !== -1 ? 'used last time' : 'from settings'),
      picked: pkg.result.testClasses.indexOf(n) !== -1 || remembered.indexOf(n) !== -1
    })), { canPickMany: true, placeHolder: 'This package contains Apex - which test classes should run?' });
    if (!sel) return null;
    picked = sel.map(s => s.label);
  }
  const more = await vscode.window.showInputBox({
    prompt: 'Any other test classes? Comma separated - leave empty to continue.',
    placeHolder: 'MyServiceTest, MyHandlerTest'
  });
  if (more === undefined) return null;
  const extra = more.split(/[\s,]+/).map(s => s.trim()).filter(Boolean);
  const tests = Array.from(new Set(picked.concat(extra)));
  if (!tests.length) {
    const go = await vscode.window.showWarningMessage('No test classes chosen. The org may reject an Apex deployment without tests.',
      { modal: true }, 'Run local tests instead', 'Validate without tests');
    if (!go) return null;
    return go === 'Run local tests instead' ? { level: 'RunLocalTests', tests: [] } : { level: 'NoTestRun', tests: [] };
  }
  await ctx.workspaceState.update('cmr.lastTests', tests);
  return { level: 'RunSpecifiedTests', tests };
}

async function execute(pkg, params, progress, token) {
  const c = rc();
  const root = params.root || projectRoot();
  const project = deps.resolveProject();
  const log = l => output.appendLine('  ' + l);
  if (c.revealOutput && !runQuiet) output.show(true);
  emit({ step: 'check', state: 'running', message: 'Validating against ' + (params.environment || params.targetOrg) + (params.testLevel === 'NoTestRun' ? '' : ', with tests'),
    target: params.targetOrg, username: params.username || null, environment: params.environment || null, tests: params.testLevel !== 'NoTestRun' });
  output.appendLine('');
  output.appendLine('\u2550\u2550 Validation \u00b7 ' + new Date().toLocaleString() + ' ' + '\u2550'.repeat(20));
  log((params.label ? params.label + ': ' : '') + 'validate against ' + params.targetOrg + ', tests ' + params.testLevel +
    (params.tests && params.tests.length ? ' (' + params.tests.join(', ') + ')' : ''));
  log('validating as ' + (params.username || 'the user ' + params.targetOrg + ' logs in as') + (params.environment ? ' - Copado environment ' + params.environment : '') +
    (params.meta && params.meta.branches && params.meta.branches.length ? ' - from ' + params.meta.branches.join(', ') : ''));
  log('project ' + root + (project.source ? ' (' + project.source + ')' : ''));
  let dirs = ['force-app'];
  try { dirs = require('./src/core/util/paths').packageDirsOf(fs.readFileSync(path.join(root, 'sfdx-project.json'), 'utf8')); } catch (e) { /* default */ }
  log('source format, using the package director' + (dirs.length === 1 ? 'y ' : 'ies ') + dirs.join(', '));

  const vargs = {
    org: params.targetOrg,
    manifest: forCli(pkg.files.deploy.fsPath, root),
    destructiveChanges: pkg.files.destructive ? forCli(pkg.files.destructive.fsPath, root) : undefined,
    testLevel: params.testLevel,
    tests: params.tests,
    wait: c.waitMinutes
  };
  const live = liveLog('Getting started',
    progress, sfcli.display(c.sfPath, sfcli.validateArgs(vargs)));
  let result;
  try {
    result = await sfcli.validate(c.sfPath, Object.assign(vargs, { cwd: root, token, onLine: live.onLine, onStatus: live.onStatus, progressIntervalMs: c.progressInterval * 1000, env: cliEnv(c) }));
  } finally { live.done(); }
  if (token.isCancellationRequested || !result) return null;
  log('validation finished in ' + live.elapsed());

  const isRetrieveOnly = (t, n) => !!(pkg.result.retrieveOnly.get(t) && pkg.result.retrieveOnly.get(t).has(n));
  const failures = [];
  for (const f of result.componentFailures) {
    const fileUri = await locate(f, root);
    failures.push(Object.assign({}, f, { fileUri }, {
      suggestions: fixes.suggest(f, { isRetrieveOnly }).map(s => Object.assign(s, { applied: false }))
    }));
  }
  return { result, failures, advice: fixes.testAdvice(result), ranAt: new Date() };
}

/**
 * Shows a running CLI command in the output panel - the command itself, then
 * the CLI's own snapshots as they change - and keeps the progress notification
 * current: what the CLI is doing, without its own timers, and this command's
 * elapsed time, ticking every second.
 */
function liveLog(label, progress, command) {
  const started = Date.now();
  let doing = '';
  output.appendLine('');
  output.appendLine('  \u25b6 ' + command);
  const show = () => progress.report({ message: (doing || label) + ' \u00b7 ' + elapsed(Date.now() - started) });
  // what the CLI is doing, in words: no spinner, no stage symbol, no timer of its own
  const note = text => {
    const t = String(text)
      .replace(/^\s*(?:[\u2800-\u28ff]|[|\/\\-](?=\s*[A-Za-z]))\s*/, '')
      .replace(/^[\s\u221a\u2713\u2714\u2716\u2717\u2718\u00d7\u25a0\u25a1\u25cb\u25cf\u25ef\u25b8\u25ba\u2022\u2026]+/, '')
      .replace(/\d+(?:\.\d+)?\s?(?:ms|s|m|h)\b/gi, '')
      .replace(/\s+/g, ' ').trim();
    if (!t || /^elapsed( time)?:?$/i.test(t) || /[\u2500\u2014\u2013-]{3,}/.test(t) || !/[A-Za-z]/.test(t)) return;
    // the CLI's own words stay in the Output panel; the notification says what is happening, plainly
    const plain = require('./src/core/xml/plain').phase(t);
    if (!plain || plain === doing) return;
    if (plain === 'Getting started' && doing) return;   // never back to the start once under way
    doing = plain;
    emit({ step: 'check', phase: plain });
    show();
  };
  show();
  const ticker = setInterval(show, 1000);
  return {
    onLine: l => { output.appendLine('    ' + l); note(l); },
    onStatus: s => note(s),
    done: () => clearInterval(ticker),
    elapsed: () => elapsed(Date.now() - started),
    ms: () => Date.now() - started
  };
}

/** Environment for CLI runs: SourceMember polling off, unless the setting turns it back on. */
function cliEnv(c) {
  return c.skipSourceTracking ? { SF_DISABLE_SOURCE_MEMBER_POLLING: 'true' } : {};
}

function elapsed(ms) {
  const s = Math.round(ms / 1000);
  return s < 60 ? s + 's' : Math.floor(s / 60) + 'm ' + (s % 60) + 's';
}

/** The failing file in the project: by the path the org reported, else by name. */
async function locate(f, root) {
  for (const rel of fixes.candidatePaths(f)) {
    const p = path.isAbsolute(rel) ? rel : path.join(root, rel);
    if (fs.existsSync(p)) return vscode.Uri.file(p);
  }
  const base = path.basename(String(f.fileName || '')).replace(/-meta\.xml$/, '');
  if (!base) return null;
  const found = await vscode.workspace.findFiles('**/' + escapeGlob(base) + '-meta.xml', '**/{node_modules,.sfdx,.sf,.copado}/**', 2);
  return found.length === 1 ? found[0] : null;
}

/** Metadata names can contain glob characters - "[N] Sample Profile". */
function escapeGlob(s) {
  return String(s).replace(/[[\]{}*?]/g, ch => '[' + ch + ']');
}

/** Validation reads files from disk, so unsaved edits would be invisible to it. */
async function saveBeforeValidating(root) {
  const dirty = vscode.workspace.textDocuments.filter(d => d.isDirty && d.uri.scheme === 'file' &&
    d.uri.fsPath.indexOf(root + path.sep) === 0);
  if (!dirty.length) return true;
  const go = await vscode.window.showWarningMessage(
    dirty.length + ' file' + (dirty.length === 1 ? ' in this project has' : 's in this project have') +
    ' unsaved changes. Validation reads the files from disk.', { modal: true },
    'Save and continue', 'Continue without saving');
  if (!go) return false;
  if (go === 'Save and continue') await Promise.all(dirty.map(d => d.save()));
  return true;
}

function publish(run) {
  const r = run.result;
  deployDiagnostics.clear();
  const byFile = new Map();
  for (const f of run.failures) {
    const uri = f.fileUri;
    if (!uri) continue;
    const line = Math.max(0, (f.line || 1) - 1);
    const d = new vscode.Diagnostic(new vscode.Range(line, 0, line, 500), f.problem,
      /warning/i.test(f.problemType) ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Error);
    d.source = 'Copado validation';
    d.code = f.type;
    const key = uri.toString();
    if (!byFile.has(key)) byFile.set(key, { uri, list: [] });
    byFile.get(key).list.push(d);
  }
  for (const { uri, list } of byFile.values()) deployDiagnostics.set(uri, list);

  output.appendLine('');
  output.appendLine(r.success ? '  VALIDATED' : '  FAILED');
  if (r.id) output.appendLine('  deploy id ' + r.id);
  if (!r.success && cliError(run)) {
    output.appendLine('  ' + cliError(run));
    for (const a of r.actions) output.appendLine('    try: ' + a);
  }
  for (const f of run.failures) {
    output.appendLine('  ! ' + f.type + ' ' + f.fullName + (f.line ? ' line ' + f.line : '') + ': ' + f.problem);
    for (const s of f.suggestions) output.appendLine('      -> ' + s.title);
  }
  for (const a of run.advice) output.appendLine('  ? ' + a.title + ': ' + a.detail.split('\n')[0]);
  if (!runQuiet) output.show(true);
  const below = run.coverageCheck ? run.coverageCheck.below : [];
  announce({ running: false, label: run.params.label || 'the project', target: run.params.targetOrg, username: run.params.username, environment: run.params.environment,
    at: new Date().toISOString(), success: !!r.success && !below.length, errors: run.failures.length, tests: r.testFailures.length, below: below.length, copado: run.params.mode === 'copado' });

  if (runQuiet) return;
  const errors = run.failures.length;
  const tests = r.testFailures.length;
  if (r.success && below.length) vscode.window.showWarningMessage('Validated successfully against ' + run.params.targetOrg + ', but coverage is below the ' + (run.params.environment || run.params.targetOrg) + ' stage\u2019s ' + run.coverageCheck.rule + '%: ' + below.map(x => x.name + ' ' + x.percent + '%').join(', ') + '.');
  else if (r.success) vscode.window.showInformationMessage('Validated successfully against ' + run.params.targetOrg + '.');
  else if (cliError(run)) vscode.window.showErrorMessage('Validation could not run: ' + cliError(run), 'Show output')
    .then(p => { if (p) output.show(true); });
  else vscode.window.showWarningMessage('Validation failed against ' + run.params.targetOrg + ': ' + errors + ' component error' + (errors === 1 ? '' : 's') +
    (tests ? ', ' + tests + ' test failure' + (tests === 1 ? '' : 's') : '') + '. The output lists each one, with how to fix it.');
}

/**
 * The CLI's own message, when the failure is not about any component - a
 * rejected flag, an expired login, a timeout. Never leave "FAILED" bare.
 */
function cliError(run) {
  const r = run.result;
  if (r.success || run.failures.length || r.testFailures.length) return '';
  return (r.message || r.errorName || 'The Salesforce CLI reported a failure without details - run the command from the output panel in a terminal to see it.').trim();
}

/* ------------------------------------------------------------- fixing */

/* ======================================================= network */

/** The proxy and certificates for every request: cmr.http.proxy, else VS Code's http.proxy, else the environment. */
function configureNetwork() {
  const c = vscode.workspace.getConfiguration('cmr');
  const h = vscode.workspace.getConfiguration('http');
  let ca = null;
  const caFile = c.get('http.caFile', '');
  if (caFile) { try { ca = fs.readFileSync(caFile, 'utf8'); } catch (e) { output.appendLine('network: cannot read the CA file ' + caFile + ' - ' + e.message); } }
  const noProxy = h.get('noProxy', []);
  httpx.configure({ proxy: c.get('http.proxy', '') || h.get('proxy', '') || '', strictSSL: h.get('proxyStrictSSL', true) !== false, ca,
    noProxy: Array.isArray(noProxy) ? noProxy.join(',') : String(noProxy || '') });
}

/* ======================================================= after Copado deploys */

/* ======================================================= readiness */

/**
 * The readiness report for a promotion, written under .copado/reports/ and
 * opened. o: { promotion: { id, name, status, to } }.
 */
async function readinessReport(o) {
  const c = rc();
  if (!needCopado(c)) return null;
  const root = projectRoot();
  const api = copadoApi(c, root, (await apiVersion()) || '62.0');
  let data;
  const p = o.promotion;
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Putting together the readiness report for ' + p.name }, async () => {
    const stories = await lifecycle.promotionStories(api, p.id);
    const full = await lifecycle.storiesByIds(api, stories.map(s => s.id));
    const comp = await lifecycle.promotionComponents(api, p.id, stories);
    const per = await lifecycle.storyComponents(api, stories);
    let files = 0;
    try { files = await promotionLib.unresolvedCount(api, p.id); } catch (e) { /* unknown */ }
    data = { name: p.name, status: p.status, to: p.to, stories: full.length ? full : stories, components: comp.rows,
      overlaps: lifecycle.forecast(Object.fromEntries(stories.map(s => [s.name, (per[s.id] || {}).rows || []]))),
      missing: stories.filter(s => !per[s.id]).map(s => s.name), conflicts: [{ promotion: p.name, status: p.status, files, open: files > 0 }].filter(x => x.files || /conflict/i.test(x.status || '')),
      storyNames: stories.map(s => s.name), promotionName: p.name };
  });
  const all = history.load((await deps.storageDir('history')).fsPath);
  data.validations = history.about(all, { stories: data.storyNames, promotion: data.promotionName || null });
  data.at = new Date().toISOString();
  const text = redact(require('./src/core/copado/report').readiness(data), c.maskIdentities);
  const dir = await deps.storageDir('reports');
  const file = vscode.Uri.joinPath(dir, 'readiness-' + data.name.replace(/[^\w.-]/g, '_') + '-' + data.at.replace(/[:.]/g, '-').slice(0, 19) + '.md');
  await vscode.workspace.fs.writeFile(file, Buffer.from(text, 'utf8'));
  await vscode.window.showTextDocument(file, { preview: false });
  output.appendLine('readiness: ' + data.name + ' - ' + data.stories.length + ' stories, ' + data.validations.length + ' validation(s) recorded; report ' + path.basename(file.fsPath));
  return { file: file.fsPath, name: data.name };
}

/* ================================================================ views */

/* ---- branch view */

/* ---- deploy view */

const exported = { activate, state, helpers: null };
module.exports = exported;
