'use strict';

/**
 * The local workspace for one Copado promotion's conflicts.
 *
 *   <dir>/promotion.json         header + each file's state
 *   <dir>/conflicted/<path>      as fetched from Copado, markers and all (never edited)
 *   <dir>/promotion/<path>       the promotion branch side (HEAD)
 *   <dir>/feature/<path>         the story's side
 *   <dir>/base/<path>            the common ancestor, when the markers carry it
 *   <dir>/merged/<path>          the automatic result, for Reset
 *   <dir>/resolved/<path>        the result you upload - the one folder you edit
 *   <dir>/uploads.json           what was written to Copado, batch by batch, for undo
 *
 * File states: auto (resolved automatically) | review (real conflicts to look at)
 * | code (code blocks left for VS Code's buttons) | resolved (accepted here)
 * | uploaded (written to Copado, its name and size checked) | copado (resolved in Copado meanwhile) | error.
 *
 * Plain Node.js; the Copado access and the merge are injected.
 */
const fs = require('fs');
const path = require('path');
const P = require('./promotion');
const X = require('../xml/xmlParser');

const READY = ['auto', 'resolved'];

/**
 * B8: a path from Copado - an attachment's name - is only ever a path inside the store: relative, forward slashes,
 * no "..", no drive letter, no NUL. Returns the path, or null when it is not one.
 */
function safeRel(rel) {
  const r = String(rel == null ? '' : rel);
  if (!r || r.length > 1000 || /[\0\\]/.test(r) || /^[\/]|^[A-Za-z]:/.test(r)) return null;
  const parts = r.split('/');
  if (parts.some(p => p === '' || p === '.' || p === '..')) return null;
  return r;
}

// 6.3: a pre-check's errors beyond this many are kept in their own file
const ERRORS_INLINE = 50;
const errorCache = new Map();
const statKey = f => { try { const s = fs.statSync(f); return s.mtimeMs + ':' + s.size; } catch (e) { return null; } };
function readErrors(f, count) {
  const key = statKey(f), was = errorCache.get(f);
  if (was && was.key === key) return was.list;
  try { const list = JSON.parse(fs.readFileSync(f, 'utf8')); errorCache.set(f, { json: JSON.stringify(list), list, key }); return list; } catch (e) { return []; }
}

