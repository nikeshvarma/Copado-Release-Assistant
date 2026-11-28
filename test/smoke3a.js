'use strict';

/** The 3.x tests, part 1 of 3 (from 3.0: network, repository, stage rules). Their shared helpers are in helpers3.js. Registered by smoke.js. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const rmTree = require('./rmTree');
const http = require('http');
const https = require('https');
const net = require('net');
const H = require('./helpers3');
const { FIX, fakeProxy } = H;

module.exports = function register(ok, section, h) {
  const { jobOrg, fakeCode, loadWith, runPage, libs, realMergeView, copado5 } = H.make(h);
  section('3.0: network, repository, stage rules');

  ok('through a corporate proxy: https by a CONNECT tunnel with its login, http in absolute form, the extra certificate trusted, loopback and NO_PROXY direct', async () => {
    const X = require('../src/core/net/http');
    const sfcli = require('../src/core/sf/sfcli');
    const R = require('../src/core/repo/repoHost');
    const hits = [];
    const handler = (req, res) => {
      hits.push({ host: req.headers.host, url: req.url, auth: req.headers.authorization || null });
      if (req.url === '/away') { res.writeHead(302, { Location: 'http://plain.test/landing' }); return res.end(); }
      if (req.url.startsWith('/api/v3/repos/owner/repo')) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"name":"repo"}'); }
      res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('hello from ' + req.headers.host + req.url);
    };
    const tls = https.createServer({ key: fs.readFileSync(FIX('proxy-test.key')), cert: fs.readFileSync(FIX('proxy-test.crt')) }, handler);
    const plain = http.createServer(handler);
    await new Promise(r => tls.listen(0, '127.0.0.1', r));
    await new Promise(r => plain.listen(0, '127.0.0.1', r));
    const auth = 'Basic ' + Buffer.from('jo:s3cret').toString('base64');
    const px = await fakeProxy({ tlsPort: tls.address().port, plainPort: plain.address().port, auth });
    try {
      X.configure({ proxy: px.url.replace('http://', 'http://jo:s3cret@'), ca: fs.readFileSync(FIX('proxy-test.crt'), 'utf8'), noProxy: '' });
      // Salesforce REST with the CLI's session, through the tunnel
      const body = await sfcli.httpGet('https://copado.test/services/data/v62.0/query', 'tok123');
      assert.strictEqual(body.toString(), 'hello from copado.test/services/data/v62.0/query');
      assert.deepStrictEqual(px.seen[0], { method: 'CONNECT', url: 'copado.test:443', auth }, 'a tunnel to the host, with the proxy login');
      assert.strictEqual(hits[0].auth, 'Bearer tok123', 'the token goes inside the tunnel, to Salesforce');
      // a Git host behind the same proxy
      const host = R.createHost(R.parseRepoUrl('https://git.test/owner/repo', 'github'), 'gh');
      assert.strictEqual((await host.check()).ok, true);
      // plain http: absolute form, not a tunnel
      assert.strictEqual((await X.request('http://plain.test/x')).body.toString(), 'hello from plain.test/x');
      assert.ok(px.seen.some(s => s.method === 'GET' && s.url === 'http://plain.test/x'));
      // a redirect to another host is followed without the token
      await sfcli.httpGet('https://copado.test/away', 'tok123');
      const landed = hits.find(x => x.url === '/landing');
      assert.ok(landed && landed.auth === null, 'the token never leaves the host it was meant for');
      // wrong proxy login: said plainly
      X.configure({ proxy: px.url });
      await assert.rejects(X.request('https://copado.test/x'), /needs a login \(407\)/);
      // NO_PROXY and loopback go direct
      X.configure({ proxy: px.url, noProxy: '.plain.test, copado.test:8443' });
      assert.strictEqual(X.bypass('api.plain.test', 80), true);
      assert.strictEqual(X.bypass('copado.test', 443), false, 'a port in NO_PROXY only matches that port');
      assert.strictEqual(X.bypass('localhost', 80) && X.bypass('127.0.0.1', 1) && X.bypass('[::1]', 1), true);
      assert.strictEqual(X.proxyFor('http://127.0.0.1:9/x'), null, 'this machine is never proxied');
      // without the extra certificate, the self-signed host is refused - with a hint
      X.configure({ proxy: px.url.replace('http://', 'http://jo:s3cret@'), ca: null, noProxy: '' });
      await assert.rejects(X.request('https://copado.test/x'), /not trusted .*HTTP CA file/);
    } finally {
      X.configure({ proxy: '', ca: null, noProxy: '', strictSSL: true });
      px.server.close(); tls.close(); plain.close();
    }
  });

  ok('the Copado client goes direct with a proxy set - the CLI is only the fallback', async () => {
    const { createClient } = require('../src/core/copado/copadoClient');
    const old = process.env.HTTPS_PROXY;
    process.env.HTTPS_PROXY = 'http://proxy.example:8080';
    try {
      const c = createClient({ sfcli: { loginFor: async () => ({ url: 'https://x', token: 't' }), httpGet: async () => Buffer.from('{"done":true,"records":[]}') }, org: 'copado' });
      assert.strictEqual(c.mode, 'direct');
      await c.query('SELECT Id FROM X');
      assert.strictEqual(c.mode, 'direct');
    } finally { if (old === undefined) delete process.env.HTTPS_PROXY; else process.env.HTTPS_PROXY = old; }
  });

  ok('the repository address comes from Copado\u2019s Git Repository record - SSH forms become https', () => {
    const R = require('../src/core/repo/repoHost');
    const cases = {
      'git@github.com:owner/repo.git': 'https://github.com/owner/repo',
      'git@ssh.dev.azure.com:v3/acme/Sales/crm': 'https://dev.azure.com/acme/Sales/_git/crm',
      'ssh://git@ssh.dev.azure.com/v3/acme/Sales/crm': 'https://dev.azure.com/acme/Sales/_git/crm',
      'acme@vs-ssh.visualstudio.com:v3/acme/Sales/crm': 'https://acme.visualstudio.com/Sales/_git/crm',
      'git@gitlab.com:group/sub/repo.git': 'https://gitlab.com/group/sub/repo',
      'git@bitbucket.org:ws/repo.git': 'https://bitbucket.org/ws/repo',
      'https://me:pw@bitbucket.org/ws/repo.git': 'https://bitbucket.org/ws/repo',
      'ssh://git@git.example.com:7999/team/repo.git': 'https://git.example.com/team/repo'
    };
    for (const [from, to] of Object.entries(cases)) {
      assert.strictEqual(R.fromCopadoUri(from), to, from);
      if (!/example\.com/.test(to)) assert.ok(R.parseRepoUrl(to), to + ' is one the connectors read');
    }
    for (const bad of ['', 'nonsense', 'file:///repo']) assert.strictEqual(R.fromCopadoUri(bad), null, bad);
  });

  ok('repository connectors say whether a branch exists - Azure DevOps, GitHub, GitLab and Bitbucket', async () => {
    const R = require('../src/core/repo/repoHost');
    const g = await h.fakeGitHosts({ branches: ['feature/US-0012345', 'promotion/P10001'] });
    try {
      for (const [provider, url, token] of [['azure', g.base + '/org/Proj/_git/repo', 'az-token'], ['github', g.base + '/owner/repo', 'gh-token'],
        ['gitlab', g.base + '/group/repo', 'gl-token'], ['bitbucket', g.base + '/ws/repo', 'me@example.com:bb-token']]) {
        const host = R.createHost(R.parseRepoUrl(url, provider), token);
        assert.strictEqual(await host.branchExists('promotion/P10001'), true, provider);
        assert.strictEqual(await host.branchExists('promotion/P999999'), false, provider + ': a missing branch');
        assert.strictEqual(await host.branchExists('feature/US-0012345'), true, provider);
      }
      await assert.rejects(R.createHost(R.parseRepoUrl(g.base + '/owner/repo', 'github'), 'bad').branchExists('x'), /invalid or expired/);
    } finally { g.server.close(); }
  });

  ok('a validation\u2019s per-class coverage is read from the deploy result', () => {
    const sfcli = require('../src/core/sf/sfcli');
    const r = sfcli.parseDeploy({ status: 0, result: { id: '0Af000000000001AAA', success: true, checkOnly: true, numberComponentErrors: 0, details: { runTestResult: {
      codeCoverage: [{ name: 'AccountService', numLocations: '40', numLocationsNotCovered: '6' }, { name: 'Empty', numLocations: 0, numLocationsNotCovered: 0 }],
      codeCoverageWarnings: [] } } } });
    assert.deepStrictEqual(r.coverage, [{ name: 'AccountService', covered: 34, total: 40, percent: 85 }, { name: 'Empty', covered: 0, total: 0, percent: 100 }]);
  });

  ok('the validation history keeps the newest 500, and finds what concerns a story or a promotion', () => {
    const H = require('../src/core/copado/history');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cra history '));
    try {
      for (let i = 0; i < 503; i++) H.add(dir, { label: 'run ' + i, environment: i % 2 ? 'qa' : 'uat', stories: i === 502 ? ['us-0000101'] : [], promotion: i === 501 ? 'P0003' : null, success: true });
      const all = H.load(dir);
      assert.strictEqual(all.length, 500);
      assert.strictEqual(all[0].label, 'run 3');
      const mine = H.about(all, { stories: ['US-0000101'], promotion: 'P0003' });
      assert.deepStrictEqual(mine.map(e => e.label), ['run 502', 'run 501'], 'newest first; story names match regardless of case');
      fs.writeFileSync(path.join(dir, 'validations.json'), '{ broken');
      assert.deepStrictEqual(H.load(dir), [], 'a broken file is an empty history, not a crash');
    } finally { rmTree(dir); }
  });

  section('3.0: the lifecycle - pipeline steps, journeys, back-promotions');

  ok('the pipeline map: stages from the steps, each environment\u2019s branch, production at the end, the hotfix lane beside the first stage', async () => {
    const L = require('../src/core/copado/lifecycle');
    const { lifeOrg } = require('./fixtures/life-org');
    const api = lifeOrg();
    const list = await L.pipelines(api);
    assert.deepStrictEqual(list.map(p => [p.name, p.active]), [['Old pipeline', false], ['Sales pipeline', true]]);
    const m = await L.pipeline(api, 'F1');
    const names = ids => ids.map(id => m.envs[id].name);
    assert.deepStrictEqual(m.stages.map(names), [['dev1', 'dev2', 'hotfix'], ['int'], ['qa'], ['uat'], ['prod']]);
    assert.deepStrictEqual([m.envs.E0D1.branch, m.envs.E0INT.branch, m.envs.E0UAT.branch, m.envs.E0PRD.branch], ['dev1', 'int', 'uat', 'main'], 'branches from the steps');
    assert.deepStrictEqual([m.productionId, m.productionBranch, m.repo], ['E0PRD', 'main', 'sales-repo']);
    assert.strictEqual(L.reaches(m, 'E0D1', 'E0PRD'), true);
    assert.strictEqual(L.reaches(m, 'E0PRD', 'E0UAT'), false);
    // a pipeline with a loop in it still ends
    const loop = L.build({ id: 'x', name: 'x' }, [{ fromId: 'a', toId: 'b' }, { fromId: 'b', toId: 'a' }]);
    assert.ok(loop.order.length === 2);
    await assert.rejects(L.pipeline(api, 'F9'), /No Copado pipeline F9/);
  });

  ok('who logs in where: the remembered login first, then an org credential matched to a CLI login, else the stage\u2019s default credential', async () => {
    const L = require('../src/core/copado/lifecycle');
    const api = require('./fixtures/life-org').lifeOrg();
    const envs = [{ id: 'E0QA', name: 'qa' }, { id: 'E0UAT', name: 'uat' }, { id: 'E0INT', name: 'int' }, { id: 'E0D1', name: 'dev1' }];
    const local = [{ alias: 'qa', username: 'me@example.com.qa' }, { alias: 'integration', username: 'me@example.com.int' }];
    const r = await L.logins(api, envs, local, { int: 'integration' });
    assert.deepStrictEqual([r.E0QA.alias, r.E0QA.username, r.E0QA.how], ['qa', 'me@example.com.qa', 'credential'], 'matched by username, regardless of case');
    assert.deepStrictEqual([r.E0INT.alias, r.E0INT.how], ['integration', 'setting']);
    assert.deepStrictEqual([r.E0UAT.alias, r.E0UAT.username, r.E0UAT.credential], [null, 'release@example.com.uat', 'uat release'], 'no login here: the stage\u2019s default credential is shown');
    assert.deepStrictEqual([r.E0D1.alias, r.E0D1.username], [null, null]);
  });

  ok('back-promotions are recognised by Copado\u2019s flag - or, without one, by the pipeline\u2019s direction', async () => {
    const L = require('../src/core/copado/lifecycle');
    const { lifeOrg } = require('./fixtures/life-org');
    for (const noBackField of [false, true]) {
      const api = lifeOrg({ noBackField });
      const m = await L.pipeline(api, 'F1');
      const back = await L.promotionById(api, 'P5'), forward = await L.promotionById(api, 'P3');
      assert.deepStrictEqual([back.name, back.backFlag, forward.backFlag], noBackField ? ['P0005', null, null] : ['P0005', true, false]);
      assert.deepStrictEqual([L.isBackPromotion(back, m), L.isBackPromotion(forward, m)], [true, false], noBackField ? 'from the pipeline: uat sits before prod' : 'Copado\u2019s flag');
      assert.strictEqual(await L.backPromotionField(api), noBackField ? null : 'copado__Back_Promotion__c');
    }
    assert.strictEqual(L.isBackPromotion({ backFlag: false, fromId: 'E0PRD', toId: 'E0UAT' }, null), false, 'Copado\u2019s flag wins');
    assert.deepStrictEqual([L.isBlocking('Merge Conflict'), L.isBlocking('Conflicts Resolved'), L.isBlocking('Validation Failed'), L.isBlocking('In Progress')], [true, false, true, false]);
  });

  ok('what each story changed - from its commit file, its commits\u2019 attachments or its metadata records - and the likely conflicts between them', async () => {
    const L = require('../src/core/copado/lifecycle');
    const api = require('./fixtures/life-org').lifeOrg();
    const per = await L.storyComponents(api, [{ id: 'S1' }, { id: 'S2' }, { id: 'S3' }, { id: 'S4' }]);
    assert.deepStrictEqual(Object.fromEntries(Object.entries(per).map(([k, v]) => [k, v.source])), { S1: 'commit file', S2: 'commit attachments', S3: 'metadata records' });
    assert.deepStrictEqual(per.S3.rows, [{ t: 'PermissionSet', n: 'Sales', a: 'Add' }], 'Type.Name becomes the name');
    const f = L.forecast({ 'US-0000101': per.S1.rows, 'US-0000102': per.S2.rows, 'US-0000103': per.S3.rows });
    assert.deepStrictEqual(f.map(x => [x.type + ' ' + x.name, x.stories.join(','), x.severity]),
      [['ApexClass AccountService', 'US-0000101,US-0000102', 'high'], ['PermissionSet Sales', 'US-0000101,US-0000103', 'medium']], 'code first; a retrieve-only row changes nothing');
    assert.deepStrictEqual(L.forecast({ a: [{ t: 'X', n: 'A%20B', a: 'Add' }], b: [{ t: 'X', n: 'A B', a: 'Delete' }] })[0], { type: 'X', name: 'A B', stories: ['a', 'b'], actions: ['Add', 'Delete'], severity: 'high' }, 'encoded names match; a deletion is serious');
  });
  ok('a promotion\u2019s components come from Copado\u2019s change list on it, else from its stories', async () => {
    const L = require('../src/core/copado/lifecycle');
    const api = require('./fixtures/life-org').lifeOrg();
    const stories = await L.promotionStories(api, 'P3');
    assert.deepStrictEqual(stories.map(s => s.name), ['US-0000101', 'US-0000102']);
    const c = await L.promotionComponents(api, 'P3', stories);
    assert.deepStrictEqual([c.source, c.rows.length], ['promotion change list', 3]);
    const c2 = await L.promotionComponents(api, 'P4', await L.promotionStories(api, 'P4'));
    assert.deepStrictEqual([c2.source, c2.rows.map(r => r.n)], ['the stories\u2019 commits', ['Sales']]);
  });

  ok('the feature branch: the one Copado\u2019s record names, else the pattern - and the repository\u2019s address from its record', async () => {
    const L = require('../src/core/copado/lifecycle');
    const api = require('./fixtures/life-org').lifeOrg({ uri: 'git@github.com:acme/sales.git' });
    const a = await L.featureBranch(api, { id: 'S1', name: 'US-0000101' }, 'feature/{story}');
    assert.deepStrictEqual(a, { branch: 'feature/US-0000101', pattern: 'feature/{story}', source: 'the story\u2019s copado__Feature_Branch__c' });
    const b = await L.featureBranch(api, { id: 'S2', name: 'US-0000102' }, 'us/{story}');
    assert.deepStrictEqual([b.branch, b.source], ['us/US-0000102', 'the Feature branch setting']);
    const r = await L.repositoryUri(api, 'R1');
    assert.deepStrictEqual([r.name, r.uri, r.field], ['sales-repo', 'git@github.com:acme/sales.git', 'copado__URI__c'], 'not the pull request address beside it');
    assert.strictEqual(await L.pipelineIdFor(api, { toId: 'E0QA' }), 'F1', 'a pipeline found from an environment');
  });

  section('3.0: after Copado deploys, readiness');


  ok('Copado\u2019s deployment, followed read-only: the job records found by describe, newest first, with their steps - either Copado shape', async () => {
    const J = require('../src/core/copado/jobs');
    const api = jobOrg('new');
    const trees = await J.discover(api);
    assert.deepStrictEqual(trees.map(t => [t.obj, t.link, t.kids.map(k => [k.obj, k.link, k.kids.map(x => x.obj).join()])]),
      [['copado__JobExecution__c', 'copado__Promotion__c', [['copado__JobStep__c', 'copado__JobExecution__c', 'copado__Result__c']]]], 'the links come from what each field references');
    const snap = await J.snapshot(api, 'P1', trees);
    assert.deepStrictEqual(snap.jobs.map(j => [j.name, j.state]), [['JE-0001', 'failed'], ['JE-0000', 'done']]);
    assert.deepStrictEqual(snap.jobs[0].children.map(c => [c.name, c.state]), [['Prepare', 'done'], ['Deploy', 'failed']], 'steps in their order');
    assert.deepStrictEqual(snap.jobs[0].children[1].children.map(r => [r.name, r.progress]), [['R-1', '100%']]);
    assert.deepStrictEqual([snap.running, snap.failed, snap.finished], [false, true, false]);
    assert.ok(api.queries.every(q => /^SELECT /.test(q)), 'only reads');
    const errs = await J.errorsOf(api, snap);
    assert.deepStrictEqual(errs.map(e => [e.type, e.fullName, e.line, e.column]), [['ApexClass', 'AccountService', 12, 5], ['PermissionSet', 'Sales', 3, null]],
      'Copado\u2019s message list and a Metadata API result both become component errors; INFO lines are not errors');
    // the older shape: a deployment still running
    const old = jobOrg('old');
    const snap2 = await J.snapshot(old, 'P1');
    assert.deepStrictEqual([snap2.objects, snap2.running, snap2.jobs[0].children[0].children[0].name], [['copado__Deployment__c'], true, 'to uat']);
    // an org without any of these: nothing to follow, not an error
    const none = require('./fixtures/fake-org').createOrg({ copado__Promotion__c: { fields: ['Name'] } }, {}, {});
    assert.deepStrictEqual((await J.snapshot(none, 'P1')).jobs, []);
  });

  ok('component errors are read from Copado\u2019s text in its usual shapes - and other messages are left alone', () => {
    const J = require('../src/core/copado/jobs');
    const e = J.componentErrors([
      'ApexClass AccountService: Variable does not exist: rate (line 12, column 5)',
      'Layout Account-Main Layout: Field Rating__c does not exist',
      'Deployment finished with 2 errors',
      JSON.stringify([{ l: 'ERROR', m: 'Flow Lead_Flow - The version of the flow is active' }, { l: 'DEBUG', m: 'Profile Admin: debug only' }]),
      JSON.stringify({ componentFailures: { componentType: 'CustomField', fullName: 'Invoice__c.Region__c', problem: 'Picklist value missing' } })
    ]);
    assert.deepStrictEqual(e.map(x => x.type + ' ' + x.fullName), ['ApexClass AccountService', 'Layout Account-Main Layout', 'Flow Lead_Flow', 'CustomField Invoice__c.Region__c']);
    assert.strictEqual(e[0].problem, 'Variable does not exist: rate (line 12, column 5)');
    assert.deepStrictEqual(J.componentErrors(['ApexClass A: x', 'ApexClass A: x']).length, 1, 'the same error once');
    assert.deepStrictEqual([J.state('Completed Successfully'), J.state('In progress'), J.state('Not started'), J.state('Cancelled'), J.state('')], ['done', 'running', 'running', 'failed', 'unknown']);
  });

  ok('the readiness report of a promotion: a verdict first, then stories, components, validations per stage, coverage and conflicts', () => {
    const R = require('../src/core/copado/report');
    const base = { name: 'P0003', status: 'Merge Conflict', to: 'uat', at: '2026-11-12T10:00:00Z',
      stories: [{ name: 'US-0000101', title: 'Billing | access', status: 'In Progress', env: 'qa' }, { name: 'US-0000104', title: 'Tax', status: 'In Progress', env: 'qa', hotfix: true }],
      components: [{ t: 'ApexClass', n: 'AccountService', a: 'Add' }, { t: 'ApexClass', n: 'AccountService', a: 'Add' }, { t: 'Layout', n: 'Account-Main', a: 'RetrieveOnly' }, { t: 'Flow', n: 'Old', a: 'Delete' }],
      validations: [{ at: '2026-11-12T09:00:00Z', label: 'promotion branch of P0003', environment: 'uat', username: 'me@example.com.uat', testLevel: 'RunLocalTests', success: false, componentErrors: 1, testFailures: 0,
        coverage: [{ name: 'AccountService', percent: 70 }], coverageRule: 85, belowCoverage: [{ name: 'AccountService', percent: 70 }], branches: ['promotion/P0003'] },
        { at: '2026-11-11T09:00:00Z', label: 'US-0000101', environment: 'uat', success: true, testLevel: 'NoTestRun' }, { at: '2026-11-10T09:00:00Z', label: 'US-0000101', environment: 'qa', success: true, testLevel: 'NoTestRun' }],
      conflicts: [{ promotion: 'P0003', status: 'Merge Conflict', files: 2, open: true }], overlaps: [{ type: 'ApexClass', name: 'AccountService', stories: ['US-0000101', 'US-0000104'], severity: 'high' }], missing: ['US-0000105'] };
    const md = R.readiness(base);
    for (const re of [/^# Readiness: P0003/, /> Promotion \u00b7 Merge Conflict \u00b7 to uat/, /\u274c 1 promotion has unresolved conflicts: P0003 \(2 files\)/,
      /\u274c The latest validation failed/, /Coverage below the stage\u2019s 85% .*AccountService 70%/, /1 component is changed by more than one story \(1 code\)/,
      /No component list for US-0000105/, /\| Billing \\\| access \| qa \| In Progress \|/, /\| US-0000104 \(hotfix\) \|/, /## Components \(2\)/, /Deleted: `Flow Old`/, /\| uat \| 2026-11-12 09:00 \| promotion\/P0003 \|/, /\| qa \| 2026-11-10 09:00 \|/,
      /\| AccountService \| 70% \u274c \|/, /\| P0003 \| Merge Conflict \| 2 \| yes \|/, /### Likely conflicts/]) assert.ok(re.test(md), String(re));
    assert.strictEqual((md.match(/\| uat \|/g) || []).length, 1, 'the newest validation per stage only');
    assert.ok(!/Release readiness|behind the others|held up by/.test(md), 'nothing of the removed release view');
    const clean = R.verdict(Object.assign({}, base, { stories: [], conflicts: [], overlaps: [], missing: [], validations: [{ at: 'x', label: 'P1', environment: 'prod', success: true }] }));
    assert.deepStrictEqual(clean.map(x => x[0]), ['ok', 'ok']);
  });
  section('3.0: end to end through the extension');



  section('3.0: the page');


  ok('the page\u2019s back-promotion: both sides named for what they are', () => {
    const page = runPage();
    const rel = 'force-app/main/default/permissionsets/Ops.permissionset-meta.xml';
    const cur = { promotion: { id: 'P5', name: 'P0005', status: 'Merge Conflict', from: 'prod', to: 'uat' },
      state: { name: 'P0005', from: 'prod', to: 'uat', syncedAt: new Date().toISOString(), events: [], files: { [rel]: { state: 'review', kind: 'xml', story: 'US-0000104', note: '1 real conflict to review', labels: { ours: 'HEAD', theirs: 'main' },
        clashes: [{ line: 3, tag: 'description', target: 'uat text', incoming: 'prod text' }] } } }, plan: { ready: [], held: [], last: false }, canUndo: false,
      info: { back: true, sides: { ours: 'Promotion branch', theirs: 'Back-promoted from prod' }, login: null }, jobs: null };
    page.state({ copadoOrg: 'copado', recent: [], current: cur, validation: null });
    const t = page.text();
    assert.ok(/class="row sel" data-sel="force-app\/main\/default\/permissionsets\/Ops\.permissionset-meta\.xml"/.test(page.html), 'the file shown on the right is highlighted in the list from the start');
    // the file's details name both sides for what they are - a back-promotion's source, not a feature
    assert.ok(t.includes('Back-promotion') && /Back-promoted from prod\s+main/.test(t) && t.includes('HEAD') && !/back-promoted from prod\u2019s/i.test(t) && !/Feature \(/.test(t), t);
    assert.ok(t.includes('no login for uat'));
  });

  ok('the Promotions tab over a pipeline: a back-promotion pre-checked from the source environment\u2019s branch, the branch validated, a promotion without conflicts opened', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cra back '));
    const conflict = 'public class Tax {\n<<<<<<< HEAD\n  Decimal r = 0.1;\n=======\n  Decimal r = 0.2;\n>>>>>>> main\n}\n';
    const t = '2026-11-12T10:00:00.000+0000';
    const api = require('./fixtures/life-org').lifeOrg({ moreSchema: {
      copado__Deployment__c: { fields: ['Name', 'copado__Promotion__c', 'copado__Status__c', 'CreatedDate', 'LastModifiedDate'], refs: { copado__Promotion__c: 'copado__Promotion__c' } } },
      more: { copado__Deployment__c: [{ Id: 'DP4', Name: 'Deploy P0004', copado__Promotion__c: 'P4', copado__Status__c: 'In progress', CreatedDate: t, LastModifiedDate: t }], Attachment: [{ Id: 'AX1', Name: 'US-0000104 force-app/main/default/classes/Tax.cls', ParentId: 'P5', BodyLength: conflict.length,
      CreatedDate: '2026-11-08T11:00:00.000+0000', LastModifiedDate: '2026-11-08T11:00:00.000+0000' }] }, moreFiles: { AX1: conflict } });
    const vs = fakeCode(root, {});
    let saveHook = null;
    vs.workspace.onDidSaveTextDocument = fn => { saveHook = fn; return { dispose() {} }; };
    const [ui] = loadWith(vs, ['../promotionUi']);
    const calls = {};
    ui.activate({ subscriptions: { push() {} }, workspaceState: { get: (k, d) => d, update: async () => {} } }, {
      output: { appendLine() {} }, rc: () => ({ copadoOrg: 'copado', sfPath: 'sf', environmentOrgs: { uat: 'uatAlias' } }), cmd: (id, fn) => { vs.registered[id] = fn; },
      requireTrust() {}, projectRoot: () => root, apiVersion: async () => '62.0', copadoApi: () => api,
      deps: { storageDir: async sub => vs.Uri.file(path.join(root, '.copado', sub)), startSession: async () => {} },
      orgList: async () => [], credentialsFor: async () => [], orgForEnvironment: async (c, r, id, name) => name + 'Alias',
      runBranchCheck: async o => { calls.branch = o; }, validatePromotionBranch: async o => { calls.promoBranch = o; }, onValidation: () => ({ dispose() {} }), validationStatus: () => null,
      readinessReport: async o => { calls.readiness = o; }, sfcli: { openPath: async () => {} }
    });
    try {
      vs.answers.input.push({ v: 'P0005' });
      await vs.registered['cmr.promotion.open']();
      let snap = await ui.snapshot();
      const info = snap.current.info;
      assert.deepStrictEqual([info.back, info.sides.theirs, info.sourceBranch, info.destinationBranch, info.pipeline, info.promotionBranch], [true, 'Back-promoted from prod', 'main', 'uat', 'Sales pipeline', 'promotion/P0005']);
      assert.deepStrictEqual([info.login.alias, info.login.how], ['uatAlias', 'setting'], 'the destination\u2019s login, from the remembered one');
      // the code file, resolved in the editor and saved
      const file = path.join(root, '.copado', 'promotions', 'P0005', 'resolved', 'force-app', 'main', 'default', 'classes', 'Tax.cls');
      fs.writeFileSync(file, 'public class Tax {\n  Decimal r = 0.2;\n}\n');
      saveHook({ uri: vs.Uri.file(file), getText: () => fs.readFileSync(file, 'utf8') });
      await ui.act('precheck', {});
      assert.ok(vs.log.progress.some(p => p.title === 'Getting ready for the pre-check of P0005' && p.location === 15), 'a notification at the bottom while the pre-check reads');
      assert.deepStrictEqual([calls.branch.branches, calls.branch.environment, calls.branch.meta.source, calls.branch.target], [['main'], 'uat', 'pre-check', 'uatAlias'],
        'a back-promotion\u2019s side is the source environment\u2019s branch, not a feature branch');
      // the promotion branch, with a file not yet uploaded: asked first
      vs.answers.warn.push({ re: /still has 1 conflict file/, v: 'Validate the branch anyway' });
      await ui.act('validateBranch', {});
      assert.deepStrictEqual([calls.promoBranch.name, calls.promoBranch.toId, calls.promoBranch.pipelineId], ['P0005', 'E0UAT', 'F1']);
      // the readiness report and the deployment
      await ui.act('readiness', {});
      assert.strictEqual(calls.readiness.promotion.name, 'P0005');
      // a promotion with no conflicts at all opens too
      calls.promoBranch = null;
      vs.answers.input.push({ v: 'P0004' });
      await ui.act('home', {});
      await ui.act('open', { ref: 'P0004' });
      snap = await ui.snapshot();
      assert.deepStrictEqual([snap.current.state.name, Object.keys(snap.current.state.files).length, snap.current.info.back], ['P0004', 0, false]);
      assert.ok(vs.log.info.some(m => /P0004 \(In Progress\) has no conflicts/.test(m)), vs.log.info.join(' | '));
      await ui.act('validateBranch', {});
      assert.strictEqual(calls.promoBranch.name, 'P0004', 'no question when nothing is open');
      // Copado is deploying P0004: Check now shows a notification; the polling that follows stays quiet
      const timers = [];
      const realTimeout = global.setTimeout;
      global.setTimeout = (fn, ms) => { timers.push({ fn, ms }); return 0; };
      try {
        const n0 = vs.log.progress.length;
        await ui.act('jobs', {});
        assert.strictEqual(vs.log.progress.length, n0 + 1, 'one notification for the asked-for check');
        // 6.0 (D8): read once, never followed - no timer, whatever the job is doing
        assert.strictEqual(timers.filter(t => t.ms >= 5000).length, 0, 'not followed');
      } finally { global.setTimeout = realTimeout; }
      assert.ok(api.queries.every(q => /^SELECT /.test(q)), 'Copado is only read');
    } finally { await ui.act('stopWatch', {}); rmTree(root); }
  });

  section('3.0.3: after a failed validation');


  ok('the upload gate: XML must be well-formed the way Salesforce reads it - also a file whose blocks git cut through an entry', async () => {
    const W = require('../src/core/copado/promotionWork');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cra gate '));
    try {
      const s = W.store(dir);
      const rel = 'force-app/main/default/permissionsets/Ops.permissionset-meta.xml';
      const check = (text, entry) => { s.write('resolved', rel, text); return W.gates(s, rel, entry || { kind: 'xml', state: 'auto' }, libs()); };
      const ps = inner => '<?xml version="1.0" encoding="UTF-8"?>\n<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">\n' + inner;
      assert.ok(/Element <PermissionSet> is never closed \(line 2\)/.test(check(ps('    <label>Ops</label>\n')).reason), 'the root never closed - what Copado reported');
      assert.ok(/Unexpected closing tag <\/fieldPermissions>/.test(check(ps('    <label>Ops</label>\n    </fieldPermissions>\n</PermissionSet>\n')).reason));
      assert.ok(/text after <\/PermissionSet> \(line 6\)/.test(check(ps('    <label>Ops</label>\n</PermissionSet>\n\n        Account.X__c\n')).reason), 'text after the root');
      assert.ok(/a second root element <fieldPermissions> \(line 6\)/.test(check(ps('    <label>Ops</label>\n</PermissionSet>\n\n<fieldPermissions><field>Account.X__c</field></fieldPermissions>\n')).reason), 'an element after the root');
      assert.ok(/a second root element/.test(check(ps('</PermissionSet>\n<PermissionSet></PermissionSet>\n')).reason));
      assert.strictEqual(check(ps('    <label>Ops</label>\n</PermissionSet>\n<!-- kept -->\n')).ok, true, 'a comment after the root is fine');
      // merged as text because a side was not valid XML: still XML to Salesforce, still checked
      assert.ok(/never closed/.test(check(ps('    <label>Ops</label>\n'), { kind: 'code', state: 'auto' }).reason), 'decided by the file, not by how it was merged');
      assert.strictEqual(W.gates(s, 'force-app/main/default/classes/A.cls', { kind: 'code' }, libs()).ok, false, 'no file, no upload');
      s.write('resolved', 'force-app/main/default/classes/A.cls', 'public class A {');
      assert.strictEqual(W.gates(s, 'force-app/main/default/classes/A.cls', { kind: 'code' }, libs()).ok, true, 'Apex is not XML');
      // git cut through an entry: its blocks are conflicts, still metadata - and the gate holds a broken result back
      const conflicted = ps('<<<<<<< HEAD\n    <label>Ops</label>\n</PermissionSet>\n=======\n    <label>Ops 2</label>\n>>>>>>> feature\n');
      const r = await W.autoResolve(rel, conflicted);
      assert.deepStrictEqual([r.kind, r.state, r.suggestion], ['xml', 'review', false], 'its conflicts yours');
      s.write('resolved', rel, r.merged.replace(/<<<<<<<[^\n]*\n|=======\n|>>>>>>>[^\n]*\n/g, '').replace('</PermissionSet>\n', ''));
      assert.ok(!W.gates(s, rel, { kind: r.kind, state: 'auto' }, libs()).ok, 'the old gate would have let this through to Copado');
    } finally { rmTree(dir); }
  });

  ok('resolutions already in Copado that are not well-formed are found - Copado would fail on them', () => {
    const W = require('../src/core/copado/promotionWork');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cra health '));
    try {
      const s = W.store(dir);
      const a = 'force-app/main/default/permissionsets/A.permissionset-meta.xml', b = 'force-app/main/default/permissionsets/B.permissionset-meta.xml';
      s.write('uploaded', a, '<PermissionSet><label>A</label>');
      s.write('resolved', b, '<PermissionSet><label>B</label></PermissionSet>');
      const st = { files: { [a]: { state: 'uploaded', kind: 'xml' }, [b]: { state: 'uploaded', kind: 'xml' }, 'force-app/main/default/classes/C.cls': { state: 'uploaded', kind: 'code' } } };
      assert.deepStrictEqual(W.uploadedHealth(s, st, libs()), [{ rel: a, reason: 'not valid XML: Element <PermissionSet> is never closed (line 1)' }]);
    } finally { rmTree(dir); }
  });

  ok('Copado\u2019s job watch finds the validation under its deployment, shows each record once, newest first - and only the newest run\u2019s errors count', async () => {
    const J = require('../src/core/copado/jobs');
    const api = require('./fixtures/failed-org').failedOrg();
    const trees = await J.discover(api);
    const dep = trees.find(t => t.obj === 'copado__Deployment__c');
    assert.deepStrictEqual(dep.kids.map(k => [k.obj, k.link]), [['copado__JobExecution__c', 'copado__Deployment__c']], 'the job execution under the deployment, found by what its field references');
    const snap = await J.snapshot(api, 'P42', trees);
    assert.deepStrictEqual(snap.jobs.map(j => j.name), ['DEP-0042', 'JE-0200', 'JE-0100'], 'newest first; JE-0300 is shown once, under its deployment');
    assert.deepStrictEqual(snap.jobs[0].children.map(c => c.name), ['JE-0300']);
    const errs = await J.errorsOf(api, snap);
    assert.deepStrictEqual(errs.map(e => e.type + ' ' + e.fullName), ['PermissionSet Ops_Manager', 'PermissionSet Ops_Rep'], 'Copado\u2019s "Type:Name:problem" lines, from the Error Details file; the earlier run\u2019s error is history');
    assert.ok(/must be terminated by the matching end-tag/.test(errs[0].problem));
    // was it validated since the box was ticked? a merge job succeeding is not a validation
    const before = '2026-11-10T19:30:00.000Z';
    assert.deepStrictEqual(J.validationSince(snap, before).state, 'failed', 'the deployment after the tick failed');
    assert.deepStrictEqual(J.validationSince(snap, '2026-11-10T21:30:00.000Z').state, 'none', 'nothing after that');
    api.data.copado__JobExecution__c.push({ Id: 'JE400', Name: 'JE-0400', copado__Promotion__c: 'P42', copado__Status__c: 'Successful', CreatedDate: '2026-11-11T08:00:00.000+0000' });
    let s2 = await J.snapshot(api, 'P42', trees);
    assert.strictEqual(J.validationSince(s2, '2026-11-10T21:30:00.000Z').state, 'none', 'a merge job alone does not count');
    api.data.copado__Deployment__c.push({ Id: 'DEP43', Name: 'DEP-0043', copado__Promotion__c: 'P42', copado__Status__c: 'Completed Successfully', CreatedDate: '2026-11-11T09:00:00.000+0000' });
    s2 = await J.snapshot(api, 'P42', trees);
    assert.strictEqual(J.validationSince(s2, '2026-11-10T21:30:00.000Z').state, 'done');
  });

  ok('Re-create promotion branch: found by its label or its name, ticked and read back', async () => {
    const P = require('../src/core/copado/promotion');
    const { failedOrg } = require('./fixtures/failed-org');
    assert.deepStrictEqual(await P.recreateBranchField(failedOrg()), { field: 'copado__Recreate_Promotion_Branch__c', label: 'Re-create Promotion Branch' });
    assert.deepStrictEqual((await P.recreateBranchField(failedOrg({ recreateField: 'copado__Rebuild_Branch_Flag__c', recreateLabel: 'Rebuild branch' }))).field, 'copado__Rebuild_Branch_Flag__c', 'another Copado version\u2019s name');
    assert.strictEqual(await P.recreateBranchField(failedOrg({ recreateField: null })), null, 'none here');
    assert.strictEqual((await P.recreateBranchField(failedOrg({ recreateField: 'copado__Odd__c', recreateLabel: 'Odd' }), 'copado__Odd__c')).field, 'copado__Odd__c', 'the setting names it');
    const api = failedOrg();
    assert.deepStrictEqual(await P.setPromotionFlag(api, 'P42', 'copado__Recreate_Promotion_Branch__c', true), { from: false, to: true });
    assert.strictEqual(await P.promotionFlag(api, 'P42', 'copado__Recreate_Promotion_Branch__c'), true);
    assert.deepStrictEqual(await P.setPromotionFlag(api, 'P42', 'copado__Recreate_Promotion_Branch__c', true), { from: true, to: true, unchanged: true }, 'nothing written when it already is');
    assert.strictEqual(api.writes.length, 1);
    await assert.rejects(P.setPromotionFlag(api, 'P42', "x' OR Id != '", true), /not a field name/);
  });

  ok('after a failed validation, end to end: the error points at the resolution, Edit again, upload replaces it, the box is ticked - and unticked once Copado validates', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cra again '));
    const api = require('./fixtures/failed-org').failedOrg();
    const vs = fakeCode(root, {});
    const [ui] = loadWith(vs, ['../promotionUi']);
    ui.activate({ subscriptions: { push() {} }, workspaceState: { get: (k, d) => d, update: async () => {} } }, {
      output: { appendLine() {} }, rc: () => ({ copadoOrg: 'copado', sfPath: 'sf', environmentOrgs: {} }), cmd: (id, fn) => { vs.registered[id] = fn; },
      requireTrust() {}, projectRoot: () => root, apiVersion: async () => '62.0', copadoApi: () => api,
      deps: { storageDir: async sub => vs.Uri.file(path.join(root, '.copado', sub)), startSession: async () => {} },
      orgList: async () => [], credentialsFor: async () => [], orgForEnvironment: async () => null, runBranchCheck: async () => {}, validatePromotionBranch: async () => {},
      onValidation: () => ({ dispose() {} }), validationStatus: () => null, readinessReport: async () => {}, sfcli: { openPath: async () => {} }
    });
    const realTimeout = global.setTimeout;
    global.setTimeout = () => 0;   // the watch does not wait in a test
    try {
      await ui.act('open', { ref: 'P0042' });
      let snap = await ui.snapshot();
      assert.deepStrictEqual(Object.values(snap.current.state.files).map(e => e.state), ['copado', 'copado'], 'resolved in Copado');
      assert.deepStrictEqual([snap.current.info.recreate.field, snap.current.info.recreate.value], ['copado__Recreate_Promotion_Branch__c', false]);
      // the Deployment tab: the real error, on one of this promotion's resolutions
      await ui.act('jobs', {});
      snap = await ui.snapshot();
      assert.deepStrictEqual(snap.current.jobs.errors.map(e => [e.fullName, e.resolution]), [['Ops_Manager', api.PS], ['Ops_Rep', null]]);
      assert.deepStrictEqual(Object.keys(snap.current.flagged), [api.PS]);
      // Edit again: what Copado holds now, to change
      await ui.act('revise', { rel: api.PS });
      const file = path.join(root, '.copado', 'promotions', 'P0042', 'resolved', ...api.PS.split('/'));
      assert.strictEqual(fs.readFileSync(file, 'utf8'), api.BROKEN, 'the resolution as it is in Copado');
      assert.ok(vs.log.opened.includes(file), 'opened in the editor');
      snap = await ui.snapshot();
      assert.deepStrictEqual(snap.current.plan.held.map(x => x.reason), ['not valid XML: Element <PermissionSet> is never closed (line 2)'], 'still broken: held back');
      fs.writeFileSync(file, api.FIXED);
      snap = await ui.snapshot();
      assert.deepStrictEqual([snap.current.plan.ready.map(x => x.how), snap.current.plan.revised, snap.current.plan.last], [['replaces the one in Copado'], 1, false], 'a replacement, not a first upload');
      // a refresh does not take it away while it is being edited
      await ui.act('refresh', {});
      assert.strictEqual((await ui.snapshot()).current.state.files[api.PS].state, 'resolved');
      // upload: the body is replaced, the name kept, read back - and the box ticked
      await ui.act('upload', { recreate: true });
      assert.strictEqual(api.files.AT1, api.FIXED, 'Copado holds the fixed resolution');
      assert.deepStrictEqual(api.writes.filter(w => w[0] === 'Attachment'), [['Attachment', 'AT1', 'Body']], 'only the body - the RESOLVED name stays');
      assert.strictEqual(api.data.copado__Promotion__c[0].copado__Recreate_Promotion_Branch__c, true, 'ticked in Copado');
      snap = await ui.snapshot();
      assert.deepStrictEqual([snap.current.state.files[api.PS].state, snap.current.state.files[api.PS].revisions, !!snap.current.state.recreate], ['uploaded', 1, true]);
      assert.ok(snap.current.state.events.some(e => /Replaced 1 resolution in Copado/.test(e.text)) && snap.current.state.events.some(e => /Ticked Re-create Promotion Branch in Copado/.test(e.text)));
      // Copado merges again (not a validation): still ticked
      api.data.copado__JobExecution__c.push({ Id: 'JE500', Name: 'JE-0500', copado__Promotion__c: 'P42', copado__Status__c: 'Successful', CreatedDate: '2099-01-01T08:00:00.000+0000' });
      await ui.act('jobs', {});
      assert.strictEqual(api.data.copado__Promotion__c[0].copado__Recreate_Promotion_Branch__c, true, 'a merge job is not a validation');
      // Copado validates it successfully: unticked by itself
      api.data.copado__Deployment__c.push({ Id: 'DEP44', Name: 'DEP-0044', copado__Promotion__c: 'P42', copado__Status__c: 'Completed Successfully', CreatedDate: '2099-01-01T09:00:00.000+0000' });
      await ui.act('jobs', {});
      assert.strictEqual(api.data.copado__Promotion__c[0].copado__Recreate_Promotion_Branch__c, false, 'unticked once Copado validated it');
      snap = await ui.snapshot();
      assert.ok(!snap.current.state.recreate && snap.current.state.events.some(e => /Unticked Re-create Promotion Branch/.test(e.text) && /validated it successfully \(DEP-0044\)/.test(e.detail)));
      assert.ok(vs.log.info.some(m => /Copado validated it successfully - Re-create promotion branch is unticked again/.test(m)));
      // undo the replacement: the earlier resolution goes back into Copado
      vs.answers.warn.push({ re: /Undo the upload/, v: 'Undo' });
      await ui.act('undo', {});
      assert.strictEqual(api.files.AT1, api.BROKEN, 'undo puts back the resolution it replaced');
      assert.strictEqual((await ui.snapshot()).current.state.files[api.PS].state, 'copado');
      // ticked in Copado by someone else: counted from when it is seen, and unticked after the next successful validation
      api.data.copado__Promotion__c[0].copado__Recreate_Promotion_Branch__c = true;
      await ui.act('refresh', {});
      snap = await ui.snapshot();
      assert.ok(snap.current.state.recreate && snap.current.state.recreate.noticed, 'noticed');
      api.data.copado__Deployment__c.push({ Id: 'DEP45', Name: 'DEP-0045', copado__Promotion__c: 'P42', copado__Status__c: 'Completed Successfully', CreatedDate: '2099-02-01T09:00:00.000+0000' });
      await ui.act('jobs', {});
      assert.strictEqual(api.data.copado__Promotion__c[0].copado__Recreate_Promotion_Branch__c, false, 'unticked after the validation that followed');
    } finally { global.setTimeout = realTimeout; await ui.act('stopWatch', {}); rmTree(root); }
  });

  ok('a resolution changed in Copado while you edit it is not overwritten; Discard leaves Copado as it is', async () => {
    const W = require('../src/core/copado/promotionWork');
    const api = require('./fixtures/failed-org').failedOrg();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cra guard '));
    try {
      const s = W.store(dir);
      s.save({ id: 'P42', name: 'P0042', files: { [api.PS]: { state: 'copado', kind: 'xml', attachmentId: 'AT1', attachmentName: 'RESOLVED US-0000042 ' + api.PS } } });
      await W.startRevision(api, s, api.PS);
      s.write('resolved', api.PS, api.FIXED);
      api.files.AT1 = api.BROKEN + '<!-- someone in Copado -->';   // changed meanwhile - and its record with it, as Salesforce does
      api.data.Attachment.find(r => r.Id === 'AT1').LastModifiedDate = '2026-11-27T09:00:00.000+0000';
      const st = s.load();
      const r = await W.uploadAll(api, s, [{ rel: api.PS, entry: st.files[api.PS], text: api.FIXED }], {});
      assert.ok(/changed in Copado since you started editing it/.test(r.failed[0].reason), r.failed[0] && r.failed[0].reason);
      assert.ok(/someone in Copado/.test(api.files.AT1), 'their change stays');
      assert.strictEqual(W.cancelRevision(s, api.PS), true);
      assert.deepStrictEqual([s.load().files[api.PS].state, s.load().files[api.PS].revising], ['copado', undefined]);
      assert.strictEqual(s.read('resolved', api.PS), api.BROKEN, 'the file is back to what Copado held when you started');
      const P = require('../src/core/copado/promotion');
      await assert.rejects(P.uploadResolution(api, { id: 'AT1' }, api.FIXED), /use Edit again to change that resolution/, 'a first upload never overwrites a resolution');
    } finally { rmTree(dir); }
  });

  ok('5.11 - a promotion branch, end to end: the address from Copado and only a token, check-only against the stage\u2019s login, recorded, in its own workspace - the project never touched', async () => {
    const sfcli = require('../src/core/sf/sfcli');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cra e2e '));
    const tools = fs.mkdtempSync(path.join(os.tmpdir(), 'cra e2e tools '));
    const g = await h.fakeGitHosts({ branches: ['promotion/P0003', 'feature/US-0000101'], files: {
      'force-app/main/default/classes/AccountService.cls': 'public class AccountService {}', 'force-app/main/default/classes/AccountService.cls-meta.xml': '<ApexClass/>',
      'force-app/main/default/classes/AccountServiceTest.cls': '@isTest class AccountServiceTest {}', 'force-app/main/default/classes/AccountServiceTest.cls-meta.xml': '<ApexClass/>',
      'force-app/main/default/permissionsets/Sales.permissionset-meta.xml': '<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata"><label>Sales</label></PermissionSet>' } });
    try {
      fs.writeFileSync(path.join(root, 'sfdx-project.json'), '{"packageDirectories":[{"path":"force-app","default":true}],"sourceApiVersion":"62.0"}');
      const api = require('./fixtures/life-org').lifeOrg({ uri: g.base + '/owner/repo' });
      const vs = fakeCode(root, { 'cmr.sf.path': h.fakeSf(tools), 'cmr.copado.org': 'copado', 'cmr.repo.provider': 'github',
        'cmr.copado.environmentOrgs': { uat: 'qa' }, 'cmr.validate.revealOutput': false });
      const [release] = loadWith(vs, ['../release', '../promotionUi', '../releasePage']);
      const out = [];
      const secrets = new Map(), state = new Map();
      const storageDir = async sub => { const d = path.join(root, '.copado', sub || ''); fs.mkdirSync(d, { recursive: true }); return vs.Uri.file(d); };
      release.activate({ subscriptions: { push() {} }, secrets: { get: async k => secrets.get(k), store: async (k, v) => secrets.set(k, v), delete: async k => secrets.delete(k) },
        workspaceState: { get: (k, d) => state.has(k) ? state.get(k) : d, update: async (k, v) => state.set(k, v) }, extensionUri: vs.Uri.file(root) }, {
        output: { appendLine: l => out.push(l), show() {}, clear() {} }, storageDir, resolveProject: () => ({ root }), writeTemp: async (n, t) => { const f = path.join(root, '.copado', 'tmp', n); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); return vs.Uri.file(f); },
        startSession: async () => {}, copadoApi: () => api });
      const hp = release.helpers;
      // the repository is not connected: its address comes from Copado's Git Repository record; only a token is asked for
      vs.answers.info.push({ re: /^Connect .*owner\/repo - the address is from Copado/, v: 'Connect Repository' });
      vs.answers.input.push({ re: /^Token for repo/, v: 'gh-token' });
      // tests: the package's test class is offered and picked; no others
      vs.answers.pick.push({ re: /which test classes/, v: items => items.filter(i => i.picked) });
      vs.answers.input.push({ re: /other test classes/, v: '' });
      await hp.validatePromotionBranch({ id: 'P3', name: 'P0003', to: 'uat', toId: 'E0UAT', from: 'qa', fromId: 'E0QA' });
      assert.strictEqual(vs.log.inputs.filter(i => i.password).length, 1, 'only the token was asked for');
      assert.ok(!vs.log.inputs.some(i => /address/.test(i.prompt || '')), 'never the address');
      assert.strictEqual(vs.config['cmr.repo.url'], g.base + '/owner/repo');
      // B9 (5.8): kept by repository - host and path - not by host alone
      assert.strictEqual(([...secrets].find(([k]) => k.startsWith('cmr.repoToken:' + new URL(g.base).host + '|')) || [])[1], 'gh-token', 'the token in secret storage, by repository');
      const text = out.join('\n');
      assert.ok(/validating as the user qa logs in as - Copado environment uat - from promotion\/P0003/.test(text), text);
      assert.ok(/project deploy validate --test-level RunSpecifiedTests --target-org qa/.test(text), 'check-only, with the test class picked');
      const v = release.state.validation;
      assert.ok(v.pkg && v.pkg.workspace && /branch-check/.test(v.pkg.workspace), 'the validation keeps its own package');
      assert.deepStrictEqual([v.params.environment, v.failures.length], ['uat', 1]);
      assert.deepStrictEqual(hp.validationStatus() && [hp.validationStatus().running, hp.validationStatus().success], [false, false], 'what the page shows');
      const hist = () => JSON.parse(fs.readFileSync(path.join(root, '.copado', 'history', 'validations.json'), 'utf8'));
      assert.deepStrictEqual([hist().length, hist()[0].promotion, hist()[0].stories, hist()[0].environment, hist()[0].success, hist()[0].branches], [1, 'P0003', ['US-0000101', 'US-0000102'], 'uat', false, ['promotion/P0003']]);
      const wsDir = v.pkg.workspace;
      assert.ok(fs.existsSync(path.join(wsDir, 'force-app/main/default/classes/AccountService.cls')) && fs.existsSync(path.join(wsDir, '.forceignore')));
      assert.ok(!fs.existsSync(path.join(root, 'force-app')) && !fs.existsSync(path.join(root, 'manifest')), 'the project is never touched');
      // a promotion Copado has not merged yet: no promotion branch, said plainly
      await assert.rejects(hp.validatePromotionBranch({ id: 'P4', name: 'P0004', to: 'int', toId: 'E0INT', from: 'dev2', fromId: 'E0D2' }), /promotion\/P0004 is not in the repository yet - Copado creates it when the promotion merges/);
      // a story from its feature branch, named by Copado's record, against the next stage
    } finally {
      g.server.close(); sfcli.resetRest();
      rmTree(root); rmTree(tools);
    }
  });

  ok('the page after a failed validation: what needs another look, Edit again, the switch, the newest run first', () => {
    const page = runPage();
    const PS = 'force-app/main/default/permissionsets/Ops_Manager.permissionset-meta.xml', CLS = 'force-app/main/default/classes/OpsService.cls';
    const now = new Date().toISOString();
    const cur = { promotion: { id: 'P42', name: 'P0042', status: 'Conflicts Resolved', from: 'qa', to: 'uat' },
      state: { name: 'P0042', from: 'qa', to: 'uat', syncedAt: now, events: [], files: { [PS]: { state: 'copado', kind: 'xml', story: 'US-0000042', note: 'resolved in Copado' }, [CLS]: { state: 'uploaded', kind: 'code', story: 'US-0000042' } } },
      plan: { ready: [], held: [], last: false, revised: 0 }, canUndo: false, health: [], flagged: { [PS]: ['Error parsing file: The element type "PermissionSet" must be terminated by the matching end-tag "</PermissionSet>".'] },
      info: { back: false, sides: { ours: 'Promotion branch', theirs: 'Feature' }, recreate: { field: 'copado__Recreate_Promotion_Branch__c', label: 'Re-create Promotion Branch', value: false } },
      jobs: { at: now, watching: false, error: null, objects: [], running: false, failed: true, finished: false, mapped: null,
        errors: [{ type: 'PermissionSet', fullName: 'Ops_Manager', problem: 'Error parsing file: must be terminated', resolution: PS }],
        jobs: [{ id: 'D', name: 'DEP-0042', kind: 'Deployment', status: 'Completed with Errors', state: 'failed', created: now, children: [] },
          { id: 'J1', name: 'JE-0100', kind: 'Job', status: 'Error', state: 'failed', error: 'Copado Merge : Conflict found while merging', created: now, children: [] }] } };
    page.state({ copadoOrg: 'copado', recent: [], current: cur, validation: null });
    let t = page.text();
    assert.ok(/data-sel="__overview"/.test(page.html) && /class="row overview sel"/.test(page.html), 'everything is in Copado: an overview, chosen first');
    assert.ok(/Needs another look 1 Ops_Manager\.permissionset-meta\.xml US-0000042 \u00b7 Error parsing file/.test(t), t);
    assert.ok(/1 resolution needs another look/.test(t) && /Re-create Promotion Branch Tick it after changing resolutions/.test(t));
    page.click({ a: 'revise', rel: PS });
    assert.deepStrictEqual(page.posted.pop(), { type: 'act', name: 'revise', payload: { rel: PS } });
    page.click({ a: 'recreate', value: '1' });
    assert.deepStrictEqual(page.posted.pop(), { type: 'act', name: 'recreate', payload: { value: true } });
    // the file itself
    page.click({ sel: PS });
    t = page.text();
    assert.ok(/Needs another look/.test(t) && /Copado will trip on this resolution/.test(t) && /Edit again/.test(t) && !/Accept choices/.test(t), t);
    // being edited again: say so; upload offers the box
    cur.state.files[PS] = { state: 'resolved', kind: 'xml', story: 'US-0000042', revising: { from: 'copado' }, note: 'editing again' };
    cur.flagged = {};
    cur.plan = { ready: [{ rel: PS, how: 'replaces the one in Copado', revising: true }], held: [], last: false, revised: 1 };
    page.state({ copadoOrg: 'copado', recent: [], current: cur, validation: null });
    t = page.text();
    assert.ok(/Editing again/.test(t) && /Open the file/.test(t) && /Discard changes/.test(t), t);
    page.click({ a: 'uploadAsk' });
    assert.ok(/replaces the one in Copado/.test(page.text()) && /Tick Re-create promotion branch in Copado/.test(page.text()));
    page.click({ a: 'upload' });
    // the status not offered - a replacement, the conflicts resolved before: not sent
    assert.deepStrictEqual(page.posted.pop(), { type: 'act', name: 'upload', payload: { status: false, recreate: true } });
    // the switch when ticked by the extension
    cur.info.recreate.value = true; cur.state.recreate = { setAt: now };
    page.state({ copadoOrg: 'copado', recent: [], current: cur, validation: null });
    // 6.0 (D8): no Deployment tab - a tab remembered from before opens Files
    page.click({ tab: 'Deployment' });
    assert.ok(/class="tab on" data-tab="Files"/.test(page.html) && !/data-tab="Deployment"/.test(page.html), 'no Deployment tab');
    // no such checkbox in this Copado
    cur.info.recreate = { missing: true };
    page.state({ copadoOrg: 'copado', recent: [], current: cur, validation: null });
  });

  ok('from an open promotion, back to the start to open another: the breadcrumb, or Promotions again', () => {
    const page = runPage();
    const now = new Date().toISOString();
    const cur = { promotion: { id: 'P7', name: 'P0007', status: 'Merge Conflict', from: 'qa', to: 'uat' },
      state: { name: 'P0007', from: 'qa', to: 'uat', syncedAt: now, events: [], files: { 'force-app/main/default/classes/A.cls': { state: 'resolved', kind: 'code' } } },
      plan: { ready: [{ rel: 'force-app/main/default/classes/A.cls', how: 'yours' }], held: [], last: false, revised: 0 }, canUndo: false, health: [], flagged: {}, info: null, jobs: null };
    page.state({ copadoOrg: 'copado', recent: [{ name: 'P0003', status: 'Merge Conflict', from: 'qa', to: 'uat', total: 0, syncedAt: now }], current: cur, validation: null });
    assert.ok(/<div class="crumbs"><button class="link" data-a="home">Promotions<\/button>/.test(page.html) && !/crumbback/.test(page.html), 'a breadcrumb - Promotions \u203a the promotion - no arrow among the tabs');
    page.click({ a: 'home' });
    assert.deepStrictEqual(page.posted.pop(), { type: 'act', name: 'home', payload: {} });
    page.click({ a: 'uploadAsk' });
    assert.ok(/class="scrim"/.test(page.html), 'a dialog is open');
    page.click({ nav: 'Promotions' });
    assert.deepStrictEqual(page.posted.pop(), { type: 'act', name: 'home', payload: {} }, 'Promotions, clicked while a promotion is open, goes back to the start');
    assert.ok(!/class="scrim"/.test(page.html), 'and the dialog is closed');
    page.state({ copadoOrg: 'copado', recent: [{ name: 'P0003', status: 'Merge Conflict', from: 'qa', to: 'uat', total: 0, syncedAt: now }], current: null, validation: null });
    assert.ok(/Open a promotion/.test(page.text()) && /id="href"/.test(page.html) && /data-a="openRecent" data-ref="P0003"/.test(page.html), 'the start: open another, or a recent one');
    const n = page.posted.length;
    page.click({ nav: 'Promotions' });
    assert.strictEqual(page.posted.length, n, 'on the start already, Promotions does nothing more');
    // the dialog sits above everything the page lifts - the track\u2019s stage circles included
    const css = fs.readFileSync(path.join(__dirname, '..', 'media', 'page.css'), 'utf8');
    const z = sel => Number((new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\{[^}]*z-index: (\\d+)').exec(css) || [])[1]);
    const lifted = [...css.matchAll(/z-index: (\d+)/g)].map(m => Number(m[1]));
    assert.ok(z('.scrim') > 0 && lifted.every(v => v <= z('.scrim')), 'nothing paints over the dialog');
  });

  ok('a run that succeeded shows no component errors - and a list of what was deployed is not an error', async () => {
    const J = require('../src/core/copado/jobs');
    const api = require('./fixtures/failed-org').failedOrg();
    const list = 'Flow : Opportunity_After_Save, Flow : Quote_Stage, ApexClass : QuoteService, Layout : Account-Account Layout, PermissionSet : Ops_Manager';
    api.data.copado__Deployment__c.push({ Id: 'DEP50', Name: 'DEP-0050', copado__Promotion__c: 'P42', copado__Status__c: 'Completed Successfully', CreatedDate: '2099-03-01T09:00:00.000+0000' });
    api.data.copado__JobExecution__c.push({ Id: 'JE600', Name: 'JE-0600', copado__Deployment__c: 'DEP50', copado__Status__c: 'Successful', CreatedDate: '2099-03-01T09:00:00.000+0000' });
    api.data.copado__JobStep__c.push({ Id: 'JS600', Name: 'Deploy', copado__JobExecution__c: 'JE600', copado__Status__c: 'Success', copado__Order__c: 1, copado__Type__c: 'Function', CreatedDate: '2099-03-01T09:00:00.000+0000' });
    api.data.copado__Result__c.push({ Id: 'R600', Name: 'R-0600', copado__JobStep__c: 'JS600', copado__Status__c: 'Success', copado__Progress_Status__c: 'Completed', copado__Error_Message__c: list, CreatedDate: '2099-03-01T09:00:00.000+0000' });
    const snap = await J.snapshot(api, 'P42');
    assert.strictEqual(snap.jobs[0].name, 'DEP-0050');
    assert.deepStrictEqual(await J.errorsOf(api, snap), [], 'the newest run succeeded: nothing to fix');
    assert.deepStrictEqual(J.componentErrors([list]), [], 'a component list is not an error, wherever it appears');
    assert.deepStrictEqual(J.componentErrors([list + '\nApexClass QuoteService: Variable does not exist: rate']).map(e => e.fullName), ['QuoteService'], 'a real error beside it still is');
  });

  ok('loading and progress messages are in plain words - the CLI\u2019s own lines stay in the Output panel', () => {
    const { phase } = require('../src/core/xml/plain');
    assert.deepStrictEqual(['\u280b Deploying Metadata  Components: 12/40', '\u2819 Running Tests  Successful: 3/10', '\u280b Waiting for the org to respond 3s', '\u2714 Preparing 1.2s', 'Status: Failed', 'Retrieving v62.0 metadata from x'].map(phase),
      ['Checking components (12 of 40)', 'Running tests (3 of 10)', 'Waiting for Salesforce', 'Getting started', 'Finishing up', 'Getting the files from Salesforce']);
    assert.strictEqual(phase('Elapsed Time: 12s'), null, 'anything else is not shown');
    const root = path.join(__dirname, '..');
    const titles = [];
    for (const f of ['release.js', 'promotionUi.js', 'extension.js']) {
      const src = fs.readFileSync(path.join(root, f), 'utf8');
      // every notification's title - those with Cancel (withCancel) too
      for (const m of src.matchAll(/(?:withProgress|withCancel)\(\{[^}]*?title: ([^}]+?)(?:, cancellable[^}]*)?\}/g)) titles.push(f + ': ' + m[1]);
      for (const m of src.matchAll(/progress\.report\(\{ message: ('[^']*')/g)) titles.push(f + ': ' + m[1]);
    }
    assert.ok(titles.length > 15, 'found the notifications: ' + titles.length);
    const technical = /c\.copadoOrg|\(\s*' \+ c\.copadoOrg|testLevel \+|fetching|downloading in parallel|computing|copado__|JobExecution|read-only\)|parallel|attachment/i;
    assert.deepStrictEqual(titles.filter(t => technical.test(t)), [], 'no org alias, API name or internal step in a notification');
    const page = fs.readFileSync(path.join(root, 'media', 'page.js'), 'utf8');
    assert.ok(!/Reading Copado\\u2019s deployment records|following, read-only|did not validate|Looked in ' \+ esc/.test(page), 'the page\u2019s loading and status texts are plain');
  });

  section('3.0.8: nothing resolved without you; the pre-check on the page');

  ok('resolving automatically is off by default: a layout\u2019s conflict is never a suggestion, code keeps every block, earlier automatic ones come back to you', async () => {
    const W = require('../src/core/copado/promotionWork');
    const xml = 'force-app/main/default/layouts/A.layout-meta.xml', cls = 'force-app/main/default/classes/A.cls';
    // F1 (5.8): a block both sides agree on is the target's - the file is ready, whatever the setting
    const same = '<Layout>\n<<<<<<< HEAD\n<a>1</a>\n=======\n<a>1</a>\n>>>>>>> feature\n</Layout>\n';
    const s0 = await W.autoResolve(xml, same, false);
    assert.deepStrictEqual([s0.state, !!s0.sameAsTarget, s0.merged], ['auto', true, '<Layout>\n<a>1</a>\n</Layout>\n'], 'the same as the target: ready');
    const conflicted = '<Layout>\n<<<<<<< HEAD\n<a>1</a>\n=======\n<a>2</a>\n>>>>>>> feature\n</Layout>\n';
    // a layout's real conflicts are yours - never a suggested merge, never resolved automatically, whatever the setting
    const off = await W.autoResolve(xml, conflicted, false);
    assert.deepStrictEqual([off.state, off.suggestion, off.merged], ['review', false, conflicted], 'nothing offered for you');
    const on = await W.autoResolve(xml, conflicted, true);
    assert.deepStrictEqual([on.state, !!on.suggestion], ['review', false], 'not even with the setting on');
    const agree = '<<<<<<< HEAD\nx\n=======\nx\n>>>>>>> f\n';
    const a0 = await W.autoResolve(cls, agree, false);
    assert.deepStrictEqual([a0.state, a0.merged, a0.conflicts], ['auto', 'x\n', 0], 'F1: a block both sides agree on is the target - ready');
    const code = '<<<<<<< HEAD\nx\n=======\ny\n>>>>>>> f\n';
    const c0 = await W.autoResolve(cls, code, false);
    assert.deepStrictEqual([c0.state, c0.merged, c0.conflicts], ['code', code, 1], 'a block the two sides disagree on stays for you');
    assert.deepStrictEqual([(await W.autoResolve(xml, '<Layout/>', false)).state], ['review'], 'no markers: still yours to accept');
    // a promotion fetched before, with automatic results: back to review
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cra auto '));
    try {
      const s = W.store(dir);
      s.save({ id: 'P1', files: { [xml]: { state: 'auto', attachmentId: 'X', modified: 'm' }, [cls]: { state: 'resolved' } } });
      const api = { query: async () => [], download: async () => Buffer.from('') };
      const r = await W.sync(api, s, { id: 'P1', name: 'P1' }, { autoResolve: false });
      assert.deepStrictEqual([r.returned, r.state.files[xml].state, r.state.files[xml].suggestion, r.state.files[cls].state], [1, 'review', true, 'resolved'], 'your own resolution stays yours');
    } finally { rmTree(dir); }
    // the page: a suggestion to accept
    const page = runPage();
    const now = new Date().toISOString();
    page.state({ copadoOrg: 'copado', recent: [], validation: null, autoResolve: false, current: { promotion: { id: 'P1', name: 'P0001', status: 'Merge Conflict', from: 'a', to: 'b' },
      state: { name: 'P0001', from: 'a', to: 'b', syncedAt: now, events: [], files: { [xml]: { state: 'review', suggestion: true, kind: 'xml', blocks: 1, note: 'a suggested merge - review it and accept' } } },
      plan: { ready: [], held: [], last: false, revised: 0 }, canUndo: false, health: [], flagged: {}, info: null, jobs: null, precheck: null } });
    const t = page.text();
    // 6.6: one row of actions, Resolve first - the explanation under it said once, in the list
    assert.ok(/Suggested/.test(t) && /Resolve Keep target file/.test(t) && /Accept without opening/.test(t), t);
    page.click({ a: 'accept' });
    assert.deepStrictEqual(page.posted.pop(), { type: 'act', name: 'accept', payload: { rel: xml } });
    page.state({ copadoOrg: 'copado', recent: [], current: null, validation: null, autoResolve: false });
    assert.ok(/merged for you to review \u2013 nothing in Copado changes until you upload/.test(page.text()));
  });

  ok('the pre-check end to end: your resolution is checked, not the branch\u2019s; an unresolved file is left out; the page follows it - the Output panel never opens', async () => {
    const sfcli = require('../src/core/sf/sfcli');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cra pc '));
    const tools = fs.mkdtempSync(path.join(os.tmpdir(), 'cra pc tools '));
    const PS = 'force-app/main/default/permissionsets/Sales_User.permissionset-meta.xml', CLS = 'force-app/main/default/classes/AccountService.cls';
    const g = await h.fakeGitHosts({ branches: ['feature/US-0000103'], files: {
      [PS]: '<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata"><label>THE BRANCH VERSION</label></PermissionSet>',
      [CLS]: 'public class AccountService { /* the branch version */ }', 'force-app/main/default/classes/AccountService.cls-meta.xml': '<ApexClass/>',
      'force-app/main/default/classes/AccountServiceTest.cls': '@isTest class AccountServiceTest {}', 'force-app/main/default/classes/AccountServiceTest.cls-meta.xml': '<ApexClass/>' } });
    const conflictPS = '<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">\n<<<<<<< HEAD\n    <label>Sales</label>\n=======\n    <label>Sales users</label>\n>>>>>>> feature/US-0000103\n</PermissionSet>\n';
    const conflictCLS = 'public class AccountService {\n<<<<<<< HEAD\n  Integer a = 1;\n=======\n  Integer a = 2;\n>>>>>>> feature/US-0000103\n}\n';
    const t = '2026-11-06T09:30:00.000+0000';
    const api = require('./fixtures/life-org').lifeOrg({ uri: g.base + '/owner/repo', more: {
      Attachment: [{ Id: 'AP1', Name: 'US-0000103 ' + PS, ParentId: 'P4', BodyLength: 10, CreatedDate: t, LastModifiedDate: t }, { Id: 'AP2', Name: 'US-0000103 ' + CLS, ParentId: 'P4', BodyLength: 10, CreatedDate: t, LastModifiedDate: t }],
      ContentDocument: [{ Id: 'DP4', Title: 'Copado Promotion changes', LatestPublishedVersionId: 'VP4', CreatedDate: t, LastModifiedDate: t }], ContentDocumentLink: [{ Id: 'CLP4', ContentDocumentId: 'DP4', LinkedEntityId: 'P4' }] },
      moreFiles: { AP1: conflictPS, AP2: conflictCLS, VP4: JSON.stringify([{ t: 'PermissionSet', n: 'Sales_User', a: 'Add' }, { t: 'ApexClass', n: 'AccountService', a: 'Add' }, { t: 'ApexClass', n: 'AccountServiceTest', a: 'Add' }]) } });
    try {
      fs.writeFileSync(path.join(root, 'sfdx-project.json'), '{"packageDirectories":[{"path":"force-app","default":true}],"sourceApiVersion":"62.0"}');
      const vs = fakeCode(root, { 'cmr.sf.path': h.fakeSf(tools), 'cmr.copado.org': 'copado', 'cmr.repo.provider': 'github', 'cmr.repo.url': g.base + '/owner/repo', 'cmr.org.confirm': false, 'cmr.copado.environmentOrgs': { int: 'qa' } });
      const [release, ui] = loadWith(vs, ['../release', '../promotionUi', '../releasePage']);
      let shown = 0;
      const secrets = new Map([['cmr.repoToken:' + new URL(g.base).host, 'gh-token']]);
      release.activate({ subscriptions: { push() {} }, secrets: { get: async k => secrets.get(k), store: async () => {}, delete: async () => {} },
        workspaceState: { get: (k, d) => d, update: async () => {} }, extensionUri: vs.Uri.file(root) }, {
        output: { appendLine() {}, show() { shown++; }, clear() {} }, resolveProject: () => ({ root }), startSession: async () => {}, copadoApi: () => api,
        storageDir: async sub => { const d = path.join(root, '.copado', sub || ''); fs.mkdirSync(d, { recursive: true }); return vs.Uri.file(d); },
        writeTemp: async (n, x) => { const f = path.join(root, '.copado', 'tmp', n); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, x); return vs.Uri.file(f); } });
      await ui.act('open', { ref: 'P0004' });
      let snap = await ui.snapshot();
      // nothing resolved without you: code waits, a permission set is offered - the target with the feature added - never taken
      assert.deepStrictEqual(Object.values(snap.current.state.files).map(e => e.state + (e.suggestion ? ' (suggested)' : '')).sort(), ['code', 'review (suggested)'], 'nothing resolved without you');
      // you resolve the permission set; the class stays unresolved
      const store = path.join(root, '.copado', 'promotions', 'P0004', 'resolved');
      const mine = '<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">\n    <label>MY RESOLUTION</label>\n</PermissionSet>\n';
      fs.writeFileSync(path.join(store, ...PS.split('/')), mine);
      await ui.act('accept', { rel: PS });
      vs.answers.pick.push({ re: /which test classes/, v: items => items });
      vs.answers.input.push({ re: /other test classes/, v: '' });
      // D24: your changes, applied on top - a class added from anywhere, a committed one removed
      {
        const W = require('../src/core/copado/promotionWork'), s = W.store(path.join(root, '.copado', 'promotions', 'P0004'));
        const rel = 'force-app/main/default/classes/NewHelper.cls';
        for (const [r, t] of [[rel, 'public class NewHelper {}\n'], [rel + '-meta.xml', '<ApexClass/>\n']]) { const f = W.changeFile(s, 'files', r); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); }
        W.saveChanges(s, { files: { [rel]: 'added', [rel + '-meta.xml']: 'added' }, removed: ['force-app/main/default/classes/AccountServiceTest.cls'] });
      }
      const commandsBefore = vs.log.commands.length;
      await ui.act('precheck', {});
      snap = await ui.snapshot();
      const pc = snap.current.precheck;
      const ws = path.join(root, '.copado', 'branch-check', 'P0004-precheck');
      assert.strictEqual(fs.readFileSync(path.join(ws, ...PS.split('/')), 'utf8'), mine, 'your resolution is checked - not the branch\u2019s version');
      const pkgXml = fs.readFileSync(path.join(ws, 'manifest', 'package.xml'), 'utf8');
      assert.ok(fs.existsSync(path.join(ws, 'force-app', 'main', 'default', 'classes', 'NewHelper.cls')) && /<members>NewHelper<\/members>/.test(pkgXml), 'added: in the folder and the package');
      const pcList = snap.current.pc.list, originOf = r => (pcList.find(x => x.rel.endsWith(r)) || {}).origin;
      assert.deepStrictEqual([originOf('NewHelper.cls'), originOf('AccountServiceTest.cls'), originOf('Sales_User.permissionset-meta.xml'), snap.current.pc.counts.removed], ['added', 'removed', 'resolution', 1], JSON.stringify(pcList.slice(0, 6)));
      assert.ok(!/<members>AccountService<\/members>/.test(pkgXml) && !/AccountServiceTest/.test(pkgXml) && /Sales_User/.test(pkgXml), 'the unresolved class is left out, not taken from the branch: ' + pkgXml);
      assert.deepStrictEqual([pc.state, pc.steps], ['failed', { gather: 'done', files: 'done', check: 'done', result: 'failed' }]);
      assert.deepStrictEqual(pc.used.map(u => [path.basename(u.rel), u.from]), [['Sales_User.permissionset-meta.xml', 'your resolution']]);
      assert.deepStrictEqual(pc.leftOut.map(u => [path.basename(u.rel), u.reason]), [['AccountService.cls', 'not resolved yet']]);
      assert.deepStrictEqual(pc.files.leftOut, ['ApexClass AccountService']);
      assert.deepStrictEqual(pc.result.failures.map(f => [f.type, f.fullName, f.resolution]), [['PermissionSet', 'Sales_User', PS]], 'the problem points at your resolution');
      assert.ok(pc.log.some(l => /Checking components \(\d of \d\)/.test(l.text)) && pc.log.some(l => /^Validation failed: 1 error\.$/.test(l.text)), pc.log.map(l => l.text).join(' | '));
      assert.ok(!pc.log.some(l => /\u280b|sf project|--target-org/.test(l.text)), 'plain words, not the CLI');
      const order = pc.log.map(l => l.text);
      assert.ok(order.indexOf('Getting started') < order.findIndex(x => /Checking components/.test(x)) && order.filter(x => x === 'Getting started').length <= 1, 'in order, never back to the start: ' + order.join(' | '));
      assert.ok(order.some(x => /^Prepared: \d+ files? from the branch, 1 resolved, 1 left out$/.test(x)), 'what was prepared, in plain words');
      assert.strictEqual(shown, 0, 'the Output panel never opened');
      assert.ok(!vs.log.commands.slice(commandsBefore).some(c => c[0] === 'cmrDeployView.focus'), 'nor did the Deploy Check panel take the focus');
      assert.ok(snap.current.state.events.some(e => e.text === 'Pre-check: validation failed'));
      // what uat lacks, read from the errors - and borrowed from the source org for the pre-check alone
      assert.deepStrictEqual(pc.missing, [{ type: 'CustomField', name: 'Invoice__c.Region__c', needs: ['permission set Sales_User'] }]);
      // the source org's login, asked for once - as for the target
      vs.answers.pick.push({ re: /Copado environment "dev2".*borrowed for the pre-check/, v: items => items.find(i => /qa/.test(i.label || i.description || '')) || items[0] });
      vs.answers.pick.push({ re: /which test classes/, v: items => items });
      vs.answers.input.push({ re: /other test classes/, v: '' });
      // the project has its own .forceignore, as most do: the borrow's scratch project must not fall back on it
      fs.writeFileSync(path.join(root, '.forceignore'), '**/jsconfig.json\n**/.eslintrc.json\n');
      process.env.FAKE_SF_WRITE = '1';
      try { await ui.act('borrow', { items: pc.missing.map(m => ({ type: m.type, name: m.name })) }); } finally { delete process.env.FAKE_SF_WRITE; }
      snap = await ui.snapshot();
      const bw = snap.current.state.borrow, pc2 = snap.current.precheck;
      assert.ok(bw && pc2 && pc2.result, 'borrowed, and the pre-check run again: ' + JSON.stringify({ state: pc2 && pc2.state, picks: vs.log.picks.slice(-4).map(x => x.o && (x.o.title || x.o.placeHolder)), info: vs.log.info.slice(-3), warn: vs.log.warn.slice(-3), inputs: vs.log.inputs.slice(-2).map(x => x.title || x.prompt) }));
      assert.deepStrictEqual([bw.items.map(b => b.type + ' ' + b.name), bw.items[0].files, bw.round], [['CustomField Invoice__c.Region__c'], ['force-app/main/default/objects/Invoice__c/fields/Region__c.field-meta.xml'], 2]);
      assert.ok(fs.existsSync(path.join(ws, 'force-app', 'main', 'default', 'objects', 'Invoice__c', 'fields', 'Region__c.field-meta.xml')), 'in the pre-check\u2019s package');
      assert.ok(/<members>Invoice__c\.Region__c<\/members>/.test(fs.readFileSync(path.join(ws, 'manifest', 'package.xml'), 'utf8')), 'and in its manifest');
      assert.ok(!fs.existsSync(path.join(root, 'force-app', 'main', 'default', 'objects', 'Invoice__c')), 'never in your project');
      assert.deepStrictEqual([pc2.missing, pc2.borrowed.map(b => b.name), pc2.round], [[], ['Invoice__c.Region__c'], 2], 'borrowed: no longer missing');
      // the picker: a type's components in the source org
      await ui.act('borrowList', { type: 'CustomField', q: 'tax' });
      assert.deepStrictEqual((await ui.snapshot()).current.borrowList.items.map(i => i.name), ['Invoice__c.Tax_Rate__c']);
      // the page: what is missing, to add - and what is borrowed, said for what it is
      const bpage = runPage();
      const cur = (await ui.snapshot()).current;
      bpage.state({ copadoOrg: 'copado', recent: [], current: Object.assign({}, cur, { precheck: Object.assign({}, cur.precheck, { missing: pc.missing }) }), validation: null });
      bpage.click({ tab: 'Pre-check' });
      const bt = bpage.text();
      const to = cur.promotion.to, from = cur.promotion.from;
      for (const w of ['Missing in ' + to + ' \u2013 1 component', 'Invoice__c.Region__c', 'used by permission set Sales_User', 'Add 1 to pre-check', 'Add components\u2026', 'Borrowed from ' + from, 'for this pre-check only', 'The promotion still needs them in ' + to]) assert.ok(bt.includes(w), w + ' | ' + bt.slice(0, 300));
      bpage.click({ a: 'borrow' });
      assert.deepStrictEqual(bpage.posted.filter(m => m.name === 'borrow').pop().payload, { items: [{ type: 'CustomField', name: 'Invoice__c.Region__c' }] });
      bpage.click({ a: 'borrowPick' });
      assert.ok(/Add components from/.test(bpage.text()) && bpage.posted.some(m => m.name === 'borrowList'), 'the picker, asking the source org');
      // removed: gone from the next pre-check
      await ui.act('unborrow', { key: 'CustomField:Invoice__c.Region__c' });
      assert.strictEqual((await ui.snapshot()).current.state.borrow, null);
      // the source org set in Settings: used as it is - nothing asked
      vs.config['cmr.borrow.sourceOrg'] = 'qa';
      const asked = vs.log.picks.length;
      await ui.act('borrowList', { type: 'ApexClass', q: '' });
      assert.deepStrictEqual([vs.log.picks.length, (await ui.snapshot()).current.borrowList.items.map(i => i.name)], [asked, ['InvoiceService', 'TaxCalculator']]);
      // the page
      const page = runPage();
      page.state({ copadoOrg: 'copado', recent: [], current: snap.current, validation: null });
      page.click({ tab: 'Pre-check' });
      const text = page.text();
      assert.ok(/Validation failed/.test(text) && /\b1 error\b/.test(text) && /Open file/.test(text) && /Your resolution: Sales_User/.test(text) && /left out \u2013 not resolved yet/.test(text) && /from feature\/US-0000103/.test(text), text);
      page.click({ sel: PS, go: 'Files' });
      assert.ok(/class="tab on" data-tab="Files"/.test(page.html) && /class="row sel" data-sel="force-app\/main\/default\/permissionsets\/Sales_User/.test(page.html), 'Open your resolution goes to the file');
    } finally {
      g.server.close(); sfcli.resetRest();
      rmTree(root); rmTree(tools);
    }
  });

  ok('the Pre-check tab: before a run, while it runs, and when it passes', () => {
    const page = runPage();
    const now = new Date().toISOString();
    const rel = 'force-app/main/default/classes/A.cls';
    const cur = { promotion: { id: 'P1', name: 'P0001', status: 'Merge Conflict', from: 'a', to: 'uat' },
      state: { name: 'P0001', from: 'a', to: 'uat', syncedAt: now, events: [], files: { [rel]: { state: 'resolved', kind: 'code' } } },
      plan: { ready: [{ rel, how: 'yours' }], held: [], last: false, revised: 0 }, canUndo: false, health: [], flagged: {}, info: null, jobs: null, precheck: null };
    page.state({ copadoOrg: 'copado', recent: [], current: cur, validation: null });
    page.click({ tab: 'Pre-check' });
    assert.ok(/Validate your resolutions before uploading/.test(page.text()) && /Unresolved files are left out/.test(page.text()) && /data-a="precheck"[^>]*>[\s\S]*?Validate</.test(page.html));
    page.click({ tab: 'Files' });
    cur.precheck = { id: 'r1', at: now, state: 'running', steps: { gather: 'done', files: 'done', check: 'running', result: '' }, phase: 'Running tests (3 of 10)', log: [{ at: now, text: 'Running tests (3 of 10)', kind: 'info' }],
      used: [{ rel, from: 'your resolution' }], leftOut: [], target: { environment: 'uat', alias: 'uat', username: 'me@example.com.uat', tests: true }, files: { fromBranches: 4, resolved: 1, leftOut: [], branches: ['feature/US-1'] }, result: null, branches: ['feature/US-1'] };
    page.state({ copadoOrg: 'copado', recent: [], current: cur, validation: null });
    assert.ok(/class="tab on" data-tab="Pre-check"/.test(page.html), 'a run starting brings its tab forward');
    let t = page.text();
    assert.ok(/Validating against uat/.test(t) && /Running tests \(3 of 10\)/.test(t) && /4 from the branch, 1 resolved/.test(t) && !/Validate again/.test(t), t);
    page.click({ tab: 'Files' });
    page.state({ copadoOrg: 'copado', recent: [], current: cur, validation: null });
    assert.ok(/class="tab on" data-tab="Files"/.test(page.html), 'once seen, it stays where you put it');
    cur.precheck = Object.assign({}, cur.precheck, { state: 'passed', finishedAt: new Date(Date.now() + 65000).toISOString(), steps: { gather: 'done', files: 'done', check: 'done', result: 'done' }, message: 'It would deploy to uat.', result: { success: true, failures: [], tests: [], coverage: [] } });
    page.state({ copadoOrg: 'copado', recent: [], current: cur, validation: null });
    page.click({ tab: 'Pre-check' });
    t = page.text();
    assert.ok(/Validated successfully/.test(t) && /uat \u00b7 [\d:]+ (AM|PM)? ?\u00b7 1 min 5 s/.test(t) && /No errors, all tests passed\./.test(t) && /Validate again/.test(t), t);
    // D24: after a run that passed with your changes - what to carry over first, the list of what was validated after
    cur.pc = { fetched: true, list: [{ rel: 'force-app/main/default/classes/NewHelper.cls', origin: 'added' }, { rel: 'force-app/main/default/flows/F.flow-meta.xml', origin: 'removed' }], counts: { added: 1, edited: 0, removed: 1 } };
    page.state({ copadoOrg: 'copado', recent: [], current: cur, validation: null });
    t = page.text();
    // the run first; what to carry over below it; the list after that, folded until opened
    assert.ok(/The pre-check passed \u2013 with your changes/.test(t) && /What the pre-check validates/.test(t) && t.indexOf('Validated successfully') < t.indexOf('with your changes') && t.indexOf('with your changes') < t.indexOf('What the pre-check validates'), t.slice(0, 600));
    page.click({ a: 'pcOpen' });
    t = page.text();
    assert.ok(/Save the files to a folder/.test(t) && /Added by you/.test(t) && /Removed by you/.test(t));
    assert.ok(/title="Checked as me@example\.com\.uat"/.test(page.html));
    page.click({ a: 'precheck' });
    assert.deepStrictEqual(page.posted.pop(), { type: 'act', name: 'precheck', payload: { rel: rel } });
  });

};
