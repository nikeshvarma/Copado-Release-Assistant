'use strict';

/**
 * Read-only access to a Git host, to read the files Copado committed on a
 * feature branch. One adapter per provider, the same three operations:
 *   check()                    -> { ok, message }
 *   readFile(branch, path)     -> Buffer, or null when the file is not on the branch
 *   listFiles(branch, folder)  -> [paths] below the folder, recursively
 * Providers: Azure DevOps (incl. *.visualstudio.com and Server), GitHub (incl.
 * Enterprise), GitLab (incl. self-managed) and Bitbucket Cloud. Nothing is written.
 */
const PROVIDERS = ['azure', 'github', 'gitlab', 'bitbucket'];

/** A repository address -> { provider, host, ... } or null. provider forces the kind for self-hosted servers. */
function parseRepoUrl(url, provider) {
  let u;
  try { u = new URL(String(url || '').trim()); } catch (e) { return null; }
  const host = u.host.toLowerCase();
  const parts = decodeURIComponent(u.pathname).replace(/\.git$/, '').split('/').filter(Boolean);
  const kind = provider && provider !== 'auto' ? provider
    : /(^|\.)dev\.azure\.com$|\.visualstudio\.com$/.test(host) ? 'azure'
    : host === 'github.com' ? 'github' : host === 'gitlab.com' ? 'gitlab' : host === 'bitbucket.org' ? 'bitbucket' : null;
  if (!kind) return null;
  const origin = u.protocol + '//' + u.host;
  if (kind === 'azure') {
    const g = parts.indexOf('_git');
    if (g < 1 || !parts[g + 1]) return null;
    const pre = parts.slice(0, g);                       // [org,] project  (or [collection,] project on a server)
    const project = pre[pre.length - 1];
    const prefix = pre.slice(0, -1);                     // the org on dev.azure.com, nothing on *.visualstudio.com
    return { provider: kind, host, repo: parts[g + 1], project,
      api: origin + '/' + prefix.concat([project]).map(encodeURIComponent).join('/') + '/_apis/git/repositories/' + encodeURIComponent(parts[g + 1]) };
  }
  if (kind === 'github') {
    if (parts.length < 2) return null;
    return { provider: kind, host, repo: parts[1], owner: parts[0], api: (host === 'github.com' ? 'https://api.github.com' : origin + '/api/v3') + '/repos/' + encodeURIComponent(parts[0]) + '/' + encodeURIComponent(parts[1]) };
  }
  if (kind === 'gitlab') {
    const p = parts.slice(0, parts.indexOf('-') === -1 ? parts.length : parts.indexOf('-'));
    if (p.length < 2) return null;
    return { provider: kind, host, repo: p[p.length - 1], api: origin + '/api/v4/projects/' + encodeURIComponent(p.join('/')) };
  }
  if (parts.length < 2) return null;
  return { provider: kind, host, repo: parts[1], workspace: parts[0], api: (host === 'bitbucket.org' ? 'https://api.bitbucket.org' : origin) + '/2.0/repositories/' + encodeURIComponent(parts[0]) + '/' + encodeURIComponent(parts[1]) };
}

/**
 * The address Copado keeps on its Git Repository record, as a web address the
 * connectors understand. Copado often stores the SSH form; it is turned into
 * https so only a token is needed:
 *   git@github.com:owner/repo.git                 -> https://github.com/owner/repo
 *   git@ssh.dev.azure.com:v3/org/project/repo     -> https://dev.azure.com/org/project/_git/repo
 *   org@vs-ssh.visualstudio.com:v3/org/proj/repo  -> https://org.visualstudio.com/proj/_git/repo
 *   ssh://git@host:22/group/repo.git              -> https://host/group/repo
 * Returns null for anything else.
 */
