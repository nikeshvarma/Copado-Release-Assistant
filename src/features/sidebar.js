'use strict';

/**
 * 6.0: the side bar. The open promotion in a few lines and its next step (a small webview view), then native tree
 * views - its files by state and type with inline actions, the pre-check, recent promotions, the tools, the
 * connections - and a status bar item and a badge counting what is left to resolve. Everything here is drawn from
 * promotionUi's side state and acts through promotionUi; nothing is worked out twice.
 */
const path = require('path');
const crypto = require('crypto');

// a file's state, as the page groups them - one icon and one colour each
const GROUPS = [
  { id: 'todo', label: 'To resolve', states: ['review', 'code', 'error'], icon: 'circle-large-outline', color: 'editorWarning.foreground', open: true },
  { id: 'ready', label: 'Ready to upload', states: ['auto', 'resolved'], icon: 'pass-filled', color: 'testing.iconPassed' },
  // resolved in Copado meanwhile is done, as an upload is - the page shows it there too
  { id: 'up', label: 'Uploaded', states: ['uploaded', 'copado'], icon: 'verified-filled', color: 'charts.blue' },
  { id: 'copado', label: 'Resolve in Copado', states: ['copadoOnly'], icon: 'circle-slash', color: 'descriptionForeground' }
];
// a file's type, by its folder - in the page's order
const TYPES = [
  ['classes', 'Apex', 'symbol-class'], ['triggers', 'Apex', 'symbol-class'], ['lwc', 'Lightning web components', 'zap'], ['aura', 'Aura components', 'zap'],
  ['pages', 'Visualforce', 'code'], ['components', 'Visualforce', 'code'], ['flows', 'Flows', 'type-hierarchy'], ['flexipages', 'Lightning pages', 'layout'],
  ['layouts', 'Layouts', 'window'], ['objects', 'Objects and fields', 'database'], ['permissionsets', 'Permission sets', 'shield'],
  ['mutingpermissionsets', 'Permission sets', 'shield'], ['profiles', 'Profiles', 'person'], ['labels', 'Labels and translations', 'whole-word'],
  ['translations', 'Labels and translations', 'whole-word'], ['objectTranslations', 'Labels and translations', 'whole-word']
];
const UNION = /\.(permissionset|profile|mutingpermissionset|labels|translation|objectTranslation|globalValueSetTranslation|standardValueSetTranslation)-meta\.xml$/i;
function typeOf(rel) {
  const parts = String(rel).split('/');
  for (const [folder, label, icon] of TYPES) if (parts.includes(folder)) return { label, icon };
  return { label: 'Other', icon: 'file' };
}

