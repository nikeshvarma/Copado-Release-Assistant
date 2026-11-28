'use strict';

/**
 * The page's Set up screen: what a first-time user needs, in five steps - each in words, the command to copy, and a
 * live check. Opens by itself when no Copado org is set yet, and from the page's menu at any time. Nothing is stored
 * but settings; logins stay with the Salesforce CLI, a repository token in VS Code's secret storage.
 */
const sfcli = require('./src/core/sf/sfcli');

// VS Code, given by whoever activates this - the extension, or the tests' stand-in
let vscode = null, deps = null, changed = null, st = { checking: false, steps: null, at: null };
const cfg = () => vscode.workspace.getConfiguration('cmr');

function activate(context, d, cmd) {
  deps = d;
  vscode = d.vscode;
  changed = new vscode.EventEmitter();
  cmd('cmr.setup.open', () => deps.showPage('Setup'));
}

/** Whether to open on Set up: nothing set yet - no Copado org. */
const needed = () => !String(cfg().get('copado.org', '') || '').trim();

function snapshot() { return Object.assign({ needed: needed() }, st); }

/** The five checks - each its state (ok, todo, off), what was found, and what to do. */
async function check() {
  st.checking = true; changed.fire();
  const sf = cfg().get('sf.path', 'sf') || 'sf', steps = [];
  // 1 - the CLI
  let cli = null;
  try { const r = await sfcli.run(sf, ['version'], { limitMs: 60000 }); cli = r.json && (r.json.result || r.json); } catch (e) { cli = { error: e.message }; }
  const ver = cli && (cli.cliVersion || '').replace(/^@salesforce\/cli\//, ''), node = cli && (cli.nodeVersion || '').replace(/^v/, '');
  steps.push({ id: 'cli', state: ver ? 'ok' : 'todo', found: ver ? sf + ' \u2013 version ' + ver + (node ? ', Node ' + node : '') : (cli && cli.error) || 'not found at ' + sf });
  // 2 - the Copado org, and the logins there are
  let orgs = [];
  try { const r = await sfcli.run(sf, ['org', 'list'], { limitMs: 60000 }); const j = r.json && r.json.result || {}; orgs = [].concat(j.nonScratchOrgs || [], j.sandboxes || [], j.other || [], j.devHubs || []).map(o => ({ alias: o.alias || '', username: o.username || '' })).filter((o, i, a) => o.username && a.findIndex(x => x.username === o.username) === i); } catch (e) { /* none */ }
  const copado = String(cfg().get('copado.org', '') || '').trim();
  let copadoOk = false;
  if (copado) { try { const r = await sfcli.run(sf, ['org', 'display', '--target-org', copado], { limitMs: 60000 }); copadoOk = !!(r.json && r.json.result && r.json.result.instanceUrl); } catch (e) { /* not logged in */ } }
  steps.push({ id: 'copado', state: copadoOk ? 'ok' : 'todo', found: copado ? (copadoOk ? copado + ' \u2013 logged in' : copado + ' \u2013 not logged in with the CLI') : 'not chosen yet', value: copado });
  // 3 - the environments: each Copado environment's CLI login
  let envs = [];
  if (copadoOk && deps.environments) { try { envs = await deps.environments(); } catch (e) { envs = []; } }
  const map = cfg().get('copado.environmentOrgs', {}) || {};
  steps.push({ id: 'envs', state: !copadoOk ? 'off' : envs.length && envs.every(n => map[n]) ? 'ok' : 'todo', envs: envs.map(n => ({ name: n, org: map[n] || '' })),
    found: !copadoOk ? 'after step 2' : envs.length ? envs.filter(n => map[n]).length + ' of ' + envs.length + ' matched' : 'none read from Copado' });
  // 4 - the repository: a token kept for its host
  const has = deps.hasToken ? await deps.hasToken() : null;
  steps.push({ id: 'repo', state: has === true ? 'ok' : has === false ? 'todo' : 'off', found: has === true ? 'connected' : has === false ? 'no token yet' : 'checked the first time the repository is read' });
  // 5 - the company network (optional)
  const proxy = String(cfg().get('http.proxy', '') || ''), ca = String(cfg().get('http.caFile', '') || '');
  steps.push({ id: 'net', state: proxy || ca ? 'ok' : 'off', found: [proxy && 'proxy ' + proxy, ca && 'certificates ' + ca].filter(Boolean).join(', ') || 'none - optional' });
  st = { checking: false, steps, orgs, at: new Date().toISOString() };
  changed.fire();
}

async function act(name, p) {
  const o = p || {};
  switch (name) {
    case 'setup.check': return check();
    case 'setup.cliPath': {
      const f = await vscode.window.showOpenDialog({ title: 'The Salesforce CLI - sf, or sf.cmd on Windows', canSelectMany: false, openLabel: 'Use this CLI' });
      if (f && f[0]) { await cfg().update('sf.path', f[0].fsPath, vscode.ConfigurationTarget.Global); require('./src/core/sf/sfcli').resetRest && require('./src/core/sf/sfcli').resetRest(); }
      return check();
    }
    case 'setup.copadoOrg': await cfg().update('copado.org', String(o.org || ''), vscode.ConfigurationTarget.Global); return check();
    case 'setup.envOrg': {
      const map = Object.assign({}, cfg().get('copado.environmentOrgs', {}) || {});
      if (o.org) map[String(o.env)] = String(o.org); else delete map[String(o.env)];
      await cfg().update('copado.environmentOrgs', map, vscode.ConfigurationTarget.Global); return check();
    }
    case 'setup.repo': await vscode.commands.executeCommand('cmr.repo.connect'); return check();
    case 'setup.network': return vscode.commands.executeCommand('workbench.action.openSettings', 'cmr.http');
    case 'setup.copy': await vscode.env.clipboard.writeText(String(o.text || '')); vscode.window.setStatusBarMessage('Copied - paste it in a terminal.', 3000); return;
  }
}

module.exports = { activate, snapshot, act, check, needed, onChange: f => changed.event(f) };