function store(dir) {
  const file = (folder, rel) => {
    if (!safeRel(rel)) throw new Error('not a path inside the promotion: ' + JSON.stringify(String(rel)));
    return path.join(dir, folder, ...String(rel).split('/'));
  };
  const self = {
    dir,
    file,
    read: (folder, rel) => { try { return fs.readFileSync(file(folder, rel), 'utf8'); } catch (e) { return null; } },
    write: (folder, rel, text) => { const f = file(folder, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; },
    remove: (folder, rel) => { try { fs.unlinkSync(file(folder, rel)); } catch (e) { /* not there */ } },
    load: () => {
      let st;
      try { st = JSON.parse(fs.readFileSync(path.join(dir, 'promotion.json'), 'utf8')); } catch (e) { return null; }
      // 6.3: a pre-check's errors live in their own file - read again only when it changed
      const r = st && st.precheck && st.precheck.result;
      if (r && r.failuresIn) r.failures = readErrors(path.join(dir, r.failuresIn), r.failureCount);
      return st;
    },
    save: st => {
      fs.mkdirSync(dir, { recursive: true });
      // 6.3: hundreds of errors are not written again with every file you resolve: they go to precheck-errors.json,
      // once, when the pre-check gives them; promotion.json keeps how many and where
      const r = st && st.precheck && st.precheck.result;
      let out = st;
      if (r && Array.isArray(r.failures) && r.failures.length > ERRORS_INLINE) {
        const f = path.join(dir, 'precheck-errors.json'), j = JSON.stringify(r.failures);
        const was = errorCache.get(f);
        if (!was || was.json !== j) { require('./history').writeAtomic(f, j); errorCache.set(f, { json: j, list: r.failures, key: statKey(f) }); }
        out = Object.assign({}, st, { precheck: Object.assign({}, st.precheck, { result: Object.assign({}, r, { failures: undefined, failuresIn: 'precheck-errors.json', failureCount: r.failures.length }) }) });
      }
      require('./history').writeAtomic(path.join(dir, 'promotion.json'), JSON.stringify(out, null, 2));
    }
  };
  return self;
}

/* ------------------------------------------------------------ the automatic pass */

/**
 * Settles the code conflict blocks that need no decision: both sides the same,
 * or (with the common ancestor) only one side changed. Returns the text with
 * only the real conflicts still marked, and how many remain.
 */
function settleCodeBlocks(text) {
  const lines = String(text).split(/(?<=\n)/);
  const out = [];
  let remaining = 0, settled = 0, i = 0;
  while (i < lines.length) {
    if (!/^<{7}( |\r?\n|$)/.test(lines[i])) { out.push(lines[i++]); continue; }
    const block = { open: lines[i++], ours: [], base: null, mid: null, theirs: [], close: null };
    let part = 'ours';
    for (; i < lines.length; i++) {
      const l = lines[i];
      if (part === 'ours' && /^\|{7}( |\r?\n|$)/.test(l)) { part = 'base'; block.base = []; block.baseOpen = l; continue; }
      if ((part === 'ours' || part === 'base') && /^={7}\r?\n?$/.test(l)) { part = 'theirs'; block.mid = l; continue; }
      if (part === 'theirs' && /^>{7}( |\r?\n|$)/.test(l)) { block.close = l; i++; break; }
      block[part].push(l);
    }
    if (!block.close) { out.push(block.open, ...block.ours, ...(block.base ? [block.baseOpen, ...block.base] : []), ...(block.mid ? [block.mid] : []), ...block.theirs); remaining++; break; }
    const o = block.ours.join(''), t = block.theirs.join(''), b = block.base ? block.base.join('') : null;
    let take = null;
    if (o === t) take = o;
    else if (b != null && o === b) take = t;
    else if (b != null && t === b) take = o;
    if (take != null) { out.push(take); settled++; } else { out.push(block.open, ...block.ours, ...(block.base ? [block.baseOpen, ...block.base] : []), block.mid, ...block.theirs, block.close); remaining++; }
  }
  return { text: out.join(''), remaining, settled };
}

/**
 * One conflicted file -> what to show and what to upload. merge(ours, theirs, base)
 * returns { ok, mergedText, conflicts } for metadata XML.
 */
/**
 * The first pass over a conflict file. With auto on (cmr.promotion.autoResolve),
 * what needs no decision is resolved: state 'auto', ready to upload. With it
 * off - the default - nothing is: a clean XML merge is only a suggestion to
 * review and accept (state 'review', suggestion), and code keeps every
 * conflict block for you to decide.
 */
async function autoResolve(rel, conflictedText, auto) {
  const r = await autoResolveBy(rel, conflictedText, auto);
  return Object.assign(r, { rules: RULES });
}
async function autoResolveBy(rel, conflictedText, auto) {
  const on = auto !== false;
  // B4.1: neither code nor XML - text or binary - resolved in Copado: never merged here, never uploaded from here
  if (kindOf(rel) === 'copado') return { kind: 'copado', state: 'copadoOnly', conflicts: 0, suggestion: false, note: 'resolve it in Copado \u2013 not merged here' };
  const parts = P.splitConflicts(conflictedText);
  if (!parts.ok) return { state: 'error', note: parts.reason, kind: 'code' };
  const meta = { blocks: parts.blocks, labels: parts.labels, hasBase: parts.base != null };
  if (!parts.blocks) return Object.assign(meta, on ? { state: 'auto', note: 'no conflict markers' } : { state: 'review', suggestion: true, note: 'no conflict markers - check it and accept' },
    { kind: kindOf(rel), sides: parts, merged: conflictedText });
  if (kindOf(rel) === 'xml') {
    // never a merge of ours: the two sides were rebuilt from Copado's file, each holding git's merge already.
    // Files whose entries add up - the target's entries kept, the feature's added; every other one, its conflicts yours
    const type = (/<([A-Za-z][\w]*)[\s>]/.exec(String(conflictedText).replace(/<\?[\s\S]*?\?>|<!--[\s\S]*?-->/g, '')) || [])[1] || null;
    const u = require('../merge/mergeStart').ADDITIVE.has(type) ? require('../merge/unionMerge').resolve(conflictedText, type) : null;
    // the target kept, the feature added - a change granting less never taken for you, whatever the setting
    // F3: the two sides as the join saw them - in Salesforce's order - so the panes line up entry by entry
    const sorted = u && u.ok && u.sides ? Object.assign({}, parts, u.sides) : parts;
    if (u && u.ok && u.narrowed) return Object.assign(meta, { kind: 'xml', union: true, sides: sorted, merged: conflictedText, conflicts: u.narrowed, state: 'review', suggestion: false,
      changes: changesIn(u.text, type),
      note: choicesNote(u.narrowed - (u.values || 0) - (u.removedByFeature || 0), u.values || 0, u.removedByFeature || 0) });
    if (u && u.ok && sameAsTarget(u.text, sorted) && !removedByFeature(sorted)) return Object.assign(meta, { kind: 'xml', sides: sorted, merged: sorted.ours, conflicts: 0,
      state: 'auto', suggestion: false, sameAsTarget: true, union: true, note: SAME });
    // 6.4.1: nothing of the feature's that the target does not hold - only a duplicate taken out: said so, not "added"
    const dups = u && u.ok ? (u.removedDups || []).length : 0;
    if (u && u.ok && dups && featureWithin(sorted.theirs, sorted.ours)) return Object.assign(meta, { kind: 'xml', union: true, sides: sorted, merged: u.text, conflicts: 0,
      state: on ? 'auto' : 'review', suggestion: !on, note: 'nothing from the feature the target lacks \u2013 ' + dups + ' duplicate entr' + (dups === 1 ? 'y' : 'ies') + ' of the target taken out' + (on ? '' : '; check it and accept') });
    if (u && u.ok) return Object.assign(meta, { kind: 'xml', union: true, sides: sorted, merged: u.text, conflicts: 0,
      state: on ? 'auto' : 'review', suggestion: !on, note: on ? 'resolved: the target kept, the feature added' : 'the target kept, the feature added - review it and accept' });
    // F1: every block the target's version - the same, or only the target changed it since the common ancestor
    if (blocksAreTarget(conflictedText)) return Object.assign(meta, { kind: 'xml', sides: parts, merged: parts.ours, conflicts: 0, state: 'auto', suggestion: false, sameAsTarget: true, union: !!u, note: SAME });
    const FP = require('../merge/flowPositions'), moved = type === 'Flow' ? require('../merge/codeMerge').fromConflictFile(conflictedText).conflicts.filter(c => FP.onlyPositions(c.target, c.feature)).length : 0;
    if (moved && moved === parts.blocks && on) return Object.assign(meta, { kind: 'xml', sides: parts, merged: FP.apply(require('../merge/codeMerge').fromConflictFile(conflictedText)).text, conflicts: 0, state: 'auto', suggestion: false, note: 'only canvas positions: the feature\u2019s' });
    if (moved) return Object.assign(meta, { kind: 'xml', sides: parts, merged: conflictedText, conflicts: parts.blocks - moved, state: 'review', suggestion: false,
      note: (parts.blocks - moved ? (parts.blocks - moved) + ' conflict' + (parts.blocks - moved === 1 ? '' : 's') + ' to resolve; ' : '') + moved + ' only moving the canvas: the feature\u2019s' });
    // 6.4: one choice per element - Copado's blocks cut again, element by element, by the metadata's keys; with the
    // common ancestor when Copado's file carries it. Used only when taking every choice one way gives that side back.
    // Copado's conflict wins: where the ancestor would settle every block, Copado's blocks stay - nothing decided for you
    const per = !u ? perElement(parts, type) : null;
    // and only where it leaves less to read than Copado's blocks did - fewer lines inside the choices
    if (per && per.conflicts && linesInBlocks(per.text) < linesInBlocks(conflictedText)) return Object.assign(meta, { kind: 'xml', sides: parts, merged: per.text, conflicts: per.conflicts, perElement: true, state: 'review', suggestion: false,
      changes: changesIn(conflictedText, type),
      note: per.conflicts + ' choice' + (per.conflicts === 1 ? '' : 's') + ', one per element' });
    return Object.assign(meta, { kind: 'xml', sides: parts, merged: conflictedText, conflicts: parts.blocks, state: 'review', suggestion: false,
      changes: changesIn(conflictedText, type),
      note: parts.blocks + ' conflict' + (parts.blocks === 1 ? '' : 's') + ' to resolve' + (u ? ' (' + u.reason + ')' : '') });
  }
  // F1: every block the target's version: ready, whatever the setting
  if (blocksAreTarget(conflictedText)) return Object.assign(meta, { kind: 'code', sides: parts, merged: parts.ours, conflicts: 0, state: 'auto', sameAsTarget: true, note: SAME });
  // with auto off, every block stays for you to decide
  const s = on ? settleCodeBlocks(conflictedText) : { text: conflictedText, remaining: parts.blocks, settled: 0 };
  return Object.assign(meta, { kind: 'code', sides: parts, merged: s.text, conflicts: s.remaining,
    state: s.remaining ? 'code' : 'auto',
    note: (meta.note ? meta.note + '; ' : '') + (s.remaining ? s.remaining + ' block' + (s.remaining === 1 ? '' : 's') + ' to resolve' + (s.settled ? ', ' + s.settled + ' settled' : '') : 'every block settled automatically') });
}


/**
 * 6.4: Copado's file as one choice per element: the target's and the feature's sides merged again, element by element
 * (src/core/merge/threeWay.js) - with Copado's common ancestor when its file has one. Null unless the result holds both
 * sides whole: every choice taken the target's way gives the target's side, the feature's way the feature's elements.
 */
function perElement(parts, type) {
  const TW = require('../merge/threeWay');
  let r;
  try { r = TW.mergeXml(parts.base, parts.ours, parts.theirs, parts.labels || {}, type); } catch (e) { return null; }
  if (!r) return null;
  if (parts.base == null) {
    // 6.4.1: line for line, indentation and all - not only the same elements: the cut never reformats the file
    const lines = t => String(t).replace(/\r\n/g, '\n').split('\n').map(l => l.replace(/\s+$/, '')).filter(Boolean).join('\n');
    if (lines(TW.takeAll(r.text, 'ours')) !== lines(parts.ours)) return null;
    if (!sameElements(TW.takeAll(r.text, 'theirs'), parts.theirs)) return null;
  }
  return r;
}
/** True when every entry of the feature's side is in the target's side, as it is there. */
function featureWithin(feature, target) {
  const X = require('../xml/xmlParser'), TW = require('../merge/threeWay');
  const of = t => { const d = X.parse(String(t)); return d.root ? (d.root.children || []).filter(c => c.type === 'element').map(c => TW.canon(d.src.slice(c.start, c.end))) : null; };
  const f = of(feature), t = of(target);
  if (!f || !t) return false;
  const have = new Set(t);
  return f.every(x => have.has(x));
}
/** How many lines a conflict file holds inside its blocks - what there is to read before choosing. */
function linesInBlocks(text) {
  let n = 0, inside = false;
  for (const l of String(text).split('\n')) {
    if (/^<{7}( |$)/.test(l)) { inside = true; continue; }
    if (/^>{7}( |$)/.test(l)) { inside = false; continue; }
    if (inside && !/^(={7}|\|{7})( |$)/.test(l)) n++;
  }
  return n;
}
/** The same elements, in whatever order: what the feature's way of a per-element file holds against the feature's side. */
function sameElements(a, b) {
  const X = require('../xml/xmlParser'), TW = require('../merge/threeWay');
  const of = t => { const d = X.parse(String(t)); return d.root ? (d.root.children || []).filter(c => c.type === 'element').map(c => TW.canon(d.src.slice(c.start, c.end))).sort().join('\u0000') : null; };
  const x = of(a), y = of(b);
  return x != null && x === y;
}

/* ------------------------------------------------------------ F1: the same as the target */

const SAME = 'same as the target \u2013 nothing from the feature to add';
// the same whatever its spacing (B2.5), and whatever the line endings
const canonText = t => String(t == null ? '' : t).replace(/\r\n/g, '\n').replace(/\s+/g, ' ').replace(/\s*(<[^>]*>)\s*/g, '$1').trim();
/** True when the joined result says no more than the target does. */
function sameAsTarget(result, parts) { return canonText(result) === canonText(parts.ours); }
/**
 * True when the common ancestor shows the feature took out something the target still has: an entry the base and the
 * target hold, the feature not. Then the file is never "the same as the target" - the removal is a choice (B2).
 */
function removedByFeature(parts) {
  if (parts.base == null) return false;
  const entries = t => { const d = X.parse(String(t)); return d.root ? new Set(X.elements(d.root).map(e => canonText(String(t).slice(e.start, e.end)))) : new Set(); };
  const base = entries(parts.base), ours = entries(parts.ours), theirs = entries(parts.theirs);
  for (const e of base) if (ours.has(e) && !theirs.has(e)) return true;
  return false;
}
/** True when every conflict block's result is the target's own lines: both versions the same, or only the target changed it since the base. */
function blocksAreTarget(text) {
  const lines = String(text).split(/(?<=\n)/);
  let i = 0, any = false;
  while (i < lines.length) {
    if (!/^<{7}( |\r?\n|$)/.test(lines[i])) { i++; continue; }
    any = true;
    const b = { ours: [], base: null, theirs: [] };
    let part = 'ours', closed = false;
    for (i++; i < lines.length; i++) {
      const l = lines[i];
      if (part === 'ours' && /^\|{7}( |\r?\n|$)/.test(l)) { part = 'base'; b.base = []; continue; }
      if ((part === 'ours' || part === 'base') && /^={7}\r?\n?$/.test(l)) { part = 'theirs'; continue; }
      if (part === 'theirs' && /^>{7}( |\r?\n|$)/.test(l)) { closed = true; i++; break; }
      b[part].push(l);
    }
    if (!closed) return false;
    const o = canonText(b.ours.join('')), t = canonText(b.theirs.join(''));
    if (o === t) continue;
    if (b.base != null && t === canonText(b.base.join(''))) continue;
    return false;
  }
  return any;
}

/* ------------------------------------------------------------ F2: one side, whole */

/** Whether a file is joined entry by entry - a permission set, profile, labels, translations - by its root element. */
function isUnion(rel, text) {
  if (!/\.xml$/i.test(String(rel))) return false;
  const type = (/<([A-Za-z][\w]*)[\s>]/.exec(String(text || '').replace(/<\?[\s\S]*?\?>|<!--[\s\S]*?-->/g, '')) || [])[1] || null;
  return !!type && require('../merge/mergeStart').ADDITIVE.has(type);
}
/**
 * What taking one side of Copado's conflict file whole leaves out of the other: per conflict, what it is about and how
 * many lines of the other side go. side: 'feature' | 'target'.
 */
function wholeFileLoss(conflictedText, side) {
  const type = (/<([A-Za-z][\w]*)[\s>]/.exec(String(conflictedText || '').replace(/<\?[\s\S]*?\?>|<!--[\s\S]*?-->/g, '')) || [])[1] || null;
  const UM = require('../merge/unionMerge');
  const count = t => String(t || '').split('\n').filter(l => l.trim()).length;
  return require('../merge/codeMerge').fromConflictFile(String(conflictedText || '')).conflicts.map((c, i) => {
    const lost = side === 'feature' ? c.target : c.feature;
    return { about: c.about || (type ? UM.explainChange(c.target, c.feature, type) : null) || 'conflict ' + (i + 1), lines: count(lost) };
  });
}

function kindOf(rel) { return /\.xml$/i.test(rel) ? 'xml' : isCode(rel) ? 'code' : 'copado'; }
/** What a joined file leaves to choose, in words: access the feature narrows (B2.7, B2.8), values both changed (B2.10). */
function choicesNote(access, values, removed) {
  const n = (k, w) => k + ' ' + w + (k === 1 ? '' : 's');
  const parts = [];
  // B2: the common ancestor shows the feature took these out - keep them or remove them
  if (removed) parts.push(n(removed, 'entry') .replace(/entrys$/, 'entries') + ' the feature took out - keep or remove');
  if (access) parts.push(n(access, 'access change') + ' to choose - the feature grants less there');
  if (values) parts.push(n(values, 'label or translation') + ' with a different value in the target and the feature - choose one');
  return parts.join('; ') + '; the rest joined';
}
/** Each conflict left in a metadata file, in plain words - what the two versions set - for the page; at most 20. */
function changesIn(text, type) {
  // read as the editor reads it - its blocks slid to whole elements, each said in words there
  const UM = require('../merge/unionMerge'), cs = require('../merge/codeMerge').fromConflictFile(text).conflicts;
  return cs.map(c => c.about || UM.explainChange(c.target, c.feature, type)).filter(Boolean).slice(0, 20);
}
// B1: what the merge editor reads as code - everything else that is not XML is resolved in Copado (B4.1)
const CODE_EXT = new Set(['.cls', '.trigger', '.js', '.css', '.html', '.page', '.component', '.cmp', '.app', '.evt', '.intf', '.design', '.auradoc', '.tokens']);
function isCode(rel) { const m = /(\.[a-z]+)$/i.exec(String(rel)); return !!m && CODE_EXT.has(m[1].toLowerCase()); }
// the rules a result was worked out by - a result by older rules is worked out again, if you have not touched it (D7)
const RULES = 8;   // 7: F1, the same as the target is ready; 8: F3 sorted sides, B1 layout assignments, B2 removals
// A7: a conflict with nothing in its place though both its versions have lines - neither version saved: a gap
function gapsIn(rel, conflictedText, text) {
  const CM = require('../merge/codeMerge');
  let base = conflictedText;
  if (/\.xml$/i.test(rel)) {
    const type = (/<([A-Za-z][\w]*)[\s>]/.exec(String(conflictedText).replace(/<\?[\s\S]*?\?>|<!--[\s\S]*?-->/g, '')) || [])[1] || null;
    if (require('../merge/mergeStart').ADDITIVE.has(type)) { const u = require('../merge/unionMerge').resolve(conflictedText, type); if (u.ok) { if (!u.narrowed) return 0; base = u.text; } }
  }
  const g = CM.fromConflictFile(base), lines = t => String(t || '').split('\n').filter(l => l.trim()).length;
  const rows = CM.marks({ text, conflicts: g.conflicts, language: null }).rows;
  return rows.filter(r => { const c = g.conflicts.find(x => x.id === r.id); return r.needs && c && lines(c.target) && lines(c.feature); }).length;
}

/* ------------------------------------------------------------ fetch and refresh */

/**
 * Brings the local workspace up to date with Copado: new or changed conflict
 * files are downloaded (in parallel) and passed through the automatic pass;
 * files resolved in Copado meanwhile are marked and never overwritten; your
 * local resolutions of unchanged files are kept.
 */
async function sync(api, s, promotion, opts) {
  const o = opts || {};
  const st = s.load() || { files: {} };
  Object.assign(st, { id: promotion.id, name: promotion.name, status: promotion.status || st.status, from: promotion.from, to: promotion.to,
    fromId: promotion.fromId, toId: promotion.toId, copadoOrg: o.copadoOrg || st.copadoOrg, syncedAt: new Date().toISOString() });
  const atts = await api.query("SELECT Id, Name, BodyLength, LastModifiedDate FROM Attachment WHERE ParentId = '" + String(promotion.id).replace(/[^A-Za-z0-9]/g, '') +
    "' ORDER BY LastModifiedDate DESC");
  // B10: what Copado holds, kept - checked again when the promotion opens from this machine
  st.copadoSig = Object.assign({}, st.copadoSig || {}, signatureOf(atts));
  const seen = new Set();
  const fetch = [];
  // the same file in conflict for more than one story: one conflict file is kept here (the newest), the others named so nobody misses them
  const storiesOf = new Map();
  for (const a of atts) { const n = P.parseConflictName(a.Name); if (n && n.story) (storiesOf.get(n.path) || storiesOf.set(n.path, new Set()).get(n.path)).add(n.story); }
  for (const a of atts) {
    const n = P.parseConflictName(a.Name);
    if (!n || seen.has(n.path)) continue;
    // B8: a name whose path would leave the promotion's folder is never written - said once, in the promotion's log
    if (!safeRel(n.path)) { seen.add(n.path); logEvent(st, 'fetch', 'Skipped a conflict file with a path outside the project', a.Name); continue; }
    seen.add(n.path);
    const e = st.files[n.path] || {};
    if (n.resolved) {
      if (e.revising && e.attachmentId === a.Id) continue;
      if (!(e.state === 'uploaded' && e.attachmentId === a.Id)) st.files[n.path] = Object.assign(e, { attachmentId: a.Id, attachmentName: a.Name, story: n.story, modified: a.LastModifiedDate, state: 'copado', note: 'resolved in Copado' });
      continue;
    }
    // unchanged in Copado: kept - unless untouched by you and worked out by older rules (D7)
    const yours = e.state === 'resolved' || e.state === 'uploaded' || e.revising;
    if (e.attachmentId === a.Id && e.modified === a.LastModifiedDate && e.state && e.state !== 'copado' && e.state !== 'error' && (yours || e.rules === RULES)) continue;
    fetch.push({ a, n, previous: e });
  }
  const results = await Promise.all(fetch.map(async ({ a, n, previous }) => {
    const text = (await api.download('Attachment', a.Id)).toString('utf8');
    // the large ones in a worker thread, so VS Code never waits on a 100,000-line join
    const r = await require('./resolvePool').autoResolve(n.path, text, o.autoResolve);
    s.write('conflicted', n.path, text);
    if (r.sides) {
      s.write('promotion', n.path, r.sides.ours);
      s.write('feature', n.path, r.sides.theirs);
      if (r.sides.base != null) s.write('base', n.path, r.sides.base); else s.remove('base', n.path);
    }
    if (r.merged != null) s.write('merged', n.path, r.merged);
    // a resolution you made for an older version is kept beside the new one
    const mine = s.read('resolved', n.path);
    if (mine != null && previous.state === 'resolved') s.write('resolved', n.path + '.mine', mine);
    s.write('resolved', n.path, r.merged != null ? r.merged : text);
    st.files[n.path] = { attachmentId: a.Id, attachmentName: a.Name, story: n.story, modified: a.LastModifiedDate, kind: r.kind, state: r.state, rules: r.rules,
      blocks: r.blocks || 0, conflicts: r.conflicts || 0, autoState: r.state, suggestion: !!r.suggestion, labels: r.labels, hasBase: !!r.hasBase, changes: r.changes && r.changes.length ? r.changes : undefined, sameAsTarget: r.sameAsTarget ? true : undefined, perElement: r.perElement ? true : undefined,
      note: (previous.state === 'resolved' ? 'changed in Copado - fetched again; your earlier resolution is in resolved/' + n.path + '.mine. ' : '') + (r.note || '') };
    return n.path;
  }));
  // resolved automatically by an earlier run, with auto now off: back to you, as a suggestion
  let returned = 0;
  if (o.autoResolve === false) {
    for (const e of Object.values(st.files)) {
      // F1: the same as the target stays ready - there is nothing in it to review
      if (e.state !== 'auto' || e.sameAsTarget) continue;
      Object.assign(e, { state: 'review', suggestion: true, note: 'resolved automatically before - now a suggestion: review it and accept' });
      returned++;
    }
  }
  for (const [rel, e] of Object.entries(st.files)) {
    const others = [...(storiesOf.get(rel) || [])].filter(x => x !== e.story);
    if (others.length) e.otherStories = others.sort(); else delete e.otherStories;
  }
  s.save(st);
  return { state: st, fetched: results.length, returned };
}

/* ------------------------------------------------------------ checks and upload */

/**
 * The checks a resolved file must pass before it goes to Copado: no markers;
 * for metadata, valid XML of the same type as the promotion side, no duplicate
 * entries and no deploy-breaking rule errors.
 */
const isXmlFile = (rel, entry) => (entry && entry.kind === 'xml') || /\.xml$/i.test(String(rel));
const lineOf = (text, offset) => String(text).slice(0, Math.max(0, offset)).split('\n').length;

/**
 * Whether XML is well-formed the way the Metadata API reads it: every element
 * closed by its own end tag, one root element, nothing after it. The parser
 * is the editor's - tolerant, so it reports problems instead of throwing -
 * and every one it reports counts here. Returns null, or the problem with
 * its line.
 */
function wellFormed(text, X) {
  let doc;
  try { doc = X.parse(text); } catch (e) { return 'not valid XML: ' + e.message; }
  if (!doc.root) return 'not valid XML: no root element';
  if (doc.errors && doc.errors.length) {
    const e = doc.errors[0];
    return 'not valid XML: ' + e.message + ' (line ' + lineOf(text, e.offset) + ')' + (doc.errors.length > 1 ? ' (+' + (doc.errors.length - 1) + ' more)' : '');
  }
  const els = (doc.doc && doc.doc.children || []).filter(n => n.type === doc.root.type && n.name);
  if (els.length > 1) return 'not valid XML: a second root element <' + els[1].name + '> (line ' + lineOf(text, els[1].start) + ')';
  const after = doc.root.end > 0 ? String(text).slice(doc.root.end).replace(/<!--[\s\S]*?-->/g, '').trim() : '';
  if (after) return 'not valid XML: text after </' + doc.root.name + '> (line ' + lineOf(text, doc.root.end + String(text).slice(doc.root.end).search(/\S/)) + ')';
  return null;
}

function gates(s, rel, entry, libs) {
  // B4.1: resolved in Copado - never uploaded from here
  if (kindOf(rel) === 'copado' || (entry && entry.kind === 'copado')) return { ok: false, reason: 'resolved in Copado, not here' };
  const text = s.read('resolved', rel);
  if (text == null) return { ok: false, reason: 'no resolved file' };
  if (P.hasMarkers(text)) return { ok: false, reason: 'conflict markers left' };
  // A7: never a file with a conflict unresolved - neither of its versions in it
  const conflicted = s.read('conflicted', rel);
  const gaps = conflicted && P.hasMarkers(conflicted) ? gapsIn(rel, conflicted, text) : 0;
  if (gaps) return { ok: false, reason: gaps + (gaps === 1 ? ' conflict' : ' conflicts') + ' not resolved \u2013 neither version in the file' };
  // decided by the file, not by how it was merged: an XML file merged as text is still XML to Salesforce
  if (isXmlFile(rel, entry)) {
    const bad = wellFormed(text, libs.X);
    if (bad) return { ok: false, reason: bad };
    const doc = libs.X.parse(text);
    const side = s.read('promotion', rel);
    let want = null;
    try { want = side ? libs.X.parse(side).root.name : null; } catch (e) { want = null; }
    if (want && doc.root.name !== want) return { ok: false, reason: 'a <' + doc.root.name + '>, not a <' + want + '>' };
    const errs = libs.rules.check(doc, {}).filter(v => v.severity === 'error');
    if (errs.length) return { ok: false, reason: errs[0].message + (errs.length > 1 ? ' (+' + (errs.length - 1) + ' more)' : '') };
    // B3.4: duplicate entries do not hold a file back - they are said, before it is uploaded
    const dups = libs.duplicates.findDuplicates(doc, {}).filter(d => d.severity !== 'info');
    if (dups.length) return { ok: true, text, warn: dups.length + ' duplicate entr' + (dups.length === 1 ? 'y' : 'ies') };
  }
  return { ok: true, text };
}

/**
 * Resolutions already in Copado that would fail a deployment: XML that is not
 * well-formed. Checks what was uploaded (or, for older uploads, the resolved
 * file). Returns [{ rel, reason }].
 */
function uploadedHealth(s, st, libs) {
  const out = [];
  for (const [rel, e] of Object.entries(st.files || {})) {
    if (!['uploaded', 'copado'].includes(e.state) || !isXmlFile(rel, e)) continue;
    const text = s.read('uploaded', rel) != null ? s.read('uploaded', rel) : e.state === 'uploaded' ? s.read('resolved', rel) : null;
    if (text == null) continue;
    const bad = P.hasMarkers(text) ? 'conflict markers left' : wellFormed(text, libs.X);
    if (bad) out.push({ rel, reason: bad });
  }
  return out;
}

/**
 * Starts changing a resolution that is already in Copado - after a
 * validation failed on it, say. What Copado holds now is fetched into the
 * resolved file to edit, and remembered: uploading replaces it only if
 * Copado still holds exactly that.
 */
async function startRevision(api, s, rel) {
  const st = s.load();
  const e = st.files[rel];
  if (!e) throw new Error('no such file in the promotion');
  if (!['uploaded', 'copado'].includes(e.state)) throw new Error('it is not in Copado yet - resolve it as usual');
  const fresh = (await api.query("SELECT Id, Name, LastModifiedDate FROM Attachment WHERE Id = '" + String(e.attachmentId).replace(/[^A-Za-z0-9]/g, '') + "'"))[0];
  if (!fresh) throw new Error('the attachment is gone from the promotion');
  const body = Buffer.from(await api.download('Attachment', fresh.Id)).toString('utf8');
  const mine = e.state === 'uploaded' ? s.read('uploaded', rel) : null;
  s.write('uploaded', rel, body);
  s.write('resolved', rel, body);
  e.revising = { from: e.state, since: new Date().toISOString(), expectSha: P.textSha(body), name: fresh.Name, modified: fresh.LastModifiedDate };
  Object.assign(e, { state: 'resolved', note: 'editing again - uploading replaces the resolution in Copado' + (mine != null && mine !== body ? ' (it changed in Copado since your upload; this is the version there now)' : '') });
  s.save(st);
  return { rel, changedInCopado: mine != null && mine !== body };
}

/** Puts a resolution being edited again back as it is in Copado. */
function cancelRevision(s, rel) {
  const st = s.load();
  const e = st.files[rel];
  if (!e || !e.revising) return false;
  const was = s.read('uploaded', rel);
  if (was != null) s.write('resolved', rel, was);
  Object.assign(e, { state: e.revising.from, note: e.revising.from === 'copado' ? 'resolved in Copado' : 'uploaded' });
  delete e.revising;
  s.save(st);
  return true;
}

/** The files ready to upload, and those held back by a check. */
function readyFiles(s, st, libs) {
  const ready = [], held = [];
  for (const [rel, e] of Object.entries(st.files)) {
    if (!READY.includes(e.state)) continue;
    const g = gates(s, rel, e, libs);
    if (g.ok) ready.push({ rel, entry: e, text: g.text, warn: g.warn || null }); else held.push({ rel, reason: g.reason });
  }
  return { ready, held };
}

/**
 * Uploads every ready file - opts.atOnce at a time, one after another by default, so large files never go up
 * together - each as Copado's editor would, all checked by name and size in one query at the end, recording the batch for undo. Returns { uploaded, failed, batch }.
 */
/**
 * D24: your changes to what the pre-check validates - kept with the promotion, applied on top every run:
 * precheck/changes.json { files: { rel: 'added' | 'edited' }, removed: [rel] }, your files in precheck/files, and for
 * an edited one the version it started from in precheck/base.
 */
function changesDir(s) { return path.join(s.dir, 'precheck'); }
function changes(s) {
  try { const c = JSON.parse(fs.readFileSync(path.join(changesDir(s), 'changes.json'), 'utf8')); return { files: c.files || {}, removed: c.removed || [] }; } catch (e) { return { files: {}, removed: [] }; }
}
function saveChanges(s, c) { fs.mkdirSync(changesDir(s), { recursive: true }); fs.writeFileSync(path.join(changesDir(s), 'changes.json'), JSON.stringify(c, null, 2)); }
const changeFile = (s, folder, rel) => path.join(changesDir(s), folder, ...rel.split('/'));
/** For the run: your files on top, those removed taken out. */
function changesFor(s) {
  const c = changes(s);
  return { files: Object.entries(c.files).map(([rel, kind]) => ({ rel, kind, file: changeFile(s, 'files', rel) })).filter(f => fs.existsSync(f.file)), removed: c.removed.slice() };
}

/** Each item through fn, so many at a time: the next starts when one ends. */
async function inTurns(items, n, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) await fn(items[next++]); }));
}

