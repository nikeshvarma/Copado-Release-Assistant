'use strict';

/**
 * The tests of 6.0: uploads and downloads by Salesforce's own limits and advice - blobs sent raw (multipart) and
 * compressed, falling back to what the org takes; one query before an upload and one after, never a read-back - the
 * machine's cores and memory for large joins, and the side bar's grouping.
 */
const assert = require('assert');
const http = require('http');
const zlib = require('zlib');

module.exports = (ok, section) => {
  section('6.0: faster uploads and downloads; the side bar');

  ok('6.0 - a resolution goes up raw and compressed: multipart with the bytes as they are, gzip on the wire; JSON with base64 as the fallback', async () => {
    const sf = require('../src/core/sf/sfcli');
    const got = [];
    const server = http.createServer((req, res) => { const c = []; req.on('data', d => c.push(d)); req.on('end', () => { got.push({ h: req.headers, body: Buffer.concat(c), method: req.method }); res.writeHead(204); res.end(); }); });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const url = 'http://127.0.0.1:' + server.address().port + '/services/data/v62.0/sobjects/Attachment/00P000000000001';
    const xml = '<PermissionSet>' + '<x/>'.repeat(20000) + '</PermissionSet>';
    try {
      const r = await sf.httpPatchBlob(url, 't', 'multipart-gzip', { Name: 'RESOLVED US-1 a/b.permissionset-meta.xml' }, 'Body', Buffer.from(xml), 'b.permissionset-meta.xml');
      const a = got[0], raw = zlib.gunzipSync(a.body).toString('utf8');
      assert.strictEqual(a.method, 'PATCH');
      assert.strictEqual(a.h['content-encoding'], 'gzip');
      assert.ok(/^multipart\/form-data; boundary=/.test(a.h['content-type']));
      assert.ok(raw.includes('name="Body"; filename="b.permissionset-meta.xml"') && raw.includes(xml) && raw.includes('"Name":"RESOLVED US-1'), 'the bytes as they are, the name beside them');
      assert.ok(r.sent < xml.length / 10, 'compressed: ' + r.sent + ' of ' + xml.length + ' bytes on the wire');
      await sf.httpPatchBlob(url, 't', 'json', { Name: 'N' }, 'Body', Buffer.from('abc'), 'f');
      assert.deepStrictEqual(JSON.parse(got[1].body.toString('utf8')), { Name: 'N', Body: Buffer.from('abc').toString('base64') });
      assert.strictEqual(got[1].h['content-encoding'], undefined);
    } finally { server.close(); }
  });

  ok('6.0 - an org that refuses a form gets the next one, kept for the session; a real refusal is not taken for that', async () => {
    const { createClient } = require('../src/core/copado/copadoClient');
    const modes = [];
    const sfcli = { loginFor: async () => ({ url: 'https://x', token: 't' }),
      httpPatchBlob: async (u, t, mode) => { modes.push(mode); if (/^multipart/.test(mode)) throw new Error('HTTP 415: Unsupported Media Type'); return { mode }; } };
    const c = createClient({ sfcli, org: 'o', retryDelays: [1] });
    await c.patchBlob('Attachment', '00P1', { Name: 'n' }, 'Body', Buffer.from('x'), 'f');
    assert.deepStrictEqual(modes, ['multipart-gzip', 'multipart', 'json-gzip']);
    assert.strictEqual(c.blobMode, 'json-gzip');
    await c.patchBlob('Attachment', '00P2', {}, 'Body', Buffer.from('y'), 'f');
    assert.deepStrictEqual(modes.slice(3), ['json-gzip'], 'kept for the session');
    const refused = createClient({ sfcli: { loginFor: sfcli.loginFor, httpPatchBlob: async () => { throw new Error('HTTP 400: [{"errorCode":"INSUFFICIENT_ACCESS_ON_CROSS_REFERENCE_ENTITY"}]'); } }, org: 'o', retryDelays: [1] });
    await assert.rejects(refused.patchBlob('Attachment', '00P3', {}, 'Body', Buffer.from('z'), 'f'), /INSUFFICIENT_ACCESS/);
    assert.strictEqual(refused.blobMode, 'multipart-gzip', 'access refused is not the form');
  });

  ok('6.0 - an upload asks Copado once before, sends each file once, and checks them all in one query after - never a download', async () => {
    const P = require('../src/core/copado/promotion');
    const queries = [], patched = [];
    let downloads = 0;
    const att = { '00P000000000001AAA': { Id: '00P000000000001AAA', Name: 'US-1 force-app/main/default/classes/A.cls', LastModifiedDate: 'm1' }, '00P000000000002AAA': { Id: '00P000000000002AAA', Name: 'US-1 force-app/main/default/classes/B.cls', LastModifiedDate: 'm2' } };
    const api = { query: async q => { queries.push(q); const ids = [...q.matchAll(/'(00P\w+)'/g)].map(m => m[1]); return ids.map(id => att[id]).filter(Boolean).map(r => Object.assign({}, r, { BodyLength: r.size })); },
      patchBlob: async (o, id, f, field, body) => { patched.push(id); Object.assign(att[id], { Name: f.Name || att[id].Name, size: id.endsWith('2AAA') ? body.length + 1 : body.length }); },
      download: async () => { downloads++; return Buffer.from(''); } };
    const fresh = await P.currentAttachments(api, Object.keys(att));
    assert.strictEqual(queries.length, 1, 'one query for every file');
    const sent = [];
    for (const id of Object.keys(att)) { const r = await P.uploadResolution(api, { id, modified: att[id].LastModifiedDate }, 'class X {}\n', { fresh: fresh.get(id) }); sent.push({ id, name: r.name, bytes: r.bytes, path: id }); }
    assert.deepStrictEqual([queries.length, patched.length, downloads], [1, 2, 0], 'nothing asked again, nothing read back');
    const off = await P.confirmUploads(api, sent);
    assert.strictEqual(queries.length, 2, 'one query to check them all');
    assert.deepStrictEqual(off.map(x => [x.id, /bytes/.test(x.reason)]), [['00P000000000002AAA', true]], 'a size that does not match is said');
    assert.deepStrictEqual(await P.confirmUploads({ query: async () => [] }, sent), [], 'no answer: nothing said against a file');
  });

  ok('6.0 - the defaults come from Salesforce\u2019s limits; the machine\u2019s cores and memory are used, one core left to VS Code', () => {
    const S = require('../src/platform/settings');
    const by = k => S.SETTINGS.find(s => s.key === k);
    assert.deepStrictEqual([by('download.parallel').default, by('download.parallel').maximum, by('upload.parallel').default, by('upload.parallel').maximum], [10, 20, 5, 10]);
    const pool = require('../src/core/copado/resolvePool');
    const cores = require('os').availableParallelism ? require('os').availableParallelism() : require('os').cpus().length;
    assert.strictEqual(pool.MAX, Math.max(1, Math.min(8, cores - 1)));
    assert.ok(pool.HEAP_MB >= 1024 && pool.HEAP_MB <= 4096, String(pool.HEAP_MB));
  });

  ok('6.0 - the side bar groups files as the page does: by state, then by type from their folder', () => {
    const SB = require('../src/features/sidebar');
    assert.deepStrictEqual(SB.GROUPS.map(g => g.label), ['To resolve', 'Ready to upload', 'Uploaded', 'Resolve in Copado']);
    assert.deepStrictEqual(['force-app/main/default/classes/A.cls', 'force-app/main/default/flows/F.flow-meta.xml', 'force-app/main/default/permissionsets/P.permissionset-meta.xml', 'force-app/main/default/staticresources/x.js']
      .map(r => SB.typeOf(r).label), ['Apex', 'Flows', 'Permission sets', 'Other']);
  });

  ok('6.0 - the first multipart upload is looked at once: an org that kept the bytes but not the name gets base64 JSON from then on, that file sent again', async () => {
    const { createClient } = require('../src/core/copado/copadoClient');
    const modes = [], stored = { Name: 'US-1 a/b.cls', BodyLength: 0 };
    const sfcli = { loginFor: async () => ({ url: 'https://x', token: 't' }),
      httpPatchBlob: async (u, t, mode, fields, field, buf) => { modes.push(mode); stored.BodyLength = buf.length; if (!/^multipart/.test(mode)) Object.assign(stored, fields); return { mode }; },
      httpGet: async () => Buffer.from(JSON.stringify({ done: true, records: [Object.assign({ Id: '00P1' }, stored)] })) };
    const c = createClient({ sfcli, org: 'o', retryDelays: [1] });
    await c.patchBlob('Attachment', '00P1', { Name: 'RESOLVED US-1 a/b.cls' }, 'Body', Buffer.from('class B {}'), 'b.cls');
    assert.deepStrictEqual(modes, ['multipart-gzip', 'json-gzip'], 'looked at, then sent again as JSON');
    assert.strictEqual(stored.Name, 'RESOLVED US-1 a/b.cls');
    await c.patchBlob('Attachment', '00P1', { Name: 'RESOLVED US-1 a/b.cls' }, 'Body', Buffer.from('class B { }'), 'b.cls');
    assert.deepStrictEqual(modes.slice(2), ['json-gzip'], 'and kept: looked at only once');
  });

  ok('6.0 - the side bar, driven: the promotion view, files by state and type with their actions, the pre-check by cause, the badge and the status bar', async () => {
    const SB = require('../src/features/sidebar');
    const trees = {}, cmds = {}, executed = [];
    let webviewProvider = null, bar = null;
    function Emitter() { const fns = []; this.event = f => { fns.push(f); return { dispose() {} }; }; this.fire = v => fns.forEach(f => f(v)); this.dispose = () => {}; }
    const vscode = {
      EventEmitter: Emitter, TreeItem: function (label, state) { this.label = label; this.collapsibleState = state; },
      TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 }, ThemeIcon: function (id, color) { this.id = id; this.color = color; }, ThemeColor: function (id) { this.id = id; },
      StatusBarAlignment: { Left: 1 }, Uri: { joinPath: (u, ...p) => ({ fsPath: [u.fsPath].concat(p).join('/') }) },
      window: { createTreeView: (id, o) => (trees[id] = { provider: o.treeDataProvider }),
        registerWebviewViewProvider: (id, p) => { webviewProvider = p; return { dispose() {} }; },
        createStatusBarItem: () => (bar = { show() { this.shown = true; }, hide() { this.shown = false; }, dispose() {} }), showErrorMessage: () => {} },
      commands: { executeCommand: async (...a) => { executed.push(a); } }, workspace: { onDidChangeConfiguration: () => ({ dispose() {} }) }
    };
    const acts = [], changed = new Emitter();
    const side = { promotion: 'P0042', from: 'qa', to: 'uat', copadoOrg: 'copado', counts: { todo: 2, ready: 1, up: 0, copado: 0 },
      files: [{ rel: 'force-app/main/default/classes/A.cls', state: 'code', short: '2 conflicts' }, { rel: 'force-app/main/default/profiles/Sales.profile-meta.xml', state: 'review', short: '1 choice' },
        { rel: 'force-app/main/default/flows/F.flow-meta.xml', state: 'resolved', short: 'feature file used' }],
      precheck: { state: 'failed', target: 'uat', errors: 7, causes: [{ label: 'Missing in uat', icon: 'database', count: 5 }, { label: 'Errors in the code', icon: 'symbol-class', count: 2 }] },
      recent: [{ name: 'P0042', from: 'qa', to: 'uat', total: 3, todo: 2, done: 0 }], connections: { copadoOrg: 'copado', repo: null, sfPath: 'sf' } };
    const ui = { sideState: async () => side, act: async (n, p) => { acts.push([n, p]); }, onChange: f => changed.event(f) };
    const context = { subscriptions: { push() {} }, extensionUri: { fsPath: '/ext' } };
    SB.activate(context, { vscode, ui, cmd: (id, fn) => { cmds[id] = fn; } });
    await new Promise(r => setTimeout(r, 10));
    const kids = async (id, t) => trees[id].provider.getChildren(t);
    const groups = await kids('cmrFiles');
    assert.deepStrictEqual(groups.map(g => [g.label, g.description]), [['To resolve', '2'], ['Ready to upload', '1']]);
    const types = await kids('cmrFiles', groups[0]);
    assert.deepStrictEqual(types.map(t => t.label), ['Apex', 'Profiles']);
    const prof = (await kids('cmrFiles', types[1]))[0];
    assert.deepStrictEqual([prof.label, prof.contextValue, prof.description], ['Sales.profile-meta.xml', 'cmrFile.todo.union', '1 choice'], 'a union file: no Use feature file (its menu says so by .union)');
    assert.strictEqual((await kids('cmrFiles', types[0]))[0].contextValue, 'cmrFile.todo');
    assert.deepStrictEqual((await kids('cmrPrecheck')).map(t => t.label), ['Failed against uat', 'Missing in uat', 'Errors in the code']);
    assert.ok(/to resolve/.test(trees.cmrFiles.badge.tooltip) && trees.cmrFiles.badge.value === 2, 'the badge');
    assert.ok(bar.shown && /P0042 \u2013 2 to resolve/.test(bar.text), bar.text);
    assert.ok(executed.some(a => a[0] === 'setContext' && a[1] === 'cmr.hasPromotion' && a[2] === true));
    assert.deepStrictEqual((await kids('cmrConnections')).map(t => [t.label, t.iconPath.id]), [['Copado org', 'pass-filled'], ['Repository', 'warning'], ['Salesforce CLI', 'pass-filled'], ['Environments', 'warning'], ['Working files', 'folder']]);
    // the view: its page under a strict policy; Resolve next opens the first file to resolve; Upload goes to the page's checklist
    let posted = [], handler = null;
    const view = { webview: { options: null, cspSource: 'vscode-resource:', asWebviewUri: u => 'vscode-resource:' + u.fsPath, postMessage: m => { posted.push(m); }, onDidReceiveMessage: f => { handler = f; } }, onDidDispose: () => {} };
    webviewProvider.resolveWebviewView(view);
    assert.ok(/default-src 'none'/.test(view.webview.html) && /script-src 'nonce-/.test(view.webview.html));
    await handler({ type: 'ready' });
    assert.strictEqual(posted.pop().state.promotion, 'P0042');
    await handler({ type: 'next' });
    assert.deepStrictEqual(acts.pop(), ['review', { rel: 'force-app/main/default/classes/A.cls' }]);
    await handler({ type: 'upload' });
    assert.deepStrictEqual(executed.pop(), ['cmr.page.open', 'upload'], 'the checklist on the page - never skipped');
    await cmds['cmr.file.useFeature']({ rel: 'force-app/main/default/classes/A.cls' });
    assert.deepStrictEqual(acts.pop(), ['useFeature', { rel: 'force-app/main/default/classes/A.cls' }]);
    // nothing open: the views are empty, the status bar hidden
    side.promotion = null; changed.fire(); changed.fire(); changed.fire();
    await new Promise(r => setTimeout(r, 200));
    assert.deepStrictEqual([(await kids('cmrFiles')).length, bar.shown], [0, false]);
  });
};
