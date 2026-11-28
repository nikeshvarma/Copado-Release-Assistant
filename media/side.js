// the side bar's Promotion view: the open promotion in a few lines, and its next step - drawn from what the extension sends
(function () {
  const vscode = acquireVsCodeApi();
  const app = document.getElementById('app');
  const C = { 'git-pull-request': '\uea64', 'git-merge': '\ueafe', beaker: '\uea79', 'cloud-upload': '\ueac3', 'arrow-right': '\uea9c', 'go-to-file': '\uea94', 'link-external': '\ueb14', refresh: '\ueb37', gear: '\ueaf8' };
  const ci = n => '<i class="ci ci-' + (C[n] || '').charCodeAt(0).toString(16) + '" aria-hidden="true"></i>';
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  let state = null;
  function draw() {
    const s = state;
    if (!s || !s.promotion) {
      app.innerHTML = '<div class="t">Open a promotion</div><input id="ref" placeholder="P12345, US-0012345 or a Copado link" aria-label="Promotion">' +
        '<div class="btns"><button id="open"' + (s && s.copadoOrg ? '' : ' disabled') + '>' + ci('go-to-file') + 'Open promotion</button></div>' +
        (s && s.copadoOrg ? '<p>Every conflict file is fetched at once from Copado. Nothing is written until you upload.</p>' : '<p>Set up the Copado org first.</p><div class="btns"><button class="s" id="setup">' + ci('gear') + 'Set up</button></div>');
      return;
    }
    const c = s.counts, all = Math.max(1, c.todo + c.ready + c.up + c.copado);
    const seg = (k, n) => n ? '<i class="' + k + '" data-n="' + n + '"></i>' : '';
    app.innerHTML = '<h2>' + ci('git-pull-request') + esc(s.promotion) + '<span class="pill ' + (c.todo ? 'todo' : 'ready') + '">' + esc(s.status || (c.todo ? 'To resolve' : 'All resolved')) + '</span></h2>' +
      '<div class="route">' + esc(s.from || '?') + ' ' + ci('arrow-right') + ' ' + esc(s.to || '?') + '</div>' +
      '<div class="strip" title="' + all + ' conflict files">' + seg('up', c.up) + seg('ready', c.ready) + seg('todo', c.todo) + seg('copado', c.copado) + '</div>' +
      '<div class="legend"><span><b>' + c.todo + '</b>to resolve</span><span><b>' + c.ready + '</b>ready</span><span><b>' + c.up + '</b>uploaded</span></div>' +
      '<div class="btns">' + (c.todo ? '<button id="next">' + ci('git-merge') + 'Resolve next</button>' : c.ready ? '<button id="upload">' + ci('cloud-upload') + 'Upload ' + c.ready + '</button>' : '<button id="page">' + ci('link-external') + 'Open the page</button>') +
      '<div class="row2"><button class="s" id="precheck"' + (s.precheckRunning ? ' disabled' : '') + '>' + ci('beaker') + (s.precheckRunning ? 'Pre-check running' : 'Pre-check') + '</button>' +
      (c.todo && c.ready ? '<button class="s" id="upload">' + ci('cloud-upload') + 'Upload ' + c.ready + '</button>' : '<button class="s" id="refresh">' + ci('refresh') + 'Refresh</button>') + '</div></div>';
  }
  // each segment's share, set by script - the view's policy allows no inline style
  const sizeStrip = () => app.querySelectorAll('.strip i[data-n]').forEach(i => { i.style.flex = i.dataset.n; });
  app.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b || b.disabled) return;
    if (b.id === 'open') { const v = (document.getElementById('ref') || {}).value; if (v && v.trim()) vscode.postMessage({ type: 'open', ref: v.trim() }); return; }
    vscode.postMessage({ type: b.id });
  });
  app.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'ref') document.getElementById('open').click(); });
  window.addEventListener('message', e => { if (e.data && e.data.type === 'state') { state = e.data.state; draw(); sizeStrip(); } });
  vscode.postMessage({ type: 'ready' });
})();
