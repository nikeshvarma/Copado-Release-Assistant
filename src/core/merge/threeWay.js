'use strict';

/**
 * 6.4: a three-way merge of our own - the common ancestor, the target and the feature - with no merge engine of
 * Copado's in it. Engine 2 (cmr.merge.engine = branches) reads the three from the repository; engine 1 uses the XML
 * merge with no ancestor (or the one Copado's file carries) to give one choice per element where git made one block.
 *
 *   mergeText(base, ours, theirs, labels)            lines - node-diff3 (MIT, src/vendor/node-diff3)
 *   mergeXml(base, ours, theirs, labels, typeName)   element by element, matched by the metadata's own keys; null when
 *                                                    the three are not XML of one type this can read
 *   merge3(rel, base, ours, theirs, labels)          the one that fits the file
 *
 * Each returns { text, conflicts, how }: a file in git's form - <<<<<<< ours, ||||||| base (when there is one),
 * =======, >>>>>>> theirs - around only what both sides changed differently; everything else merged. A change on one
 * side only is taken, a removal on one side only is taken, the same change on both is taken once.
 */
const Diff3 = require('../../vendor/node-diff3/diff3');
const X = require('../xml/xmlParser');
const { keyOf, specAt } = require('../metadata/keys');

const MARK = { ours: '<<<<<<<', base: '|||||||', sep: '=======', theirs: '>>>>>>>' };
const linesOf = t => { const s = String(t == null ? '' : t).replace(/\r\n/g, '\n'); return s === '' ? [] : s.replace(/\n$/, '').split('\n'); };

function block(labels, o, b, t, withBase) {
  return [MARK.ours + ' ' + (labels.ours || 'target')].concat(o, withBase ? [MARK.base + ' ' + (labels.base || 'base')].concat(b) : [], [MARK.sep], t, [MARK.theirs + ' ' + (labels.theirs || 'feature')]);
}

/** Line by line, as git's diff3: what only one side changed is taken; what both changed differently is a block. */
function mergeText(base, ours, theirs, labels) {
  const L = labels || {};
  const o = linesOf(ours), t = linesOf(theirs), b = linesOf(base);
  const out = [];
  let conflicts = 0;
  for (const r of Diff3.diff3Merge(o, b, t, { excludeFalseConflicts: true })) {
    if (r.ok) { out.push(...r.ok); continue; }
    conflicts++;
    out.push(...block(L, r.conflict.a, r.conflict.o, r.conflict.b, base != null));
  }
  const eol = /\n$/.test(String(ours == null ? theirs : ours)) || (ours == null && theirs == null) ? '\n' : '';
  return { text: out.join('\n') + (out.length ? eol : ''), conflicts, how: 'text' };
}

/* ------------------------------------------------------------ XML, element by element */

const canon = s => String(s == null ? '' : s).replace(/\r\n/g, '\n').replace(/>\s+</g, '><').replace(/\s+/g, ' ').trim();
const kids = el => (el.children || []).filter(c => c.type === 'element');
const plainText = el => (el.children || []).every(c => c.type === 'element' || (c.type === 'text' && !String(c.value).trim()));

/** The children of one element, each with its identity among its siblings: the metadata's key, else its content. */
function keyed(el, src, typeName, path) {
  const out = [];
  const seen = new Map();
  for (const c of kids(el)) {
    const spec = specAt(typeName, path, c.name);
    // a key only where the metadata names one - a value is no identity: a changed <editable> is that element changed
    const k0 = spec ? keyOf(c, spec) : null, k = k0 && k0.kind === 'key' ? k0 : null;
    const single = kids(el).filter(x => x.name === c.name).length === 1;
    // a named entry; an element that appears once; otherwise what it holds - an unnamed entry changed is one out, one in
    let id = c.name + (k ? '#' + k.value : single ? '' : '=' + canon(src.slice(c.start, c.end)));
    const n = seen.get(id) || 0;
    seen.set(id, n + 1);
    if (n) id += '~' + n;
    const lineStart = src.lastIndexOf('\n', c.start - 1) + 1;
    out.push({ id, el: c, text: src.slice(c.start, c.end), lead: /^ */.exec(src.slice(lineStart, c.start))[0].length });
  }
  return out;
}

/**
 * One element's children merged: in the target's order, with what only the feature added after the entry it follows
 * there. Each entry keeps its own indentation, as it is in its file. Returns items - lines, and blocks (one choice
 * each; blocks with nothing between them are one block, as git makes them) - and the number of choices left.
 */
