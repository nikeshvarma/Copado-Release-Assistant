'use strict';

/**
 * The repository's files, kept by branch and commit: while a branch is at the commit they were read at, they are
 * read from this machine - not asked for again, one by one. When it has moved, one listing of the branch says which
 * paths exist, so no request goes to a path that is not there; each file read is kept for the next time.
 * Branches rarely change by hand; when one does, its commit says so and it is read again.
 */
const fs = require('fs');
const path = require('path');

const safe = s => String(s).replace(/[^\w.-]+/g, '_').slice(0, 120);

/** A host for one branch, kept - { host, reused, head, said } - over the real one. */
async function forBranch(host, branch, root) {
  const head = host.headOf ? await host.headOf(branch) : null;
  const dir = path.join(root, safe(branch));
  const indexFile = path.join(dir, 'index.json');
  let index = null;
  try { index = JSON.parse(fs.readFileSync(indexFile, 'utf8')); } catch (e) { index = null; }
  const reused = !!(head && index && index.head === head);
  if (!reused) {
    // moved, or never read: what was kept is of another commit - gone; the branch listed once
    fs.rmSync(dir, { recursive: true, force: true });
    const tree = host.allFiles ? await host.allFiles(branch) : null;
    index = { head, tree, at: new Date().toISOString() };
    if (head) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(indexFile, JSON.stringify(index)); }
  }
  const tree = index && index.tree ? new Set(index.tree) : null;
  const kept = p => path.join(dir, 'files', ...p.split('/'));
  let asked = 0, served = 0;
  const wrapped = {
    async readFile(b, p) {
      if (b !== branch) return host.readFile(b, p);
      if (tree && !tree.has(p)) return null;
      const f = kept(p);
      if (head && fs.existsSync(f)) { served++; return fs.readFileSync(f); }
      asked++;
      const buf = await host.readFile(b, p);
      if (buf && head) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, buf); }
      return buf;
    },
    async listFiles(b, folder) {
      if (b === branch && tree) { const pre = folder.replace(/\/+$/, '') + '/'; return [...tree].filter(x => x.startsWith(pre)); }
      return host.listFiles(b, folder);
    }
  };
  return { host: wrapped, reused, head, listed: !!tree, stats: () => ({ asked, served }) };
}

module.exports = { forBranch };