/** D18: a union type's file opens in the custom editor; with the default, every other file in VS Code's own. */
const UNION_ROOT = /<([A-Za-z][\w]*)[\s>]/;
function opensInVsCode(rel, conflictedText, choice) {
  // 6.5: VS Code's own editor for everything, when the setting says so
  if (choice === 'vscode') return true;
  if (choice === 'allFiles') return false;
  if (!/\.xml$/i.test(rel)) return true;
  const type = (UNION_ROOT.exec(String(conflictedText || '').replace(/<\?[\s\S]*?\?>|<!--[\s\S]*?-->/g, '')) || [])[1] || null;
  return !require('../merge/mergeStart').ADDITIVE.has(type);
}

async function uploadAll(api, s, list, opts) {
  const st = s.load();
  const batch = { id: 'b' + Date.now().toString(36), when: new Date().toISOString(), promotion: { id: st.id, name: st.name }, copadoOrg: st.copadoOrg, files: [] };
  const failed = [];
  // each file confirmed in Copado is saved at once: a later failure - another file, the status, a crash - never loses it
  const keep = () => { s.save(st); writeLog(s, batch); };
  // 6.0: several at once - cmr.upload.parallel, 5 by default, up to 10: well under the org's 25 long-running requests
  const atOnce = Math.max(1, Math.min(10, Math.floor((opts && opts.atOnce) || 1)));
  // every file's attachment as Copado has it now, in one query - not one per file
  let current = null;
  try { current = await P.currentAttachments(api, list.filter(x => !x.entry.revising).map(x => x.entry.attachmentId)); } catch (e) { current = null; }
  const freshOf = id => { if (!current) return undefined; const r = current.get(id) || [...current.values()].find(y => String(y.Id).slice(0, 15) === String(id).slice(0, 15)); return r || undefined; };   // not in the answer: asked on its own
  // 6.1: how far it is, file by file - for the page's progress
  const total = list.length, totalBytes = list.reduce((n, x) => n + Buffer.byteLength(String(x.text)), 0), going = new Set();
  let doneBytes = 0;
  const say = () => { if (opts && opts.onProgress) try { opts.onProgress({ total, totalBytes, doneBytes, uploaded: batch.files.length, failed: failed.slice(), going: [...going] }); } catch (e) { /* the page */ } };
  say();
  await inTurns(list, atOnce, async x => {
    going.add(x.rel); say();
    try {
      const rev = x.entry.revising;
      const fresh = freshOf(x.entry.attachmentId);
      const r = rev ? await P.reviseResolution(api, { id: x.entry.attachmentId, expectSha: rev.expectSha, modified: rev.modified }, x.text)
        : await P.uploadResolution(api, { id: x.entry.attachmentId, name: x.entry.attachmentName, modified: x.entry.modified }, x.text, fresh === undefined ? undefined : { fresh });
      batch.files.push(Object.assign({ path: x.rel, id: r.id, previousName: r.previousName, name: r.name, bytes: r.bytes }, rev ? { revised: true, previousBody: r.previousBody, previousState: rev.from } : {}));
      s.write('uploaded', x.rel, x.text);
      const e = st.files[x.rel];
      delete e.revising;
      Object.assign(e, { state: 'uploaded', uploadedName: r.name, uploadedAt: new Date().toISOString(), attachmentName: r.name, uploadedSha: P.sha(x.text),
        note: rev ? 'replaced in Copado' : 'uploaded', revisions: (e.revisions || 0) + (rev ? 1 : 0) });
      keep();
    } catch (e) {
      failed.push({ rel: x.rel, reason: e.message });
    }
    going.delete(x.rel); doneBytes += Buffer.byteLength(String(x.text)); say();
  });
  // 6.0: confirmed in one query for all of them - each attachment's name and size against what was sent; a file that does
  // not match goes back to you, its reason said
  try {
    const off = await P.confirmUploads(api, batch.files.map(f => ({ id: f.id, name: f.name, bytes: f.bytes, path: f.path })));
    for (const x of off) {
      const e = st.files[x.path];
      if (e) Object.assign(e, { state: 'error', note: 'uploaded, but ' + x.reason + ' \u2013 Refresh, then upload it again' });
      failed.push({ rel: x.path, reason: x.reason });
    }
    if (off.length) keep();
  } catch (e) { /* the upload itself answered; the check is a second look */ }
  // a revision changes a resolution already counted: the status question is only for first uploads
  let statusError = null;
  if (batch.files.length && opts && opts.status && !batch.files.some(f => f.revised)) {
    try {
      const change = await P.markConflictsResolved(api, st.id);
      if (change.to) batch.statusChange = { from: change.from, to: change.to };
    } catch (e) { statusError = e.message; }
  }
  if (batch.files.length) keep(); else s.save(st);
  return { uploaded: batch.files, failed, batch, statusError };
}