function fromCopadoUri(value) {
  const v = String(value || '').trim();
  if (!v) return null;
  if (/^https?:\/\//i.test(v)) {
    try { const u = new URL(v); u.username = ''; u.password = ''; return u.toString().replace(/\.git$/, '').replace(/\/$/, ''); } catch (e) { return null; }
  }
  let host, rest;
  let m = /^ssh:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(v);
  if (m) { host = m[1]; rest = m[2]; } else if ((m = /^(?:[^@\s]+@)?([^:\s/]+):(?!\/\/)(.+)$/.exec(v))) { host = m[1]; rest = m[2]; } else return null;
  rest = rest.replace(/\.git$/, '').replace(/^\/+/, '');
  host = host.toLowerCase();
  const parts = rest.split('/').filter(Boolean);
  if (host === 'ssh.dev.azure.com' && parts[0] === 'v3' && parts.length >= 4) return 'https://dev.azure.com/' + parts[1] + '/' + parts[2] + '/_git/' + parts.slice(3).join('/');
  if (/^vs-ssh\.visualstudio\.com$/.test(host) && parts[0] === 'v3' && parts.length >= 4) return 'https://' + parts[1] + '.visualstudio.com/' + parts[2] + '/_git/' + parts.slice(3).join('/');
  if (!parts.length) return null;
  return 'https://' + host + '/' + parts.join('/');
}

/** How each provider wants the token. Bitbucket: "email:api-token" for an API token, a bare repository access token as Bearer. */
function authHeaders(provider, token) {
  const t = String(token || '');
  if (provider === 'azure') return { Authorization: 'Basic ' + Buffer.from(':' + t).toString('base64') };
  if (provider === 'github') return { Authorization: 'Bearer ' + t, 'X-GitHub-Api-Version': '2022-11-28' };
  if (provider === 'gitlab') return { 'PRIVATE-TOKEN': t };
  return t.includes(':') ? { Authorization: 'Basic ' + Buffer.from(t).toString('base64') } : { Authorization: 'Bearer ' + t };
}

/** A GET through the shared client (proxy included); a redirect to another host is reported, never followed with the token. */
function request(url, headers) {
  return require('../net/http').request(url, { headers: Object.assign({ 'User-Agent': 'copado-release-assistant', Accept: '*/*' }, headers) });
}

/** Turns an answer into a plain explanation, per what each status means on these hosts. */
function explain(r, what) {
  if (r.redirectedTo || (r.status >= 300 && r.status < 400)) return what + ': the host redirected to ' + (r.redirectedTo || 'a sign-in page') + ' - the token was not accepted, or the address points at the wrong host';
  if (r.status === 203 || /text\/html/.test(r.headers['content-type'] || '') && r.status === 200) return what + ': a sign-in page came back - the token was not accepted';
  if (r.status === 401) return what + ': the token is invalid or expired (401)';
  if (r.status === 403) return what + ': the token was accepted but has no read access to this repository, or a policy blocks it (403)';
  if (r.status === 404) return what + ': not found (404) - check the address, or the token cannot see this repository';
  return what + ': HTTP ' + r.status + ' ' + r.body.toString('utf8').slice(0, 160);
}