function mergeChildren(b, o, t, ctx, path) {
  const B = b ? new Map(keyed(b.el, ctx.src.b, ctx.type, path).map(x => [x.id, x])) : null;
  const Ol = keyed(o.el, ctx.src.o, ctx.type, path), Tl = keyed(t.el, ctx.src.t, ctx.type, path);
  const O = new Map(Ol.map(x => [x.id, x])), T = new Map(Tl.map(x => [x.id, x]));
  // the order: the target's; each feature-only entry after the one it follows in the feature
  const order = Ol.map(x => x.id);
  let after = null;
  for (const x of Tl) {
    if (!O.has(x.id) && !order.includes(x.id)) {
      const i = after == null ? -1 : order.indexOf(after);
      order.splice(i + 1, 0, x.id);
    }
    after = x.id;
  }
  if (B) for (const x of B.keys()) if (!order.includes(x) && (O.has(x) || T.has(x))) order.push(x);
  const items = [];
  let conflicts = 0;
  const put = x => { if (x) items.push(...reindent(x)); };
  const choice = (oo, bo, to) => {
    const last = items[items.length - 1];
    const add = (k, x) => { if (x) last[k].push(...reindent(x)); };
    if (last && typeof last === 'object') { add('o', oo); add('b', bo); add('t', to); return; }
    conflicts++;
    items.push({ o: oo ? reindent(oo) : [], b: bo ? reindent(bo) : [], t: to ? reindent(to) : [] });
  };
  for (const id of order) {
    const bo = B ? B.get(id) : null, oo = O.get(id), to = T.get(id);
    const same = (p, q) => (!p && !q) || (p && q && canon(p.text) === canon(q.text));
    if (same(oo, to)) { put(oo); continue; }
    if (B && same(oo, bo)) { put(to); continue; }      // only the feature changed it - or took it out
    if (B && same(to, bo)) { put(oo); continue; }      // only the target did
    // both changed the same entry: inside it, field by field, where both still have it and it holds elements
    if (oo && to && kids(oo.el).length && kids(to.el).length && plainText(oo.el) && plainText(to.el) && oo.el.name === to.el.name) {
      const inner = mergeChildren(bo && kids(bo.el).length ? { el: bo.el } : null, { el: oo.el }, { el: to.el }, ctx, path.concat(oo.el.name));
      if (inner) {
        const pad = ' '.repeat(oo.lead);
        items.push(pad + ctx.src.o.slice(oo.el.start, oo.el.openTagEnd), ...inner.items, pad + '</' + oo.el.name + '>');
        conflicts += inner.conflicts;
        continue;
      }
    }
    choice(oo, bo, to);
  }
  return { items, conflicts };
}

/** Items as lines: each block in git's form. */
function linesOfItems(items, labels, withBase) {
  return items.flatMap(x => typeof x === 'string' ? [x] : block(labels, x.o, x.b, x.t, withBase));
}

/** An entry's own lines, as its file has them: its first line at its own indent, the others as they are. */
function reindent(x) {
  const ls = String(x.text).replace(/\r\n/g, '\n').split('\n');
  return ls.map((l, i) => (i === 0 ? ' '.repeat(x.lead) + l : l).replace(/\s+$/, ''));
}

/** Element by element, by the metadata's keys - null when the three cannot be read as one type's XML. */
function mergeXml(base, ours, theirs, labels, typeName) {
  const parse = s => { if (s == null) return null; const d = X.parse(String(s).replace(/\r\n/g, '\n')); return d.root && !(d.errors && d.errors.length) ? d : null; };
  const o = parse(ours), t = parse(theirs), b = base == null ? null : parse(base);
  if (!o || !t || (base != null && !b)) return null;
  const type = typeName || o.root.name;
  if (o.root.name !== t.root.name || (b && b.root.name !== o.root.name) || o.root.name !== type) return null;
  // comments or text between elements: not something to merge by element
  const flat = d => { let ok = true; const walk = e => { for (const c of e.children || []) { if (c.type === 'comment') ok = false; if (c.type === 'element') walk(c); } }; walk(d.root); return ok; };
  if (!flat(o) || !flat(t) || (b && !flat(b))) return null;
  if (canon(o.src.slice(o.root.start, o.root.openTagEnd)) !== canon(t.src.slice(t.root.start, t.root.openTagEnd))) return null;
  const ctx = { type, labels: labels || {}, src: { o: o.src, t: t.src, b: b ? b.src : '' } };
  const r = mergeChildren(b ? { el: b.root } : null, { el: o.root }, { el: t.root }, ctx, [type]);
  const lines = linesOfItems(r.items, ctx.labels, !!b);
  const head = o.src.slice(0, o.root.openTagEnd).replace(/\s+$/, '');
  const text = head + '\n' + lines.join('\n') + (lines.length ? '\n' : '') + '</' + type + '>\n';
  return { text, conflicts: r.conflicts, how: 'xml' };
}

/** The merge that fits the file: XML by element where it can be read so, everything else by line. */
function merge3(rel, base, ours, theirs, labels) {
  const isXml = /\.xml$/i.test(rel || '') || /^\s*<\?xml/.test(String(ours || theirs || ''));
  if (ours == null && theirs == null) return { text: '', conflicts: 0, how: 'text', gone: true };
  if (isXml && ours != null && theirs != null) { const x = mergeXml(base, ours, theirs, labels); if (x) return x; }
  return mergeText(base, ours == null ? '' : ours, theirs == null ? '' : theirs, labels);
}

/** Every block taken one way - 'ours' or 'theirs' - to check a merge holds each side whole. */
function takeAll(text, side) {
  const out = [];
  let st = 'common';
  for (const l of String(text).split('\n')) {
    if (l.startsWith(MARK.ours)) { st = 'ours'; continue; }
    if (l.startsWith(MARK.base) && st === 'ours') { st = 'base'; continue; }
    if (l.startsWith(MARK.sep) && st !== 'common') { st = 'theirs'; continue; }
    if (l.startsWith(MARK.theirs) && st === 'theirs') { st = 'common'; continue; }
    if (st === 'common' || st === side) out.push(l);
  }
  return out.join('\n');
}

module.exports = { mergeText, mergeXml, merge3, takeAll, canon };
