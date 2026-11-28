'use strict';

/**
 * What the 3.x tests share: fakes of VS Code, Copado and the page, and the module-level helpers. Split out of
 * smoke3.js in 6.3.1; each part takes what it needs with make(h).
 *
 * Formerly: the tests of 3.0: proxy, repository from Copado, stage rules, the
 * pipeline's steps, story journeys, back-promotions and hotfixes, Copado's
 * deployment followed, the readiness report, the page's views, and the
 * promotion branch validated end to end. Registered by smoke.js.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const rmTree = require('./rmTree');
const http = require('http');
const https = require('https');
const net = require('net');

const FIX = p => path.join(__dirname, 'fixtures', p);

/** A local proxy: CONNECT tunnels to the fake TLS server, absolute-form requests to the fake web server, optional login. */
async function fakeProxy(o) {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ method: req.method, url: req.url, auth: req.headers['proxy-authorization'] || null });
    if (o.auth && req.headers['proxy-authorization'] !== o.auth) { res.writeHead(407, { 'Proxy-Authenticate': 'Basic' }); return res.end(); }
    const u = new URL(req.url);
    const up = http.request({ host: '127.0.0.1', port: o.plainPort, path: u.pathname + u.search, method: req.method, headers: Object.assign({}, req.headers, { host: u.host }) }, r => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    req.pipe(up);
  });
  server.on('connect', (req, socket) => {
    seen.push({ method: 'CONNECT', url: req.url, auth: req.headers['proxy-authorization'] || null });
    if (o.auth && req.headers['proxy-authorization'] !== o.auth) { socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n'); return; }
    const up = net.connect(o.tlsPort, '127.0.0.1', () => { socket.write('HTTP/1.1 200 Connection Established\r\n\r\n'); up.pipe(socket); socket.pipe(up); });
    up.on('error', () => socket.destroy());
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { server, url: 'http://127.0.0.1:' + server.address().port, seen };
}


function make(h) {
  /** Copado's job records: the newer JobExecution tree, or the older Deployment one. */
  function jobOrg(kind) {
    const { createOrg } = require('./fixtures/fake-org');
    const t = (m, s) => '2026-11-12T10:' + String(m).padStart(2, '0') + ':' + String(s || 0).padStart(2, '0') + '.000+0000';
    if (kind === 'new') {
      return createOrg({
        copado__Promotion__c: { fields: ['Name'] },
        copado__JobExecution__c: { fields: ['Name', 'copado__Promotion__c', 'copado__Status__c', 'copado__ErrorMessage__c', 'copado__DataJson__c', 'CreatedDate', 'LastModifiedDate'], refs: { copado__Promotion__c: 'copado__Promotion__c' } },
        copado__JobStep__c: { fields: ['Name', 'copado__JobExecution__c', 'copado__Status__c', 'copado__Order__c', 'copado__Type__c', 'copado__ResultDataJson__c', 'CreatedDate', 'LastModifiedDate'], refs: { copado__JobExecution__c: 'copado__JobExecution__c' } },
        copado__Result__c: { fields: ['Name', 'copado__JobStep__c', 'copado__Progress_Status__c', 'copado__Status__c', 'copado__Error_Message__c', 'copado__Result_Data__c', 'CreatedDate', 'LastModifiedDate'], refs: { copado__JobStep__c: 'copado__JobStep__c' } },
        Attachment: { fields: ['Name', 'ParentId', 'BodyLength', 'CreatedDate'] }
      }, {
        copado__Promotion__c: [{ Id: 'P1', Name: 'P0003' }],
        copado__JobExecution__c: [{ Id: 'J1', Name: 'JE-0001', copado__Promotion__c: 'P1', copado__Status__c: 'Error', copado__ErrorMessage__c: 'Deployment failed', CreatedDate: t(1), LastModifiedDate: t(9) },
          { Id: 'J0', Name: 'JE-0000', copado__Promotion__c: 'P1', copado__Status__c: 'Successful', CreatedDate: t(0), LastModifiedDate: t(0, 30) }],
        copado__JobStep__c: [{ Id: 'S2', Name: 'Deploy', copado__JobExecution__c: 'J1', copado__Status__c: 'Failed', copado__Order__c: 2, copado__Type__c: 'Function', CreatedDate: t(2) },
          { Id: 'S1', Name: 'Prepare', copado__JobExecution__c: 'J1', copado__Status__c: 'Success', copado__Order__c: 1, copado__Type__c: 'Function', CreatedDate: t(3) }],
        copado__Result__c: [{ Id: 'RS', Name: 'R-1', copado__JobStep__c: 'S2', copado__Progress_Status__c: '100%', copado__Status__c: 'Failed', CreatedDate: t(4),
          copado__Result_Data__c: JSON.stringify([{ l: 'INFO', m: 'ApexClass Ignored: not an error', t: '' }, { l: 'ERROR', m: '[ApexClass] AccountService - Variable does not exist: rate (line 12, column 5)', t: '' }]) }],
        Attachment: [{ Id: 'AT9', Name: 'R-1.json', ParentId: 'RS', BodyLength: 10, CreatedDate: t(5) }]
      }, { AT9: JSON.stringify({ details: { componentFailures: [{ componentType: 'PermissionSet', fullName: 'Sales', problem: 'In field: field - no CustomField named Invoice__c.Region__c found', lineNumber: '3' }] } }) });
    }
    return createOrg({
      copado__Promotion__c: { fields: ['Name'] },
      copado__Deployment__c: { fields: ['Name', 'copado__Promotion__c', 'copado__Status__c', 'CreatedDate', 'LastModifiedDate'], refs: { copado__Promotion__c: 'copado__Promotion__c' } },
      copado__Step__c: { fields: ['Name', 'copado__Deployment__c', 'copado__Status__c', 'copado__Order__c', 'CreatedDate'], refs: { copado__Deployment__c: 'copado__Deployment__c' } },
      copado__Deployment_Job__c: { fields: ['Name', 'copado__Step__c', 'copado__Status__c', 'copado__Deployed__c', 'CreatedDate'], refs: { copado__Step__c: 'copado__Step__c' } }
    }, {
      copado__Promotion__c: [{ Id: 'P1', Name: 'P0003' }],
      copado__Deployment__c: [{ Id: 'D1', Name: 'Deploy P0003', copado__Promotion__c: 'P1', copado__Status__c: 'In progress', CreatedDate: t(1), LastModifiedDate: t(2) }],
      copado__Step__c: [{ Id: 'ST1', Name: 'Metadata', copado__Deployment__c: 'D1', copado__Status__c: 'In progress', copado__Order__c: 1, CreatedDate: t(1) }],
      copado__Deployment_Job__c: [{ Id: 'DJ1', Name: 'to uat', copado__Step__c: 'ST1', copado__Status__c: 'Pending', copado__Deployed__c: 40, CreatedDate: t(1) }]
    }, {});
  }

  /** A stand-in VS Code with everything release.js and the pages use; answers are queued per kind and matched by text. */
  function fakeCode(root, settings) {
    const log = { info: [], warn: [], error: [], inputs: [], picks: [], opened: [], commands: [], progress: [] };
    const answers = { info: [], warn: [], error: [], input: [], pick: [] };
    const config = Object.assign({}, settings);
    const registered = {};
    const answer = (kind, msg, arg) => {
      const i = answers[kind].findIndex(a => !a.re || a.re.test(msg));
      if (i === -1) return undefined;
      const a = answers[kind].splice(i, 1)[0];
      return typeof a.v === 'function' ? a.v(arg !== undefined ? arg : msg) : a.v;
    };
    class Emitter { constructor() { this.fns = []; this.event = fn => { this.fns.push(fn); return { dispose() {} }; }; } fire(x) { this.fns.forEach(f => f(x)); } dispose() {} }
    const Uri = { file: p => ({ scheme: 'file', fsPath: p, path: p, toString: () => 'file://' + p }), joinPath: (u, ...x) => Uri.file(path.join(u.fsPath, ...x)), parse: v => ({ scheme: 'untitled', fsPath: v, toString: () => v }) };
    const vs = {
      log, answers, config, registered, Uri, EventEmitter: Emitter,
      TreeItem: class { constructor(label, state) { this.label = label; this.collapsibleState = state; } }, TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
      ThemeIcon: function (id) { this.id = id; }, ThemeColor: function (id) { this.id = id; }, MarkdownString: function (v) { this.value = v; },
      Range: function () {}, Position: function () {}, Selection: function () {}, WorkspaceEdit: function () { this.replace = () => {}; },
      Diagnostic: function (r, m) { this.message = m; }, DiagnosticSeverity: { Error: 0, Warning: 1 }, ProgressLocation: { Notification: 15 },
      ConfigurationTarget: { Global: 1, Workspace: 2 }, TextEditorRevealType: { InCenter: 2 }, FileType: { Directory: 2 }, ViewColumn: { One: 1 },
      RelativePattern: function (b, p) { this.base = b; this.pattern = p; },
      window: {
        createTreeView: () => ({ dispose() {} }), createOutputChannel: () => ({ appendLine() {}, append() {}, show() {}, clear() {}, dispose() {} }),
        withProgress: async (o, fn) => { log.progress.push({ title: o.title, location: o.location }); return fn({ report() {} }, { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) }); },
        showInformationMessage: async (m) => { log.info.push(m); return answer('info', m); },
        showWarningMessage: async (m, o, ...items) => { log.warn.push(m); if (o && o.detail) (log.details = log.details || []).push(o.detail); return answer('warn', m, items.length && typeof items[0] === 'object' ? items : undefined); },
        showErrorMessage: async (m) => { log.error.push(m); return answer('error', m); },
        showInputBox: async o => { log.inputs.push(o); return answer('input', (o.title || '') + ' ' + (o.prompt || '')); },
        showQuickPick: async (items, o) => { log.picks.push({ items, o }); return answer('pick', (o && (o.title || o.placeHolder)) || '', items); },
        showTextDocument: async u => { log.opened.push(u && u.fsPath ? u.fsPath : u); return {}; }, showOpenDialog: async () => undefined,
        setStatusBarMessage: () => ({ dispose() {} }), activeTextEditor: undefined, visibleTextEditors: []
      },
      workspace: {
        isTrusted: true, workspaceFolders: [{ uri: Uri.file(root) }], textDocuments: [],
        getConfiguration: section => ({ get: (k, d) => { const key = (section ? section + '.' : '') + k; return key in config ? config[key] : d; },
          update: async (k, v) => { config[(section ? section + '.' : '') + k] = v; } }),
        onDidChangeConfiguration: () => ({ dispose() {} }), onDidSaveTextDocument: () => ({ dispose() {} }),
        createFileSystemWatcher: () => ({ onDidCreate() {}, onDidChange() {}, onDidDelete() {}, dispose() {} }),
        asRelativePath: u => path.relative(root, u.fsPath || u).split(path.sep).join('/'), findFiles: async () => [],
        openTextDocument: async u => ({ getText: () => fs.readFileSync(u.fsPath, 'utf8'), positionAt: () => 0, uri: u }),
        applyEdit: async () => true,
        fs: { readFile: async u => fs.readFileSync(u.fsPath), writeFile: async (u, b) => { fs.mkdirSync(path.dirname(u.fsPath), { recursive: true }); fs.writeFileSync(u.fsPath, b); },
          createDirectory: async u => fs.mkdirSync(u.fsPath, { recursive: true }), stat: async u => fs.statSync(u.fsPath), readDirectory: async () => [], delete: async u => rmTree(u.fsPath) }
      },
      languages: { createDiagnosticCollection: () => ({ clear() {}, set() {}, delete() {}, dispose() {} }) },
      commands: { registerCommand: (id, fn) => { registered[id] = fn; return { dispose() {} }; }, executeCommand: async (...a) => { log.commands.push(a); } },
      env: { clipboard: { writeText: async t => { log.clipboard = t; } } }
    };
    return vs;
  }

  function loadWith(vs, modules) {
    const Module = require('module'); const load = Module._load;
    Module._load = function (req) { return req === 'vscode' ? vs : load.apply(this, arguments); };
    try {
      for (const m of modules) delete require.cache[require.resolve(m)];
      return modules.map(m => require(m));
    } finally { Module._load = load; }
  }

  /** Runs media/page.js against a minimal DOM: what it draws, what it sends, and a way to click. */
  function runPage() {
    const vm = require('vm');
    const posted = [];
    let html = '', click = null, onMessage = null, saved = null;
    const app = { set innerHTML(v) { html = v; }, get innerHTML() { return html; }, addEventListener: (t, fn) => { if (t === 'click') click = fn; } };
    const sandbox = {
      acquireVsCodeApi: () => ({ postMessage: m => posted.push(JSON.parse(JSON.stringify(m))), getState: () => saved, setState: x => { saved = x; } }),
      document: { getElementById: id => id === 'app' ? app : null, body: { dataset: { logo: 'logo.png' } }, activeElement: null, addEventListener() {} },
      window: { addEventListener: (t, fn) => { if (t === 'message') onMessage = fn; } },
      setTimeout: (fn) => fn(), Date, JSON, Object, Array, String, Number, Math, Set, Map, RegExp, parseFloat
    };
    // 6.3: its parts first - each puts its maker on window - then the page
    sandbox.window = sandbox.window || sandbox;
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'media', 'page-compare.js'), 'utf8') + '\n' + fs.readFileSync(path.join(__dirname, '..', 'media', 'page.js'), 'utf8'), sandbox);
    const page = {
      posted, get html() { return html; }, get cls() { return app.className || ''; },
      state: data => onMessage({ data: { type: 'state', data } }),
      message: m => onMessage({ data: m }),
      click: dataset => click({ target: { closest: () => ({ dataset }) }, preventDefault() {} }),
      text: () => html.replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#39;|&rsquo;/g, '\u2019').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ')
    };
    return page;
  }

  const libs = () => ({ X: require('../src/core/xml/xmlParser'), duplicates: require('../src/core/metadata/duplicates'), rules: require('../src/core/metadata/rules') });

  /** The real merge view of extension.js, on a stand-in VS Code: files on disk, positions and edits by range, its marks, rows and panel captured. */
  async function realMergeView(root, settings) {
    // VS Code's own diff view unless a test asks for the merge editor
    const vs = fakeCode(root, Object.assign({}, settings || {}));
    const kept = new Map();
    const saves = [], changes = [];
    const any = () => new Proxy(function () {}, { get: (t, k) => k === 'then' ? undefined : k === Symbol.toPrimitive ? () => '' : any(), set: () => true, apply: () => any(), construct: () => any() });
    // an open document stays readable in VS Code; here, a file the test has cleaned up reads as empty
    const read = u => { try { return fs.readFileSync(u.fsPath, 'utf8'); } catch (e) { return ''; } };
    function Position(line, character) { this.line = line; this.character = character || 0; }
    function Range(a, b, c, d) { if (a instanceof Position) { this.start = a; this.end = b; } else { this.start = new Position(a, b); this.end = new Position(c, d); } }
    const offsetOf = (text, pos) => { const ls = text.split(/(?<=\n)/); let o = 0; for (let i = 0; i < pos.line && i < ls.length; i++) o += ls[i].length; return Math.min(o + pos.character, text.length); };
    const posOf = (text, off) => { const before = text.slice(0, off).split('\n'); return new Position(before.length - 1, before[before.length - 1].length); };
    const doc = u => ({ uri: u, fileName: u.fsPath, languageId: 'xml', isDirty: false, getText: () => read(u), positionAt: i => posOf(read(u), i), offsetAt: p => offsetOf(read(u), p),
      lineAt: i => ({ text: (read(u).split(/\r?\n/)[i] || '') }), get lineCount() { return read(u).split('\n').length; }, save: async () => true });
    Object.assign(vs, { Position, Range, Selection: Range, CodeLens: function (range, command) { this.range = range; this.command = command; }, Hover: function (c, r) { this.contents = c; this.range = r; } });
    vs.WorkspaceEdit = class { constructor() { this.ops = []; } replace(u, r, t) { this.ops.push([u, r, t]); } };
    // the merge editor's panel: its page, what it is sent, and a way to answer as the page
    const webviews = [];
    vs.ViewColumn = vs.ViewColumn || { Active: -1, Beside: -2, One: 1 };
    Object.assign(vs.window, {
      createWebviewPanel: (id, title, column, options) => {
        const w = { id, title, options, posted: [], handler: null, closers: [], disposed: false, revealed: 0 };
        w.panel = {
          get title() { return w.title; }, set title(t) { w.title = t; },
          webview: { cspSource: 'vscode-resource:', html: '', asWebviewUri: u => ({ toString: () => 'vscode-resource:' + String(u.fsPath).replace(/\\/g, '/') }),
            onDidReceiveMessage: fn => { w.handler = fn; return { dispose() {} }; }, postMessage: m => { w.posted.push(m); return Promise.resolve(true); } },
          onDidDispose: fn => { w.closers.push(fn); return { dispose() {} }; },
          reveal: () => { w.revealed++; },
          dispose: () => { if (w.disposed) return; w.disposed = true; for (const f of w.closers) f(); }
        };
        w.send = async m => { await w.handler(m); await new Promise(r => setImmediate(r)); };
        w.last = type => w.posted.filter(m => m.type === type).pop();
        webviews.push(w);
        return w.panel;
      },
      createTextEditorDecorationType: o => ({ o, dispose() {} }),
      createTreeView: () => ({ dispose() {} }),
      setStatusBarMessage: m => { vs.log.status = (vs.log.status || []).concat([m]); return { dispose() {} }; }
    });
    // a real getter: the open editor is the merged file once the view is shown
    Object.defineProperty(vs.window, 'visibleTextEditors', { get: () => [] });
    Object.assign(vs.workspace, { onDidSaveTextDocument: fn => { saves.push(fn); return { dispose() {} }; }, onDidChangeTextDocument: fn => { changes.push(fn); return { dispose() {} }; }, openTextDocument: async u => doc(u),
      applyEdit: async e => { for (const [u, r, t] of e.ops) { const x = read(u); fs.writeFileSync(u.fsPath, x.slice(0, offsetOf(x, r.start)) + t + x.slice(offsetOf(x, r.end))); } return true; } });
    const withFallback = o => new Proxy(o, { get: (t, k) => k in t ? t[k] : any() });
    vs.window = withFallback(vs.window); vs.workspace = withFallback(vs.workspace); vs.languages = withFallback(vs.languages);
    const full = withFallback(vs);
    let deps = null; let api = null;
    const Module = require('module'); const load = Module._load;
    Module._load = function (req) {
      if (req === 'vscode') return full;
      if (req === './release') return { activate: (c, d) => { deps = d; } };
      return load.apply(this, arguments);
    };
    // the hook stays while extension.js activates: it loads the release side then, not when it is required
    try {
      delete require.cache[require.resolve('../extension')];
      const ext = require('../extension');
      const ws = new Map();
      api = await ext.activate({ subscriptions: { push() {} }, workspaceState: { get: (k, d) => ws.has(k) ? ws.get(k) : d, update: async (k, v) => { ws.set(k, v); } }, globalState: { get: (k, d) => kept.has(k) ? kept.get(k) : d, update: async (k, v) => { kept.set(k, v); } },
        extensionUri: vs.Uri.file(root), globalStorageUri: vs.Uri.file(path.join(root, '.g')), storageUri: vs.Uri.file(path.join(root, '.s')), extensionPath: root, secrets: any() });
    } finally { Module._load = load; }
    return { ctx: { globalState: { get: (k, d) => kept.has(k) ? kept.get(k) : d } }, api,
      vs, deps: () => deps, webviews
    };
  }

  /** A Copado org for the 5.0 tests: conflict files on a promotion, patches that can be made to fail. */
  function copado5(o) {
    const atts = {};
    const add = (id, name, body) => { atts[id] = { Id: id, Name: name, Body: Buffer.from(body), LastModifiedDate: '2026-11-20T10:00:' + String(Object.keys(atts).length).padStart(2, '0') + '.000+0000' }; };
    const fail = new Set((o && o.failPatch) || []);
    const promo = { Id: 'P5', copado__Status__c: 'Merge Conflict' };
    const api = { atts, add, fail, promo,
      describe: async () => [{ name: 'copado__Status__c', picklist: ['Merge Conflict', 'Conflicts Resolved'] }],
      query: async q => { let m;
        if ((m = /FROM Attachment WHERE Id = '(\w+)'/.exec(q))) return atts[m[1]] ? [{ Id: m[1], Name: atts[m[1]].Name, LastModifiedDate: atts[m[1]].LastModifiedDate, BodyLength: atts[m[1]].Body.length }] : [];
        // newest first, as ORDER BY LastModifiedDate DESC: the one added last
        if (/FROM Attachment WHERE ParentId/.test(q)) { if (/LIMIT \d+/.test(q)) throw new Error('a promotion\u2019s attachments are never cut off: ' + q); return Object.values(atts).reverse().map(a => ({ Id: a.Id, Name: a.Name, LastModifiedDate: a.LastModifiedDate, BodyLength: a.Body.length })); }
        if (/FROM copado__Promotion__c/.test(q)) return [Object.assign({}, promo)];
        return []; },
      download: async (k, id) => atts[id].Body,
      patch: async (sobject, id, fields) => {
        if (fail.has(sobject + ':' + id) || fail.has(sobject)) throw new Error('Copado said no to ' + id);
        if (sobject === 'Attachment') { if (fields.Name) atts[id].Name = fields.Name; if (fields.Body) atts[id].Body = Buffer.from(fields.Body, 'base64'); atts[id].LastModifiedDate = '2026-11-20T11:00:00.000+0000'; }
        else promo.copado__Status__c = fields.copado__Status__c;
      } };
    return api;
  }

  return { jobOrg, fakeCode, loadWith, runPage, libs, realMergeView, copado5 };
}

module.exports = { make, FIX, fakeProxy };
