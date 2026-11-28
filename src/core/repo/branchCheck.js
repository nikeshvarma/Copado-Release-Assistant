'use strict';

/**
 * Builds a separate check workspace from a feature branch: for each component
 * in the package, the files Copado committed are read from the branch and
 * written under <dir>, with the branch's sfdx-project.json - so a validation
 * deploys exactly what Copado committed, and the user's own project is never touched.
 */
const fs = require('fs');
const path = require('path');
const { sourcePaths } = require('../metadata/manifest');
const { packageDirsOf } = require('../util/paths');
const { limiter } = require('../copado/copadoClient');

// a bundle is one component, its folder whole; an object is not - its fields, record types, list views are components of
// their own, read only when the commits list them: the object alone is its own file
const FOLDER_TYPES = { LightningComponentBundle: 'lwc', AuraDefinitionBundle: 'aura' };
// a file with its -meta.xml beside it
const CODE = /\.(cls|trigger|page|component|email)$/;

/** A name or a file name, decoded: "%5BA%5D R%26D Admin" and "[A] R&D Admin" are the same component. */
function decoded(s) { try { return decodeURIComponent(String(s)); } catch (e) { return String(s); } }

/** The files a component may consist of, relative to a package directory root such as force-app/main/default. */
function candidates(type, name) {
  const out = [];
  for (const rel of sourcePaths(type, name)) { out.push(rel); if (CODE.test(rel)) out.push(rel + '-meta.xml'); }
  return out;
}

async function buildWorkspace(host, branch, deploy, dir, opts) {
  const o = opts || {};
  const limit = limiter(o.parallel || 6);
  if (!o.keep) fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const projBuf = await host.readFile(branch, 'sfdx-project.json');
  const projText = projBuf ? projBuf.toString('utf8') : (o.fallbackProject || '{"packageDirectories":[{"path":"force-app","default":true}],"sourceApiVersion":"62.0"}');
  fs.writeFileSync(path.join(dir, 'sfdx-project.json'), projText);
  // its own .forceignore - the branch's, or an empty one - so the CLI never climbs to a parent
  // project's .forceignore, which would judge these files by a path through a dot-folder and skip them all
  if (!o.keep) {
    const fi = await host.readFile(branch, '.forceignore');
    fs.writeFileSync(path.join(dir, '.forceignore'), fi || '# check workspace: the CLI uses this file, not a parent folder\'s\n');
  }
  let dirs = ['force-app'];
  try { dirs = packageDirsOf(projText); } catch (e) { /* default */ }
  // every package folder the project names, there - even one the commits put nothing in: the CLI refuses it missing
  for (const d of dirs) fs.mkdirSync(path.join(dir, ...String(d).split(/[\\/]/).filter(Boolean)), { recursive: true });
  const roots = dirs.flatMap(d => [d.replace(/\/+$/, '') + '/main/default', d.replace(/\/+$/, '')]);
  const written = [], missing = [];
  // a folder listed once per branch: the fallback below looks in it for every component of that type
  const listed = new Map();
  const listing = folder => { if (!listed.has(folder)) listed.set(folder, host.listFiles(branch, folder).catch(() => [])); return listed.get(folder); };
  const put = (rel, buf) => { const f = path.join(dir, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, buf); written.push(rel); };
  const jobs = [];
  // labels: one file holds them all - written with only the labels the commits list, never every label in it
  if (deploy.has('CustomLabel')) {
    const want = new Set([...deploy.get('CustomLabel')].map(decoded));
    jobs.push(limit(async () => {
      for (const r of roots) {
        const fp = r + '/labels/CustomLabels.labels-meta.xml', b = await host.readFile(branch, fp);
        if (!b) continue;
        const text = b.toString('utf8'), found = new Set(), blocks = [];
        for (const m of text.matchAll(/[ \t]*<labels>[\s\S]*?<\/labels>\r?\n?/g)) { const n = (/<fullName>([^<]*)<\/fullName>/.exec(m[0]) || [])[1]; if (n && want.has(n)) { found.add(n); blocks.push(m[0]); } }
        if (found.size) {
          const open = (/^[\s\S]*?<CustomLabels[^>]*>\r?\n?/.exec(text) || ['<?xml version="1.0" encoding="UTF-8"?>\n<CustomLabels xmlns="http://soap.sforce.com/2006/04/metadata">\n'])[0];
          put(fp, Buffer.from(open + blocks.join('') + '</CustomLabels>\n', 'utf8'));
        }
        for (const n of want) if (!found.has(n)) missing.push('CustomLabel ' + n);
        return;
      }
      for (const n of want) missing.push('CustomLabel ' + n);
    }));
  }
  for (const [type, names] of deploy) {
    if (type === 'CustomLabel') continue;
    for (const name of names) {
      jobs.push(limit(async () => {
        if (FOLDER_TYPES[type]) {
          for (const r of roots) {
            const files = await host.listFiles(branch, r + '/' + FOLDER_TYPES[type] + '/' + name);
            if (files.length) { await Promise.all(files.map(fp => limit(async () => { const b = await host.readFile(branch, fp); if (b) put(fp, b); }))); return; }
          }
          return missing.push(type + ' ' + name);
        }
        if (type === 'CustomObject') {
          for (const r of roots) {
            const fp = r + '/objects/' + name + '/' + name + '.object-meta.xml', b = await host.readFile(branch, fp);
            if (b) { put(fp, b); return; }
          }
          return missing.push(type + ' ' + name);
        }
        if (type === 'StaticResource') {
          for (const r of roots) {
            const files = (await host.listFiles(branch, r + '/staticresources')).filter(fp => path.posix.basename(fp).split('.')[0] === name || fp.includes('/staticresources/' + name + '/'));
            if (files.length) { for (const fp of files) { const b = await host.readFile(branch, fp); if (b) put(fp, b); } return; }
          }
          return missing.push(type + ' ' + name);
        }
        const rels = candidates(type, name);
        if (!rels.length) return missing.push(type + ' ' + name + ' (type not supported)');
        for (const r of roots) {
          const found = [];
          for (const rel of rels) { const b = await host.readFile(branch, r + '/' + rel); if (b) found.push([r + '/' + rel, b]); }
          if (found.length) { found.forEach(([fp, b]) => put(fp, b)); return; }
        }
        // not under the names worked out: the file in the folder whose decoded name is the component's -
        // whatever Salesforce encoded in it ("%5BA%5D R%26D Admin.profile-meta.xml" for "[A] R&D Admin")
        const first = rels[0], folder = path.posix.dirname(first), suffix = path.posix.basename(first).slice(String(name).length);
        const want = decoded(name);
        for (const r of roots) {
          const hits = (await listing(r + '/' + folder)).filter(fp => {
            const base = path.posix.basename(fp);
            return path.posix.dirname(fp) === r + '/' + folder && base.endsWith(suffix) && decoded(base.slice(0, base.length - suffix.length)) === want;
          });
          if (hits.length) {
            for (const fp of hits) { const b = await host.readFile(branch, fp); if (b) put(fp, b); }
            // code has its -meta.xml beside it
            for (const fp of hits.filter(h => CODE.test(h))) { const b = await host.readFile(branch, fp + '-meta.xml'); if (b) put(fp + '-meta.xml', b); }
            return;
          }
        }
        missing.push(type + ' ' + name);
      }));
    }
  }
  await Promise.all(jobs);
  return { written: [...new Set(written)].sort(), missing: [...new Set(missing)].sort(), dirs };
}

module.exports = { buildWorkspace, candidates };
