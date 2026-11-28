// The Release Assistant page: the Compare branches tool - 6.3, out of page.js. It is handed what it shares with the
// rest of the page (the state, the icons, drawing again) and gives back its view and its events.
(function () {
  window.CRA_COMPARE = function (k) {
    const { sv, I, esc, CICON, ui, ago, cact, on, render } = k;
    const data = k.data;
  const CPLUS = sv('<path d="M12 5v14M5 12h14"/>');
  const KIND = { removed: ['bad', I.x, 'removed'], changed: ['info', I.diff, 'changed'], added: ['resolved', CPLUS, 'new'] };
  const kindChip = (k, text) => '<span class="chip ' + KIND[k][0] + ' ichip">' + KIND[k][1] + esc(text == null ? KIND[k][2] : text) + '</span>';
  const ctypeIcon = t => CICON[/^Apex/.test(t) ? 'code' : /field|object|value set|record type|list view|compact|label|metadata record/i.test(t) ? 'field'
    : /page|layout|tab|app/i.test(t) ? 'page' : /component|resource|agentforce|bot/i.test(t) ? 'cube' : /permission|profile|role|group|queue|sharing/i.test(t) ? 'person'
      : /flow|process|approval|workflow/i.test(t) ? 'flow' : 'box'];
  function compareView() {
    const c = data().compare || {};
    // a branch picker that searches: thousands of branches, the first 50 that match shown under it
    const pick = (side, label) => {
      const q = ui.cq && ui.cq[side] != null ? ui.cq[side] : (c[side] || '');
      const open = ui.copen === side;
      const all = c.branches || [], ql = q.toLowerCase();
      const hits = open ? all.filter(b => !ql || b.toLowerCase().includes(ql)) : [];
      return '<span class="cpick"><span class="muted">' + label + '</span><span class="cbox">' + I.branch + '<input class="cq mono" id=\"cq-' + side + '\" data-cq="' + side + '" value="' + esc(q) + '" placeholder="' + (all.length ? 'Search branches' : 'Reading the branches\u2026') + '"' + (all.length ? '' : ' disabled') + ' aria-label="' + label + ' branch" autocomplete="off" spellcheck="false">' +
        (open ? '<div class="clist" role="listbox">' + (hits.length ? hits.slice(0, 50).map(b => '<div class="copt mono' + (b === c[side] ? ' on' : '') + '" role="option" data-cpick="' + side + '" data-branch="' + esc(b) + '">' + esc(b) + '</div>').join('') +
          (hits.length > 50 ? '<div class="cmore muted">' + (hits.length - 50) + ' more \u2013 keep typing</div>' : '') : '<div class="cmore muted">No branch matches</div>') + '</div>' : '') + '</span></span>';
    };
    if (c.connected === false) return '<div class="scroll"><div class="manual"><div class="sect">Compare branches</div><div class="card cempty"><b>No repository connected</b><span class="spacer"></span><button class="btn primary" data-c="compare.connect">' + I.key + 'Connect repository</button></div></div></div>';
    // what differs only in spacing or order is the same as the other: not listed, not counted
    const files = (c.files || []).filter(f => !f.same);
    // the types, to choose from - with how many of each
    const types = [];
    for (const f of files) { const t = types.find(x => x.type === f.type); if (t) t.n++; else types.push({ type: f.type, n: 1 }); }
    types.sort((a, b) => a.type.localeCompare(b.type));
    const chosen = new Set((ui.ctypes || []).filter(t => types.some(x => x.type === t)));
    const q = (ui.cfilter || '').toLowerCase();
    const shown = files.filter(f => (!chosen.size || chosen.has(f.type)) && (!q || (f.name + ' ' + f.path).toLowerCase().includes(q)));
    const n = k => shown.filter(f => f.kind === k).length, dups = shown.filter(f => / duplicate/.test(f.summary || '')).length;
    const row = f => '<div class="crow2"><span class="ck">' + kindChip(f.kind) + '</span><span class="cn mono">' + esc(f.name) + '</span>' +
      (f.kind === 'changed' ? '<span class="muted">' + esc(f.summary || '\u2026') + '</span>' : '') + '<span class="spacer"></span>' +
      '<button class="btn secondary small" data-c="compare.open" data-path="' + esc(f.path) + '">' + (f.kind === 'changed' ? I.diff + 'Compare' : I.file + 'Open') + '</button></div>';
    // what was removed or changed first, then what is new - and only so many at once
    const limit = ui.climit || 50;
    let left = limit;
    const section = (title, list) => {
      if (!list.length || left <= 0) return '';
      const take = list.slice(0, left); left -= take.length;
      const groups = [];
      for (const f of take) { const g = groups.find(x => x.type === f.type); if (g) g.files.push(f); else groups.push({ type: f.type, files: [f] }); }
      return '<div class="csect">' + esc(title) + ' <span class="muted">' + list.length + '</span></div>' + groups.map(g => '<div class="cgroup"><div class="cgh">' + ctypeIcon(g.type) + esc(g.type) + ' <span class="muted">' + g.files.length + '</span></div>' + g.files.map(row).join('') + '</div>').join('');
    };
    const first = shown.filter(f => f.kind !== 'added'), later = shown.filter(f => f.kind === 'added');
    ui.cvisible = shown.slice(0, limit).filter(f => f.kind === 'changed' && !f.summary).map(f => f.path);
    // the types: a button, and under it a list with its own search
    const tq = (ui.ctq || '').toLowerCase();
    const typeMenu = ui.ctopen ? '<div class="clist ctlist"><div class="ctsearch">' + I.search + '<input class="ctq" id=\"ctq\" placeholder="Search types" value="' + esc(ui.ctq || '') + '" aria-label="Search types"></div>' +
      types.filter(t => !tq || t.type.toLowerCase().includes(tq)).map(t => '<div class="copt ctopt' + (chosen.has(t.type) ? ' on' : '') + '" data-ctype="' + esc(t.type) + '"><span class="cbx">' + (chosen.has(t.type) ? I.check : '') + '</span>' + ctypeIcon(t.type) + '<span>' + esc(t.type) + '</span><span class="spacer"></span><span class="muted">' + t.n + '</span></div>').join('') +
      (chosen.size ? '<div class="ctfoot"><button class="link" data-ctclear="1">Show all types</button></div>' : '') + '</div>' : '';
    const typeBtn = '<span class="cbox"><button class="btn secondary" data-ctopen="1" aria-expanded="' + !!ui.ctopen + '">' + I.filter + (chosen.size === 1 ? esc([...chosen][0]) : chosen.size ? chosen.size + ' types' : 'All types') + I.chevD + '</button>' + typeMenu + '</span>';
    return '<div class="scroll"><div class="manual">' +
      '<div class="sect">Compare branches</div>' +
      '<div class="card cbar">' + pick('from', 'From') + '<span class="muted">\u2192</span>' + pick('to', 'To') +
      '<button class="btn secondary icon" data-c="compare.swap" title="Swap" aria-label="Swap the branches">\u21c4</button>' +
      '<button class="btn primary" data-c="compare.run"' + (c.from && c.to && c.from !== c.to && !c.busy ? '' : ' disabled') + '>' + I.diff + 'Compare</button>' +
      '<button class="btn secondary" data-c="compare.reset"' + (c.from || c.to || c.files ? '' : ' disabled') + '>' + I.reset + 'Reset</button>' +
      '<span class="spacer"></span><span class="muted">' + esc(c.busy ? c.busy + '\u2026' : c.at ? ago(c.at) : '') + '</span><button class="btn secondary icon" data-c="compare.refresh" title="Read the branches again" aria-label="Read the branches again">' + I.refresh + '</button></div>' +
      (c.error ? '<div class="card cerr">' + esc(c.error) + '</div>' : '') +
      (c.files ? '<div class="csum">' + (n('removed') ? kindChip('removed', n('removed') + ' removed') : '') + (n('changed') ? kindChip('changed', n('changed') + ' changed') : '') + (n('added') ? kindChip('added', n('added') + ' new') : '') +
        (dups ? '<span class="chip warn ichip">' + I.warn + dups + ' with duplicates</span>' : '') + (files.length ? '' : '<span class="muted">No differences.</span>') +
        '<span class="spacer"></span>' + typeBtn + '<span class="csearch">' + I.search + '<input class="cfilter" id=\"cfilter\" placeholder="Search" value="' + esc(ui.cfilter || '') + '" aria-label="Search"></span></div>' +
        section('Removed or changed', first) + section('New in ' + c.from, later) +
        (shown.length > limit ? '<div class="cpage"><button class="btn secondary" data-cmore="1">' + I.chevD + 'Show ' + Math.min(50, shown.length - limit) + ' more</button><span class="muted">' + (shown.length - limit) + ' more</span></div>' : '') : '') +
      '</div></div>';
  }
  function compareEvents() {
    if (typeof document.querySelectorAll !== 'function') return;
    const c = data().compare || {};
    if (c.branches == null && !c.busy && c.connected !== false && !ui.cloading) { ui.cloading = true; cact('compare.load'); }
    // the rows shown: their summaries asked for, once
    ui.casked = ui.casked || new Set();
    const ask = (ui.cvisible || []).filter(p => !ui.casked.has(p));
    if (ask.length) { for (const p of ask) ui.casked.add(p); cact('compare.summaries', { paths: ask }); }
    const keepFocus = (sel, at) => { const g = document.querySelector(sel); if (g) { g.focus(); if (at != null && g.setSelectionRange) g.setSelectionRange(at, at); } };
    for (const inp of document.querySelectorAll('input[data-cq]')) {
      const side = inp.dataset.cq;
      on(inp, 'focus', () => { if (!ui.restoring && ui.copen !== side) { ui.copen = side; ui.cq = Object.assign({}, ui.cq, { [side]: '' }); render(); keepFocus('input[data-cq="' + side + '"]', 0); } });
      on(inp, 'input', () => { ui.cq = Object.assign({}, ui.cq, { [side]: inp.value }); const at = inp.selectionStart; render(); keepFocus('input[data-cq="' + side + '"]', at); });
      on(inp, 'keydown', e => {
        if (e.key === 'Escape') { ui.copen = null; ui.cq = {}; render(); }
        if (e.key === 'Enter') { const o = document.querySelector('.copt'); if (o) { e.preventDefault(); ui.copen = null; ui.cq = {}; render(); cact('compare.set', { side, value: o.dataset.branch }); } }
      });
    }
    const f = document.querySelector('.cfilter');
    if (f) on(f, 'input', () => { ui.cfilter = f.value; ui.climit = 50; const at = f.selectionStart; render(); keepFocus('.cfilter', at); });
    const tq = document.querySelector('.ctq');
    if (tq) on(tq, 'input', () => { ui.ctq = tq.value; const at = tq.selectionStart; render(); keepFocus('.ctq', at); });
  }
    return { compareView, compareEvents };
  };
})();
