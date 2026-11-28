'use strict';

/**
 * 6.3: the extension's working files - where a merge's copies go, the .copado folder inside the project, the project
 * itself, and cleaning them. Moved out of extension.js; the merge in progress, the extension's context and its output
 * come in through create().
 */
const fs = require('fs');
const fsSync = fs;
const path = require('path');
const { projectFolder, findProjectRoot } = require('../core/util/paths');

function create(o) {
  const vscode = o.vscode;
  /** A fresh folder for this o.session()'s views; earlier sessions' folders are removed. */
  async function sessionDir() {
    const root = await storageDir('merge');
    try {
      for (const [name, type] of await vscode.workspace.fs.readDirectory(root)) {
        if (type === vscode.FileType.Directory && /^s-/.test(name)) {
          await vscode.workspace.fs.delete(vscode.Uri.joinPath(root, name), { recursive: true, useTrash: false });
        }
      }
    } catch (e) { /* nothing to clean */ }
    const dir = vscode.Uri.joinPath(root, 's-' + Date.now().toString(36) + '-' + (o.nextSeq()));
    await vscode.workspace.fs.createDirectory(dir);
    return dir;
  }

  /**
   * Writes a working copy (a branch version, a compare side) to its own new
   * folder. A fixed path could already be open in a tab, and VS Code would then
   * hand back that old in-memory copy instead of the new content. Only the most
   * recent folders are kept.
   */
  async function writeTemp(name, content) {
    const root = await storageDir('merge');
    const dir = vscode.Uri.joinPath(root, 't-' + Date.now().toString(36) + '-' + (o.nextSeq()));
    await vscode.workspace.fs.createDirectory(dir);
    const uri = vscode.Uri.joinPath(dir, name);
    await vscode.workspace.fs.writeFile(uri, Buffer.from(content, 'utf8'));
    pruneTemp(root, 12).catch(() => { /* best effort */ });
    return uri;
  }

  async function pruneTemp(root, keep) {
    const inUse = new Set(o.session() ? [o.session().targetUri, o.session().incomingUri, o.session().ancestorUri].filter(Boolean).map(u => path.dirname(u.fsPath)) : []);
    const olds = (await vscode.workspace.fs.readDirectory(root))
      .filter(([n, t]) => t === vscode.FileType.Directory && /^t-/.test(n)).map(([n]) => n)
      .sort((x, y) => parseInt(x.slice(2), 36) - parseInt(y.slice(2), 36));
    for (const n of olds.slice(0, Math.max(0, olds.length - keep))) {
      const u = vscode.Uri.joinPath(root, n);
      if (!inUse.has(u.fsPath)) await vscode.workspace.fs.delete(u, { recursive: true, useTrash: false });
    }
  }

  /**
   * The extension's working folder, inside the open project (cmr.storage.folder,
   * ".copado" by default) - never inside a package directory such as force-app.
   * It holds a .gitignore of "*", so nothing in it is ever committed and the
   * project's own .gitignore is left alone. With no folder open it falls back
   * to the extension's private storage.
   */
  function storageRoot() {
    const project = resolveProject();
    const base = project.root || project.fallback;
    if (!base) return o.ctx().globalStorageUri;
    const rel = projectFolder(vscode.workspace.getConfiguration('cmr').get('storage.folder', '.copado'), '.copado', readProjectJson(base));
    return vscode.Uri.joinPath(vscode.Uri.file(base), ...rel.split('/'));
  }

  /**
   * The Salesforce project the extension works in: cmr.project.path if set,
   * otherwise the project of the open file, the open folder, or the single
   * project found inside it. "fallback" is the first open folder, for the
   * features that do not need a Salesforce project.
   */
  function resolveProject() {
    const folders = (vscode.workspace.workspaceFolders || []).map(f => f.uri.fsPath);
    const editor = vscode.window.activeTextEditor;
    const activeFile = editor && editor.document.uri.scheme === 'file' ? editor.document.uri.fsPath : null;
    const found = findProjectRoot({
      configured: vscode.workspace.getConfiguration('cmr').get('project.path', ''),
      folders,
      activeFile
    });
    return Object.assign({ fallback: folders[0] || null }, found);
  }

  function readProjectJson(root) {
    try { return fsSync.readFileSync(path.join(root, 'sfdx-project.json'), 'utf8'); } catch (e) { return ''; }
  }

  /**
   * Clean Working Files: the extension's working folder (.copado by default) emptied - what it holds listed first, and
   * any promotion whose resolutions are not uploaded yet named. Not while a merge is open; its .gitignore stays.
   */
  async function cmdCleanStorage() {
    if (o.session()) { vscode.window.showWarningMessage('Close the merge first - its files are in the working folder.'); return; }
    const root = storageRoot().fsPath;
    let entries = [];
    try { entries = fsSync.readdirSync(root, { withFileTypes: true }).filter(e => e.name !== '.gitignore'); } catch (e) { /* not there */ }
    const measure = p => { let bytes = 0, files = 0; const walk = d => { for (const e of fsSync.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else { files++; bytes += fsSync.statSync(f).size; } } };
      try { if (fsSync.statSync(p).isDirectory()) walk(p); else { files = 1; bytes = fsSync.statSync(p).size; } } catch (e) { /* gone */ } return { bytes, files }; };
    const parts = entries.map(e => Object.assign({ name: e.name }, measure(path.join(root, e.name)))).filter(x => x.files);
    const rel = path.relative(resolveProject().root || resolveProject().fallback || root, root) || root;
    if (!parts.length) { vscode.window.showInformationMessage(rel + ' is already empty.'); return; }
    const size = b => b < 1024 ? b + ' B' : b < 1048576 ? (b / 1024).toFixed(0) + ' KB' : (b / 1048576).toFixed(1) + ' MB';
    // resolutions made here and not uploaded to Copado yet - gone with the folder
    const pending = [];
    try {
      for (const d of fsSync.readdirSync(path.join(root, 'promotions'), { withFileTypes: true })) {
        if (!d.isDirectory()) continue;
        try {
          const st = JSON.parse(fsSync.readFileSync(path.join(root, 'promotions', d.name, 'promotion.json'), 'utf8'));
          const n = Object.values((st && st.files) || {}).filter(f => f.state === 'resolved').length;
          if (n) pending.push(d.name + ' (' + n + ')');
        } catch (e) { /* no state */ }
      }
    } catch (e) { /* no promotions */ }
    const total = parts.reduce((a, x) => a + x.bytes, 0);
    const go = await vscode.window.showWarningMessage('Empty ' + rel + '? ' + size(total) + ' in ' + parts.map(x => x.name + ' (' + x.files + ' file' + (x.files === 1 ? '' : 's') + ', ' + size(x.bytes) + ')').join(', ') + '.',
      { modal: true, detail: (pending.length ? 'Resolutions not uploaded to Copado yet will be lost: ' + pending.join(', ') + '. Upload them first, or they are gone.\n\n' : '') +
        'Everything here is the extension\u2019s own working copies - your project, git and Copado are not touched. Promotions are fetched again when you open them.' }, 'Empty it');
    if (go !== 'Empty it') return;
    for (const x of parts) fsSync.rmSync(path.join(root, x.name), { recursive: true, force: true });
    vscode.window.showInformationMessage('Emptied ' + rel + ' - ' + size(total) + ' removed.');
  }

  // what other parts of the extension have open in the working folder - the promotion on the page - kept by tidyStorage
  const busyFns = [];
  /** Working files older than cmr.storage.keepDays removed - never the open merge's, nor a promotion's not uploaded yet. */
  function tidyStorage() {
    const days = require('./src/platform/settings').read(vscode.workspace.getConfiguration('cmr'), 'storage.keepDays');
    const root = storageRoot().fsPath;
    const open = o.session() ? [o.session().targetUri, o.session().incomingUri, o.session().applyToUri].filter(Boolean).map(u => u.fsPath) : [];
    const inUse = open.concat(...busyFns.map(fn => { try { return fn() || []; } catch (e) { return []; } }));
    const busy = p => inUse.some(f => f === p || f.startsWith(p + path.sep) || p.startsWith(f + path.sep));
    const removed = require('./src/core/copado/retention').prune(root, { days, busy });
    if (removed.length) o.output().appendLine('Working files older than ' + days + ' days removed: ' + removed.join(', '));
    return removed;
  }

  async function storageDir(sub) {
    const root = storageRoot();
    await vscode.workspace.fs.createDirectory(root);
    const ignore = vscode.Uri.joinPath(root, '.gitignore');
    try { await vscode.workspace.fs.stat(ignore); } catch (e) {
      await vscode.workspace.fs.writeFile(ignore, Buffer.from('# Copado Release Assistant working files - never committed\n*\n', 'utf8'));
    }
    if (!sub) return root;
    const dir = vscode.Uri.joinPath(root, sub);
    await vscode.workspace.fs.createDirectory(dir);
    return dir;
  }

  return { sessionDir, writeTemp, pruneTemp, storageRoot, resolveProject, readProjectJson, cmdCleanStorage, tidyStorage, storageDir, busyFns };
}

module.exports = { create };
