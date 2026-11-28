// Copado Release Assistant - the page. Draws everything from the state the extension sends; actions go back as messages.
(function () {
  const vscode = acquireVsCodeApi();
  // the glyph drawn by CSS (::before), so it is never in the text people copy or read
  const CI = n => '<i class="ci ci-' + n.toString(16) + '" aria-hidden="true"></i>';
  // 6.0: codicons, the font VS Code itself uses - one icon per action, the same in the side bar, the page and the merge editor
  const I = {tools: CI(0xeb6d), keepT: CI(0xebfd), useF: CI(0xebfe), gitPull: CI(0xea64), search: CI(0xea6d), refresh: CI(0xeb37), upload: CI(0xeac3), download: CI(0xeac2), check: CI(0xeba4), warn: CI(0xea6c), code: CI(0xeae9), file: CI(0xea7b), merge: CI(0xeafe), diff: CI(0xeae1), reset: CI(0xeae2), copy: CI(0xebcc), ext: CI(0xeb14), beaker: CI(0xea79), history: CI(0xea82), sparkles: CI(0xec10), arrow: CI(0xea9c), chev: CI(0xeab4), chevR: CI(0xeab6), chevD: CI(0xeab4), clock: CI(0xea82), user: CI(0xea67), lock: CI(0xea75), shield: CI(0xeb53), x: CI(0xea87), dot: CI(0xea71), filter: CI(0xeaf1), cloud: CI(0xebaa), play: CI(0xeb2c), undo: CI(0xeae2), branch: CI(0xec6f), info: CI(0xea74), done: CI(0xebb1), box: CI(0xeb29), report: CI(0xeb9d), key: CI(0xeb11), back: CI(0xea9b), rocket: CI(0xeb44)};
  const sv = d => '<svg stroke="currentColor" fill="none" stroke-width="2" viewBox="0 0 24 24" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg">' + d + '</svg>';
  Object.assign(I, {
    rocket: sv('<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"></path><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"></path>'),
    flash: sv('<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"></path>'),
    key: sv('<circle cx="7.5" cy="15.5" r="5.5"></circle><path d="m21 2-9.6 9.6"></path><path d="m15.5 7.5 3 3L22 7l-3-3"></path>'),
    back: sv('<path d="m12 19-7-7 7-7"></path><path d="M19 12H5"></path>'),
    route: sv('<circle cx="6" cy="19" r="3"></circle><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"></path><circle cx="18" cy="5" r="3"></circle>'),
    chevD: sv('<path d="m6 9 6 6 6-6"></path>'),
    box: sv('<path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="m3 8 9 5 9-5M12 13v8"/>'),
    report: sv('<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"></path><path d="M14 2v4a2 2 0 0 0 2 2h4"></path><path d="m9 15 2 2 4-4"></path>')
  });
  const app = document.getElementById('app');
  const saved = vscode.getState() || {};
  // the tabs - their ids kept, so a saved page opens where it was; what they are called is what they do
  const NAVS = ['Promotions', 'Merge', 'Manual', 'Compare'];
  // 6.0: what each tab does, in its name
  const TOOL_NAVS = ['Merge', 'Manual', 'Compare'];
  // 6.2: the Tools tab's own list - what each tool is for, in a line
  function toolsNav() {
    const item = (v, icon, t, d) => '<button class="tnav61' + (ui.nav === v ? ' on' : '') + '" data-a="toolNav" data-v="' + v + '">' + icon + '<span><b>' + t + '</b><small>' + d + '</small></span></button>';
    return '<div class="tools61">' + item('Merge', I.merge, 'Merge files', 'Permission sets, profiles, labels, translations') + item('Manual', I.diff, 'Compare files', 'Two versions side by side') +
      item('Compare', I.branch, 'Compare branches', 'What merging one into another brings') +
      '<button class="tnav61" data-tool="cmr.package.fromCommit">' + I.box + '<span><b>package.xml from a commit</b><small>From Copado\u2019s Commit changes file</small></span></button></div>';
  }
  const ui = { nav: NAVS.includes(saved.nav) ? saved.nav : 'Promotions', setupSeen: !!saved.setupSeen, listW: saved.listW || null, tfold: saved.tfold || {}, href: '', sel: saved.sel || null, tab: saved.tab || 'Files', filter: '', modal: false, setStatus: true, busy: false,
    ref: '', asked: {}, earlier: false, setRecreate: true };
  let data = null;

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  // 6.6.2: a file name as its component is named - "%5BA%5D S%26P Admin" is "[A] S&P Admin"
  const nameOf = n => { try { return decodeURIComponent(n); } catch (e) { return n; } };
  const base = p => String(p).split('/').pop();
  const act = (name, payload) => vscode.postMessage({ type: 'act', name, payload: payload || {} });
  const mact = (name, payload) => vscode.postMessage({ type: 'act', scope: 'manual', name, payload: payload || {} });
  const sact = (name, payload) => vscode.postMessage({ type: 'act', scope: 'setup', name, payload: payload || {} });
  const cact = (name, payload) => vscode.postMessage({ type: 'act', scope: 'compare', name, payload: payload || {} });
  setTimeout(() => { if (ui.listW) document.documentElement.style.setProperty('--listw', ui.listW + 'px'); }, 0);
  const keep = () => vscode.setState({ nav: ui.nav === 'Setup' ? 'Promotions' : ui.nav, sel: ui.sel, tab: ui.tab, tfold: ui.tfold || {}, listW: ui.listW || null, setupSeen: !!ui.setupSeen });
  // the files column: dragged to any width between these, remembered
  const LIST_MIN = 220, LIST_MAX = 720;
  const applyListW = () => { if (ui.listW) document.documentElement.style.setProperty('--listw', ui.listW + 'px'); };
  document.addEventListener('input', ev => {
    if (ev.target && ev.target.matches && ev.target.matches('[data-pcq]')) { ui.pcq = ev.target.value; const at = ev.target.selectionStart; render(); const q = document.querySelector('[data-pcq]'); if (q) { q.focus(); q.setSelectionRange(at, at); } }
  });
  document.addEventListener('change', ev => {
    if (ev.target && ev.target.matches && ev.target.matches('[data-pct]')) { ui.pct = ev.target.value; return render(); }
    const sel = ev.target.closest && ev.target.closest('[data-s-change]');
    if (sel) sact(sel.dataset.sChange, { org: sel.value, env: sel.dataset.env || null });
  });
  document.addEventListener('mousedown', ev => {
    const grip = ev.target.closest && ev.target.closest('.colgrip');
    if (!grip) return;
    ev.preventDefault();
    const left = grip.parentElement.getBoundingClientRect().left;
    document.body.classList.add('resizing');
    const move = e => { ui.listW = Math.round(Math.max(LIST_MIN, Math.min(LIST_MAX, e.clientX - left))); applyListW(); };
    const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); document.body.classList.remove('resizing'); keep(); };
    document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
  });
  const ago = iso => { if (!iso) return ''; const s = (Date.now() - Date.parse(iso)) / 1000; return s < 60 ? 'just now' : s < 3600 ? Math.round(s / 60) + ' min ago' : s < 86400 ? Math.round(s / 3600) + ' h ago' : Math.round(s / 86400) + ' days ago'; };
  const time = iso => iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
  const kindOf = s => /conflict/i.test(s) && !/resolved/i.test(s) ? 'conflict' : /fail|error|cancel/i.test(s) ? 'bad' : /resolved/i.test(s) ? 'resolved' : /complet|success|done|deployed/i.test(s) ? 'done' : /progress|running|pending|queued|validat|scheduled/i.test(s) ? 'info' : 'neutral';
  const chip = (status, k) => { const s = String(status || ''); return s ? '<span class="chip ' + (k || kindOf(s)) + '">' + esc(s) + '</span>' : ''; };
  const plural = (n, w, ws) => n + ' ' + (n === 1 ? w : (ws || w + 's'));

  // D4: what is yours to resolve, what is ready, what is in Copado, and what is resolved there only
  const GROUPS = [['review', 'To resolve', 'warn', ['review', 'code', 'error']], ['ready', 'Ready to upload', 'check', ['auto', 'resolved']], ['done', 'Uploaded', 'done', ['uploaded', 'copado']], ['copadoOnly', 'Resolve in Copado', 'ext', ['copadoOnly']]];
  // each file's state in a word or two, on its row
  const pillOf = e => e.state === 'copadoOnly' ? ['mute', 'Copado only'] : e.state === 'uploaded' ? ['ok', 'Uploaded'] : e.state === 'copado' ? ['ok', 'In Copado']
    : e.state === 'auto' || e.state === 'resolved' ? ['ok', /the target kept/.test(e.note || '') ? 'Joined' : 'Resolved']
    : /to choose/.test(e.note || '') && e.conflicts ? ['warn', e.conflicts + ' to choose'] : (e.conflicts || (e.state === 'code' && e.blocks)) ? ['warn', plural(e.conflicts || e.blocks, 'conflict')]
    : e.suggestion ? ['info', 'Suggested'] : e.state === 'error' ? ['bad', 'Error'] : ['warn', 'To resolve'];
  const groupOf = state => (GROUPS.find(g => g[3].includes(state)) || GROUPS[0])[0];

  /* ------------------------------------------------------------ the bar on top */

  function topbar(cur) {
    const p = cur && cur.promotion;
    // 6.2: two tabs - the promotion, and the tools that work without one
    const isTool = TOOL_NAVS.includes(ui.nav);
    const nav = '<button class="nav ' + (ui.nav === 'Promotions' ? 'on' : '') + '" data-nav="Promotions"' + (ui.nav === 'Promotions' && p ? ' title="All promotions - open another"' : '') + '>' + I.gitPull + 'Promotion</button>' +
      '<button class="nav ' + (isTool ? 'on' : '') + '" data-nav="' + (isTool ? ui.nav : (ui.lastTool || 'Merge')) + '">' + I.tools + 'Tools</button>';
    // the tab's own title names the page: the bar starts with its tabs
    return '<div class="globalbar"><span class="navs">' + nav + '</span>' +
      '<span class="spacer"></span>' +
      (ui.nav === 'Promotions' && cur ? '<span class="muted updated">' + I.clock + ' Updated ' + esc(ago(cur.state.syncedAt)) + '</span>' : '') +
      '<span class="org" title="The Copado org"><span class="dot' + (data.copadoOrg ? '' : ' off') + '"></span><span class="orglbl">Copado org: </span><b>' + esc(data.copadoOrg || 'not set') + '</b></span>' +
      (ui.nav === 'Promotions' && cur ? '<button class="btn ghost small" data-a="refresh" title="Refresh from Copado">' + I.refresh + '<span class="lbl">Refresh</span></button><button class="btn ghost small" data-a="openInCopado" title="Open in Copado">' + I.ext + '<span class="lbl">Open in Copado</span></button>' : '') +
      '<span class="pmw"><button class="btn ghost small icon" data-a="pageMenu" title="More" aria-label="More" aria-haspopup="menu">\u22ef</button>' + (ui.pmenu ? '<div class="pmenu" role="menu">' +
        '<button class="mi" data-a="openSetup" role="menuitem">Set up\u2026</button><button class="mi" data-a="openSettings" role="menuitem">Settings</button>' + (cur ? '<button class="mi" data-a="reviewReport" role="menuitem">Save review to share\u2026</button><button class="mi" data-a="pageDiagnostics" role="menuitem">Save diagnostics\u2026</button>' : '') +
        '<div class="sep"></div><button class="mi" data-a="cleanStorage" role="menuitem">Clean working files\u2026</button></div>' : '') + '</span></div>';
  }

  function validationNote() {
    const v = data.validation;
    if (!v) return '';
    // plain words: what was validated and how it went; who it ran as is in the tooltip
    const where = v.environment || v.target;
    const what = esc(String(v.label || 'the project').replace(/^./, c => c.toUpperCase()));
    const tip = ' title="' + esc('Checked against ' + v.target + (v.username ? ' as ' + v.username : '') + ' \u2013 nothing was deployed') + '"';
    if (v.running) return '<div class="vnote running"' + tip + '>' + I.beaker + '<span>Validating <b>' + what + '</b> against ' + esc(where) + '\u2026</span></div>';
    if (v.copado) return '';
    const why = [v.errors ? plural(v.errors, 'component error') : '', v.tests ? plural(v.tests, 'test failed', 'tests failed') : '', v.below ? 'coverage too low' : ''].filter(Boolean).join(', ');
    return '<div class="vnote ' + (v.success ? 'ok' : 'bad') + '"' + tip + '>' + (v.success ? I.check : I.x) + '<span><b>' + (v.success ? 'Validated successfully' : 'Validation failed') + '</b> \u00b7 ' + what + ' \u00b7 ' + esc(where) +
      (v.success ? '' : ' \u2013 ' + (why || 'see the errors')) + ' \u00b7 ' + esc(time(v.at)) +
      '</span></div>';
  }

  /* ------------------------------------------------------------ the pre-check, followed on the page */

  // ---- borrowing for the pre-check: what the target lacks, from the source org - for the pre-check alone ----
  const TYPE_WORDS = { CustomField: 'Custom field', CustomObject: 'Object', ApexClass: 'Apex class', ApexTrigger: 'Apex trigger', Flow: 'Flow', Layout: 'Layout', FlexiPage: 'Lightning page',
    RecordType: 'Record type', ValidationRule: 'Validation rule', LightningComponentBundle: 'Lightning web component', AuraDefinitionBundle: 'Aura component', PermissionSet: 'Permission set',
    CustomPermission: 'Custom permission', CustomLabel: 'Custom label', StaticResource: 'Static resource', ApexPage: 'Visualforce page', ApexComponent: 'Visualforce component', QuickAction: 'Quick action',
    CustomMetadata: 'Custom metadata record', ListView: 'List view' };
  const bkey = m => m.type + ':' + m.name;
  function borrowCards(cur, pc) {
    const bw = cur.borrow, to = cur.promotion.to || 'the target', from = cur.promotion.from || 'the source org';
    let out = '';
    if (bw && bw.items && bw.items.length) {
      out += '<div class="card bwcard"><h3>' + I.copy + 'Borrowed from ' + esc(from) + ' \u2013 ' + plural(bw.items.length, 'component') + ', for this pre-check only</h3>' +
        '<div class="bwchips">' + bw.items.map(b => '<span class="chip info ichip">' + esc(b.name) + '<button class="bwx" data-a="unborrow" data-key="' + esc(bkey(b)) + '" title="Remove" aria-label="Remove ' + esc(b.name) + '">' + I.x + '</button></span>').join('') +
        '<span class="spacer"></span><button class="link" data-a="borrowPick">Add components\u2026</button><button class="link" data-a="unborrowAll">Clear all</button></div>' +
        '<div class="muted small">Never deployed, never added to the story or the promotion. <b class="bwwarn">The promotion still needs them in ' + esc(to) + '</b> \u2013 commit them to the story, or promote the story that has them.' + (pc && pc.round > 1 ? ' Round ' + Math.min(pc.round, 5) + ' of 5' + (pc.round >= 5 ? ' \u2013 the last one.' : '.') : '') + '</div>' +
        (pc && pc.gone && pc.state !== 'running' ? '<div class="bwgone">' + I.check + plural(pc.gone, 'error') + ' gone since the last round</div>' : '') + '</div>';
    }
    const miss = pc && pc.state !== 'running' && pc.result && !pc.result.success ? (pc.missing || []) : [];
    // what to commit to a story: everything borrowed and everything still missing - in one go
    const recommit = (cur.plan && cur.plan.checks && cur.plan.checks.recommit) || [];
    if (recommit.length) {
      out += '<div class="card bwrecommit"><h3>' + I.box + 'To commit to a story \u2013 ' + plural(recommit.length, 'component') + '</h3>' +
        '<div class="muted small">The promotion deploys only what its stories committed. Commit these all at once, then refresh \u2013 so the next Copado validation does not stop on them one by one.</div>' +
        '<div class="row"><button class="btn secondary" data-a="exportMissing">' + I.file + 'Open as package.xml</button><button class="btn ghost" data-a="copyMissing">' + I.copy + 'Copy the list</button></div></div>';
    }
    if (miss.length) {
      const on = m => (ui.bsel || {})[bkey(m)] !== false, n = miss.filter(on).length;
      out += '<div class="card bwmiss"><h3>' + I.warn + 'Missing in ' + esc(to) + ' \u2013 ' + plural(miss.length, 'component') + '</h3>' +
        '<div class="muted small">Found in the errors. Add them from <b>' + esc(from) + '</b> to run the pre-check again and see what else fails \u2013 check-only, nothing deployed.</div>' +
        miss.map(m => '<label class="missrow"><input type="checkbox" data-bsel="' + esc(bkey(m)) + '"' + (on(m) ? ' checked' : '') + '><span class="chip">' + esc(TYPE_WORDS[m.type] || m.type) + '</span><span class="mono">' + esc(m.name) + '</span>' +
          (m.outdated ? '<span class="chip warn" title="The target has it, but an older version">older in ' + esc(to) + '</span>' : '') +
          (m.needs && m.needs.length ? '<span class="muted small">\u00b7 used by ' + esc(m.needs.slice(0, 3).join(', ')) + (m.needs.length > 3 ? '\u2026' : '') + '</span>' : '') + '</label>').join('') +
        '<div class="row"><button class="btn primary" data-a="borrow"' + (n ? '' : ' disabled') + '>Add ' + n + ' to pre-check</button><button class="btn secondary" data-a="borrowPick">Add components\u2026</button><span class="spacer"></span><span class="muted small">from the source org, read-only</span></div></div>';
    } else if (pc && pc.result && !pc.result.success && !(bw && bw.items && bw.items.length)) {
      out += '<div class="bwlink"><button class="link" data-a="borrowPick">Add components from ' + esc(from) + '\u2026</button></div>';
    }
    return out + (ui.bpick ? pickerView(cur) : '');
  }
  function pickerView(cur) {
    const L = cur.borrowList, type = ui.btype || 'CustomField', chosen = ui.bchosen || {};
    const items = L && L.type === type ? L.items : null, n = Object.keys(chosen).length;
    const missing = new Set(((cur.precheck || {}).missing || []).map(m => m.type + ':' + m.name.toLowerCase()));
    return '<div class="bshade" data-a="borrowClose"></div><div class="bmodal" role="dialog" aria-label="Add components">' +
      '<div class="bmh"><b>Add components from ' + esc(cur.promotion.from || 'the source org') + '</b><span class="spacer"></span><button class="bwx" data-a="borrowClose" aria-label="Close">' + I.x + '</button></div>' +
      '<div class="bmb"><div class="row" data-st="s7"><select id="btype" aria-label="Type">' + Object.keys(TYPE_WORDS).map(t => '<option value="' + t + '"' + (t === type ? ' selected' : '') + '>' + esc(TYPE_WORDS[t]) + '</option>').join('') + '</select>' +
      '<input id="bq" class="cfilter" placeholder="Search" value="' + esc(ui.bq || '') + '" aria-label="Search"></div>' +
      (items == null ? '<div class="muted small bmnote">Reading the source org\u2026</div>' : '<div class="muted small bmnote">' + L.total + ' in ' + esc(L.from) + (L.total > 100 ? ' \u2013 the first 100' : '') + '</div>' +
        items.map(i => { const k = type + ':' + i.name; return '<label class="bres' + (chosen[k] ? ' sel' : '') + '"><input type="checkbox" data-bpick="' + esc(k) + '"' + (chosen[k] ? ' checked' : '') + '><span class="mono">' + esc(i.name) + '</span><span class="spacer"></span>' +
          (missing.has(type + ':' + i.name.toLowerCase()) ? '<span class="chip warn">found in the errors</span>' : i.inTarget ? '<span class="muted small">in ' + esc(cur.promotion.to || 'the target') + ' already</span>' : '') + '</label>'; }).join('')) +
      '</div><div class="bmf"><span class="chip info">' + n + ' chosen</span><span class="spacer"></span><button class="btn secondary" data-a="borrowClose">Cancel</button><button class="btn primary" data-a="borrowAdd"' + (n ? '' : ' disabled') + '>Add ' + n + ' to pre-check</button></div></div>';
  }

  // D24: what the pre-check validates - each file where it came from; yours added, edited, removed; kept every run
  function precheckView(cur) {
    const out = precheckRun(cur), open = /^<div class="scroll[^"]*">/.exec(out);
    if (!open) return out;
    // the run first - its steps, what was borrowed and what to commit, its log - as it always was; below it, what to
    // carry over after a pass, then what it validates: one line, opened on request
    const body = out.slice(open[0].length).replace('<!--pcList-->', ''), end = body.lastIndexOf('</div>');
    return open[0] + body.slice(0, end) + pcCarry(cur) + pcContents(cur) + body.slice(end);
  }

  const PC_TAG = { commit: ['From the commits', 'pt-c'], resolution: ['Resolution', 'pt-r'], added: ['Added by you', 'pt-a'], edited: ['Edited by you', 'pt-e'], removed: ['Removed by you', 'pt-x'] };
  const OBJ_CHILD = { fields: 'Fields', validationRules: 'Validation rules', recordTypes: 'Record types', listViews: 'List views', compactLayouts: 'Compact layouts', webLinks: 'Buttons and links', fieldSets: 'Field sets', businessProcesses: 'Business processes', sharingReasons: 'Sharing reasons' };
  const pcType = rel => { const m = /\/objects\/[^/]+\/([^/]+)\//.exec(rel); return m ? (OBJ_CHILD[m[1]] || m[1]) : /\/objects\/[^/]+\/[^/]+\.object-meta\.xml$/.test(rel) ? 'Objects' : typeOfFile(rel); };
  function pcContents(cur) {
    const pc = cur.pc || { list: [], counts: {}, fetched: false }, f = ui.pcf || 'all';
    const yours = x => ['added', 'edited', 'removed'].includes(x.origin);
    const pick = { all: () => true, yours, resolution: x => x.origin === 'resolution', commit: x => x.origin === 'commit' }[f] || (() => true);
    const q = (ui.pcq || '').toLowerCase();
    // the type filter: each type with its count, under the origin filter and the search
    const byOrigin = pc.list.filter(pick).filter(x => !q || x.rel.toLowerCase().includes(q));
    const types = new Map(); for (const x of byOrigin) { const t = pcType(x.rel); types.set(t, (types.get(t) || 0) + 1); }
    const ty = ui.pct && types.has(ui.pct) ? ui.pct : '';
    const rows = byOrigin.filter(x => !ty || pcType(x.rel) === ty);
    const typeSel = '<select class="pctype" data-pct aria-label="Filter by type"><option value="">All types (' + byOrigin.length + ')</option>' +
      [...types].sort((a, b) => typeRank(a[0]) - typeRank(b[0]) || a[0].localeCompare(b[0])).map(([t, n]) => '<option value="' + esc(t) + '"' + (t === ty ? ' selected' : '') + '>' + esc(t) + ' (' + n + ')</option>').join('') + '</select>';
    const n = k => pc.list.filter({ all: () => true, yours, resolution: x => x.origin === 'resolution', commit: x => x.origin === 'commit' }[k]).length;
    const chip = (k, l) => '<button class="btn small ' + (f === k ? 'on' : 'ghost') + '" data-a="pcFilter" data-v="' + k + '">' + l + ' ' + n(k) + '</button>';
    const acts = x => ({ commit: [['pcEdit', 'Edit'], ['pcRemove', 'Remove']], resolution: [['pcEdit', 'Edit'], ['pcRemove', 'Remove']], added: [['pcEdit', 'Edit'], ['pcUndo', 'Undo']],
      edited: [['pcDiff', 'Diff'], ['pcEdit', 'Edit'], ['pcUndo', 'Undo']], removed: [['pcUndo', 'Undo']] }[x.origin] || []).map(([a, l]) => '<button class="btn ghost small" data-a="' + a + '" data-v="' + esc(x.rel) + '">' + l + '</button>').join('');
    const shown = rows.slice(0, 200);
    // under each type, in the types' order - a heading folds it
    const groupRows = xs => { const g = new Map(); for (const x of xs) { const t = pcType(x.rel); if (!g.has(t)) g.set(t, []); g.get(t).push(x); } return [...g].sort((a, b) => typeRank(a[0]) - typeRank(b[0]) || a[0].localeCompare(b[0])); };
    const opened = !!ui.pcOpen;
    const summary = [plural(pc.list.length, 'file'), plural(n('resolution'), 'resolution'), plural(n('yours'), 'change') + ' of yours'].join(' \u00b7 ');
    return '<div class="card pcc' + (opened ? ' open' : '') + '"><div class="pcchead">' +
      '<button class="pctog" data-a="pcOpen" aria-expanded="' + opened + '" title="' + (opened ? 'Fold' : 'Show the files') + '">' + I.chevR + '<h3>' + I.box + 'What the pre-check validates</h3><span class="muted">' + summary + '</span></button><span class="spacer"></span>' +
      '<button class="btn secondary" data-a="pcFetch">' + I.refresh + (pc.fetched ? 'Get the files again' : 'Get the files') + '</button><button class="btn secondary" data-a="borrowPick">' + I.download + 'Add components\u2026</button><button class="btn secondary" data-a="pcAddFile">' + I.file + 'Add a file\u2026</button></div>' +
      (!opened ? '' : '<div class="muted pcclead">What the stories\u2019 commits list, your resolutions on top \u2013 and your changes, kept across runs: add a file from anywhere, edit or remove any file here, then run again.</div>' +
      (pc.list.length ? '<div class="pcbar">' + chip('all', 'All') + chip('yours', 'Your changes') + chip('resolution', 'Resolutions') + chip('commit', 'From the commits') + '<span class="spacer"></span>' + typeSel + '<input class="pcq" data-pcq placeholder="Search" value="' + esc(ui.pcq || '') + '"></div>' +
        groupRows(shown).map(([t, xs]) => '<button class="tgroup" data-a="pcfold" data-v="' + esc(t) + '"><span class="chev">' + ((ui.pcfold || {})[t] ? '\u25b8' : '\u25be') + '</span>' + esc(t) + '<span class="count">' + xs.length + '</span></button>' +
          ((ui.pcfold || {})[t] ? '' : xs.map(x => '<div class="pcrow ' + x.origin + '"><div class="pcn"><span class="nm" title="' + esc(base(x.rel)) + '">' + esc(nameOf(base(x.rel))) + '</span><span class="muted mono">' + esc(x.rel.slice(0, x.rel.lastIndexOf('/'))) + '</span></div><span class="ptag ' + PC_TAG[x.origin][1] + '">' + PC_TAG[x.origin][0] + '</span><span class="pca">' + acts(x) + '</span></div>').join(''))).join('') +
        (rows.length > shown.length ? '<div class="muted pcmore">\u2026 ' + (rows.length - shown.length) + ' more \u2013 filter to find one</div>' : '')
        : '<div class="muted pcmore">' + (pc.fetched ? 'Nothing yet.' : 'Get the files to see and change them \u2013 or run the pre-check: it gets them too.') + '</div>')) + '</div>';
  }
  // after a run that passed: what to carry over
  function pcCarry(cur) {
    const c = (cur.pc || {}).counts || {}, run = cur.precheck;
    if (!run || run.state !== 'passed' || !(c.added || c.edited || c.removed)) return '';
    const box = (v, w, cls) => '<div class="pcsum"><b class="' + cls + '">' + v + '</b><span>' + w + '</span></div>';
    return '<div class="card pcc"><h3>' + I.check + 'The pre-check passed \u2013 with your changes</h3><div class="pcsums">' + box(c.added || 0, 'added', 'pt-a') + box(c.edited || 0, 'edited', 'pt-e') + box(c.removed || 0, 'removed \u2013 left out of the validation', 'pt-x') + '</div>' +
      '<div class="pcfoot"><button class="btn secondary" data-a="pcSaveFiles">' + I.download + 'Save the files to a folder\u2026</button><button class="btn secondary" data-a="pcPackage">' + I.file + 'Open as package.xml</button><button class="btn ghost" data-a="pcCopyRemoved"' + (c.removed ? '' : ' disabled') + '>' + I.copy + 'Copy the removed list</button><button class="btn ghost" data-a="pcReport">' + I.report + 'Save the changes report\u2026</button>' +
      '<span class="muted">A resolution you edited goes up from the Files tab \u2013 Upload this file.</span></div></div>';
  }
  function precheckRun(cur) {
    const pc = cur.precheck;
    const ready = cur.plan.ready.length + Object.values(cur.state.files).filter(e => e.state === 'uploaded' || e.state === 'copado').length;
    if (!pc) return '<div class="scroll"><div class="pcempty"><h2 class="vh">' + I.beaker + 'Validate your resolutions before uploading</h2><div class="muted lead2">Your resolved files, on top of the stories\u2019 branches, validated against ' + esc(cur.state.to || 'the destination') +
      '. Nothing is deployed. Unresolved files are left out.</div><button class="btn primary" data-a="precheck"' + (ready ? '' : ' disabled') + '>' + I.beaker + 'Validate</button>' +
      (ready ? '' : '<div class="muted" data-st="s9">Resolve a file first.</div>') + '</div></div>';
    const where = esc((pc.target && pc.target.environment) || cur.state.to || '');
    const head = { running: [I.clock, 'info', 'Validating against ' + where + '\u2026'], passed: [I.check, 'ok', 'Validated successfully'], failed: [I.x, 'bad', 'Validation failed'], stopped: [I.info, 'neutral', 'Validation stopped'] }[pc.state];
    const took = pc.finishedAt ? Math.max(1, Math.round((Date.parse(pc.finishedAt) - Date.parse(pc.at)) / 1000)) : null;
    const dur = took == null ? '' : took < 60 ? took + ' s' : Math.floor(took / 60) + ' min ' + (took % 60) + ' s';
    const steps = [['gather', 'Collect', plural(pc.used.length, 'resolved file') + ' and the promotion\u2019s components'],
      ['files', 'Prepare files', pc.files ? pc.files.fromBranches + ' from the branch, ' + pc.files.resolved + ' resolved' + (pc.leftOut.length ? ', ' + pc.leftOut.length + ' left out' : '') : 'resolved files on the branch'],
      ['check', 'Validate', pc.steps.check === 'running' ? (pc.phase || 'Getting started') : pc.target ? (pc.target.tests ? 'with tests' : 'without tests') : 'check-only'],
      ['result', 'Result', pc.state === 'running' ? '' : pc.message || '']];
    const stepRow = ([k, t, sub], i) => { const v = pc.steps[k] || ''; const cls = v === 'done' ? 'done' : v === 'running' ? 'now' : v === 'failed' ? 'fail' : '';
      return '<li class="vstep ' + cls + '"><span class="node">' + (v === 'done' ? I.check : v === 'failed' ? I.x : i + 1) + '</span><span class="lbl"><b>' + t + '</b><small>' + esc(sub) + '</small></span></li>'; };
    const r = pc.result;
    const problems = r ? r.failures.length + r.tests.length + (r.coverage || []).length : 0;
    return '<div class="scroll pc"><div class="pchead"><span class="pcicon ' + head[1] + '">' + head[0] + '</span><div class="grow"><h2>' + head[2] + '</h2><div class="muted">' + where + ' \u00b7 ' + esc(time(pc.at)) + (dur ? ' \u00b7 ' + dur : '') +
        (pc.target && pc.target.alias ? '<span title="' + esc('Checked as ' + (pc.target.username || pc.target.alias)) + '"> \u00b7 as ' + esc(pc.target.alias) + '</span>' : '') + '</div></div>' +
        (pc.state === 'running' ? '' : '<button class="btn ' + (pc.state === 'passed' ? 'ghost' : 'primary') + '" data-a="precheck">' + I.refresh + 'Validate again</button>') + '</div>' +
      '<!--pcList-->' + (r && !r.success && !r.cliError ? errorExplorer(cur, r) : '') +
      '<div class="pcgrid"><div><ol class="vtrack">' + steps.map(stepRow).join('') + '</ol>' +
        '<div class="sect">Files</div><div class="usedlist">' + (!ui.pcUsedOpen && pc.used.length > 3
          ? '<button class="usedrow" data-a="pcUsed"><span class="okc">' + I.check + '</span><span class="grow"><b>' + plural(pc.used.length, 'resolution') + '</b><small>what you uploaded \u00b7 show</small></span></button>'
          : (pc.used.length > 3 ? '<button class="link small" data-a="pcUsed">hide</button>' : '') + pc.used.map(u => '<button class="usedrow" data-sel="' + esc(u.rel) + '" data-go="Files"><span class="okc">' + I.check + '</span><span class="grow"><b>' + esc(base(u.rel)) + '</b><small>' + esc(u.from) + '</small></span></button>').join('')) +
        pc.leftOut.map(u => '<button class="usedrow off" data-sel="' + esc(u.rel) + '" data-go="Files"><span class="muted">' + I.dot + '</span><span class="grow"><b>' + esc(base(u.rel)) + '</b><small>left out \u2013 ' + esc(u.reason) + '</small></span></button>').join('') + '</div>' +
        '<div class="muted small" data-st="s8">Everything else in the promotion comes from ' + esc((pc.branches || []).join(', ') || 'the stories\u2019 branches') + '.' +
          ((pc.branches || []).length > 1 ? ' A component on more than one of them is taken from the first that has it \u2013 when two stories change the same component, validate the promotion branch once its conflicts are uploaded.' : '') + '</div></div>' +
      '<div>' + borrowCards(cur, pc) + (r ? (r.success ? '<div class="pcok">' + I.check + '<span>No errors' + (pc.target && pc.target.tests ? ', all tests passed' : '') + '.</span></div>'
        : '<div class="sect">' + (r.cliError ? 'Salesforce could not validate' : plural(problems, 'error')) + '</div>' +
          (r.cliError ? '<div class="card bad"><div>' + esc(r.cliError) + '</div></div>' : '') +
          (r.cliError ? '' : '<div class="muted small">' + I.info + ' Listed above, by cause \u2013 filter, group or open each.</div>'))
        : pc.state === 'running' ? '<div class="pcwait">' + I.clock + '<span>' + esc(pc.phase || 'Getting started') + '\u2026</span></div>' : '') +
        '<div class="sect">Log</div><div class="pclog">' + pc.log.slice().reverse().map(l => '<div class="pcl ' + esc(l.kind) + '"><span class="when">' + esc(time(l.at)) + '</span><span>' + esc(l.text) + '</span></div>').join('') + '</div></div></div></div>';
  }

  /* ------------------------------------------------------------ promotions: start */

  // one pre-check error: what failed, where, and the file to open

  // 6.1: a validation's errors as tables that fold - by cause, by component or by type; five rows each and the rest on request
  function errorExplorer(cur, r) {
    const to = cur.promotion.to || 'the target';
    const q = String(ui.eq || '').toLowerCase(), by = ui.eby || 'cause', ef = ui.efold || {}, em = ui.emore || {};
    const rows = r.failures.map(f => ({ kind: 'f', f, comp: f.fullName, type: f.type, problem: f.problem, line: f.line, from: f.resolution ? 'your resolution' : f.file ? 'the branch' : '' }))
      .concat(r.tests.map(t => ({ kind: 't', comp: t.name + (t.method ? '.' + t.method : ''), type: 'Test', problem: t.message, line: null, from: 'test' })))
      .concat((r.coverage || []).map(x => ({ kind: 'c', comp: x.name, type: 'Coverage', problem: 'coverage ' + x.percent + '%' + (r.coverageRule != null ? ', the stage asks for ' + r.coverageRule + '%' : ''), line: null, from: '' })))
      .filter(x => !q || (x.comp + ' ' + x.type + ' ' + x.problem).toLowerCase().includes(q));
    const keyOf = x => by === 'component' ? x.comp : by === 'type' ? x.type
      : x.kind === 't' ? '~tests' : x.kind === 'c' ? '~coverage' : x.f.cause ? (x.f.cause.outdated ? 'old:' : 'miss:') + x.f.cause.type + ':' + x.f.cause.name : '~code';
    const titleOf = (k, x) => by !== 'cause' ? k : k === '~tests' ? 'Failed tests' : k === '~coverage' ? 'Coverage below the stage\u2019s rule' : k === '~code' ? 'Errors in the code'
      : (TYPE_WORDS[x.f.cause.type] || x.f.cause.type) + ' ' + x.f.cause.name + (x.f.cause.outdated ? ' is older in ' : ' is missing in ') + to;
    const iconOf = k => by !== 'cause' ? I.file : k === '~tests' ? I.beaker : k === '~code' ? I.code : k === '~coverage' ? I.warn : k.startsWith('old:') ? I.history : I.box;
    const groups = new Map();
    for (const x of rows) { const k = keyOf(x); if (!groups.has(k)) groups.set(k, { title: titleOf(k, x), icon: iconOf(k), rows: [] }); groups.get(k).rows.push(x); }
    const list = [...groups.entries()].sort((a, b) => b[1].rows.length - a[1].rows.length);
    const first = list.length ? list[0][0] : null;
    ui._ekeys = list.map(([k]) => k);
    const SHOW = 5;
    const cell = x => '<div class="etr"><span class="etn">' + esc(x.comp) + '</span><span class="etm">' + esc(x.type) + '</span><span class="etp">' + esc(x.problem) + (x.kind === 'f' && x.f.resolution ? '<span class="muted small">Your resolution: ' + esc(base(x.f.resolution)) + '</span>' : x.kind === 'f' && x.f.file ? '<span class="muted mono small">' + esc(x.f.file) + ' \u2013 from the branch</span>' : '') + '</span>' +
      '<span class="etm mono">' + (x.line ? esc(x.line) : '') + '</span><span class="etm">' + (x.kind === 'f' && x.f.resolution ? '<button class="btn small primary" data-sel="' + esc(x.f.resolution) + '" data-go="Files">' + I.code + 'Open file</button>' : esc(x.from)) + '</span></div>' +
      (x.kind === 'f' && x.f.fixes && x.f.fixes.length ? '<div class="etfix">' + x.f.fixes.map(t => '<span class="chip resolved">' + I.sparkles + esc(t) + '</span>').join('') + '</div>' : '');
    const head = '<div class="etr eth"><span>Component</span><span>Type</span><span>Problem</span><span>Line</span><span>From</span></div>';
    const tables = list.map(([k, g]) => {
      // a few errors: every table open; many: the largest first, the rest a click away
      const open = ef[k] != null ? ef[k] : rows.length <= 12 || k === first;
      const lim = typeof em[k] === 'number' ? em[k] : em[k] ? Infinity : SHOW;
      const more = open && g.rows.length > lim + 1;
      return '<div class="etable' + (open ? ' open' : '') + '"><button class="eth2" data-a="efold" data-v="' + esc(k) + '" data-o="' + (open ? 1 : 0) + '" aria-expanded="' + open + '">' + (open ? I.chev : I.chevR) + g.icon + '<b>' + esc(g.title) + '</b><span class="count">\u2013 ' + plural(g.rows.length, 'error') + '</span></button>' +
        (open ? (k.startsWith('miss:') ? '<div class="muted small epad">Commit it to a story in this promotion, or promote the story that has it. To see what else fails first, add it to the pre-check below.</div>'
          : k.startsWith('old:') ? '<div class="muted small epad">The target has an older version. Commit the newer one to a story in this promotion, or promote the story that changed it.</div>' : '') + head + (more ? g.rows.slice(0, lim) : g.rows).map(cell).join('') + (more ? '<button class="lmore" data-a="emore" data-v="' + esc(k) + '">' + I.chev + 'Show ' + Math.min(50, g.rows.length - lim) + ' more \u2013 ' + (g.rows.length - lim) + ' left</button>' : '') : '') + '</div>';
    }).join('');
    const seg = (v, l) => '<button class="lchip' + (by === v ? ' on' : '') + '" data-a="eby" data-v="' + v + '">' + l + '</button>';
    return '<div class="explorer"><div class="etools"><span class="muted small">Group by</span>' + seg('cause', 'Cause') + seg('component', 'Component') + seg('type', 'Type') +
      '<span class="cfsearch">' + I.search + '<input id="efilter" placeholder="Filter errors" value="' + esc(ui.eq || '') + '" aria-label="Filter errors"></span><span class="spacer"></span>' +
      '<button class="btn ghost small" data-a="eall" data-v="open">' + I.chev + 'Expand all</button><button class="btn ghost small" data-a="eall" data-v="close">' + I.chevR + 'Collapse all</button></div>' +
      (tables || '<div class="empty">' + (q ? 'No error like \u201c' + esc(q) + '\u201d.' : 'No errors.') + '</div>') + '</div>';
  }

  /* ------------------------------------------------------------ promotions: the open one */

  /** One stage on the track: done (filled), now (ringed), next (dashed) or later. */
  const step = (title, sub, state, i) => '<li class="step ' + (state || '') + '"><span class="node">' + (state === 'done' ? I.check : i + 1) + '</span><span class="lbl"><b>' + esc(title) + '</b><small>' + esc(sub) + '</small></span></li>';

  function sides(cur) { const s = (cur.info && cur.info.sides) || {}; return { ours: s.ours === 'Promotion branch' ? 'Target branch' : s.ours || 'Target branch', theirs: s.theirs === 'Feature' ? 'Feature branch' : s.theirs || 'Feature branch' }; }

  // 6.1: the promotion's header - its name and status, where it goes, the strip of every file by state, and the tabs under it
  function header(cur) {
    const st = cur.state, files = Object.values(st.files), n = files.length, info = cur.info || {};
    if (!n) return headerTrack(cur);
    const count = k => files.filter(e => k.includes(e.state)).length;
    const todo = count(['review', 'code', 'error']), ready = count(['auto', 'resolved']), done = count(['uploaded', 'copado']), only = count(['copadoOnly']);
    const login = info.login;
    const who = login && login.alias ? '<span title="' + esc('Validations run as ' + (login.username || login.alias)) + '">' + I.key + ' ' + esc(login.alias) + '</span>'
      : '<span class="warnc" title="No Salesforce CLI login for the destination yet - you pick one on the first validation">' + I.key + ' no login for ' + esc(st.to || '?') + '</span>';
    const stories = [...new Set(files.map(e => e.story).filter(Boolean))];
    const pc = cur.precheck;
    const pcWord = pc ? ({ running: 'running', passed: 'passed', failed: 'failed', stopped: 'stopped' })[pc.state] || '' : '';
    const comps = cur.components && cur.components.rows ? cur.components.rows.length : '';
    const seg = (k, v) => v ? '<i class="' + k + '" data-n="' + v + '"></i>' : '';
    const leg = (k, icon, v, w) => '<span class="lg-' + k + '">' + icon + '<b>' + v + '</b>' + w + '</span>';
    const tab = (t, icon, c, cls) => '<button class="tab ' + (ui.tab === t ? 'on' : '') + '" data-tab="' + t + '">' + icon + '<span>' + t + '</span>' + (c !== '' && c != null ? '<span class="tabn ' + (cls || '') + '">' + esc(c) + '</span>' : '') + '</button>';
    return '<div class="head h61"><div class="crumbs"><button class="link" data-a="home">Promotions</button><span class="sepc">\u203a</span><b>' + esc(st.name) + '</b></div>' +
      '<div class="head-row"><h1>' + esc(st.name) + '</h1>' + chip(cur.promotion.status || st.status) +
      (info.back ? '<span class="chip info" title="Copado back-promotion: changes from ' + esc(st.from || '') + ' go back down the pipeline">' + I.back + 'Back-promotion</span>' : '') +
      (info.production ? '<span class="chip neutral">' + I.rocket + 'to production</span>' : '') + '</div>' +
      '<div class="meta"><span>' + I.branch + ' ' + esc(st.from || '?') + ' ' + I.arrow + ' ' + esc(st.to || '?') + '</span>' +
      '<span title="' + esc(stories.join(', ')) + '">' + I.user + ' ' + (stories.length > 2 ? esc(stories.slice(0, 2).join(', ')) + ' and ' + (stories.length - 2) + ' more' : esc(stories.join(', ') || '\u2014')) + '</span>' +
      who + '<span class="opened">' + I.clock + ' fetched ' + esc(time(st.syncedAt)) + '</span></div>' +
      '<div class="pstrip" role="img" aria-label="' + esc(todo + ' to resolve, ' + ready + ' ready, ' + done + ' uploaded') + '">' + seg('up', done) + seg('ready', ready) + seg('todo', todo) + seg('only', only) + '</div>' +
      '<div class="plegend">' + leg('todo', I.warn, todo, 'to resolve') + leg('ready', I.check, ready, 'ready to upload') + leg('up', I.done, done, 'uploaded') + (only ? leg('only', I.ext, only, 'resolve in Copado') : '') + '</div>' +
      '<nav class="ptabs" role="tablist">' + tab('Files', I.file, n) + tab('Components', I.box, comps) + tab('Pre-check', I.beaker, pcWord, pc ? pc.state : '') + '</nav></div>';
  }

  // a promotion with no conflict files: the stages to its end
  function headerTrack(cur) {
    const st = cur.state, files = Object.values(st.files), n = files.length, info = cur.info || {};
    const count = k => files.filter(e => k.includes(e.state)).length;
    const ready = count(['auto', 'resolved']), done = count(['uploaded', 'copado']);
    const tabs = ['Files', 'Components', 'Pre-check'];
    const login = info.login;
    const who = login && login.alias ? '<span title="The destination\u2019s login - validations run as this user">' + I.key + ' ' + esc(st.to || '') + ' as ' + esc(login.alias) + (login.username && login.username !== login.alias ? ' <span class="muted">(' + esc(login.username) + ')</span>' : '') + '</span>'
      : '<span class="warnc" title="No Salesforce CLI login for the destination yet - you pick one on the first validation">' + I.key + ' no login for ' + esc(st.to || '?') + '</span>';
    let stagesHtml;
    if (n) {
      const pc = cur.precheck;
      const preText = pc ? ({ running: 'validating', passed: 'validated \u00b7 ' + time(pc.finishedAt), failed: 'failed \u00b7 ' + time(pc.finishedAt), stopped: 'stopped' })[pc.state] : null;
      const stage = done === n ? 5 : (ready + done === n ? 4 : 2);
      const stages = [['Fetched', n + ' files'], ['Resolve', (ready + done) + ' of ' + n + ' ready'], ['Pre-check', preText || 'optional'], ['Upload', done + ' of ' + n], ['Continue in Copado', 'merge, validate, deploy']];
      const state = i => i === 0 ? 'done' : i + 1 === stage ? 'now' : i + 1 < stage ? 'done' : '';
      stagesHtml = stages.map(([t, s], i) => step(t, s, state(i), i)).join('');
    } else {
      const v = data.validation && !data.validation.copado && data.validation.label && data.validation.label.indexOf(st.name) !== -1 ? data.validation : null;
      const status = String(cur.promotion.status || st.status || '');
      const completed = /complet/i.test(status);
      const validated = v && !v.running && v.success;
      const stages = [['Promotion', 'no conflicts', 'done'], ['Validate branch', v ? (v.running ? 'running' : v.success ? 'validated ' + time(v.at) : 'failed ' + time(v.at)) : 'check-only', completed || validated ? 'done' : 'now'],
        ['Deploy in Copado', 'in Copado', completed ? 'done' : validated ? 'now' : ''], ['Completed', completed ? status : 'when Copado finishes', completed ? 'done' : '']];
      stagesHtml = stages.map(([t, s, k], i) => step(t, s, k, i)).join('');
    }
    return '<div class="head"><div class="crumbs"><button class="link" data-a="home">Promotions</button><span class="sepc">\u203a</span><b>' + esc(st.name) + '</b></div><div class="head-row"><h1>' + esc(st.name) + '</h1>' + chip(cur.promotion.status || st.status) + (info.back ? '<span class="chip info" title="Copado back-promotion: changes from ' + esc(st.from || '') + ' go back down the pipeline">' + I.back + 'Back-promotion</span>' : '') +
      (info.production ? '<span class="chip neutral">' + I.rocket + 'to production</span>' : '') +
      '<span class="spacer"></span><span class="seg" role="tablist">' + tabs.map(t => '<button class="tab ' + (ui.tab === t ? 'on' : '') + '" data-tab="' + t + '">' + t + '</button>').join('') + '</span></div>' +
      '<div class="meta"><span>' + I.branch + ' ' + esc(st.from || '?') + ' ' + I.arrow + ' ' + esc(st.to || '?') + '</span><span>' + I.user + ' ' + esc([...new Set(files.map(e => e.story).filter(Boolean))].join(', ') || (n ? '\u2014' : 'stories in Copado')) + '</span>' +
      (n ? '<span>' + I.file + ' ' + plural(n, 'conflict file') + '</span>' : '') + who + '<span class="opened">' + I.clock + ' fetched ' + esc(time(st.syncedAt)) + '</span></div>' +
      '<ol class="track">' + stagesHtml + '</ol></div>';
  }

  /** Why a resolution already in Copado needs another look: Copado's latest errors on it, or it is not well-formed. */
  const problems = (cur, rel) => [].concat(((cur.flagged || {})[rel]) || [], (cur.health || []).filter(x => x.rel === rel).map(x => x.reason));
  const needsLook = (cur, rel, e) => ['uploaded', 'copado'].includes(e.state) && problems(cur, rel).length > 0;

  // 6.4: engine 2's word on the promotion - what the branches merged, and what both changed that Copado merged without a conflict
  function engineBanner(cur) {
    const g = cur.state.engine2;
    if (!g) return '';
    // nothing compared: said in a line - the Output panel has each story's reason
    if (!g.files && !(g.extra || []).length) return '<div class="upbar eng2"><div class="uph">' + I.branch + '<b>From the branches</b><span class="muted">no story could be compared with ' + esc(g.target) + ' \u2013 the Output panel says why; Copado\u2019s conflict files are shown</span></div></div>';
    const extra = g.extra || [];
    return '<div class="upbar eng2"><div class="uph">' + I.branch + '<b>From the branches</b><span class="muted">' + plural(g.files, 'file') + ' of ' + plural(g.stories, 'story').replace('storys', 'stories') + ' merged three ways from ' + esc(g.target) +
      ' \u2013 ' + g.conflicts + ' in conflict, ' + g.merged + ' merged cleanly</span><span class="spacer"></span><span class="muted small">' + esc(ago(g.at)) + '</span></div>' +
      (extra.length ? '<div class="upfails">' + extra.map(x => '<div class="upfail warnl">' + I.warn + '<b>' + esc(base(x.rel)) + '</b><span>' + esc(x.story) + ' and the target both changed it \u2013 Copado merged it without a conflict, so nothing of it can be uploaded: check it after Copado merges</span></div>').join('') + '</div>' : '') + '</div>';
  }

  // 6.1: an upload as it goes - how many, how much, which are going now, and any refused with its reason
  function uploadBanner(cur) {
    const u = cur.uploading;
    if (!u) return '';
    const mb = b => (b / 1048576).toFixed(b < 10485760 ? 1 : 0) + ' MB';
    const done = u.uploaded + u.failed.length;
    return '<div class="upbar"><div class="uph">' + I.upload + '<b>Uploading ' + Math.min(done + 1, u.total) + ' of ' + u.total + '</b><span class="muted">' + mb(u.doneBytes) + ' of ' + mb(u.totalBytes) + '</span><span class="spacer"></span>' +
      '<span class="muted small ell">' + esc(u.going.map(base).join(', ')) + '</span></div><div class="ubar"><i data-w="' + (u.totalBytes ? Math.round(u.doneBytes / u.totalBytes * 100) : 0) + '"></i></div>' +
      (u.failed.length ? '<div class="upfails">' + u.failed.map(f => '<div class="upfail">' + I.x + '<b>' + esc(base(f.rel)) + '</b><span>' + esc(f.reason) + '</span></div>').join('') + '</div>' : '') + '</div>';
  }

  // 6.1: the files - filter chips with their counts, groups that fold, long types cut to five rows, and boxes to act on several at once
  function list(cur, overview) {
    const f = ui.filter.toLowerCase();
    const all = Object.entries(cur.state.files).filter(([rel]) => !f || rel.toLowerCase().includes(f)).sort((a, b) => a[0].localeCompare(b[0]));
    const again = all.filter(([rel, e]) => needsLook(cur, rel, e));
    const lf = ui.lf || 'all';
    const inG = (k, e) => (GROUPS.find(g => g[0] === k) || [])[3].includes(e.state);
    const entries = lf === 'all' ? all : all.filter(([, e]) => inG(lf, e));
    const pick = ui.pick || {};
    const picked = Object.keys(pick).filter(r => pick[r] && cur.state.files[r]);
    const meta = e => e.conflicts ? String(e.conflicts) : e.blocks && e.state === 'code' ? String(e.blocks) : '';
    const rowOf = (k) => ([rel, e]) => {
      const canPick = ['review', 'code', 'error', 'auto', 'resolved'].includes(e.state) && !e.revising;
      const w = ((cur.plan || {}).ready || []).find(x => x.rel === rel && x.warn);
      const tag = k === 'again' ? '' : w ? '<span class="pill warn" title="' + esc(w.warn) + ' \u2013 uploaded as they are">Duplicates</span>' : e.suggestion ? '<span class="pill info">Suggested</span>' : e.state === 'error' ? '<span class="pill bad">Error</span>' : '';
      return '<button class="row ' + (rel === ui.sel ? 'sel' : '') + '" data-sel="' + esc(rel) + '">' +
        (canPick ? '<span class="cbx' + (pick[rel] ? ' on' : '') + '" data-a="pick" data-v="' + esc(rel) + '" role="checkbox" aria-checked="' + !!pick[rel] + '" title="Select"></span>' : '<span class="cbx none"></span>') +
        '<span class="ic-' + k + '">' + (e.kind === 'code' ? I.code : I.file) + '</span><span class="grow"><span class="name">' + esc(base(rel)) + '</span>' +
        '<span class="sub">' + esc((e.story ? e.story + ' \u00b7 ' : '') + (k === 'again' ? problems(cur, rel)[0] : e.revising ? 'editing again' : (e.note || e.state))) + '</span></span>' + tag + '<span class="rmeta">' + esc(meta(e)) + '</span></button>';
    };
    const chipsHtml = '<div class="lchips">' + [['all', 'All', all.length]].concat(GROUPS.map(g => [g[0], g[1], all.filter(([, e]) => g[3].includes(e.state)).length])).filter(c => c[0] === 'all' || c[2])
      .map(([v, l, k]) => '<button class="lchip' + (lf === v ? ' on' : '') + '" data-a="lf" data-v="' + v + '" title="' + esc(l) + '">' + (v === 'all' ? '' : '<span class="ic-' + v + '">' + I[(GROUPS.find(g => g[0] === v) || [])[2]] + '</span>') + '<b>' + k + '</b>' + (v === 'all' ? 'all' : '') + '</button>').join('') + '</div>';
    const bulk = picked.length ? '<div class="bulkbar"><span class="cbx on" data-a="pickNone" title="Clear the selection"></span><b>' + picked.length + ' selected</b><span class="spacer"></span>' +
      '<button class="btn small secondary" data-a="bulk" data-v="feature" title="Use feature file for each - permission sets, profiles, labels and translations are skipped">' + I.useF + 'Use feature</button>' +
      '<button class="btn small secondary" data-a="bulk" data-v="target">' + I.keepT + 'Keep target</button><button class="btn small secondary" data-a="bulkReady" title="Mark ready: files with no conflict left">' + I.check + 'Mark ready</button></div>' : '';
    const gf = ui.gfold || {}, tm = ui.tmore || {};
    const SHOW = 5;
    return '<div class="list l61"><div class="filter">' + I.filter + '<input id="filter" placeholder="Filter ' + all.length + ' files" value="' + esc(ui.filter) + '"></div>' + chipsHtml + bulk +
      (overview ? '<button class="row overview ' + (ui.sel === OVERVIEW ? 'sel' : '') + '" data-sel="' + OVERVIEW + '"><span class="ic-done">' + I.done + '</span><span class="grow"><span class="name">Overview</span><span class="sub">validate, re-create the branch, follow Copado</span></span></button>' : '') +
      (again.length ? '<div class="group"><span class="ic-again">' + I.warn + '</span>Needs another look<span class="count">' + again.length + '</span></div>' + again.map(rowOf('again')).join('') : '') +
      GROUPS.map(([k, label, ic, states]) => {
        const rows = entries.filter(([rel, e]) => states.includes(e.state) && !needsLook(cur, rel, e));
        if (!rows.length) return '';
        // only what needs you opens by itself: To resolve - and whichever group holds the file on the right
        const folded = gf[k] != null ? gf[k] : (k !== 'review' && !rows.some(([rel]) => rel === ui.sel));
        const byType = new Map();
        for (const r of rows) { const t = typeOfFile(r[0]); if (!byType.has(t)) byType.set(t, []); byType.get(t).push(r); }
        const types = [...byType.keys()].sort((x, y) => typeRank(x) - typeRank(y) || x.localeCompare(y));
        const pickable = rows.filter(([, e]) => ['review', 'code', 'error', 'auto', 'resolved'].includes(e.state));
        return '<div class="group g61"><button class="gfold" data-a="gfold" data-v="' + k + '" aria-expanded="' + !folded + '">' + (folded ? I.chevR : I.chev) + '</button><span class="ic-' + k + '">' + I[ic] + '</span>' + label +
          '<span class="count">' + rows.length + '</span>' + (pickable.length && !folded ? '<button class="link small gpick" data-a="pickAll" data-v="' + k + '">select all</button>' : '') + '</div>' +
          (folded ? '' : types.map(t => { const key = k + ':' + t, tf = (ui.tfold || {})[key] && !byType.get(t).some(([rel]) => rel === ui.sel);
            const rs = byType.get(t), more = !tm[key] && rs.length > SHOW + 1 && !rs.slice(SHOW).some(([rel]) => rel === ui.sel);
            return '<button class="tgroup" data-a="tfold" data-v="' + esc(key) + '" aria-expanded="' + !tf + '"><span class="chev">' + (tf ? '\u25b8' : '\u25be') + '</span>' + esc(t) + '<span class="count">' + rs.length + '</span></button>' +
              (tf ? '' : (more ? rs.slice(0, SHOW) : rs).map(rowOf(k)).join('') + (more ? '<button class="lmore" data-a="tmore" data-v="' + esc(key) + '">' + I.chev + (rs.length - SHOW) + ' more ' + esc(t.toLowerCase()) + '</button>' : '')); }).join(''));
      }).join('') + '</div>';
  }

  const groupOrder = s => GROUPS.findIndex(g => g[3].includes(s));
  // a file's type, from its folder - and the order types are listed in
  const TYPE_OF = { classes: 'Apex', triggers: 'Apex', lwc: 'Lightning web components', aura: 'Aura components', pages: 'Visualforce', components: 'Visualforce', flows: 'Flows',
    flexipages: 'Lightning pages', layouts: 'Layouts', objects: 'Objects and fields', permissionsets: 'Permission sets', mutingpermissionsets: 'Permission sets', profiles: 'Profiles',
    labels: 'Labels and translations', translations: 'Labels and translations', objectTranslations: 'Labels and translations', globalValueSetTranslations: 'Labels and translations', standardValueSetTranslations: 'Labels and translations',
    staticresources: 'Static resources' };
  const TYPE_ORDER = ['Apex', 'Lightning web components', 'Aura components', 'Visualforce', 'Flows', 'Lightning pages', 'Layouts', 'Objects and fields', 'Permission sets', 'Profiles', 'Labels and translations'];
  const typeOfFile = rel => { const parts = String(rel).split('/'), i = parts.indexOf('default'); const f = i >= 0 ? parts[i + 1] : parts[parts.length - 2]; return TYPE_OF[f] || (f ? f.charAt(0).toUpperCase() + f.slice(1).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/^./, c => c.toUpperCase()) : 'Other'); };
  const typeRank = t => { const i = TYPE_ORDER.indexOf(t); return i < 0 ? TYPE_ORDER.length : i; };
  /** The file shown on the right - chosen before the list is drawn, so the list highlights it too. */
  const OVERVIEW = '__overview';
  function pickSel(cur, allDone) {
    const files = cur.state.files;
    if (allDone && (!ui.sel || (!files[ui.sel] && ui.sel !== OVERVIEW))) { ui.sel = OVERVIEW; return; }
    if (!allDone && ui.sel === OVERVIEW) ui.sel = null;
    if (!ui.sel || !files[ui.sel]) ui.sel = Object.keys(files).sort((a, b) => groupOrder(files[a].state) - groupOrder(files[b].state) || a.localeCompare(b))[0] || null;
  }

  function detail(cur) {
    const files = cur.state.files;
    const rel = ui.sel, e = files[rel];
    // D18: opens in VS Code's own editor - not the custom one
    if (!e) return '<div class="detail"><div class="empty">No conflict files.</div></div>';
    const g = groupOf(e.state);
    const why = problems(cur, rel);
    const inCopado = ['uploaded', 'copado'].includes(e.state);
    const chipText = why.length && inCopado ? 'Needs another look' : e.revising ? 'Editing again' : pillOf(e)[1];
    const chipKind = why.length && inCopado ? 'bad' : e.revising ? 'info' : { review: 'conflict', code: 'info', ready: 'resolved', done: 'done' }[g];
    const held = (cur.plan.held || []).find(x => x.rel === rel);
    const L = e.labels || {}, S = sides(cur);
    let body = '';
    if (why.length) body += '<div class="card bad"><h3>' + I.warn + (inCopado ? 'Copado will trip on this resolution' : 'Found in Copado\u2019s latest run') + '</h3>' + why.slice(0, 6).map(w => '<div class="mono why">' + esc(w) + '</div>').join('') +
      (inCopado ? '<div class="muted" data-st="s9">Edit again fetches the resolution as it is in Copado; uploading replaces it there. Then tick Re-create promotion branch so Copado uses it.</div>' : '') + '</div>';
    if (e.otherStories && e.otherStories.length) body += '<div class="card warn"><h3>' + I.warn + 'Also in conflict for ' + esc(e.otherStories.join(', ')) + '</h3>' +
      '<div>Copado made a conflict file for each story. This one is ' + esc(e.story || 'the newest') + '\u2019s \u2013 check the other' + (e.otherStories.length === 1 ? '' : 's') + ' in Copado before continuing, so no story\u2019s change is lost.</div></div>';
    // 6.6: the details always there - the branches, where the resolution goes, where it came from, its checks
    body += '<div class="card dets"><h3>' + I.info + 'Details</h3><div class="kv"><span class="k">' + esc(S.ours) + '</span><span title="What the target environment has - Copado made the promotion branch from it">' + esc(L.ours || '\u2014') + '</span><span class="k">' + esc(S.theirs) + '</span><span>' + esc(L.theirs || '\u2014') +
      '</span><span class="k">Your resolution</span><span>becomes the promotion branch\u2019s file when you upload it' +
      '</span><span class="k">From</span><span>' + (e.engine === 'branches' ? 'the branches \u2013 merged three ways' : e.perElement ? 'Copado\u2019s conflict file, one choice per element' : 'Copado\u2019s conflict file') + '</span><span class="k">Checks</span><span>' +
      (held ? '<span data-st="s5">' + I.x + ' ' + esc(held.reason) + '</span>' : g === 'ready' || g === 'done' ? '<span data-st="s4">' + I.check + ' ready to upload</span>' : '\u2014') + '</span></div></div>';
    // D5: one primary action, with what it will do; the others under its menu
    // 6.6: the one main action, first in the row of actions
    const primary = inCopado ? ['revise', I.refresh + 'Edit again'] : e.revising ? ['review', I.code + 'Open the file'] : e.state === 'copadoOnly' ? ['openInCopado', I.ext + 'Open in Copado']
      : e.state === 'auto' || e.state === 'resolved' ? ['review', I.code + 'Review'] : ['review', I.merge + 'Resolve'];
    // F2: one side whole - Keep target file for every merged file, Use feature file for all but those joined entry by entry
    const unionFile = /\.(permissionset|profile|mutingpermissionset|labels|translation|objectTranslation|globalValueSetTranslation|standardValueSetTranslation)-meta\.xml$/i.test(rel);
    const wholeOk = !inCopado && !e.revising && e.kind !== 'copado' && ['review', 'code', 'error', 'auto', 'resolved'].includes(e.state);
    const whole = wholeOk ? [['keepTarget', I.keepT + 'Keep target file']].concat(unionFile ? [] : [['useFeature', I.useF + 'Use feature file']]) : [];
    const more = whole.concat([['compare', I.diff + 'Compare sides'], ['copy', I.copy + 'Copy resolution']])
      .concat(e.state === 'review' && e.suggestion || e.state === 'auto' ? [['accept', I.check + 'Accept without opening']] : [])
      .concat(['review', 'code', 'resolved', 'error'].includes(e.state) ? [['reset', I.reset + (e.revising ? 'Discard changes' : 'Reset to Copado\u2019s file')]] : []);
    return '<div class="detail"><div class="grow-area"><h2>' + (e.kind === 'code' ? I.code : I.file) + esc(base(rel)) + ' <span class="chip ' + chipKind + '">' + esc(chipText) + '</span></h2>' +
      '<div class="path mono">' + esc(rel) + '</div>' +
      // 6.6: one row of actions, the main one first - nothing said twice: the header has the count, the list the note
      // a file that still needs you: Resolve first - Upload this file beside it when it would upload as it is; a file done: Upload first
      '<div class="cta-more acts66">' + (((cur.plan || {}).ready || []).some(x => x.rel === rel) && !inCopado
        ? (['review', 'code', 'error'].includes(e.state) ? '<button class="btn primary" data-a="' + primary[0] + '">' + primary[1] + '</button><button class="btn ghost" data-a="uploadOneAsk">' + I.upload + 'Upload this file</button>'
          : '<button class="btn primary" data-a="uploadOneAsk">' + I.upload + 'Upload this file</button><button class="btn ghost" data-a="review">' + I.code + (e.revising ? 'Open the file' : 'Review') + '</button>')
        : '<button class="btn primary" data-a="' + primary[0] + '">' + primary[1] + '</button>') +
        (e.state === 'copadoOnly' ? '' : more.map(([a, l]) => '<button class="btn ghost" data-a="' + a + '">' + l + '</button>').join('')) + '</div>' +
      body + '</div>' + footer(cur) + '</div>';
  }

  function footer(cur) {
    const n = cur.plan.ready.length;
    // 6.6: the counts are the header's; here only what it does not say - what is held back - and the actions
    return '<div class="footer"><span class="counts">' + (cur.plan.held.length ? '<span data-st="s0">' + cur.plan.held.length + ' held back</span>' : '') + '</span><span class="spacer"></span>' +
      (cur.canUndo ? '<button class="btn ghost" data-a="undo">' + I.undo + 'Undo upload</button>' : '') +
      '<button class="btn secondary" data-a="precheck"' + (n ? '' : ' disabled') + ' title="Validate your resolved files \u2013 nothing is deployed">' + I.beaker + 'Pre-check</button><button class="btn primary" data-a="uploadAsk"' + (n ? '' : ' disabled') + '>' + I.upload + (n && cur.plan.revised === n ? 'Replace ' + n + ' in Copado' : 'Upload ' + n + ' ready') + '</button></div>';
  }

  function recreateSwitch(cur) {
    const r = cur.info && cur.info.recreate;
    if (!r) return '';
    if (r.missing) return '<div class="switchrow off" title="Set Copado \u203a Re-create branch field if your Copado names it differently"><span class="switch"></span><span><b>Re-create promotion branch</b><br><span class="muted">This Copado version has no such checkbox on the promotion.</span></span></div>';
    const pending = cur.state.recreate && r.value;
    return '<button class="switchrow" data-a="recreate" data-value="' + (r.value ? '0' : '1') + '" role="switch" aria-checked="' + !!r.value + '"><span class="switch' + (r.value ? ' on' : '') + '"></span><span><b>' + esc(r.label || 'Re-create promotion branch') + '</b><br><span class="muted">' +
      (r.value ? (pending ? 'Ticked in Copado. Unticked by itself once Copado validates the promotion successfully.' : 'Ticked in Copado: it rebuilds the promotion branch from the stories next time.')
        : 'Tick it after changing resolutions, so Copado rebuilds the promotion branch with them.') + '</span></span></button>';
  }

  /** Everything is in Copado: what comes next, and anything that needs another look. */
  function overview(cur) {
    const st = cur.state, info = cur.info || {}, login = info.login;
    const again = Object.entries(st.files).filter(([rel, e]) => needsLook(cur, rel, e));
    // problems lead: no celebration while Copado has found something to fix
    return '<div class="grow-area">' + (again.length
      ? '<h2 class="vh bad">' + I.warn + plural(again.length, 'resolution needs', 'resolutions need') + ' another look</h2><div class="muted lead2">Change them with Edit again and upload \u2013 that replaces them in Copado. Then tick Re-create promotion branch so Copado uses them, and validate in Copado again.</div>'
      : '<div class="done-hero"><div class="big">' + I.done + '</div><h2>Every conflict is resolved in Copado</h2><div class="muted">' + plural(Object.keys(st.files).length, 'file') + ' in Copado. Next there: Merge Changes, Validate Changes or Deploy Changes.</div></div>') +
      (again.length ? '<div class="card bad">' + again.map(([rel]) => '<div class="againrow"><span class="grow"><b>' + esc(base(rel)) + '</b><span class="muted mono">' + esc(problems(cur, rel)[0]) + '</span></span><button class="btn small primary" data-a="revise" data-rel="' + esc(rel) + '">' + I.code + 'Edit again</button></div>').join('') + '</div>' : '') +
      '<div class="card"><h3>' + I.branch + 'In Copado</h3>' + recreateSwitch(cur) +
      '<div class="actions"><button class="btn secondary" data-a="openInCopado">' + I.ext + 'Open in Copado</button>' +
      '<button class="btn ghost" data-a="validateBranch" title="Its components from ' + esc(info.promotionBranch || 'the promotion branch') + ', check-only against ' + esc(st.to || 'the destination') + (login && login.username ? ' as ' + esc(login.username) : '') + '">' + I.beaker + 'Validate promotion branch</button>' +
      '<button class="btn ghost" data-a="readiness">' + I.report + 'Readiness report</button>' + (cur.canUndo ? '<button class="btn ghost" data-a="undo">' + I.undo + 'Undo the last upload</button>' : '') + '</div></div></div>';
  }

  /** A promotion with nothing to resolve: validate what Copado will deploy, then deploy it in Copado. */
  function branchView(cur, allDone) {
    const info = cur.info || {}, st = cur.state;
    const login = info.login;
    return '<div class="scroll"><div class="branchview">' + (allDone ? '<div class="done-hero"><div class="big">' + I.done + '</div><h2>Every conflict is resolved in Copado</h2><div class="muted">' + plural(Object.keys(st.files).length, 'file') + ' done' +
      ((st.events || []).filter(e => e.kind === 'status').pop() ? ' \u00b7 status set to ' + esc((st.events || []).filter(e => e.kind === 'status').pop().text.replace(/^Status: /, '')) : '') + '. Next in Copado: Merge Changes, Validate Changes or Deploy Changes.</div></div>'
      : '<h2 class="vh">' + I.check + 'No conflicts on ' + esc(st.name) + '</h2>') +
      '<div class="cards2"><div class="card"><h3>' + I.branch + 'Validate the promotion branch</h3><div class="muted"' + (login && login.alias ? ' title="' + esc('Checked as ' + (login.username || login.alias)) + '"' : '') + '>What Copado will deploy \u2013 <span class="mono">' + esc(info.promotionBranch || 'promotion/' + st.name) + '</span> \u2013 validated against ' + esc(st.to || 'the destination') + '. Nothing is deployed.</div>' +
      '<div class="actions"><button class="btn primary" data-a="validateBranch">' + I.beaker + 'Validate promotion branch</button>' + (allDone && cur.canUndo ? '<button class="btn ghost" data-a="undo">' + I.undo + 'Undo the upload</button>' : '') + '</div></div>' +
      '<div class="card"><h3>' + I.rocket + 'After that, in Copado</h3><div class="muted">Deploy it in Copado. When its latest run has errors, Refresh names them on the files they come from.</div>' + recreateSwitch(cur) +
      '<div class="actions"><button class="btn secondary" data-a="openInCopado">' + I.ext + 'Open in Copado</button>' +
      '<button class="btn ghost" data-a="readiness" title="Stories, components, validations per stage, tests and coverage, open conflicts">' + I.report + 'Readiness report</button></div></div></div></div></div>';
  }

  // what the stories committed, and where each stands: a conflict, from the branch, not on the branch
  const CSTATE = {
    'conflict-open': ['open', 'warn', 'warn', 'Conflict \u00b7 to resolve'], 'conflict-resolved': ['resolved', 'ok', 'check', 'Conflict \u00b7 resolved'],
    'conflict-uploaded': ['resolved', 'ok', 'check', 'Resolved \u00b7 in Copado'], branch: ['branch', 'info', 'check', 'On the branch'],
    missing: ['missing', 'bad', 'ban', 'Not on the branch'], commit: ['commit', 'grey', 'dot', 'In the commit']
  };
  const CICON = {
    code: sv('<path d="m8 7-4 5 4 5M16 7l4 5-4 5"/>'), field: sv('<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 12h5"/>'),
    page: sv('<rect x="3.5" y="3" width="17" height="18" rx="2"/><path d="M3.5 8h17M9 8v13"/>'), cube: sv('<path d="M12 3 20 7.5v9L12 21l-8-4.5v-9z"/>'),
    person: sv('<circle cx="12" cy="8" r="3.6"/><path d="M5 20c.8-4 3.6-6 7-6s6.2 2 7 6"/>'), flow: sv('<circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.5 6H14a4 4 0 0 1 4 4v5.5"/>'),
    box: sv('<path d="M4 8 12 4l8 4v8l-8 4-8-4z"/><path d="m4 8 8 4 8-4M12 12v8"/>'),
    warn: sv('<path d="M12 3 2.5 20h19z"/><path d="M12 9.5v4.5M12 17.2h.01"/>'), check: sv('<path d="m5 12.5 4.5 4.5L19 7.5"/>'), ban: sv('<circle cx="12" cy="12" r="8.5"/><path d="m6 6 12 12"/>'),
    dot: '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><circle cx="12" cy="12" r="4.5" fill="currentColor"/></svg>', chev: sv('<path d="m6 9 6 6 6-6"/>'), chevR: sv('<path d="m9 6 6 6-6 6"/>')
  };
  const typeIcon = t => CICON[/^Apex|Trigger/.test(t) ? 'code' : /Field|Object|ValueSet|RecordType|ListView|CompactLayout/.test(t) ? 'field' : /FlexiPage|Layout|Tab|Application/.test(t) ? 'page'
    : /Lightning|Aura|Resource/.test(t) ? 'cube' : /Permission|Profile|Role|Group|Queue/.test(t) ? 'person' : /Flow|Process|Approval/.test(t) ? 'flow' : 'box'];
  const actionTag = a => { const t = String(a || 'Add'); const cls = /delete|destruct/i.test(t) ? 'del' : /selective/i.test(t) ? 'sel' : /retrieve/i.test(t) ? 'ret' : '';
    return '<span class="cact ' + cls + '">' + esc(/selective/i.test(t) ? 'Selective' : /retrieveonly/i.test(t) ? 'Retrieve only' : t) + '</span>'; };
  function componentsView(cur) {
    const c = cur.components;
    if (!c || c.loading) return '<div class="scroll"><div class="empty">Reading what the stories committed\u2026</div></div>';
    const head = '<div class="chead2"><div><h3>What the stories committed</h3><div class="muted">' + (c.rows ? plural(c.rows.length, 'component') + ' ' : '') + (c.source ? 'from ' + esc(c.source) : '') + (c.at ? ' \u00b7 read ' + esc(ago(new Date(c.at).toISOString())) : '') + '</div></div>' +
      '<span class="spacer"></span><button class="btn secondary small" data-a="components">' + I.refresh + 'Read again</button></div>';
    if (c.error) return '<div class="scroll">' + head + '<div class="card bad">' + esc(c.error) + '</div></div>';
    if (!c.rows.length) return '<div class="scroll">' + head + '<div class="empty">Copado has no list of this promotion\u2019s components, and its stories\u2019 commits list none.</div></div>';
    const key = r => (CSTATE[r.where] || CSTATE.commit)[0];
    const n = k => c.rows.filter(r => key(r) === k).length;
    const f = ui.compFilter || 'all', q = String(ui.compName || '').trim().toLowerCase();
    const filters = [['all', 'All', c.rows.length], ['open', 'To resolve', n('open')], ['resolved', 'Resolved', n('resolved')], ['commit', 'In the commit', n('commit')]]
      .concat(c.checked ? [['branch', 'On the branch', n('branch')], ['missing', 'Not on the branch', n('missing')]] : []);
    const shown = c.rows.filter(r => (f === 'all' || key(r) === f) && (!q || r.name.toLowerCase().includes(q) || r.type.toLowerCase().includes(q)));
    const note = !c.checked ? '<div class="cnote">' + I.branch + '<span>Run <b>Pre-check</b> to see which components are on the stories\u2019 branches.</span><button class="btn secondary small" data-tab="Pre-check">Run Pre-check</button></div>'
      : c.counts.missing ? '<div class="card warn">' + plural(c.counts.missing, 'component was', 'components were') + ' not found on ' + esc(c.branches.join(', ') || 'the branches') + '. Check that its file is on the branch, under its Salesforce name \u2013 names with special characters are written encoded, such as <span class="mono">%5BA%5D R%26D Admin</span> for <span class="mono">[A] R&amp;D Admin</span>.</div>' : '';
    const bar = '<div class="cfbar"><span class="cfsegs" role="tablist">' + filters.map(([v, l, k]) => '<button class="cfs' + (f === v ? ' on' : '') + (k ? '' : ' zero') + '" data-a="compFilter" data-v="' + v + '">' + l + '<span class="cfc">' + k + '</span></button>').join('') + '</span>' +
      '<span class="spacer"></span><button class="btn ghost small" data-a="cAll" data-v="open">' + I.chev + 'Expand all</button><button class="btn ghost small" data-a="cAll" data-v="close">' + I.chevR + 'Collapse all</button><span class="cfsearch">' + I.search + '<input id="cname" placeholder="Filter by name" value="' + esc(ui.compName || '') + '" aria-label="Filter by name"></span></div>';
    const groups = new Map();
    for (const r of shown) (groups.get(r.type) || groups.set(r.type, []).get(r.type)).push(r);
    ui._ckeys = [...groups.keys()];
    const fold = ui.compFold || {};
    const row = r => {
      const [, cls, ic, label] = CSTATE[r.where] || CSTATE.commit;
      const cells = '<span class="ccn">' + esc(r.name) + '</span>' + actionTag(r.action) + '<span class="ccs">' + esc((r.stories || []).join(', ')) + '</span><span></span>' +
        '<span class="cst ' + cls + '">' + CICON[ic] + label + '</span><span class="cgo">' + (r.rel ? CICON.chevR : '') + '</span>';
      return r.rel ? '<button class="crow opens" data-sel="' + esc(r.rel) + '" data-go="Files" title="Open ' + esc(base(r.rel)) + '">' + cells + '</button>' : '<div class="crow">' + cells + '</div>';
    };
    const summary = rs => { const o = rs.filter(r => key(r) === 'open').length, d = rs.filter(r => key(r) === 'resolved').length, m = rs.filter(r => key(r) === 'missing').length;
      return (o ? '<span class="cs-open">' + o + ' to resolve</span>' : '') + (d ? '<span class="cs-done">' + d + ' resolved</span>' : '') + (m ? '<span class="cs-miss">' + m + ' not on the branch</span>' : ''); };
    const list = shown.length ? '<div class="ccols"><span>Component</span><span>Action</span><span>Story</span><span></span><span>Where it stands</span><span></span></div>' +
      [...groups].map(([t, rs]) => '<div class="cgrp' + (fold[t] ? ' folded' : '') + '"><button class="cgh2" data-a="compFold" data-v="' + esc(t) + '" aria-expanded="' + !fold[t] + '">' + CICON.chev + '<span class="cti">' + typeIcon(t) + '</span><b>' + esc(t) + '</b><span class="ccount">' + rs.length + '</span><span class="csum">' + summary(rs) + '</span></button>' +
        (fold[t] ? '' : ((ui.cmore || {})[t] || rs.length <= 9 ? rs : rs.slice(0, 8)).map(row).join('') + ((ui.cmore || {})[t] || rs.length <= 9 ? '' : '<button class="lmore" data-a="cmoreRows" data-v="' + esc(t) + '">' + I.chev + 'Show ' + (rs.length - 8) + ' more</button>')) + '</div>').join('')
      : '<div class="empty">' + (q ? 'Nothing named like \u201c' + esc(q) + '\u201d here.' : 'None here.') + '</div>';
    return '<div class="scroll comps">' + head + note + bar + list + '</div>';
  }

  function modal(cur) {
    // one file (D16): the same dialog, its checks for that file - what is left after it said, the status only with the last
    const only = ui.modal && ui.modal.only;
    const p0 = cur.plan, k0 = p0.checks || { unresolved: [], accessLost: [], copadoOnly: [], otherStories: [], recommit: [], precheck: { state: 'none' } };
    const p = only ? Object.assign({}, p0, { ready: p0.ready.filter(x => x.rel === only), held: p0.held.filter(x => x.rel === only), revised: p0.ready.filter(x => x.rel === only && x.revising).length, last: !!p0.last && p0.ready.length === 1 }) : p0;
    const all = p.revised && p.revised === p.ready.length;
    const first = p.ready.length - (p.revised || 0);
    const k = only ? Object.assign({}, k0, { unresolved: [], copadoOnly: [], accessLost: k0.accessLost.filter(a => a.rel === only), otherStories: k0.otherStories.filter(o => o.rel === only) }) : k0;
    const after = only ? (() => { const more = p0.ready.length - 1, left = k0.unresolved.length; return more || left ? '<div class="sect">After it</div><div class="check ok">' + I.info + '<span>' + [more ? more + ' more ready' : '', left ? left + ' to resolve' : ''].filter(Boolean).join(', ') + ' \u2013 the promotion\u2019s status is set when the last one goes up</span></div>' : ''; })() : '';
    const line = (cls, ic, html) => '<div class="check ' + cls + '">' + ic + '<span>' + html + '</span></div>';
    const pcLine = k.precheck.state === 'none' ? line('warnl', I.info, 'No pre-check yet \u2013 nothing has validated these resolutions. <button class="link" data-a="precheck">Run it first</button>')
      : k.precheck.state === 'running' ? line('warnl', I.clock, 'The pre-check is still running')
      : k.precheck.stale ? line('warnl', I.warn, 'The pre-check ran before your latest changes \u2013 its result may no longer hold. <button class="link" data-a="precheck">Run it again</button>')
      : k.precheck.state === 'passed' ? line('ok', I.check, 'The pre-check passed with these resolutions')
      : line('warnl', I.warn, 'The last pre-check ' + esc(k.precheck.state) + ' \u2013 <button class="link" data-tab="Pre-check">see why</button>');
    const checklist = '<div class="sect">Before you upload</div>' + pcLine +
      (only ? '' : k.unresolved.length ? line('no', I.x, plural(k.unresolved.length, 'file') + ' not resolved yet \u2013 left as conflicts in Copado: ' + esc(k.unresolved.map(x => base(x.rel) + ' (' + x.why + ')').join(', '))) : line('ok', I.check, 'Every file resolved here is in this upload')) +
      k.accessLost.map(a => line('warnl', I.warn, '<b>' + esc(base(a.rel)) + '</b> grants less than ' + esc(cur.state.to || 'the target') + ' has now:<br>' + a.lines.map(esc).join('<br>') + (a.more ? '<br>+' + a.more + ' more' : ''))).join('') +
      (k.copadoOnly.length ? line('warnl', I.ext, plural(k.copadoOnly.length, 'file') + ' to resolve in Copado itself: ' + esc(k.copadoOnly.map(base).join(', '))) : '') +
      k.otherStories.map(o => line('warnl', I.warn, esc(base(o.rel)) + ' is in conflict for ' + esc([o.story].concat(o.others).join(' and ')) + ' \u2013 check the others in Copado')).join('') +
      (k.recommit.length ? line('warnl', I.box, plural(k.recommit.length, 'component') + ' still needed in ' + esc(cur.state.to || 'the target') + ' \u2013 commit them to a story: ' + esc(k.recommit.map(x => x.name).join(', ')) + ' <button class="link" data-a="exportMissing">Open as package.xml</button>') : '');
    return '<div class="scrim"><div class="modal" role="dialog" aria-modal="true"><header>' + (only ? (all ? 'Replace ' : 'Upload ') + esc(base(only)) + (all ? ' in ' : ' to ') : all ? 'Replace ' + plural(p.ready.length, 'resolution') + ' in ' : 'Upload ' + plural(p.ready.length, 'resolution') + ' to ') + esc(cur.state.name) + '?</header><div class="mbody">' +
      '<div class="muted" data-st="s6">' + (first ? 'Each conflict attachment is renamed <span class="mono">RESOLVED \u2026</span> with the resolved content \u2013 what Copado\u2019s editor does. ' : '') +
      (p.revised ? (first ? 'A replacement' : 'Each') + ' keeps its name in Copado and gets your changed content \u2013 only if Copado still holds the version you started from. ' : '') + 'Each is sent compressed; when the upload ends, every file\u2019s name and size in Copado are checked in one query.</div>' +
      checklist + after + '<div class="sect">What goes up</div>' +
      (p.ready.some(x => x.warn) ? '<div class="check warnl">' + I.warn + '<span>Duplicate entries are uploaded as they are \u2013 Copado\u2019s deployment may reject some.</span></div>' : '') +
      // 6.2: by type - a long list folded to one line per type, each opened on request
      (() => { const one = x => '<div class="check ' + (x.warn ? 'warnl' : 'ok') + '">' + (x.warn ? I.warn : x.revising ? I.refresh : I.check) + '<span>' + esc(base(x.rel)) + ' \u00b7 ' + x.how + (x.warn ? ' \u00b7 ' + esc(x.warn) : '') + '</span></div>';
        if (p.ready.length <= 12) return p.ready.map(one).join('');
        const by = new Map(); for (const x of p.ready) { const t = typeOfFile(x.rel); if (!by.has(t)) by.set(t, []); by.get(t).push(x); }
        return [...by].sort((a, b) => typeRank(a[0]) - typeRank(b[0])).map(([t, xs]) => { const open = (ui.ufold || {})[t]; return '<button class="ugrp" data-a="ufold" data-v="' + esc(t) + '" aria-expanded="' + !!open + '">' + (open ? I.chev : I.chevR) + '<b>' + esc(t) + '</b><span class="count">' + xs.length + '</span>' + (xs.some(x => x.warn) ? '<span class="pill warn">duplicates</span>' : '') + '</button>' + (open ? xs.map(one).join('') : ''); }).join(''); })() +
      p.held.map(x => '<div class="check no">' + I.x + '<span>' + esc(base(x.rel)) + ' \u2013 held back: ' + esc(x.reason) + '</span></div>').join('') +
      (offerRecreate(cur) ? '<div class="opt" data-a="toggleRecreate"><span class="box ' + (ui.setRecreate ? '' : 'off') + '">' + (ui.setRecreate ? '\u2713' : '') + '</span><span><b>Tick Re-create promotion branch in Copado</b><br><span class="muted">Copado uses changed resolutions only when it rebuilds the promotion branch. Unticked by itself once Copado validates it successfully.</span></span></div>' : '') +
      (p.last ? '<div class="opt" data-a="toggleStatus"><span class="box ' + (ui.setStatus ? '' : 'off') + '">' + (ui.setStatus ? '\u2713' : '') + '</span><span><b>Set the status to Conflicts Resolved</b><br><span class="muted">These are the last conflicts \u2013 Copado\u2019s editor would set it now.</span></span></div>' : '') +
      '</div><footer><button class="btn ghost" data-a="cancel">Cancel</button><button class="btn primary" data-a="upload">' + I.upload + (only ? (all ? 'Replace this file' : 'Upload this file') : (all ? 'Replace ' : 'Upload ') + p.ready.length) + '</button></footer></div></div>';
  }

  const offerRecreate = cur => cur.plan.revised > 0 && cur.info && cur.info.recreate && !cur.info.recreate.missing && !cur.info.recreate.value;

  function promotions() {
    const cur = data.current;
    if (!cur) return start();
    const files = Object.values(cur.state.files);
    const allDone = files.length && files.every(e => e.state === 'uploaded' || e.state === 'copado');
    // 6.0 (D8): a tab remembered from before is Files
    if (ui.tab === 'Deployment' || ui.tab === 'Activity') ui.tab = 'Files';
    if (ui.tab === 'Components' && !cur.components && !ui.asked['comps' + cur.promotion.id]) { ui.asked['comps' + cur.promotion.id] = true; setTimeout(() => act('components'), 0); }
    pickSel(cur, allDone);
    if (cur.precheck && cur.precheck.state === 'running' && ui.seenRun !== cur.precheck.id) { ui.seenRun = cur.precheck.id; ui.tab = 'Pre-check'; keep(); }
    const body = ui.tab === 'Pre-check' ? precheckView(cur) : ui.tab === 'Components' ? componentsView(cur) : !files.length ? branchView(cur, false)
      : uploadBanner(cur) + engineBanner(cur) + '<div class="split">' + list(cur, allDone) + '<div class="colgrip" role="separator" aria-orientation="vertical" aria-label="Resize the files column" title="Drag to resize"></div>' + (allDone && ui.sel === OVERVIEW ? '<div class="detail">' + overview(cur) + '</div>' : detail(cur)) + '</div>';
    return header(cur) + validationNote() + body + (ui.modal ? modal(cur) : '');
  }

  /* ------------------------------------------------------------ stories */

  /* ------------------------------------------------------------ drawing */

  // ---- Promotions, with nothing open: one box to open a promotion or a story, recent work, tools ----
  function start() {
    const search = '<div class="hsearch">' + I.search + '<input id="href" placeholder="Open a promotion \u2013 P12345, or its Copado link" value="' + esc(ui.href) + '"' + (data.copadoOrg ? '' : ' disabled') + '>' +
      '<button class="btn primary" data-a="homeOpen"' + (data.copadoOrg ? '' : ' disabled') + '>Open</button></div>' + (ui.boxNote ? '<div class="boxnote">' + I.info + esc(ui.boxNote) + '</div>' : '');
    const hero = '<div class="hero"><h1>Open a promotion</h1><div class="lead">' + (data.copadoOrg
      ? 'Its conflicts are merged for you to review \u2013 nothing in Copado changes until you upload.'
      : 'Set the Copado org to open promotions and stories: <a href="#" data-tool="workbench.action.openSettings">Settings</a> \u203a Copado org \u2013 or merge two files by hand under Tools.') + '</div>' + search + '</div>';
    const recent = data.recent || [];
    const tools = '<button class="htool" data-nav="Merge"><span class="ti">' + I.merge + '</span><span class="tt"><b>Merge two versions</b><small>A permission set or profile, joined entry by entry</small></span></button>' +
      '<button class="htool" data-nav="Manual"><span class="ti">' + I.branch + '</span><span class="tt"><b>Compare versions</b><small>Two versions, pasted or chosen</small></span></button>';
    return '<div class="scroll home">' + hero + '<div class="hgrid"><div>' +
      (recent.length ? '<div class="section-title">Recent promotions</div><div class="card hrecent">' + recent.map(r => '<div class="hrow"><b>' + esc(r.name) + '</b>' + chip(r.status) + '<span class="muted">' + esc(r.from || '?') + ' ' + I.arrow + ' ' + esc(r.to || '?') + '</span><span class="spacer"></span>' +
        '<button class="btn ghost small" data-a="openRecent" data-ref="' + esc(r.name) + '">' + (r.total && r.done !== r.total ? 'Continue' : 'Open') + '</button></div>').join('') + '</div>'
        : '<div class="muted hnone">Promotions you open appear here.</div>') +
      '</div><div><div class="section-title">Tools</div>' + tools + '</div></div></div>';
  }

  // ---- Manual: two versions pasted, dropped or chosen, merged in the merge editor; a package from a commit ----
  // ---- Set up: five steps, each in words, the command to copy, a live check ----
  function openSetup() { ui.nav = 'Setup'; render(); sact('setup.check'); }
  function setupView() {
    const su = data.setup || {}, steps = su.steps || [], orgs = su.orgs || [];
    const by = id => steps.find(x => x.id === id) || { state: su.checking ? 'wait' : 'off', found: su.checking ? 'checking\u2026' : '' };
    const cmdLine = c => '<div class="sucmd"><code>' + esc(c) + '</code><button class="link" data-s="setup.copy" data-text="' + esc(c) + '">Copy</button></div>';
    const orgOpts = (v, none) => '<option value="">' + esc(none) + '</option>' + orgs.map(o => '<option value="' + esc(o.alias || o.username) + '"' + ((o.alias || o.username) === v ? ' selected' : '') + '>' + esc((o.alias ? o.alias + ' \u2013 ' : '') + o.username) + '</option>').join('');
    const step = (n, id, title, words, extra) => { const x = by(id);
      return '<div class="sustep ' + x.state + '"><div class="sun">' + (x.state === 'ok' ? I.check : n) + '</div><div class="sub2"><h3>' + esc(title) + '</h3>' + words +
        '<div class="sufound ' + x.state + '">' + esc(x.found || '') + '</div>' + (extra ? extra(x) : '') + '</div></div>'; };
    return '<div class="scroll"><div class="setup"><div class="suhead"><div><h1>Set up Release Assistant</h1><p class="muted">Five steps, each checked as you go. Nothing is stored but settings \u2013 logins stay with the Salesforce CLI, a repository token in VS Code\u2019s secret storage.</p></div>' +
      '<span class="spacer"></span><button class="btn secondary" data-s="setup.check"' + (su.checking ? ' disabled' : '') + '>' + I.refresh + (su.checking ? 'Checking\u2026' : 'Check again') + '</button><button class="btn primary" data-a="setupDone">Done \u2013 go to Promotions</button></div>' +
      step(1, 'cli', 'The Salesforce CLI', '<p>The extension runs the Salesforce CLI for every login and every query. Install it from developer.salesforce.com/tools/salesforcecli. On a company machine that cannot install, the TAR archive works: unpack it, then choose its <code>bin/sf.cmd</code> here.</p>',
        () => '<div class="suact"><button class="btn secondary" data-s="setup.cliPath">Choose the CLI\u2026</button></div>') +
      step(2, 'copado', 'Log in to the Copado org', '<p>The Salesforce org where Copado runs. In a terminal, log in once with an alias of your choice (a sandbox: add <code>--instance-url https://test.salesforce.com</code>):</p>' + cmdLine('sf org login web --alias copado'),
        x => '<div class="suact"><label>The Copado org: <select class="suorg" data-s-change="setup.copadoOrg">' + orgOpts(x.value || '', orgs.length ? 'Choose a login' : 'No logins yet \u2013 log in first') + '</select></label></div>') +
      step(3, 'envs', 'Your environments', '<p>Each Copado environment you validate against, matched to a CLI login \u2013 so the pre-check validates against the right org. Log in to each the same way, then match it here.</p>',
        x => (x.envs && x.envs.length ? '<div class="suenvs">' + x.envs.map(e => '<label><span>' + esc(e.name) + '</span><select class="suorg" data-s-change="setup.envOrg" data-env="' + esc(e.name) + '">' + orgOpts(e.org, 'Not matched') + '</select></label>').join('') + '</div>' : '')) +
      step(4, 'repo', 'The repository', '<p>Copado\u2019s Git Repository record says where it is. A token with read access is asked for once and kept in VS Code\u2019s secret storage \u2013 for the Branches tab and the pre-check\u2019s files.</p>',
        () => '<div class="suact"><button class="btn secondary" data-s="setup.repo">Connect the repository\u2026</button></div>') +
      step(5, 'net', 'Company network (optional)', '<p>Behind a proxy, or a network that inspects TLS with its own certificate: set the proxy, or a PEM file of the extra certificates.</p>',
        () => '<div class="suact"><button class="btn secondary" data-s="setup.network">Open the network settings</button></div>') +
      '</div></div>';
  }

  function manualView() {
    // Merge: its own two versions, joined; Compare: two versions side by side
    const merging = ui.nav === 'Merge', A = merging ? 'merge.' : 'manual.';
    const m = merging ? ((data.manual || {}).merge || {}) : (data.manual || {});
    const card = (side, title, sub) => {
      const d = m[side];
      const chip = d ? '<span class="chip ' + (d.valid ? 'resolved' : 'bad') + '">' + esc((d.type || 'not XML') + ' \u00b7 ' + d.lines + ' line' + (d.lines === 1 ? '' : 's') + ' \u00b7 ' + (d.valid ? 'valid' : 'not valid')) + '</span>' : '';
      const body = d ? '<div class="mcode">' + d.head.map((l, i) => '<div><span class="ln">' + (i + 1) + '</span>' + esc(l) + '</div>').join('') + (d.lines > d.head.length ? '<div class="more">\u2026 ' + (d.lines - d.head.length) + ' more lines</div>' : '') + '</div>' +
          (d.valid ? '' : '<div class="mbad">' + esc(d.problem) + '</div>')
        : '<textarea class="mpaste" data-side="' + side + '" aria-label="Paste the ' + title.toLowerCase() + ' here" placeholder="Paste here (Ctrl+V) \u00b7 or drop a file"></textarea>';
      return '<div class="card mside" data-drop="' + side + '"><div class="mhead"><b>' + title + '</b><span class="muted">' + sub + '</span><span class="spacer"></span>' + chip + '</div>' + body +
        '<div class="mfoot"><button class="link" data-m="' + A + 'pick" data-side="' + side + '">' + (d ? 'Choose another file\u2026' : 'Choose a file\u2026') + '</button>' +
        (d ? '<button class="link" data-m="' + A + 'clear" data-side="' + side + '">Clear</button>' + (d.name ? '<span class="muted mono">' + esc(d.name) + '</span>' : '') : '') + '</div></div>';
    };
    const ready = m.target && m.incoming && m.target.valid && m.incoming.valid;
    const c = m.commit;
    return '<div class="scroll"><div class="manual">' +
      '<div class="sect">' + (merging ? 'Merge two versions' : 'Compare two versions') + '</div>' +
      (merging ? '<p class="muted mintro">A permission set, profile, muting permission set, labels or translations \u2013 joined entry by entry, as a promotion\u2019s file is: nothing of the target removed, the feature\u2019s added, what grants less yours to choose.</p>' : '') +
      '<div class="mpair">' + card('target', 'Target', merging ? 'what the org or branch has now' : 'the target branch') +
      '<div class="mmid"><button class="btn secondary icon" data-m="' + A + 'swap" title="Swap the two sides" aria-label="Swap the two sides"' + (m.target || m.incoming ? '' : ' disabled') + '>\u21c4</button></div>' +
      card('incoming', merging ? 'Feature' : 'Incoming', merging ? 'the change to bring in' : 'the feature branch') + '</div>' +
      '<div class="actions"><button class="btn primary" data-m="' + (merging ? 'merge.run' : 'manual.merge') + '"' + (ready ? '' : ' disabled') + '>' + (merging ? I.merge + 'Merge in the editor' : 'Compare') + '</button>' +
      (merging ? '<span class="muted">Save writes the result where you choose \u2013 the two versions are never changed.</span>' : '') + '<button class="btn secondary" data-m="' + A + 'clearBoth"' + (m.target || m.incoming ? '' : ' disabled') + '>\u2715 Clear both</button><span class="muted">Side by side \u2013 both editable: format, sort, remove duplicates, save either as a file</span></div>' +
      (!merging && m.last ? '<div class="card mlast"><b>Last comparison</b><span class="muted">' + esc(m.last.type) + ' \u00b7 ' + esc(ago(m.last.at)) + '</span><span class="spacer"></span><button class="btn secondary small" data-m="manual.again">Open again</button></div>' : '') +
      (merging ? '' : (
      '<div class="sect">Package from a Copado commit</div>' +
      '<div class="card mside" data-drop="commit">' + (c ? '<div class="mhead"><b>' + esc(c.name || 'Commit') + '</b><span class="muted">' + plural(c.components || 0, 'component') + '</span><span class="spacer"></span><button class="link" data-m="manual.commitClear">Clear</button></div>'
        : '<textarea class="mpaste small" data-side="commit" aria-label="Paste a Copado commit file here" placeholder="Paste or drop a Copado commit file \u2013 the \u201cCopado Commit changes\u201d of a story"></textarea>') +
      '<div class="mfoot">' + (c ? '' : '<button class="link" data-m="manual.commitPick">Choose a file\u2026</button>') +
      '<span class="spacer"></span><button class="btn secondary small" data-m="manual.package"' + (c ? '' : ' disabled') + '>Generate package.xml</button><button class="btn secondary small" data-m="manual.validate">Validate against an org\u2026</button></div></div>')) +
      '</div></div>';
  }
  // pasting or dropping into a card: its text to the extension, which keeps it
  // ---- Compare: two branches, every file that differs - opened in the merge editor ----
  // ---- Compare: the same chips, icons and buttons throughout ----
  // 6.3: Compare branches lives in media/page-compare.js - made when first drawn, once everything it shares exists
  let compareMod = null;
  const cmp = () => compareMod || (compareMod = window.CRA_COMPARE({ sv, I, esc, CICON, ui, data: () => data, ago, cact, on, render }));
  function compareView() { return cmp().compareView(); }
  function compareEvents() { return cmp().compareEvents(); }

  function manualEvents() {
    if (typeof document.querySelectorAll !== 'function') return;
    const A = ui.nav === 'Merge' ? 'merge.' : 'manual.';
    const send = (side, text, name) => side === 'commit' ? mact('manual.commitSet', { text, name }) : mact(A + 'set', { side, text, name });
    for (const t of document.querySelectorAll('.mpaste')) {
      on(t, 'paste', e => { const text = e.clipboardData && e.clipboardData.getData('text'); if (text) { e.preventDefault(); send(t.dataset.side, text, null); } });
      on(t, 'input', () => { if (t.value.trim().length > 20) send(t.dataset.side, t.value, null); });
    }
    for (const c of document.querySelectorAll('[data-drop]')) {
      on(c, 'dragover', e => { e.preventDefault(); c.classList.add('over'); });
      on(c, 'dragleave', () => c.classList.remove('over'));
      on(c, 'drop', e => {
        e.preventDefault(); c.classList.remove('over');
        const side = c.dataset.drop, dt = e.dataTransfer;
        const f = dt && dt.files && dt.files[0];
        if (f && typeof FileReader !== 'undefined') { const r = new FileReader(); r.onload = () => send(side, String(r.result), f.name); r.readAsText(f); return; }
        // from VS Code's Explorer: the file's address
        const u = dt && (dt.getData('text/uri-list') || dt.getData('text/plain'));
        if (u && side !== 'commit') mact(A + 'dropUri', { side, uri: u.split(/\r?\n/)[0] });
      });
    }
  }

  // 6.3: a drawing applied to the page element by element - only what differs is touched
  const canMorph = typeof HTMLTemplateElement !== 'undefined' && app && app.childNodes && typeof document.createElement === 'function';
  function paint(html) {
    if (!canMorph || !app.firstChild) { app.innerHTML = html; return; }
    const t = document.createElement('template');
    t.innerHTML = html;
    morph(app, t.content);
  }
  function morph(a, b) {
    const ac = [...a.childNodes], bc = [...b.childNodes];
    for (let i = 0; i < bc.length; i++) {
      const x = ac[i], y = bc[i];
      if (!x) { a.appendChild(y); continue; }
      if (x.nodeType !== y.nodeType || x.nodeName !== y.nodeName || (x.nodeType === 1 && (x.id || '') !== (y.id || ''))) { a.replaceChild(y, x); continue; }
      if (x.nodeType !== 1) { if (x.nodeValue !== y.nodeValue) x.nodeValue = y.nodeValue; continue; }
      for (const at of [...x.attributes]) if (!y.hasAttribute(at.name) && !(x.nodeName === 'DETAILS' && at.name === 'open')) x.removeAttribute(at.name);
      for (const at of [...y.attributes]) if (x.getAttribute(at.name) !== at.value) x.setAttribute(at.name, at.value);
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(x.nodeName)) {
        if (x !== document.activeElement && x.value !== y.value) x.value = y.value;
        if (x.type === 'checkbox' || x.type === 'radio') x.checked = y.hasAttribute('checked');
        if (x.nodeName === 'TEXTAREA') continue;
      }
      morph(x, y);
    }
    for (let i = ac.length - 1; i >= bc.length; i--) a.removeChild(ac[i]);
  }
  // 6.3.2: a branch picker's list is placed over the page, never inside the panel that scrolls - so no panel cuts it
  // off; it opens below its box, or above when there is more room there, as tall as the window allows
  function placeLists() {
    if (!app.querySelector || typeof window.innerHeight !== 'number') return;
    const l = app.querySelector('.clist');
    if (!l || !l.parentElement || !l.parentElement.getBoundingClientRect) return;
    const box = l.parentElement.getBoundingClientRect(), h = window.innerHeight, w = window.innerWidth;
    const below = h - box.bottom - 10, above = box.top - 10;
    const up = below < 200 && above > below;
    const width = Math.max(260, box.width);
    l.style.position = 'fixed';
    l.style.left = Math.max(4, Math.min(box.left, w - width - 4)) + 'px';
    l.style.width = width + 'px';
    l.style.maxHeight = Math.max(120, Math.min(360, up ? above : below)) + 'px';
    if (up) { l.style.top = 'auto'; l.style.bottom = (h - box.top + 2) + 'px'; } else { l.style.bottom = 'auto'; l.style.top = (box.bottom + 2) + 'px'; }
  }
  window.addEventListener('resize', () => placeLists());
  // the page scrolled under an open list: the list follows its box
  document.addEventListener('scroll', ev => { if (ev.target && ev.target.classList && ev.target.classList.contains('clist')) return; placeLists(); }, true);

  // one handler per element and event - an element kept from the last drawing gets the new one, not a second
  const on = (el, type, fn) => { const k = '__on_' + type; if (el[k] && el.removeEventListener) el.removeEventListener(type, el[k]); el[k] = fn; el.addEventListener(type, fn); };

  function render() {
    if (!data) { app.innerHTML = '<div class="empty">Loading\u2026</div>'; return; }
    // keep the caret where it was: a redraw replaces every element
    const a = document.activeElement, focus = a && a.id ? { id: a.id, pos: a.selectionStart } : null;
    const body = ui.nav === 'Setup' ? setupView() : TOOL_NAVS.includes(ui.nav) ? '<div class="toolwrap">' + toolsNav() + '<div class="toolbody">' + (ui.nav === 'Compare' ? compareView() : manualView()) + '</div></div>' : promotions();
    app.className = ui.busy ? 'is-busy' : '';
    // 6.3: patched in place - what did not change stays as it is: its scroll, its focus, an open details
    paint(topbar(ui.nav === 'Promotions' ? data.current : null) + body);
    const bind = (id, key, submit) => { const el = document.getElementById(id); if (!el) return; on(el, 'input', () => { ui[key] = el.value; keep(); }); on(el, 'keydown', ev => { if (ev.key === 'Enter') submit(); }); };
    bind('ref', 'ref', openRef); bind('href', 'href', openAny);
    const cn = document.getElementById('cname'); if (cn) on(cn, 'input', () => { ui.compName = cn.value; render(); });
    if (ui.nav === 'Manual' || ui.nav === 'Merge') manualEvents();
    if (ui.nav === 'Compare') compareEvents();
    const f = document.getElementById('filter'); if (f) on(f, 'input', () => { ui.filter = f.value; render(); });
    const ef = document.getElementById('efilter'); if (ef) on(ef, 'input', () => { ui.eq = ef.value; render(); });
    // each strip segment's share - set by script: the page's policy allows no inline style
    placeLists();
    if (app.querySelectorAll) { app.querySelectorAll('[data-n]').forEach(i => { i.style.flex = i.dataset.n; }); app.querySelectorAll('[data-w]').forEach(i => { i.style.width = i.dataset.w + '%'; }); }
    const back = focus && document.getElementById(focus.id);
    // putting the caret back is not a new focus: a branch list closed stays closed
    if (back) { ui.restoring = true; back.focus(); ui.restoring = false; if (focus.pos != null && back.setSelectionRange) back.setSelectionRange(focus.pos, focus.pos); }
    else if (ui.nav === 'Promotions' && !data.current) { const r = document.getElementById('ref'); if (r) r.focus(); }
  }
  const openRef = () => { if (ui.ref.trim()) act('open', { ref: ui.ref.trim() }); };
  // Home's one box: a promotion's number or its Copado link (D2) - a story's number is not a promotion
  const openAny = () => {
    const v = ui.href.trim(); if (!v) return;
    if (/^US-\d+$/i.test(v)) { ui.boxNote = 'Enter the promotion\u2019s number or its Copado link \u2013 ' + v + ' is a user story.'; render(); return; }
    ui.boxNote = '';
    ui.nav = 'Promotions'; ui.ref = v; keep(); render(); act('open', { ref: v });
  };

  // 6.2: the file list by keyboard - up and down move, Space selects, Enter opens
  document.addEventListener('keydown', ev => {
    if (ui.nav !== 'Promotions' || ui.tab !== 'Files' || !data || !data.current || !document.querySelectorAll) return;
    const tag = (ev.target && ev.target.tagName) || '';
    if (/INPUT|TEXTAREA|SELECT/.test(tag) || ev.altKey || ev.ctrlKey || ev.metaKey) return;
    const rows = [...document.querySelectorAll('.list [data-sel]')].map(b => b.dataset.sel);
    if (!rows.length) return;
    const i = Math.max(0, rows.indexOf(ui.sel));
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') { ev.preventDefault(); ui.sel = rows[Math.min(rows.length - 1, Math.max(0, i + (ev.key === 'ArrowDown' ? 1 : -1)))]; keep(); render(); const el = document.querySelector('.list [data-sel="' + (window.CSS && CSS.escape ? CSS.escape(ui.sel) : ui.sel) + '"]'); if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' }); return; }
    if (ev.key === ' ' && ui.sel && data.current.state.files[ui.sel]) { ev.preventDefault(); ui.pick = Object.assign({}, ui.pick, { [ui.sel]: !(ui.pick || {})[ui.sel] }); return render(); }
    if (ev.key === 'Enter' && ui.sel && data.current.state.files[ui.sel]) { ev.preventDefault(); return act('review', { rel: ui.sel }); }
  });
  app.addEventListener('click', ev => {
    const t = ev.target.closest('[data-a],[data-sel],[data-tab],[data-tool],[data-nav],[data-l],[data-m],[data-s],[data-c],[data-cpick],[data-cmore],[data-ctopen],[data-ctype],[data-ctclear]');
    // a click outside an open list closes it
    if ((ui.copen || ui.ctopen) && !ev.target.closest('.cbox')) { ui.copen = null; ui.cq = {}; ui.ctopen = false; if (!t) { render(); return; } }
    if (!t) return;
    ev.preventDefault();
    if (t.dataset.nav) {
      if (t.dataset.nav === 'Promotions' && ui.nav === 'Promotions' && data.current) { ui.sel = null; ui.modal = false; ui.tab = 'Files'; keep(); render(); return act('home'); }
      ui.nav = t.dataset.nav; keep(); return render();
    }
    if (t.dataset.tool) return vscode.postMessage({ type: 'tool', id: t.dataset.tool });
    if (t.dataset.m) { if (!t.disabled) mact(t.dataset.m, { side: t.dataset.side }); return; }
    if (t.dataset.s) { if (!t.disabled) sact(t.dataset.s, { text: t.dataset.text }); return; }
    // closed at once - not left open until the extension answers (it sends nothing when the branch did not change)
    if (t.dataset.cpick) { ui.copen = null; ui.cq = {}; render(); cact('compare.set', { side: t.dataset.cpick, value: t.dataset.branch }); return; }
    if (t.dataset.cmore) { ui.climit = (ui.climit || 50) + 50; render(); return; }
    if (t.dataset.ctopen) { ui.ctopen = !ui.ctopen; ui.ctq = ''; render(); if (ui.ctopen && typeof document.querySelector === 'function') { const g = document.querySelector('.ctq'); if (g) g.focus(); } return; }
    if (t.dataset.ctype) { const set = new Set(ui.ctypes || []); if (set.has(t.dataset.ctype)) set.delete(t.dataset.ctype); else set.add(t.dataset.ctype); ui.ctypes = [...set]; ui.climit = 50; render(); return; }
    if (t.dataset.ctclear) { ui.ctypes = []; ui.climit = 50; render(); return; }
    if (t.dataset.c) { if (!t.disabled) { if (t.dataset.c === 'compare.run' || t.dataset.c === 'compare.reset') { ui.climit = 50; ui.casked = new Set(); ui.ctypes = []; ui.cfilter = ''; ui.cq = {}; ui.copen = null; ui.ctopen = false; } cact(t.dataset.c, { path: t.dataset.path }); } return; }
    if (t.dataset.sel) { ui.sel = t.dataset.sel; if (t.dataset.go) ui.tab = t.dataset.go; keep(); return render(); }
    if (t.dataset.tab) { ui.tab = t.dataset.tab; ui.modal = false; keep(); return render(); }
    const a = t.dataset.a, rel = ui.sel;
    if (a === 'precheck') { ui.tab = 'Pre-check'; ui.modal = false; keep(); render(); }
    if (a === 'exportMissing') { ui.modal = false; render(); }
    if (a === 'open') return openRef();
    if (a === 'homeOpen') return openAny();
    if (a === 'openRecent') return act('open', { ref: t.dataset.ref });
    if (a === 'uploadAsk') { ui.modal = true; return render(); }
    if (a === 'cancel') { ui.modal = false; return render(); }
    if (a === 'toggleStatus') { ui.setStatus = !ui.setStatus; return render(); }
    if (a === 'upload') { const only = ui.modal && ui.modal.only; ui.modal = false; render(); const pl = (data.current && data.current.plan) || {};
      // the status only where the dialog offered it - the last conflicts; for one file, only when it is the last
      const offered = !!pl.last && (!only || (pl.ready || []).length === 1);
      return act('upload', Object.assign({ status: offered && ui.setStatus, recreate: offerRecreate(data.current) && ui.setRecreate }, only ? { only } : {})); }
    if (a === 'uploadOneAsk') { ui.modal = { only: ui.sel }; return render(); }
    // 6.1: the file list - chips, groups that fold, five rows then more, boxes for several at once
    if (a === 'lf') { ui.lf = t.dataset.v; keep(); return render(); }
    if (a === 'gfold') { const k = t.dataset.v, g = ui.gfold || {}; const was = g[k] != null ? g[k] : k !== 'review'; ui.gfold = Object.assign({}, g, { [k]: !was }); keep(); return render(); }
    if (a === 'tmore') { ui.tmore = Object.assign({}, ui.tmore, { [t.dataset.v]: true }); return render(); }
    if (a === 'pick') { ui.pick = Object.assign({}, ui.pick, { [t.dataset.v]: !(ui.pick || {})[t.dataset.v] }); return render(); }
    if (a === 'pickNone') { ui.pick = {}; return render(); }
    if (a === 'pickAll') { const g = GROUPS.find(x => x[0] === t.dataset.v); const p = Object.assign({}, ui.pick); for (const [rel, e] of Object.entries(data.current.state.files)) if (g && g[3].includes(e.state) && ['review', 'code', 'error', 'auto', 'resolved'].includes(e.state)) p[rel] = true; ui.pick = p; return render(); }
    if (a === 'bulkReady') { const rels = Object.keys(ui.pick || {}).filter(r => ui.pick[r]); ui.pick = {}; render(); return act('acceptMany', { rels }); }
    if (a === 'ufold') { ui.ufold = Object.assign({}, ui.ufold, { [t.dataset.v]: !(ui.ufold || {})[t.dataset.v] }); return render(); }
    if (a === 'toolNav') { ui.nav = t.dataset.v; ui.lastTool = t.dataset.v; keep(); return render(); }
    if (a === 'bulk') { const rels = Object.keys(ui.pick || {}).filter(r => ui.pick[r]); ui.pick = {}; render(); return act('useSideMany', { rels, side: t.dataset.v }); }
    // 6.1: the pre-check's errors and the components - tables that fold
    if (a === 'efold') { ui.efold = Object.assign({}, ui.efold, { [t.dataset.v]: t.dataset.o !== '1' }); return render(); }
    // 6.3: fifty more at a time, not all at once
    if (a === 'emore') { ui.emore = Object.assign({}, ui.emore, { [t.dataset.v]: ((ui.emore || {})[t.dataset.v] || 5) + 50 }); return render(); }
    if (a === 'eby') { ui.eby = t.dataset.v; ui.efold = {}; ui.emore = {}; return render(); }
    if (a === 'eall') { const open = t.dataset.v === 'open'; const f = {}; for (const k of ui._ekeys || []) f[k] = open; ui.efold = f; if (open) ui.emore = Object.assign({}, ui.emore, f); return render(); }
    if (a === 'cmoreRows') { ui.cmore = Object.assign({}, ui.cmore, { [t.dataset.v]: true }); return render(); }
    if (a === 'cAll') { const close = t.dataset.v === 'close'; const f = {}; for (const k of ui._ckeys || []) f[k] = close; ui.compFold = f; return render(); }
    if (a === 'tfold') { ui.tfold = Object.assign({}, ui.tfold, { [t.dataset.v]: !(ui.tfold || {})[t.dataset.v] }); keep(); return render(); }
    if (a === 'toggleRecreate') { ui.setRecreate = !ui.setRecreate; return render(); }
    if (a === 'earlier') { ui.earlier = !ui.earlier; return render(); }
    if (a === 'compFilter') { ui.compFilter = t.dataset.v; return render(); }
    if (a === 'borrow') { const miss = (data.current.precheck || {}).missing || []; return act('borrow', { items: miss.filter(m => (ui.bsel || {})[bkey(m)] !== false).map(m => ({ type: m.type, name: m.name })) }); }
    if (a === 'borrowPick') { ui.bpick = true; ui.bchosen = {}; ui.bq = ''; render(); return act('borrowList', { type: ui.btype || 'CustomField', q: '' }); }
    if (a === 'borrowClose') { ui.bpick = false; return render(); }
    if (a === 'borrowAdd') { const items = Object.keys(ui.bchosen || {}).map(k => ({ type: k.slice(0, k.indexOf(':')), name: k.slice(k.indexOf(':') + 1) })); ui.bpick = false; render(); return act('borrow', { items }); }
    if (a === 'unborrow') return act('unborrow', { key: t.dataset.key });
    if (a === 'unborrowAll') return act('unborrowAll');
    if (a === 'compFold') { ui.compFold = Object.assign({}, ui.compFold, { [t.dataset.v]: !(ui.compFold || {})[t.dataset.v] }); return render(); }
    if (a === 'recreate') return act('recreate', { value: t.dataset.value === '1' });
    if (a === 'revise') { if (t.dataset.rel) { ui.sel = t.dataset.rel; ui.tab = 'Files'; keep(); render(); } return act('revise', { rel: t.dataset.rel || rel }); }

    if (a === 'pcFilter') { ui.pcf = t.dataset.v; return render(); }
    if (a === 'pcOpen') { ui.pcOpen = !ui.pcOpen; return render(); }
    if (a === 'pcUsed') { ui.pcUsedOpen = !ui.pcUsedOpen; return render(); }
    if (a === 'pcfold') { ui.pcfold = Object.assign({}, ui.pcfold, { [t.dataset.v]: !(ui.pcfold || {})[t.dataset.v] }); return render(); }
    if (['pcEdit', 'pcDiff', 'pcRemove', 'pcUndo'].includes(a)) return act(a, { rel: t.dataset.v });
    if (['pcAddFile', 'pcFetch', 'pcSaveFiles', 'pcPackage', 'pcCopyRemoved', 'pcReport'].includes(a)) return act(a, {});
    if (a === 'openSetup') { ui.pmenu = false; return openSetup(); }
    if (a === 'setupDone') { ui.nav = 'Promotions'; ui.setupSeen = true; keep(); return render(); }
    if (a === 'pageMenu') { ui.pmenu = !ui.pmenu; return render(); }
    if (ui.pmenu) { ui.pmenu = false; render(); }
    if (a === 'home') { ui.sel = null; ui.modal = false; ui.tab = 'Files'; keep(); render(); return act('home'); }
    act(a, { rel });
  });
  document.addEventListener('keydown', ev => { if (ev.key === 'Escape' && ui.modal) { ui.modal = false; render(); } });

  // borrowing: the boxes, and the picker's type and search
  document.addEventListener('change', e => {
    const x = e.target;
    if (x.dataset && x.dataset.bsel) { ui.bsel = Object.assign({}, ui.bsel, { [x.dataset.bsel]: x.checked }); return render(); }
    if (x.dataset && x.dataset.bpick) { const c = Object.assign({}, ui.bchosen); if (x.checked) c[x.dataset.bpick] = true; else delete c[x.dataset.bpick]; ui.bchosen = c; return render(); }
    if (x.id === 'btype') { ui.btype = x.value; render(); act('borrowList', { type: x.value, q: ui.bq || '' }); }
  });
  document.addEventListener('input', e => {
    if (e.target.id !== 'bq') return;
    ui.bq = e.target.value; clearTimeout(ui.bqT); ui.bqT = setTimeout(() => act('borrowList', { type: ui.btype || 'CustomField', q: ui.bq }), 250);
  });
  window.addEventListener('message', ev => {
    const m = ev.data || {};
    if (m.type === 'state') {
      // a promotion just opened - from Home, a search, a recent one: shown on Promotions
      const was = data && data.current ? data.current.promotion.id : null;
      data = m.data;
      // the first time - no Copado org set, Set up not closed before: it opens by itself, once
      if (!ui.setupTried && data.setup && data.setup.needed && !ui.setupSeen) { ui.setupTried = true; ui.nav = 'Setup'; sact('setup.check'); }
      const now = data.current ? data.current.promotion.id : null;
      if (now && now !== was && ui.nav !== 'Promotions') { ui.nav = 'Promotions'; keep(); }
      render();
    }
    if (m.type === 'busy') { ui.busy = m.on; render(); }
    if (m.type === 'nav' && m.nav === 'Setup') { openSetup(); return; }
    if (m.type === 'nav' && NAVS.includes(m.nav)) { ui.nav = m.nav; ui.tab = 'Files'; keep(); render(); }
    // 6.0: from the side bar - the pre-check's tab, or the upload's checklist
    // 6.2: only the parts that changed
    if (m.type === 'patch' && data) { Object.assign(data, m.data || {}); for (const k of m.removed || []) delete data[k]; render(); return; }
    if (m.type === 'nav' && m.nav === 'Pre-check') { ui.nav = 'Promotions'; ui.tab = 'Pre-check'; keep(); render(); }
    if (m.type === 'nav' && m.nav === 'upload') { ui.nav = 'Promotions'; ui.tab = 'Files'; ui.modal = true; keep(); render(); }
  });
  render();
  vscode.postMessage({ type: 'ready' });
})();
