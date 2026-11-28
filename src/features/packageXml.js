'use strict';

/**
 * 6.3: package.xml - from Copado's Commit changes file, or from the files you choose; written beside the project's
 * own. Moved out of release.js; what it needs of the rest comes in through create().
 */
const fs = require('fs');
const path = require('path');
const manifest = require('../core/metadata/manifest');
const { projectFolder } = require('../core/util/paths');

function create({ vscode, rc, apiVersion, projectOrFolder, output, state }) {
  /* =========================================================== package.xml */

  async function cmdPackage(uri, uris) {
    let files = (Array.isArray(uris) && uris.length ? uris : (uri && uri.fsPath ? [uri] : []))
      .filter(u => /\.json$/i.test(u.fsPath));
    if (!files.length) {
      const picked = await vscode.window.showOpenDialog({
        canSelectMany: true, openLabel: 'Use these commits',
        filters: { 'Copado commit JSON': ['json'] },
        title: 'Pick one or more Copado commit JSON files (several user stories combine into one package)'
      });
      if (!picked || !picked.length) return null;
      files = picked;
    }
    return generatePackage(files);
  }

  async function generatePackage(files) {
    const c = rc();
    const rows = [];
    for (const f of files) {
      const text = Buffer.from(await vscode.workspace.fs.readFile(f)).toString('utf8');
      rows.push(...manifest.parseCommit(text, path.basename(f.fsPath)));
    }
    if (!rows.length) throw new Error('No components found in ' + files.map(f => path.basename(f.fsPath)).join(', ') + '.');

    const version = await apiVersion();
    const result = manifest.build(rows, { actions: c.actions, warnStandardFields: c.warnStandardFields, testPattern: c.testPattern });
    const pkg = { result, version, sources: files, folder: null, files: {}, changed: false };
    await writePackageFiles(pkg);
    state.pkg = pkg;

    output.clear();
    output.appendLine('Package from ' + files.map(f => path.basename(f.fsPath)).join(', '));
    output.appendLine('');
    for (const line of manifest.summary(result, version)) output.appendLine(line);
    output.appendLine('Written to ' + vscode.workspace.asRelativePath(pkg.folder));
    output.show(true);

    if (c.openAfterGenerate) await vscode.window.showTextDocument(pkg.files.deploy, { preview: false });

    const warnings = result.notes.filter(n => n.severity === 'warning').length;
    vscode.window.showInformationMessage(
      'package.xml: ' + result.counts.deploy + ' to deploy' +
      (result.counts.retrieveOnly ? ', ' + result.counts.retrieveOnly + ' retrieve only' : '') +
      (warnings ? ' \u00b7 ' + warnings + ' pre-flight warning' + (warnings === 1 ? '' : 's') : '') + '.');
    return pkg;
  }

  async function writePackageFiles(pkg) {
    const c = rc();
    const root = projectOrFolder();
    // package.xml goes where every Salesforce project keeps it, and replaces what is there
    let projectJson = '';
    try { projectJson = await fs.promises.readFile(path.join(root, 'sfdx-project.json'), 'utf8'); } catch (e) { /* not a project file */ }
    const folder = path.join(root, projectFolder(c.outputFolder, 'manifest', projectJson));
    await fs.promises.mkdir(folder, { recursive: true });
    pkg.folder = vscode.Uri.file(folder);
    const r = pkg.result;

    const write = async (dir, name, text) => {
      const uri = vscode.Uri.file(path.join(dir, name));
      await vscode.workspace.fs.writeFile(uri, Buffer.from(text, 'utf8'));
      return uri;
    };
    pkg.files.deploy = await write(folder, 'package.xml', manifest.toPackageXml(r.deploy, pkg.version));
    pkg.files.destructive = r.destructive.size
      ? await write(folder, 'destructiveChanges.xml', manifest.toPackageXml(r.destructive, pkg.version))
      : null;
    pkg.files.retrieve = pkg.files.deploy;
  }

  return { cmdPackage, generatePackage, writePackageFiles };
}

module.exports = { create };