/** Adds the batch to uploads.json, or brings its entry there up to date. */
function writeLog(s, batch) {
  const f = path.join(s.dir, 'uploads.json');
  let log = [];
  try { log = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { /* first */ }
  const at = log.findIndex(b => b.id === batch.id);
  if (at >= 0) log[at] = batch; else log.push(batch);
  require('./history').writeAtomic(f, JSON.stringify(log, null, 2));
}

/** The most recent batch not yet undone. */
function lastBatch(s) {
  try { return [...JSON.parse(fs.readFileSync(path.join(s.dir, 'uploads.json'), 'utf8'))].reverse().find(b => !b.undone) || null; } catch (e) { return null; }
}

/**
 * Puts a batch back: every attachment to its conflict name and content, the
 * status if it is still ours. Each file is tried on its own: those put back are
 * marked restored in the batch, and the batch counts as undone only when every
 * file is - so undoing again retries just the rest. Returns { restored, failed }.
 */
async function undoBatch(api, s, batch) {
  const st = s.load();
  const todo = batch.files.filter(f => !f.restored);
  const results = await Promise.allSettled(todo.map(async f => {
    if (f.revised) {
      await P.restoreAttachment(api, { id: f.id, previousName: f.previousName, original: f.previousBody });
      s.write('uploaded', f.path, f.previousBody);
      if (st.files[f.path]) Object.assign(st.files[f.path], { state: f.previousState || 'uploaded', uploadedSha: P.sha(f.previousBody), note: 'change undone - the earlier resolution is back in Copado' });
      return;
    }
    const original = s.read('conflicted', f.path);
    if (original == null) throw new Error('the conflict file as fetched from Copado is no longer here');
    await P.restoreAttachment(api, { id: f.id, previousName: f.previousName, original });
    s.remove('uploaded', f.path);
    if (st.files[f.path]) Object.assign(st.files[f.path], { state: 'resolved', attachmentName: f.previousName, note: 'upload undone - resolved here, not in Copado' });
  }));
  const restored = [], failed = [];
  results.forEach((r, i) => { if (r.status === 'fulfilled') { todo[i].restored = new Date().toISOString(); restored.push(todo[i].path); } else failed.push({ rel: todo[i].path, reason: (r.reason && r.reason.message) || String(r.reason) }); });
  let statusError = null;
  if (batch.statusChange && !batch.statusRestored) {
    try { await P.restoreStatus(api, batch.promotion.id, batch.statusChange); batch.statusRestored = true; } catch (e) { statusError = e.message; }
  }
  // the attachments changed again: their times are re-read on the next refresh
  s.save(st);
  if (!failed.length) batch.undone = new Date().toISOString();
  writeLog(s, batch);
  return { restored, failed, statusError };
}

/* ------------------------------------------------------------ the pre-check */

/**
 * The stories whose branches the pre-check reads: every story promoted together - a story with no conflict still
 * deploys its components - then any conflict file's story Copado no longer lists. Each once, in that order.
 */
function precheckStories(promoted, files) {
  return [...new Set((promoted || []).map(k => k.name).concat(Object.values(files || {}).map(e => e.story)).filter(Boolean))];
}

// source-format folders -> metadata types, for building a package from file paths
const FOLDERS = {
  classes: 'ApexClass', triggers: 'ApexTrigger', pages: 'ApexPage', components: 'ApexComponent', permissionsets: 'PermissionSet',
  permissionsetgroups: 'PermissionSetGroup', profiles: 'Profile', layouts: 'Layout', flexipages: 'FlexiPage', flows: 'Flow',
  customMetadata: 'CustomMetadata', labels: 'CustomLabels', staticresources: 'StaticResource', tabs: 'CustomTab', applications: 'CustomApplication',
  quickActions: 'QuickAction', customPermissions: 'CustomPermission', workflows: 'Workflow', approvalProcesses: 'ApprovalProcess',
  globalValueSets: 'GlobalValueSet', standardValueSets: 'StandardValueSet', remoteSiteSettings: 'RemoteSiteSetting', namedCredentials: 'NamedCredential'
};
const OBJECT_CHILDREN = { fields: 'CustomField', recordTypes: 'RecordType', listViews: 'ListView', validationRules: 'ValidationRule', webLinks: 'WebLink',
  compactLayouts: 'CompactLayout', fieldSets: 'FieldSet', businessProcesses: 'BusinessProcess' };

/** A source path -> { type, name }, or null for a folder it does not know. */
/** A component name as Copado and package.xml give it: decoded - "%5BA%5D R%26D Admin" is "[A] R&D Admin". */
function decodeName(n) { try { return decodeURIComponent(String(n)); } catch (e) { return String(n); } }

/** The component a file is, by its path - its name decoded, as Copado names it. */
function componentOf(rel) {
  const c = componentAt(rel);
  return c ? { type: c.type, name: decodeName(c.name) } : null;
}

function componentAt(rel) {
  const parts = String(rel).split('/');
  const strip = f => f.replace(/\.[A-Za-z]+-meta\.xml$/, '').replace(/\.(cls|trigger|page|component)$/, '');
  for (let i = 0; i < parts.length - 1; i++) {
    const folder = parts[i];
    if (folder === 'lwc' || folder === 'aura') return parts[i + 1] ? { type: folder === 'lwc' ? 'LightningComponentBundle' : 'AuraDefinitionBundle', name: parts[i + 1] } : null;
    if (folder === 'objects' && parts[i + 1]) {
      const obj = parts[i + 1];
      if (parts[i + 2] && OBJECT_CHILDREN[parts[i + 2]] && parts[i + 3]) return { type: OBJECT_CHILDREN[parts[i + 2]], name: obj + '.' + strip(parts[i + 3]) };
      if (parts[i + 2] && parts[i + 2] === obj + '.object-meta.xml') return { type: 'CustomObject', name: obj };
      return null;
    }
    if (FOLDERS[folder] && i === parts.length - 2) return { type: FOLDERS[folder], name: strip(parts[i + 1]) };
  }
  return null;
}



/* ------------------------------------------------------------ activity */


/** Where each line starts, for offsets <-> line numbers. */


/* ------------------------------------------------------------ B10: changed in Copado since the fetch? */

/** The promotion's conflict files in Copado, in two numbers: how many, and the newest change. */
function signatureOf(atts) {
  const cs = (atts || []).filter(a => P.parseConflictName(a.Name));
  const newest = cs.map(a => a.LastModifiedDate || '').sort().pop() || null;
  return { attachments: cs.length, newest };
}
/** What Copado holds now - one query for the attachments' names and dates, one for the promoted stories. No body is read. */
async function copadoSignature(api, promotionId) {
  const id = String(promotionId).replace(/[^A-Za-z0-9]/g, '');
  const sig = signatureOf(await api.query("SELECT Id, Name, LastModifiedDate FROM Attachment WHERE ParentId = '" + id + "'"));
  try { sig.stories = (await api.query("SELECT Id FROM copado__Promoted_User_Story__c WHERE copado__Promotion__c = '" + id + "'")).length; } catch (e) { /* that object is not readable: the files alone */ }
  return sig;
}
/** What changed between two signatures, in words - [] when nothing did; a number one of them lacks is not compared. */
function signatureChanges(was, now) {
  const out = [];
  if (!was || !now) return out;
  if (was.attachments != null && now.attachments != null && was.attachments !== now.attachments) out.push(now.attachments + ' conflict file' + (now.attachments === 1 ? '' : 's') + ' now, ' + was.attachments + ' when fetched');
  else if (was.newest && now.newest && now.newest > was.newest) out.push('a conflict file changed');
  if (was.stories != null && now.stories != null && was.stories !== now.stories) out.push(now.stories + ' stories now, ' + was.stories + ' when fetched');
  return out;
}

function logEvent(st, kind, text, detail) {
  st.events = (st.events || []).concat([{ at: new Date().toISOString(), kind, text, detail: detail || '' }]).slice(-300);
}

module.exports = { kindOf, copadoSignature, signatureChanges, signatureOf, safeRel, isUnion, wholeFileLoss, sameAsTarget, blocksAreTarget, removedByFeature, changes, saveChanges, changesFor, changeFile, opensInVsCode, decodeName, logEvent, store, settleCodeBlocks, autoResolve, sync, gates, wellFormed, uploadedHealth, startRevision, cancelRevision, readyFiles, uploadAll, lastBatch, undoBatch, componentOf, READY, RULES, isCode, gapsIn, precheckStories };