function activate(context, o) {
  const { vscode, ui, cmd } = o;
  const changed = new vscode.EventEmitter();
  let side = { promotion: null };
  const refresh = async () => {
    try { side = await ui.sideState(); } catch (e) { side = { promotion: null }; }
    Promise.resolve(vscode.commands.executeCommand('setContext', 'cmr.hasPromotion', !!side.promotion)).catch(() => {});
    changed.fire(); push(); badge(); status();
  };

  // ---- the Promotion view: a webview view
  let view = null;
  const push = () => { if (view) view.webview.postMessage({ type: 'state', state: side }); };
  // a VS Code without webview views (or a test's stand-in): the trees and the page still work
  if (typeof vscode.window.registerWebviewViewProvider === 'function') context.subscriptions.push(vscode.window.registerWebviewViewProvider('cmrPromotion', {
    resolveWebviewView(v) {
      view = v;
      const media = vscode.Uri.joinPath(context.extensionUri, 'media');
      v.webview.options = { enableScripts: true, localResourceRoots: [media] };
      const nonce = crypto.randomBytes(16).toString('base64');
      const u = f => v.webview.asWebviewUri(vscode.Uri.joinPath(media, f));
      v.webview.html = '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; font-src ' + v.webview.cspSource +
        '; style-src ' + v.webview.cspSource + '; script-src \'nonce-' + nonce + '\';"><link rel="stylesheet" href="' + u('side.css') + '"></head><body><div id="app"></div><script nonce="' + nonce + '" src="' + u('side.js') + '"></script></body></html>';
      v.webview.onDidReceiveMessage(m => onMessage(m).catch(e => vscode.window.showErrorMessage(e && e.message ? e.message : String(e))));
      v.onDidDispose(() => { view = null; });
    }
  }, { webviewOptions: { retainContextWhenHidden: false } }));
  async function onMessage(m) {
    if (!m) return;
    if (m.type === 'ready') return push();
    if (m.type === 'open') { await vscode.commands.executeCommand('cmr.page.open'); return ui.act('open', { ref: m.ref }); }
    if (m.type === 'setup') return vscode.commands.executeCommand('cmr.setup.open');
    if (m.type === 'next') { const f = (side.files || []).find(x => GROUPS[0].states.includes(x.state)); if (f) return ui.act('review', { rel: f.rel }); return; }
    if (m.type === 'precheck') { await vscode.commands.executeCommand('cmr.page.open', 'Pre-check'); return ui.act('precheck', {}); }
    // the upload's checklist is on the page: it opens there, never skipped
    if (m.type === 'upload') return vscode.commands.executeCommand('cmr.page.open', 'upload');
    if (m.type === 'refresh') return ui.act('refresh', {});
    if (m.type === 'page') return vscode.commands.executeCommand('cmr.page.open');
  }

  // ---- the tree views
  const item = (label, x) => {
    const t = new vscode.TreeItem(label, x.kids ? (x.open ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed) : vscode.TreeItemCollapsibleState.None);
    if (x.description != null) t.description = x.description;
    if (x.tooltip) t.tooltip = x.tooltip;
    if (x.icon) t.iconPath = new vscode.ThemeIcon(x.icon, x.color ? new vscode.ThemeColor(x.color) : undefined);
    if (x.context) t.contextValue = x.context;
    if (x.command) t.command = x.command;
    if (x.id) t.id = x.id;
    t.kids = x.kids || null;
    t.rel = x.rel || null;
    return t;
  };
  const tree = (id, roots) => {
    const provider = { onDidChangeTreeData: changed.event, getTreeItem: t => t, getChildren: t => t ? (t.kids || []) : roots() };
    if (typeof vscode.window.createTreeView !== 'function') return {};
    const v = vscode.window.createTreeView(id, { treeDataProvider: provider, showCollapseAll: id === 'cmrFiles' });
    context.subscriptions.push(v);
    return v;
  };
  const fileRoots = () => {
    if (!side.promotion) return [];
    return GROUPS.map(g => {
      const files = (side.files || []).filter(f => g.states.includes(f.state));
      if (!files.length) return null;
      const byType = new Map();
      for (const f of files) { const t = typeOf(f.rel); if (!byType.has(t.label)) byType.set(t.label, { t, files: [] }); byType.get(t.label).files.push(f); }
      const kids = [...byType.values()].map(({ t, files: fs }) => item(t.label, { id: g.id + '|' + t.label, icon: t.icon, description: String(fs.length), open: g.open,
        kids: fs.map(f => item(path.posix.basename(f.rel), { id: 'f|' + f.rel, rel: f.rel, icon: typeOf(f.rel).icon, description: f.short || '', tooltip: f.rel + (f.note ? '\n' + f.note : ''),
          context: 'cmrFile.' + g.id + (UNION.test(f.rel) ? '.union' : ''), command: { command: 'cmr.file.open', title: 'Open', arguments: [f.rel] } })) }));
      return item(g.label, { id: 'g|' + g.id, icon: g.icon, color: g.color, description: String(files.length), open: g.open, kids });
    }).filter(Boolean);
  };
  const precheckRoots = () => {
    const pc = side.precheck;
    if (!side.promotion) return [];
    if (!pc) return [item('Not run yet', { icon: 'circle-large-outline', command: { command: 'cmr.page.open', title: 'Pre-check', arguments: ['Pre-check'] } })];
    const at = pc.finishedAt ? new Date(pc.finishedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    const head = pc.state === 'running' ? item('Validating against ' + (pc.target || 'the destination'), { icon: 'loading~spin', description: pc.phase || '' })
      : pc.state === 'passed' ? item('Passed against ' + (pc.target || 'the destination'), { icon: 'pass-filled', color: 'testing.iconPassed', description: at })
        : item((pc.state === 'failed' ? 'Failed' : 'Stopped') + ' against ' + (pc.target || 'the destination'), { icon: pc.state === 'failed' ? 'error' : 'circle-slash', color: pc.state === 'failed' ? 'errorForeground' : undefined, description: pc.errors ? pc.errors + ' errors' : at });
    head.command = { command: 'cmr.page.open', title: 'Pre-check', arguments: ['Pre-check'] };
    const causes = (pc.causes || []).map(c => item(c.label, { icon: c.icon, description: String(c.count), command: head.command }));
    return [head].concat(causes, pc.stale ? [item(pc.stale + ' file' + (pc.stale === 1 ? '' : 's') + ' changed since', { icon: 'warning', color: 'editorWarning.foreground', description: 'run again', command: head.command })] : []);
  };
  const recentRoots = () => (side.recent || []).map(r => item(r.name, { icon: 'git-pull-request', color: r.todo ? 'editorWarning.foreground' : r.done === r.total ? 'charts.blue' : undefined,
    description: (r.from || '?') + ' to ' + (r.to || '?') + (r.todo ? ' \u2013 ' + r.todo + ' to resolve' : ''), command: { command: 'cmr.recent.open', title: 'Open', arguments: [r.name] } }));
  const toolRoots = () => [
    item('Merge two files', { icon: 'combine', description: 'permission sets, profiles, labels', command: { command: 'cmr.page.open', title: 'Merge', arguments: ['Merge'] } }),
    item('Compare two files', { icon: 'diff', command: { command: 'cmr.page.open', title: 'Compare', arguments: ['Manual'] } }),
    item('Compare two branches', { icon: 'git-compare', command: { command: 'cmr.page.open', title: 'Branches', arguments: ['Compare'] } }),
    item('package.xml from a commit file', { icon: 'package', command: { command: 'cmr.package.fromCommit', title: 'Package' } }),
    item('Format and order this file', { icon: 'list-ordered', command: { command: 'cmr.format', title: 'Format' } })
  ];
  const connectionRoots = () => {
    const c = side.connections || {};
    const ok = (label, good, description, command) => item(label, { icon: good ? 'pass-filled' : 'warning', color: good ? 'testing.iconPassed' : 'editorWarning.foreground', description, command });
    const setup = { command: 'cmr.setup.open', title: 'Set up' };
    const repo = ok('Repository', !!c.repo, c.repo || 'not connected', c.repo ? setup : { command: 'cmr.repo.connect', title: 'Connect' });
    repo.contextValue = c.repo ? 'cmrConn.repo' : 'cmrConn.norepo';
    // 6.2: the CLI's version once it is known; a CLI that did not answer, said so
    const cli = ok('Salesforce CLI', c.cli !== null, c.cli ? 'v' + String(c.cli).replace(/^v/, '') : c.cli === null ? 'not found \u2013 ' + (c.sfPath || 'sf') : (c.sfPath || 'sf'), setup);
    const envs = ok('Environments', c.environments > 0, c.environments ? c.environments + ' matched to a login' : 'none matched to a login', setup);
    const work = item('Working files', { icon: 'folder', description: '.copado', context: 'cmrConn.storage', command: { command: 'cmr.storage.clean', title: 'Clean working files' } });
    return [ok('Copado org', !!c.copadoOrg, c.copadoOrg || 'not set', setup), repo, cli, envs, work];
  };
  const files = tree('cmrFiles', fileRoots);
  tree('cmrPrecheck', precheckRoots);
  tree('cmrRecent', recentRoots);
  tree('cmrTools', toolRoots);
  tree('cmrConnections', connectionRoots);

  // ---- the badge and the status bar
  const bar = typeof vscode.window.createStatusBarItem === 'function' ? vscode.window.createStatusBarItem(vscode.StatusBarAlignment ? vscode.StatusBarAlignment.Left : 1, 50) : { show() {}, hide() {}, dispose() {} };
  bar.command = 'workbench.view.extension.cmrContainer';
  context.subscriptions.push(bar, changed);
  const todo = () => (side.files || []).filter(f => GROUPS[0].states.includes(f.state)).length;
  function badge() { try { const n = todo(); files.badge = n ? { value: n, tooltip: n + ' file' + (n === 1 ? '' : 's') + ' to resolve' } : undefined; } catch (e) { /* older VS Code */ } }
  function status() {
    if (!side.promotion) { bar.hide(); return; }
    const n = todo();
    bar.text = '$(git-pull-request) ' + side.promotion + (n ? ' \u2013 ' + n + ' to resolve' : ' \u2013 all resolved');
    bar.tooltip = side.promotion + ': ' + (side.from || '?') + ' to ' + (side.to || '?') + ' \u2013 open the Copado side bar';
    bar.show();
  }

  // ---- the commands the views use - not in the palette
  cmd('cmr.file.open', rel => ui.act('review', { rel: typeof rel === 'string' ? rel : rel && rel.rel }));
  cmd('cmr.file.resolve', t => ui.act('review', { rel: t && t.rel }));
  cmd('cmr.file.useFeature', t => ui.act('useFeature', { rel: t && t.rel }));
  cmd('cmr.file.keepTarget', t => ui.act('keepTarget', { rel: t && t.rel }));
  cmd('cmr.file.compare', t => ui.act('compare', { rel: t && t.rel }));
  cmd('cmr.recent.open', async name => { await vscode.commands.executeCommand('cmr.page.open'); return ui.act('open', { ref: name }); });
  cmd('cmr.promotion.refresh', () => ui.act('refresh', {}));

  // a pre-check's log changes the promotion many times a second: the side bar is drawn again once they settle
  let timer = null;
  const soon = () => { clearTimeout(timer); timer = setTimeout(() => { timer = null; refresh(); }, 150); if (timer.unref) timer.unref(); };
  context.subscriptions.push(ui.onChange(soon), { dispose: () => clearTimeout(timer) });
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration('cmr')) soon(); }));
  refresh();
  return { refresh, state: () => side, typeOf };
}

module.exports = { activate, typeOf, GROUPS };
