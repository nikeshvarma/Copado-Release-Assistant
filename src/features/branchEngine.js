'use strict';

/**
 * 6.4: engine 2 (cmr.merge.engine = branches) - a promotion's conflicts found from the repository, not from Copado's
 * merge. For each story of the promotion, in Copado's order (by its number), only the files its commits hold - the
 * components the story committed, where its branch changed them since it left the destination's branch. Each file is
 * merged three ways: the common ancestor of the two branches, the destination branch (with the earlier stories' merges),
 * and the story's branch (src/core/merge/threeWay.js).
 *
 * The result goes where Copado's conflict files go, so every other part works as it does - with Copado's conflict
 * winning: a file Copado holds in conflict stays yours to decide, our merge offered on it; a file both changed that
 * Copado merged without a conflict is named, since nothing of it can be uploaded to Copado.
 */
const W = require('../core/copado/promotionWork');
const L = require('../core/copado/lifecycle');
const TW = require('../core/merge/threeWay');

const textOf = b => b == null ? null : Buffer.isBuffer(b) ? b.toString('utf8') : String(b);
const numberOf = name => { const m = /(\d+)\s*$/.exec(String(name || '')); return m ? Number(m[1]) : Infinity; };

async function inTurns(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) await fn(items[i++]); }));
}

/**
 * o: { api, store, host, targetBranch, pattern, promotionId, onNote, parallel }
 * -> { stories, files, merged, conflicts, extra: [{ rel, conflicts, story }], notes }
 */
async function run(o) {
  const say = t => { if (o.onNote) o.onNote(t); };
  if (!o.targetBranch) throw new Error('The destination environment\u2019s branch is not known - the pipeline names none for it.');
  const stories = (await L.promotionStories(o.api, o.promotionId)).slice().sort((a, b) => numberOf(a.name) - numberOf(b.name) || String(a.name).localeCompare(String(b.name)));
  const per = await L.storyComponents(o.api, stories, []);
  // each story: its branch, its common ancestor with the destination, the files of its components it changed
  const work = [];
  for (const s of stories) {
    const fb = await L.featureBranch(o.api, s, o.pattern).catch(() => null);
    const branch = fb ? fb.branch : String(o.pattern || 'feature/{story}').split('{story}').join(s.name);
    const committed = new Set(((per[s.id] || {}).rows || []).map(r => (r.type || r.t) + '\u0000' + W.decodeName(r.name || r.n)));
    const changed = await o.host.changedFiles(branch, o.targetBranch);
    if (!changed) { say(s.name + ': ' + branch + ' could not be compared with ' + o.targetBranch + ' - left out'); continue; }
    const files = changed.map(c => c.path).filter(rel => { const c = W.componentOf(rel); return c && committed.has(c.type + '\u0000' + c.name); });
    const base = files.length ? await o.host.mergeBase(o.targetBranch, branch) : null;
    say(s.name + ': ' + files.length + ' committed file' + (files.length === 1 ? '' : 's') + ' changed on ' + branch + (base ? ', common ancestor ' + String(base).slice(0, 8) : files.length ? ', no common ancestor found' : ''));
    work.push({ story: s.name, branch, base, files });
  }
  const all = [...new Set(work.flatMap(w => w.files))].sort();
  const out = { stories: work.length, files: all.length, merged: 0, conflicts: 0, extra: [], notes: [] };
  const st = o.store.load();
  await inTurns(all, o.parallel || 6, async rel => {
    try {
      let acc = textOf(await o.host.readFile(o.targetBranch, rel));
      let result = null, by = [];
      for (const w of work.filter(x => x.files.includes(rel))) {
        const feature = textOf(await o.host.readFile(w.branch, rel));
        const base = w.base ? textOf(await o.host.readAt(w.base, rel)) : null;
        const r = TW.merge3(rel, base, acc, feature, { ours: o.targetBranch + (by.length ? ' + ' + by.join(', ') : ''), base: 'common ancestor' + (w.base ? ' ' + String(w.base).slice(0, 8) : ''), theirs: w.branch });
        if (r.conflicts) { result = Object.assign(r, { labels: { ours: o.targetBranch, theirs: w.branch }, story: w.story, target: acc, feature, base, later: work.filter(x => x.files.includes(rel) && x !== w && work.indexOf(x) > work.indexOf(w)).map(x => x.story) }); break; }
        acc = r.text; by.push(w.story);
      }
      const e = st.files[rel];
      if (!result) { out.merged++; if (e && ['review', 'code', 'error', 'auto'].includes(e.state)) offer(o.store, rel, e, { text: acc, conflicts: 0 }); return; }
      out.conflicts++;
      if (e) offer(o.store, rel, e, result);
      else out.extra.push({ rel, conflicts: result.conflicts, story: result.story });
    } catch (x) { out.notes.push(rel + ': ' + x.message); }
  });
  const now = o.store.load();
  for (const [rel, e] of Object.entries(st.files)) if (e.engine === 'branches' && now.files[rel]) Object.assign(now.files[rel], { engine: 'branches', labels: e.labels, state: e.state, note: e.note, conflicts: e.conflicts, suggestion: e.suggestion });
  now.engine2 = { at: new Date().toISOString(), target: o.targetBranch, stories: out.stories, files: out.files, merged: out.merged, conflicts: out.conflicts, extra: out.extra, notes: out.notes.slice(0, 50) };
  o.store.save(now);
  return out;
}

/**
 * Our merge on a file Copado holds in conflict - offered, never taken for you: its choices, or a merge to check and
 * accept. A file you resolved, or uploaded, is left as it is.
 */
function offer(store, rel, e, r) {
  if (!['review', 'code', 'error', 'auto'].includes(e.state)) return;
  store.write('resolved', rel, r.text);
  store.write('merged', rel, r.text);
  if (r.target != null) store.write('promotion', rel, r.target);
  if (r.feature != null) store.write('feature', rel, r.feature);
  if (r.base != null) store.write('base', rel, r.base);
  const later = r.later && r.later.length ? '; then ' + r.later.join(', ') + ' (after you resolve this)' : '';
  Object.assign(e, { engine: 'branches', labels: Object.assign({}, e.labels, r.labels || {}), conflicts: r.conflicts, suggestion: !r.conflicts,
    state: r.conflicts ? (W.kindOf(rel) === 'code' ? 'code' : 'review') : 'review',
    note: r.conflicts ? r.conflicts + ' conflict' + (r.conflicts === 1 ? '' : 's') + ' from the branches' + (r.story ? ' (' + r.story + ')' : '') + later
      : 'the branches merge it cleanly \u2013 check it and accept (Copado found a conflict)' });
}

module.exports = { run, numberOf };
