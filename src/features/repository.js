'use strict';

/**
 * The repository Copado commits to: its address - from settings, or from Copado's Git Repository record - and its
 * read-only token, kept by repository in VS Code's encrypted storage (B9). Moved out of release.js in 5.11: the
 * first feature in its own module. Everything VS Code-side comes in through create().
 */
const lifecycle = require('../core/copado/lifecycle');
const repoHost = require('../core/repo/repoHost');
const fs = require('fs');
const path = require('path');

function create({ vscode, secrets, output, rc, projectRoot }) {
  // B9: one token per repository, not per host - two repositories on one Azure DevOps or GitHub keep their own
  const tokenKey = repo => 'cmr.repoToken:' + (typeof repo === 'string' ? repo : repo.host + (repo.api ? '|' + new URL(repo.api).pathname : ''));
  /** The repository's token - one stored by host alone (before 5.8) is moved to the repository's own key the first time. */
  async function tokenOf(repo) {
    if (!repo) return null;
    const own = await secrets.get(tokenKey(repo));
    if (own) return own;
    const old = await secrets.get(tokenKey(repo.host));
    if (old) await secrets.store(tokenKey(repo), old);
    return old || null;
  }

  /**
   * Connects the repository: address, provider, token - and the same check as
   * by hand. With an address from Copado's Git Repository record, only the
   * token is asked for. Returns true when connected.
   */
  async function cmdConnectRepo(prefill) {
    const c = rc();
    const known = prefill && prefill.url && repoHost.parseRepoUrl(prefill.url, c.repoProvider) ? prefill.url : null;
    const url = known || await vscode.window.showInputBox({ title: 'Connect the repository Copado commits to', prompt: 'The repository\u2019s address - as in its clone link or Copado\u2019s Git Repository record',
      value: (prefill && prefill.url) || c.repoUrl, placeHolder: 'https://dev.azure.com/org/project/_git/repo, https://github.com/owner/repo, https://gitlab.com/group/repo, https://bitbucket.org/workspace/repo',
      ignoreFocusOut: true, validateInput: v => repoHost.parseRepoUrl(v, c.repoProvider) ? null : 'Not a recognised Azure DevOps, GitHub, GitLab or Bitbucket address - for a self-hosted server, set Repository \u203a Provider first' });
    if (!url) return false;
    const repo = repoHost.parseRepoUrl(url, c.repoProvider);
    const hint = { azure: 'a personal access token with Code: Read', github: 'a fine-grained token with Contents: Read-only', gitlab: 'a personal or project access token with read_repository',
      bitbucket: 'an API token with read:repository:bitbucket, as your-email:token - or a repository access token' }[repo.provider];
    const token = await vscode.window.showInputBox({ title: 'Token for ' + repo.repo + ' on ' + repo.host + (known ? ' (the address is from ' + prefill.from + ')' : ''),
      prompt: 'Read-only: ' + hint + '. Kept in VS Code\u2019s encrypted secret storage.', password: true, ignoreFocusOut: true });
    if (!token) return false;
    const res = await repoHost.createHost(repo, token.trim()).check();
    if (!res.ok) { vscode.window.showErrorMessage('Not connected: ' + res.message + '.'); return false; }
    await secrets.store(tokenKey(repo), token.trim());
    await vscode.workspace.getConfiguration('cmr').update('repo.url', url.trim(), vscode.workspace.workspaceFolders ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global);
    output.appendLine('repository: connected to ' + repo.provider + ' ' + repo.host + ' (' + repo.repo + ') - read-only' + (known ? ', address from ' + prefill.from : ''));
    vscode.window.showInformationMessage('Connected to ' + repo.repo + ' on ' + repo.host + ': ' + res.message + '.');
    return true;
  }

  async function cmdForgetRepo() {
    const repo = repoHost.parseRepoUrl(rc().repoUrl, rc().repoProvider);
    if (!repo) { vscode.window.showInformationMessage('No repository is connected.'); return; }
    await secrets.delete(tokenKey(repo));
    await secrets.delete(tokenKey(repo.host));
    vscode.window.showInformationMessage('The token for ' + repo.host + ' is removed from this machine.');
  }

  /**
   * The connected repository and its token. When none is connected, the
   * address is read from Copado's Git Repository record of the pipeline, so only
   * the token needs asking for. o: { api, pipelineId, toId, fromId, envId }.
   */
  /** The connected repository, or null - never asking for anything. */
  async function connectedHost() {
    const repo = repoHost.parseRepoUrl(rc().repoUrl, rc().repoProvider);
    const token = repo ? await tokenOf(repo) : null;
    return repo && token ? repoHost.createHost(repo, token) : null;
  }

  /** The project's package directories, from sfdx-project.json - force-app when it says nothing. */
  function packageDirs() {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(projectRoot(), 'sfdx-project.json'), 'utf8'));
      const dirs = (j.packageDirectories || []).map(d => d && d.path).filter(Boolean);
      return dirs.length ? dirs : ['force-app'];
    } catch (e) { return ['force-app']; }
  }

  async function ensureRepo(o) {
    const c = rc();
    const parse = () => repoHost.parseRepoUrl(rc().repoUrl, rc().repoProvider);
    let repo = parse();
    let token = repo ? await tokenOf(repo) : null;
    if (repo && token) return { repo, token };
    let fromCopado = repo ? { url: c.repoUrl, from: 'settings' } : null;
    if (!repo && o && o.api) {
      try {
        const pid = o.pipelineId || await lifecycle.pipelineIdFor(o.api, o, []);
        const pl = pid ? (await lifecycle.pipelines(o.api)).find(p => p.id === pid) : null;
        const rec = pl && pl.repoId ? await lifecycle.repositoryUri(o.api, pl.repoId) : null;
        const url = rec ? repoHost.fromCopadoUri(rec.uri) : null;
        if (url) fromCopado = { url, from: 'Copado\u2019s Git Repository record ' + rec.name };
        else if (rec) output.appendLine('repository: Copado\u2019s Git Repository record ' + rec.name + ' has the address "' + rec.uri + '", which is not one the connectors read');
      } catch (e) { output.appendLine('repository: could not read its address from Copado - ' + e.message); }
    }
    const msg = fromCopado && fromCopado.from !== 'settings' ? 'Connect ' + fromCopado.url + ' - the address is from Copado, only a read-only token is needed.' : 'Connect the repository first - read-only, with a token.';
    const p = await vscode.window.showInformationMessage(msg, 'Connect Repository');
    if (p !== 'Connect Repository') return null;
    if (!(await cmdConnectRepo(fromCopado))) return null;
    repo = parse();
    token = repo ? await tokenOf(repo) : null;
    return repo && token ? { repo, token } : null;
  }

  return { tokenKey, tokenOf, cmdConnectRepo, cmdForgetRepo, connectedHost, packageDirs, ensureRepo };
}

module.exports = { create };