function createHost(repo, token) {
  const h = authHeaders(repo.provider, token);
  const get = async (url, extra) => request(url, Object.assign({}, h, extra || {}));
  const json = async url => { const r = await get(url, { Accept: 'application/json' }); if (r.status !== 200 || /text\/html/.test(r.headers['content-type'] || '')) throw new Error(explain(r, 'Listing files')); return JSON.parse(r.body.toString('utf8')); };
  const enc = encodeURIComponent;
  const bbHash = new Map();
  const okJson = async (url) => { const r = await get(url, { Accept: 'application/json' }); return r.status === 200 && !/text\/html/.test(r.headers['content-type'] || '') ? JSON.parse(r.body.toString('utf8')) : null; };

  // the branches, and what differs between two of them - as added (only in "from"), removed (only in "to") or changed
  const many = async (first, pick, next) => { const out = []; let url = first; for (let i = 0; url && i < 20; i++) { const v = await okJson(url); if (!v) break; out.push(...pick(v)); url = next(v, i); } return out; };
  const listBranches = {
    azure: () => many(repo.api + '/refs?filter=heads/&api-version=7.1', v => (v.value || []).map(r => r.name.replace(/^refs\/heads\//, '')), () => null),
    github: () => many(repo.api + '/branches?per_page=100', v => v.map(b => b.name), (v, i) => v.length === 100 ? repo.api + '/branches?per_page=100&page=' + (i + 2) : null),
    gitlab: () => many(repo.api + '/repository/branches?per_page=100', v => v.map(b => b.name), (v, i) => v.length === 100 ? repo.api + '/repository/branches?per_page=100&page=' + (i + 2) : null),
    bitbucket: () => many(repo.api + '/refs/branches?pagelen=100', v => (v.values || []).map(b => b.name), v => v.next || null)
  };
  const kindOf = k => /^(add|added|new)$/i.test(k) ? 'added' : /^(delete|deleted|removed)$/i.test(k) ? 'removed' : 'changed';
  const changed = {
    // Azure DevOps lists so many changes a page - folders counted too - and says when all are in: every page, then
    azure: async (from, to) => {
      const out = [], top = 2000;
      // a page can hold fewer than asked - folders, a server's own limit - and still not be the last: Azure says when it is
      for (let skip = 0, i = 0; i < 50; i++) {
        const v = await okJson(repo.api + '/diffs/commits?baseVersion=' + enc(to) + '&baseVersionType=branch&targetVersion=' + enc(from) + '&targetVersionType=branch&$top=' + top + '&$skip=' + skip + '&api-version=7.1');
        if (!v) return i ? Object.assign(out, { incomplete: true }) : null;
        const got = v.changes || [];
        out.push(...got.filter(c => c.item && !c.item.isFolder).map(c => ({ path: c.item.path.replace(/^\//, ''), kind: kindOf(String(c.changeType).split(',')[0]) })));
        if (v.allChangesIncluded !== false || !got.length) return out;
        skip += got.length;
      }
      return Object.assign(out, { incomplete: true });
    },
    // GitHub gives a comparison's first 300 files, and no more: said, so a list cut short never looks whole
    github: async (from, to) => { const v = await okJson(repo.api + '/compare/' + enc(to) + '...' + enc(from) + '?per_page=100');
      if (!v) return null;
      const out = (v.files || []).map(f => ({ path: f.filename, kind: kindOf(f.status) }));
      return out.length >= 300 ? Object.assign(out, { incomplete: true }) : out; },
    // GitLab stops a comparison at its own limit and says so: said here too
    gitlab: async (from, to) => { const v = await okJson(repo.api + '/repository/compare?from=' + enc(to) + '&to=' + enc(from));
      if (!v) return null;
      const out = (v.diffs || []).map(d => ({ path: d.deleted_file ? d.old_path : d.new_path, kind: d.new_file ? 'added' : d.deleted_file ? 'removed' : 'changed' }));
      return v.overflow || v.compare_timeout ? Object.assign(out, { incomplete: true }) : out; },
    bitbucket: async (from, to) => { const out = await many(repo.api + '/diffstat/' + enc(from) + '..' + enc(to) + '?pagelen=500', v => (v.values || []).map(d => ({ path: (d.new || d.old).path, kind: kindOf(d.status) })), v => v.next || null);
      return out; }
  };
  const ops = {
    azure: {
      check: () => get(repo.api + '?api-version=7.1', { Accept: 'application/json' }),
      branch: async b => { const r = await get(repo.api + '/refs?filter=' + enc('heads/' + b) + '&api-version=7.1', { Accept: 'application/json' });
        if (r.status !== 200) return r; const v = JSON.parse(r.body.toString('utf8')).value || []; return { status: v.some(x => x.name === 'refs/heads/' + b) ? 200 : 404, headers: {}, body: Buffer.alloc(0) }; },
      file: (b, p) => get(repo.api + '/items?path=' + enc('/' + p) + '&versionDescriptor.version=' + enc(b) + '&versionDescriptor.versionType=branch&includeContent=true&$format=octetStream&api-version=7.1', { Accept: 'application/octet-stream' }),
      list: async (b, f) => (await json(repo.api + '/items?scopePath=' + enc('/' + f) + '&recursionLevel=Full&versionDescriptor.version=' + enc(b) + '&versionDescriptor.versionType=branch&api-version=7.1')).value
        .filter(x => !x.isFolder).map(x => x.path.replace(/^\//, ''))
    },
    github: {
      check: () => get(repo.api, { Accept: 'application/vnd.github+json' }),
      branch: b => get(repo.api + '/git/ref/heads/' + b.split('/').map(enc).join('/'), { Accept: 'application/vnd.github+json' }),
      file: (b, p) => get(repo.api + '/contents/' + p.split('/').map(enc).join('/') + '?ref=' + enc(b), { Accept: 'application/vnd.github.raw+json' }),
      list: async (b, f) => {
        const out = [];
        const walk = async dir => {
          for (const x of await json(repo.api + '/contents/' + dir.split('/').map(enc).join('/') + '?ref=' + enc(b))) {
            if (x.type === 'file') out.push(x.path); else if (x.type === 'dir') await walk(x.path);
          }
        };
        await walk(f);
        return out;
      }
    },
    gitlab: {
      check: () => get(repo.api, { Accept: 'application/json' }),
      branch: b => get(repo.api + '/repository/branches/' + enc(b), { Accept: 'application/json' }),
      file: (b, p) => get(repo.api + '/repository/files/' + enc(p) + '/raw?ref=' + enc(b)),
      list: async (b, f) => {
        const out = [];
        for (let page = 1; page < 50; page++) {
          const r = await get(repo.api + '/repository/tree?path=' + enc(f) + '&ref=' + enc(b) + '&recursive=true&per_page=100&page=' + page, { Accept: 'application/json' });
          if (r.status !== 200) throw new Error(explain(r, 'Listing files'));
          const rows = JSON.parse(r.body.toString('utf8'));
          out.push(...rows.filter(x => x.type === 'blob').map(x => x.path));
          if (!r.headers['x-next-page']) break;
        }
        return out;
      }
    },
    bitbucket: {
      // a branch with a slash is ambiguous in /src/, so it is turned into its commit first
      hash: async b => {
        if (bbHash.has(b)) return bbHash.get(b);
        const r = await get(repo.api + '/refs/branches/' + enc(b), { Accept: 'application/json' });
        const h2 = r.status === 200 ? JSON.parse(r.body.toString('utf8')).target.hash : null;
        bbHash.set(b, h2);
        return h2;
      },
      check: () => get(repo.api, { Accept: 'application/json' }),
      branch: async b => ({ status: (await ops.hash(b)) ? 200 : 404, headers: {}, body: Buffer.alloc(0) }),
      file: async (b, p) => { const hh = await ops.hash(b); return hh ? get(repo.api + '/src/' + hh + '/' + p.split('/').map(enc).join('/')) : { status: 404, body: Buffer.alloc(0), headers: {} }; },
      list: async (b, f) => {
        const hh = await ops.hash(b);
        if (!hh) return [];
        const out = [];
        const walk = async dir => {
          let url = repo.api + '/src/' + hh + '/' + dir.split('/').map(enc).join('/') + '/?pagelen=100';
          while (url) {
            const page = await json(url);
            for (const x of page.values || []) { if (x.type === 'commit_file') out.push(x.path); else if (x.type === 'commit_directory') await walk(x.path); }
            url = page.next || null;
          }
        };
        await walk(f);
        return out;
      }
    }
  }[repo.provider];
  return {
    provider: repo.provider,
    async check() {
      const r = await ops.check();
      if (r.status === 200 && !/text\/html/.test(r.headers['content-type'] || '')) return { ok: true, message: 'the token can read ' + repo.repo };
      return { ok: false, message: explain(r, 'Reading the repository') };
    },
    /** True when the branch exists, false when the host says it does not; other answers are errors. */
    async branchExists(branch) {
      const r = await ops.branch(branch);
      if (r.status === 404) return false;
      if (r.status === 200 && !/text\/html/.test(r.headers['content-type'] || '')) return true;
      throw new Error(explain(r, 'Looking up the branch ' + branch));
    },
    /** Every branch's name. */
    async listBranches() { try { return [...new Set(await listBranches[repo.provider]())].sort(); } catch (e) { return []; } },
    /** The files that differ between two branches: [{ path, kind: added | removed | changed }], or null when it cannot say. */
    async changedFiles(from, to) { try { return await changed[repo.provider](from, to); } catch (e) { return null; } },
    async readFile(branch, p) {
      const r = await ops.file(branch, p);
      if (r.status === 404) return null;
      if (r.status !== 200 || /text\/html/.test(r.headers['content-type'] || '') && !/\.(html|page|component)$/.test(p)) throw new Error(explain(r, 'Reading ' + p));
      return r.body;
    },
    async listFiles(branch, folder) {
      try { return await ops.list(branch, folder); } catch (e) { if (/\(404\)/.test(e.message)) return []; throw e; }
    },
    /** The branch's commit, now - one request; null when it cannot be told (nothing is then kept for it). */
    async headOf(branch) {
      try {
        if (repo.provider === 'bitbucket') return (await ops.hash(branch)) || null;
        if (repo.provider === 'azure') {
          const r = await get(repo.api + '/refs?filter=' + enc('heads/' + branch) + '&api-version=7.1', { Accept: 'application/json' });
          const v = r.status === 200 ? JSON.parse(r.body.toString('utf8')).value || [] : [];
          return (v.find(x => x.name === 'refs/heads/' + branch) || {}).objectId || null;
        }
        const r = await ops.branch(branch);
        if (r.status !== 200) return null;
        const j = JSON.parse(r.body.toString('utf8'));
        return (j.commit && (j.commit.sha || j.commit.id)) || null;
      } catch (e) { return null; }
    },
    /** 6.4: the common ancestor of two branches - its commit - or null when the host cannot say. */
    async mergeBase(a, b) {
      try {
        if (repo.provider === 'azure') {
          const ha = await this.headOf(a), hb = await this.headOf(b);
          if (!ha || !hb) return null;
          for (const v of ['7.1', '7.1-preview.1']) { const j = await okJson(repo.api + '/commits/' + ha + '/mergebases?otherCommitId=' + hb + '&api-version=' + v); if (j) return j.value && j.value[0] ? j.value[0].commitId : null; }
          return null;
        }
        if (repo.provider === 'github') { const j = await okJson(repo.api + '/compare/' + enc(a) + '...' + enc(b) + '?per_page=1'); return j && j.merge_base_commit ? j.merge_base_commit.sha : null; }
        if (repo.provider === 'gitlab') { const j = await okJson(repo.api + '/repository/merge_base?refs[]=' + enc(a) + '&refs[]=' + enc(b)); return j ? j.id : null; }
        const ha = await ops.hash(a), hb = await ops.hash(b);
        if (!ha || !hb) return null;
        const j = await okJson(repo.api + '/merge-base/' + ha + '..' + hb);
        return j ? j.hash : null;
      } catch (e) { return null; }
    },
    /** 6.4: a file as it is at a commit - null where the commit has no such file. */
    async readAt(commit, p) {
      const r = repo.provider === 'azure' ? await get(repo.api + '/items?path=' + enc('/' + p) + '&versionDescriptor.version=' + enc(commit) + '&versionDescriptor.versionType=commit&includeContent=true&$format=octetStream&api-version=7.1', { Accept: 'application/octet-stream' })
        : repo.provider === 'bitbucket' ? await get(repo.api + '/src/' + enc(commit) + '/' + p.split('/').map(enc).join('/'))
          : await ops.file(commit, p);
      if (r.status === 404) return null;
      if (r.status !== 200 || /text\/html/.test(r.headers['content-type'] || '') && !/\.(html|page|component)$/.test(p)) throw new Error(explain(r, 'Reading ' + p + ' at ' + String(commit).slice(0, 8)));
      return r.body;
    },
    /** Every file of the branch, in one listing where the provider has one - null when it cannot be listed. */
    async allFiles(branch) {
      try {
        if (repo.provider === 'github') {
          const r = await get(repo.api + '/git/trees/' + enc(branch) + '?recursive=1', { Accept: 'application/json' });
          if (r.status !== 200) return null;
          const j = JSON.parse(r.body.toString('utf8'));
          // a tree too big for one answer is said so: then it is not used, and files are found as before
          return j.truncated ? null : (j.tree || []).filter(x => x.type === 'blob').map(x => x.path);
        }
        return await ops.list(branch, '');
      } catch (e) { return null; }
    }
  };
}

module.exports = { PROVIDERS, parseRepoUrl, fromCopadoUri, authHeaders, createHost };
