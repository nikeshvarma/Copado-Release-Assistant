'use strict';

/**
 * 6.3: what the side bar draws, worked out from the open promotion's store - moved out of promotionUi.js. The open
 * promotion, the helpers and the extension's context come in through create().
 */
const fs = require('fs');
const path = require('path');
const W = require('../core/copado/promotionWork');

function create(o) {
  let recentCache = null;
  /**
   * 6.0: what the side bar shows - the open promotion's files and counts, its pre-check, the recent ones, the
   * connections - light enough to work out on every change.
   */
  async function sideState() {
    const c = o.h().rc();
    const envs = c.environmentOrgs && typeof c.environmentOrgs === 'object' ? Object.keys(c.environmentOrgs).length : 0;
    const out = { copadoOrg: c.copadoOrg || '', promotion: null, recent: [], connections: { copadoOrg: c.copadoOrg || '', sfPath: c.sfPath || 'sf', repo: null, environments: envs, cli: null } };
    // 6.2: the CLI's version - asked once a session, never waited on here
    try { out.connections.cli = o.h().cliVersionNow ? await Promise.race([o.h().cliVersionNow(), new Promise(r => { const t = setTimeout(() => r(undefined), 30); if (t.unref) t.unref(); })]) : undefined; } catch (e) { out.connections.cli = null; }
    try { const u = c.repoUrl ? new URL(String(c.repoUrl).replace(/^git@([^:]+):/, 'https://$1/')) : null; out.connections.repo = u ? u.host + u.pathname.replace(/\.git$/, '') : null; } catch (e) { /* not an address */ }
    // the recent ones read again at most every 10 seconds - a large promotion's file is not parsed on every change
    if (recentCache && Date.now() - recentCache.at < 10000 && recentCache.open === (o.current() && o.current().s.dir)) out.recent = recentCache.list;
    else try {
      const dir = (await o.h().deps.storageDir('promotions')).fsPath;
      const names = [...new Set(o.ctx().workspaceState.get('cmr.recentPromotions', []).concat(fs.existsSync(dir) ? fs.readdirSync(dir) : []))];
      out.recent = names.map(n => W.store(path.join(dir, n.replace(/[^\w.-]/g, '_'))).load()).filter(Boolean).slice(0, 8).map(st => {
        const fs2 = Object.values(st.files || {});
        return { name: st.name, from: st.from, to: st.to, total: fs2.length, todo: fs2.filter(e => ['review', 'code', 'error'].includes(e.state)).length, done: fs2.filter(e => ['uploaded', 'copado'].includes(e.state)).length };
      });
      recentCache = { at: Date.now(), list: out.recent, open: o.current() && o.current().s.dir };
    } catch (e) { /* nothing yet */ }
    const st = o.current() && o.current().s.load();
    if (!st) return out;
    const files = Object.entries(st.files || {}).map(([rel, e]) => ({ rel, state: e.state === 'copado' || e.kind === 'copado' ? (e.state === 'copado' ? 'copado' : 'copadoOnly') : e.state, note: e.note || '',
      short: e.sameAsTarget ? 'same as target' : e.whole === 'feature' ? 'feature file used' : e.whole === 'target' ? 'target file kept' : e.conflicts ? e.conflicts + ' conflict' + (e.conflicts === 1 ? '' : 's') : '' }));
    const n = k => files.filter(f => k.includes(f.state)).length;
    Object.assign(out, { promotion: st.name, status: st.status || '', from: st.from, to: st.to, files,
      counts: { todo: n(['review', 'code', 'error']), ready: n(['auto', 'resolved']), up: n(['uploaded', 'copado']), copado: n(['copadoOnly']) } });
    const pc = st.precheck;
    if (pc) {
      const fails = (pc.result && pc.result.failures) || [], tests = (pc.result && pc.result.tests) || [];
      const causes = [['Missing in ' + (st.to || 'the destination'), 'database', fails.filter(f => f.cause && !f.cause.outdated).length],
        ['Older version in ' + (st.to || 'the destination'), 'history', fails.filter(f => f.cause && f.cause.outdated).length],
        ['Errors in the code', 'symbol-class', fails.filter(f => !f.cause).length], ['Failed tests', 'beaker', tests.length]].filter(x => x[2]).map(([label, icon, count]) => ({ label, icon, count }));
      out.precheck = { state: pc.state, finishedAt: pc.finishedAt, target: (pc.target && (pc.target.environment || pc.target.alias)) || st.to, phase: pc.phase || '', errors: fails.length + tests.length, causes };
      out.precheckRunning = pc.state === 'running';
    }
    return out;
  }

  return { sideState };
}

module.exports = { create };
