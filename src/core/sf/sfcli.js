'use strict';

const { spawn } = require('child_process');

/**
 * Thin wrapper over the Salesforce CLI. The extension never sees a password
 * or token: it uses whatever orgs you have already authorised with `sf`.
 *
 * Only two org-facing operations exist here, and neither changes an org:
 *   retrieve   reads metadata from the source org into the open project,
 *              the same way `sf project retrieve start` always does
 *   validate   a check-only deployment. `sf project deploy validate` when
 *              tests run; `sf project deploy start --dry-run` when they do
 *              not, because validate rejects NoTestRun.
 * There is deliberately no function that performs a real deployment: the
 * only place that builds a "deploy start" command always adds --dry-run.
 */

const NOISE = /update available from|@salesforce\/cli update/i;

// a CLI command that has not answered in this long is stopped - nothing waits for ever
const RUN_LIMIT_MS = 5 * 60 * 1000;
function run(sfPath, args, options) {
  const o = Object.assign({ cwd: undefined, onLine: null, token: null, limitMs: RUN_LIMIT_MS }, options || {});
  return new Promise((resolve, reject) => {
    let child, done = false;
    const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); untrack(); fn(v); };
    const stop = e => { killTree(child); finish(reject, e); };
    const untrack = require('../net/cancel').track(stop);
    const timer = setTimeout(() => stop(new Error('The Salesforce CLI did not answer in ' + Math.round(o.limitMs / 60000) + ' minutes (sf ' + args.slice(0, 3).join(' ') + ') - stopped.')), o.limitMs);
    const spec = commandFor(sfPath || 'sf', args.concat(['--json']));
    try {
      child = spawn(spec.command, spec.args, {
        cwd: o.cwd, shell: false, windowsHide: true, windowsVerbatimArguments: spec.verbatim,
        // no input: a command that stops to ask fails at once instead of waiting for an answer that never comes
        stdio: ['ignore', 'pipe', 'pipe'],
        env: Object.assign({}, process.env, { SF_DISABLE_COLORS: 'true', FORCE_COLOR: '0', SF_AUTOUPDATE_DISABLE: 'true' })
      });
    } catch (e) { finish(reject, e); return; }

    let out = '';
    let err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => {
      err += d;
      if (o.onLine) String(d).split(/\r?\n/).filter(l => l.trim() && !NOISE.test(l)).forEach(l => o.onLine(l));
    });
    if (o.token) o.token.onCancellationRequested(() => killTree(child));
    child.on('error', e => finish(reject, e.code === 'ENOENT'
      ? new Error('The Salesforce CLI (' + (sfPath || 'sf') + ') was not found. Install it or set cmr.sf.path.')
      : e));
    child.on('close', code => {
      const json = parseJson(out);
      finish(resolve, { code, json, stdout: out, stderr: err });
    });
  });
}

/**
 * B6: stops a CLI command and everything it started. On Windows sf runs through cmd.exe, and killing cmd.exe alone
 * leaves the CLI's own node process running - taskkill /T ends the whole tree. Elsewhere sf is the process itself.
 */
function killTree(child, platform) {
  if (!child || child.exitCode != null || child.signalCode != null) return;
  if ((platform || process.platform) === 'win32' && child.pid) {
    try {
      const k = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      k.on('error', () => { try { child.kill(); } catch (e) { /* gone */ } });
      return;
    } catch (e) { /* below */ }
  }
  try { child.kill(); } catch (e) { /* gone */ }
}

/**
 * How to launch the CLI. On Windows `sf` is a .cmd script, which Node only
 * runs through cmd.exe - and cmd.exe splits unquoted arguments at spaces, so
 * "C:\My Projects\manifest\package.xml" would arrive as two arguments. Every
 * argument is therefore quoted and its metacharacters escaped, following the
 * algorithm cross-spawn uses (https://qntm.org/cmd).
 */
function commandFor(cmd, args, platform) {
  if ((platform || process.platform) !== 'win32') return { command: cmd, args, verbatim: false };
  // 6.2: the CLI's own node and script when its sf.cmd says plainly what they are - no cmd.exe, so nothing to escape
  const direct = directLaunch(cmd);
  if (direct) return { command: direct.node, args: [direct.script].concat(args), verbatim: false, direct: true };
  // the program is quoted like an argument, so an install path with spaces works too
  const line = [cmd].concat(args).map(escapeArgument).join(' ');
  return { command: process.env.comspec || 'cmd.exe', args: ['/d', '/s', '/c', '"' + line + '"'], verbatim: true };
}

/**
 * 6.2: on Windows, sf is a .cmd file that starts the CLI's own node.exe with its script. When the file says exactly
 * that - one line naming node.exe and a script beside it, the arguments passed on, no other branch - and both files
 * exist, they are started directly: arguments go to node as they are, with no cmd.exe to re-read %, ! or &. Anything
 * else (an update folder the .cmd may switch to, a wrapper of its own) is left to cmd.exe as before.
 */
const launches = new Map();
function directLaunch(cmd, fsx, env) {
  const fs = fsx || require('fs'), path = require('path').win32, e = env || process.env;
  const key = String(cmd);
  if (!fsx && launches.has(key)) return launches.get(key);
  let found = null;
  try {
    const candidates = /[\\/]/.test(key) ? [key, key + '.cmd'] : String(e.PATH || e.Path || '').split(';').filter(Boolean).map(d => path.join(d, key + '.cmd'));
    const file = candidates.find(f => /\.cmd$/i.test(f) && fs.existsSync(f));
    if (file) found = parseLauncher(fs.readFileSync(file, 'utf8'), path.dirname(file) + path.sep, fs);
  } catch (x) { found = null; }
  if (!fsx) launches.set(key, found);
  return found;
}
/** The node.exe and script a CLI launcher .cmd starts, or null when it does anything more than that. */
function parseLauncher(text, dir, fs) {
  const lines = String(text).split(/\r?\n/).map(l => l.trim()).filter(l => l && !/^(@?echo\b|rem\b|::|setlocal\b|endlocal\b|@?setlocal\b)/i.test(l));
  if (lines.some(l => /^\s*(if|goto|call|for)\b/i.test(l) || /^:/.test(l))) return null;
  const runs = lines.filter(l => /node\.exe"?\s/i.test(l) && /%\*\s*$/.test(l));
  if (runs.length !== 1) return null;
  const m = /^"?((?:%~dp0|%dp0%)[^"]*node\.exe)"?\s+"?((?:%~dp0|%dp0%)[^"\s]*)"?\s+%\*$/i.exec(runs[0]);
  if (!m) return null;
  const abs = p => require('path').win32.normalize(p.replace(/^(%~dp0|%dp0%)/i, dir));
  const node = abs(m[1]), script = abs(m[2]);
  return fs.existsSync(node) && (fs.existsSync(script) || fs.existsSync(script + '.js')) ? { node, script } : null;
}

const META = /([()\][%!^"`<>&|;, *?])/g;

function escapeArgument(arg) {
  let a = String(arg);
  a = a.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"');   // backslashes before a quote: double them, escape the quote
  a = a.replace(/(?=(\\+?)?)\1$/, '$1$1');       // trailing backslashes: double them (a quote follows)
  return ('"' + a + '"').replace(META, '^$1');
}

/** sf sometimes prints warnings before the JSON body; take the outermost object. */
function parseJson(text) {
  const s = String(text || '');
  try { return JSON.parse(s); } catch (e) { /* fall through */ }
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try { return JSON.parse(s.slice(start, end + 1)); } catch (e) { /* not json */ }
  }
  return null;
}

async function version(sfPath) {
  try {
    const r = await run(sfPath, ['version']);
    if (r.json && r.json.result) return r.json.result.cliVersion || r.json.result.version || 'sf';
    return r.code === 0 ? 'sf' : null;
  } catch (e) { return null; }
}

/** Every authorised org, from `sf org list`, regardless of which bucket it is in. */
function parseOrgs(json) {
  const out = [];
  const seen = new Set();
  walk(json && json.result, v => {
    if (v && typeof v === 'object' && typeof v.username === 'string' && !seen.has(v.username)) {
      seen.add(v.username);
      out.push({
        alias: v.alias || '',
        username: v.username,
        instanceUrl: v.instanceUrl || '',
        // B11: a scratch org is never production
        isScratch: !!v.isScratch || !!v.devHubUsername,
        isSandbox: !!v.isSandbox || !!v.isScratch || !!v.devHubUsername || /sandbox|\.cs\d+\.|--|scratch/i.test(v.instanceUrl || ''),
        connected: !v.connectedStatus || /connected/i.test(v.connectedStatus)
      });
    }
  });
  return out.sort((a, b) => (a.alias || a.username).localeCompare(b.alias || b.username));
}

async function listOrgs(sfPath, cwd) {
  const r = await run(sfPath, ['org', 'list'], { cwd });
  if (!r.json) throw new Error('Could not read the org list from the Salesforce CLI.' + (r.stderr ? ' ' + r.stderr.trim() : ''));
  return parseOrgs(r.json);
}

/** The components of one type an org has - their full names, sorted - via `sf org list metadata`. */
async function listMetadata(sfPath, o) {
  const r = await run(sfPath, ['org', 'list', 'metadata', '--metadata-type', o.type, '--target-org', o.org], { cwd: o.cwd });
  if (!r.json) throw new Error('Could not list the ' + o.type + ' components of ' + o.org + '.' + (r.stderr ? ' ' + r.stderr.trim() : ''));
  const list = r.json.result == null ? [] : Array.isArray(r.json.result) ? r.json.result : [r.json.result];
  return [...new Set(list.map(x => x && x.fullName).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

/**
 * A standard source-format retrieve into the project's package directories.
 * --ignore-conflicts lets it overwrite local files, which is the intent here.
 */
function retrieveArgs(o) {
  return ['project', 'retrieve', 'start',
    '--manifest', o.manifest,
    '--target-org', o.org,
    '--ignore-conflicts',
    '--wait', String(o.wait || 33)];
}

/**
 * `deploy validate` only accepts RunSpecifiedTests, RunLocalTests and
 * RunAllTestsInOrg. Without tests the same check-only deployment is
 * `deploy start --dry-run`, which does accept NoTestRun.
 */
function validateArgs(o) {
  const noTests = !o.testLevel || o.testLevel === 'NoTestRun';
  const args = noTests
    ? ['project', 'deploy', 'start', '--dry-run', '--test-level', 'NoTestRun']
    : ['project', 'deploy', 'validate', '--test-level', o.testLevel];
  args.push('--target-org', o.org, '--wait', String(o.wait || 60), '--manifest', o.manifest);
  if (o.destructiveChanges) args.push('--post-destructive-changes', o.destructiveChanges);
  if (o.testLevel === 'RunSpecifiedTests') for (const t of o.tests || []) args.push('--tests', t);
  return args;
}

/* ------------------------------------------------------- live output */

/**
 * Runs a command the way a terminal does - without --json - and passes every
 * line the CLI prints to onLine as it arrives, so its own progress (stages,
 * component counts, test counts) is visible. Lines the CLI redraws in place
 * (spinners, elapsed time) go to onStatus instead of flooding the log.
 */
function stream(sfPath, args, options) {
  const o = Object.assign({ cwd: undefined, onLine: null, onStatus: null, token: null, progressIntervalMs: 0, env: null }, options || {});
  return new Promise((resolve, reject) => {
    const lines = [];
    const status = s => { if (o.onStatus) o.onStatus(s); };
    const filter = reprintFilter(l => { lines.push(l); if (o.onLine) o.onLine(l); }, status, { intervalMs: o.progressIntervalMs });
    const out = lineCleaner(l => filter.line(l), status);
    const err = lineCleaner(l => filter.line(l), status);
    let child;
    const spec = commandFor(sfPath || 'sf', args);
    try {
      child = spawn(spec.command, spec.args, {
        cwd: o.cwd, shell: false, windowsHide: true, windowsVerbatimArguments: spec.verbatim,
        env: Object.assign({}, process.env, { SF_DISABLE_COLORS: 'true', FORCE_COLOR: '0', SF_AUTOUPDATE_DISABLE: 'true' }, o.env || {})
      });
    } catch (e) { reject(e); return; }
    child.stdout.on('data', d => out.push(d));
    child.stderr.on('data', d => err.push(d));
    if (o.token) o.token.onCancellationRequested(() => killTree(child));
    // Cancel stops a long one too - a validation, a retrieve: the process ended, the wait over
    const untrack = require('../net/cancel').track(e => { killTree(child); reject(e); });
    child.on('exit', () => untrack());
    child.on('error', e => reject(e.code === 'ENOENT'
      ? new Error('The Salesforce CLI (' + (sfPath || 'sf') + ') was not found. Install it or set cmr.sf.path.')
      : e));
    child.on('close', code => { out.flush(); err.flush(); filter.flush(); resolve({ code, lines }); });
  });
}

const ANSI = /\u001b\[[0-9;?]*[ -\/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[()][A-Za-z0-9]|\u001b[=>78]/g;

/**
 * Turns a raw output stream into clean lines: colour codes removed, a line the
 * CLI rewrote with carriage returns reduced to its final text, spinner glyphs
 * dropped, repeats and runs of blank lines collapsed.
 */
function lineCleaner(emit, status) {
  let buf = '';
  let last = null;
  const clean = s => s.replace(ANSI, '').replace(/\s+$/, '');
  const finalSegment = raw => {
    const parts = raw.split('\r').map(clean).filter(p => p.trim());
    return parts.length ? parts[parts.length - 1] : '';
  };
  const take = raw => {
    const line = finalSegment(raw);
    if (line === last || NOISE.test(line) || /^[\u2800-\u28ff\s]+$/.test(line)) return;
    last = line;
    emit(line);
  };
  return {
    push(chunk) {
      buf += String(chunk);
      let i;
      while ((i = buf.search(/\r?\n/)) !== -1) {
        const nl = buf[i] === '\r' ? 2 : 1;
        take(buf.slice(0, i));
        buf = buf.slice(i + nl);
      }
      // a line still being redrawn in place is a status, not a log line
      if (buf.indexOf('\r') !== -1 && status) {
        const s = finalSegment(buf);
        if (s.trim()) status(s.replace(SPIN, '').trim());
      }
    },
    flush() { if (buf) take(buf); buf = ''; }
  };
}

/**
 * When its output goes to a pipe rather than a terminal, the CLI cannot
 * redraw in place, so it reprints its whole progress block - a frame - on
 * every tick, dozens of times a second. This shows that as snapshots:
 *
 *   - until the CLI starts reprinting, lines are shown live as they come;
 *   - a frame starts at the CLI's ruled heading; once that heading comes round
 *     again, the CLI is reprinting, and each new frame
 *     is compared with the last one shown by its words only: spinner glyphs
 *     (| / - \ and the braille dots), stage symbols, timers and numbers are
 *     ignored;
 *   - a frame whose words changed - Pending becoming In Progress, Succeeded or
 *     Failed, a new stage, an error, the result table - is shown whole, as it
 *     stood at that moment;
 *   - an unchanged frame is not shown; its live line goes to the notification;
 *   - a frame that only adds lines to the one shown (the result table after
 *     the final status) prints just the added lines.
 *
 * With intervalMs above 0, an unchanged frame is also shown once per interval.
 */
function reprintFilter(emit, status, options) {
  const o = Object.assign({ intervalMs: 0, now: Date.now }, options || {});
  let head = null;          // the frame's heading - when it comes round again, a frame has ended
  let framed = false;       // has the CLI started reprinting?
  let frame = [];           // the frame being collected
  let shown = null;         // shapes of the last frame shown, line by line
  let shownAt = 0;
  let sinceHead = [];       // lines shown live since the heading first appeared - the first frame
  let lastEmitted = null;
  let blankHeld = false;

  const write = l => { lastEmitted = l; emit(l); };
  // blank lines are held until the next real line; runs become one
  const out = l => {
    if (!l.trim()) { if (lastEmitted !== null && lastEmitted.trim()) blankHeld = true; return; }
    if (blankHeld) { blankHeld = false; write(''); }
    if (l !== lastEmitted) write(l);
  };
  const shapes = lines => lines.filter(l => l.trim()).map(shapeOf);
  const endFrame = () => {
    if (!frame.length) return;
    const now = shapes(frame);
    const same = shown && now.length === shown.length && now.every((s, i) => s === shown[i]);
    // once the status is final, what follows (the result table) is printed on its own;
    // before that, a frame that grows is a new moment and is shown whole
    const final = shown && shown.some(s => /^Status: (Succeeded|Failed|Canceled|Cancelled|SucceededPartial|Error)\b/i.test(s));
    const extends_ = final && now.length > shown.length && shown.every((s, i) => s === now[i]);
    if (extends_) {
      // the same block with lines added after it (the result table): print only what is new
      let seen = 0;
      const rest = [];
      for (const l of frame) {
        if (seen < shown.length) { if (l.trim()) seen++; continue; }
        rest.push(l);
      }
      for (const l of rest) out(l);
      shown = now;
      shownAt = o.now();
    } else if (!same || (o.intervalMs > 0 && o.now() - shownAt >= o.intervalMs)) {
      if (lastEmitted !== null) blankHeld = true;      // a gap before each snapshot
      for (const l of frame) out(l);
      shown = now;
      shownAt = o.now();
    }
    frame = [];
  };

  return {
    line(raw) {
      const spinning = SPIN.test(raw) || SPIN_VALUE.test(raw);
      const l = shownLine(raw);
      if (isHeading(l)) {
        if (head === null) {                            // a framed block may be starting
          head = l;
          sinceHead = [l];
          out(l);
          return;
        }
        if (l === head) {                               // the block is being reprinted
          if (!framed) { framed = true; shown = shapes(sinceHead); shownAt = o.now(); }
          else endFrame();
          frame = [l];
          return;
        }
      }
      if (!framed) {
        if (head !== null) sinceHead.push(l);
        out(l);
        return;
      }
      frame.push(l);
      // the notification gets plain words: no in-progress marker
      if (status && l.trim() && (spinning || /^\s*status:/i.test(l))) status(l.replace(/^\s*\u00bb/, '').trim());
    },
    flush() { if (framed) endFrame(); }
  };
}

/** A spinner glyph at the start of a line, with or without a space after it. */
const SPIN = /^\s*(?:[\u2800-\u28ff]|[|\/\\-](?=\s*[A-Za-z]))\s*/;

/** A spinner standing in for a value that is not known yet - "Status: \". */
const SPIN_VALUE = /(^|\s)(?:[|\/\\-]|[\u2800-\u28ff])(?=\s*$)/;

/** The CLI's ruled title line, "──── Retrieving Metadata ────". */
function isHeading(l) {
  return /[\u2500\u2014\u2013=]{2,}|-{3,}/.test(l) && /[A-Za-z]/.test(l) && l.trim().length < 120;
}

/** A line as shown: the active stage marked, a spinner standing in for a value shown as "…". */
function shownLine(raw) {
  return String(raw)
    .replace(SPIN, m => m.match(/^\s*/)[0] + '\u00bb')
    .replace(SPIN_VALUE, '$1\u2026');
}

const DURATION = /\d+(?:\.\d+)?\s?(?:ms|s|m|h|min|sec)\b/gi;

/**
 * A line as compared: only its words count. Spinner glyphs, status symbols
 * (the tick, square and cross the CLI puts in front of a stage), timers and
 * every other number are blanked - so a turning spinner, a stage symbol, a
 * ticking clock or a moving counter is not a change, while "Pending" becoming
 * "Succeeded", a new stage or an error is.
 */
function shapeOf(l) {
  return String(l)
    .replace(SPIN, '')
    .replace(SYMBOLS, '')
    .replace(/(^|\s)(?:[|\/\\\-\u2026]|[\u2800-\u28ff])(?=\s|$)/g, '$1')
    .replace(DURATION, '#')
    .replace(/\d+(?:[.,]\d+)*/g, '#')
    .replace(/#(?:[\s:]*#)+/g, '#')        // '1m 2.5s' and '23s' both become one number
    .replace(/\s+/g, ' ')
    .trim();
}

/** Symbols at the start of a line that mark a stage's state rather than say anything. */
const SYMBOLS = /^[\s\u00bb\u221a\u2713\u2714\u2716\u2717\u2718\u00d7\u25a0\u25a1\u25cb\u25cf\u25ef\u25b8\u25ba\u2022\u26a0\u2026]+/;

/** "1m 19.83s" -> 79830 */
function durationMs(text) {
  let ms = 0;
  let found = false;
  String(text).replace(/(\d+(?:\.\d+)?)\s?(ms|s|m|h)\b/gi, (_, n, u) => {
    found = true;
    ms += parseFloat(n) * ({ ms: 1, s: 1000, m: 60000, h: 3600000 })[u.toLowerCase()];
    return _;
  });
  return found ? Math.round(ms) : null;
}

/** How long the org itself took, from the CLI's last "Waiting for the org to respond" line. */
function orgWaitFrom(lines) {
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /Waiting for the org to respond\s+(.+)$/i.exec(lines[i]);
    if (m) return durationMs(m[1]);
  }
  return null;
}

/** The deploy id the CLI prints as soon as the org accepts the request. */
function deployIdFrom(lines) {
  for (const l of lines) {
    const m = /\b(0Af[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?)\b/.exec(l);
    if (m && /\bid\b/i.test(l)) return m[1];
  }
  return null;
}

/** The CLI's own error text from its output: the "Error" block, else the last lines. */
function errorFrom(lines) {
  const at = lines.findIndex(l => /^\s*(Error|ERROR)\b/.test(l));
  const pick = at !== -1 ? lines.slice(at, at + 6) : lines.filter(l => l.trim()).slice(-3);
  return pick.map(l => l.trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ').slice(0, 600);
}

/**
 * A retrieve, with the CLI's progress streamed. The current CLI has no
 * report command for retrieves, so the result is read from its own summary:
 * rows of the file table, and any row saying a component was not found.
 */
async function retrieve(sfPath, o) {
  const s = await stream(sfPath, retrieveArgs(o), o);
  if (o.token && o.token.isCancellationRequested) return null;
  if (s.code !== 0) throw new Error(errorFrom(s.lines) || 'Retrieve failed.');
  return Object.assign(parseRetrieveText(s.lines), { orgWaitMs: orgWaitFrom(s.lines) });
}

function parseRetrieveText(lines) {
  const row = l => l.replace(/[\u2502\u2503|]/g, ' ').replace(/\s+/g, ' ').trim();
  let files = 0;
  const warnings = [];
  const seen = new Set();
  const rows = new Set();
  for (const raw of lines) {
    const l = row(raw);
    if (/\b(Created|Changed|Unchanged|Deleted)\b/.test(l) && /[\\\/]\S+\.\w+/.test(l) && !rows.has(l)) { rows.add(l); files++; }
    if (/cannot be found|could not be retrieved|not available|no such|not found in/i.test(l) && !seen.has(l)) {
      seen.add(l);
      warnings.push({ fileName: '', problem: l });
    }
  }
  return { files, warnings };
}

/**
 * A check-only validation with the CLI's progress streamed. The structured
 * result - component failures, tests, coverage - is then fetched for the
 * deploy id the CLI printed, with `deploy report`, which only reads.
 */
async function validate(sfPath, o) {
  // B6: what the CLI printed so far - on Cancel, its deploy ID says which check to cancel in the org
  const seen = [];
  let s;
  try { s = await stream(sfPath, validateArgs(o), Object.assign({}, o, { onLine: l => { seen.push(l); if (o.onLine) o.onLine(l); } })); }
  catch (e) { if (e && e.cancelled) cancelDeploy(sfPath, o, deployIdFrom(seen)); throw e; }
  if (o.token && o.token.isCancellationRequested) { cancelDeploy(sfPath, o, deployIdFrom(s.lines)); return null; }
  // 6.2: no deploy ID in what the CLI printed (its words changed?) - its own record of the latest deployment
  let id = deployIdFrom(s.lines);
  // only when the CLI says it deployed or validated - never an older deployment for a run that never started
  if (!id && s.code !== null && s.lines.some(l => /\b(deploying|deployed|validating|validated|status:)/i.test(l))) {
    try { const latest = await run(sfPath, ['project', 'deploy', 'report', '--use-most-recent', '--target-org', o.org], { cwd: o.cwd, limitMs: 120000 }); const r0 = latest.json ? parseDeploy(latest.json) : null; if (r0 && r0.id) { id = r0.id; if (o.onLine) o.onLine('(the deploy ID from the CLI\u2019s latest deployment: ' + id + ')'); } } catch (x) { /* the CLI's words are the result */ }
  }
  if (id) {
    if (o.onLine) o.onLine('(fetching the detailed result for ' + id + ')');
    const rep = await run(sfPath, ['project', 'deploy', 'report', '--job-id', id, '--target-org', o.org], { cwd: o.cwd });
    if (rep.json) {
      const r = parseDeploy(rep.json);
      if (!r.id) r.id = id;
      return r;
    }
  }
  // no deploy happened, or no detail could be fetched: the CLI's words are the result
  return {
    id, status: null, success: s.code === 0,
    componentFailures: [], testFailures: [], coverageWarnings: [], coverage: [],
    message: s.code === 0 ? '' : errorFrom(s.lines), errorName: '', actions: []
  };
}

/**
 * B6: a check-only deployment the CLI stopped waiting for keeps running in the org, holding its deploy queue - so
 * Cancel cancels it there too. Never waited on; what the CLI says goes to the log.
 */
function cancelDeploy(sfPath, o, id) {
  if (!id || !o || !o.org) return null;
  const say = t => { try { if (o.onLine) o.onLine(t); } catch (e) { /* the log */ } };
  say('(cancelling ' + id + ' in ' + o.org + ')');
  return run(sfPath, ['project', 'deploy', 'cancel', '--job-id', id, '--target-org', o.org], { cwd: o.cwd, limitMs: 120000 })
    .then(r => { say(r.code === 0 ? '(' + id + ' cancelled)' : '(' + id + ' could not be cancelled: ' + ((r.json && r.json.message) || cleanError(r.stderr) || 'no answer') + ')'); return r; })
    .catch(e => { say('(' + id + ' could not be cancelled: ' + e.message + ')'); return null; });
}

/** The command as you would type it, for the log. */
function display(sfPath, args) {
  return [sfPath || 'sf'].concat(args).map(a => /[\s"&|<>^%]/.test(a) ? '"' + a + '"' : a).join(' ');
}

/* ------------------------------------------------------- Salesforce REST */

/** Runs a command and returns its raw output, without --json. */
function runRaw(sfPath, args, cwd, options) {
  // B6: the same limit and Cancel as every other CLI command - nothing waits for ever
  const limitMs = (options && options.limitMs) || RUN_LIMIT_MS;
  return new Promise((resolve, reject) => {
    const spec = commandFor(sfPath || 'sf', args);
    let child, done = false;
    const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); untrack(); fn(v); };
    const stop = e => { killTree(child); finish(reject, e); };
    const untrack = require('../net/cancel').track(stop);
    const timer = setTimeout(() => stop(new Error('The Salesforce CLI did not answer in ' + Math.max(1, Math.round(limitMs / 60000)) + ' minutes (sf ' + args.slice(0, 3).join(' ') + ') - stopped.')), limitMs);
    try {
      child = spawn(spec.command, spec.args, { cwd, shell: false, windowsHide: true, windowsVerbatimArguments: spec.verbatim, stdio: ['ignore', 'pipe', 'pipe'],
        env: Object.assign({}, process.env, { SF_DISABLE_COLORS: 'true', FORCE_COLOR: '0', SF_AUTOUPDATE_DISABLE: 'true' }) });
    } catch (e) { finish(reject, e); return; }
    const out = [], err = [];
    child.stdout.on('data', d => out.push(d));
    child.stderr.on('data', d => err.push(d));
    child.on('error', e => finish(reject, e));
    child.on('close', code => finish(resolve, { code, stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString('utf8') }));
  });
}

/**
 * GET a Salesforce REST path from an org the CLI is logged in to. Uses
 * `sf api request rest`, so the CLI handles the login, token refresh and any
 * proxy; with a CLI that has no such command, it falls back to a direct request
 * with the CLI's current token, which is kept in memory only.
 */
// whether this CLI has "sf api request rest" (null until known), and one login per org for direct requests
let apiCommand = null;
const logins = new Map();

/** True when the CLI's output says the command does not exist - its messages wrap lines with "»". */
function isMissingCommand(text) {
  const flat = String(text).replace(ANSI, '').replace(/\u00bb/g, ' ').replace(/\s+/g, ' ');
  return /is not a sf command|not a sf command|command .*not found|Unknown command/i.test(flat);
}

async function restGet(sfPath, org, restPath, cwd) {
  if (apiCommand !== false) {
    const viaCli = await runRaw(sfPath, ['api', 'request', 'rest', restPath, '--target-org', org], cwd);
    if (viaCli.code === 0) { apiCommand = true; return viaCli.stdout; }
    if (!isMissingCommand(viaCli.stderr + ' ' + viaCli.stdout.toString('utf8'))) {
      throw new Error(cleanError(viaCli.stderr) || 'The request to ' + org + ' failed.');
    }
    apiCommand = false;
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const login = await loginFor(sfPath, org, cwd, attempt > 0);
    try { return await httpGet(login.url + restPath, login.token); } catch (e) {
      // an expired session: ask the CLI again (it refreshes the login), once
      if (/^HTTP 401/.test(e.message) && attempt === 0) { logins.delete(org); continue; }
      throw e;
    }
  }
}

/** Opens a path of an org in the browser, through the CLI's login. */
async function openPath(sfPath, org, p, cwd) {
  const r = await runRaw(sfPath, ['org', 'open', '--target-org', org, '--path', p], cwd);
  if (r.code !== 0) throw new Error(cleanError(r.stderr) || 'Could not open ' + org + '.');
}

/** Forget what was learned about the CLI and logins (tests, or after changing orgs). */
function resetRest() { apiCommand = null; logins.clear(); }

// what the CLI shows in place of a secret since May 2026 - never a token to send
const REDACTED = /^\s*\[REDACTED\]/i;
const usable = v => typeof v === 'string' && v.trim() && !REDACTED.test(v) && !/\s/.test(v.trim()) ? v.trim() : null;

/**
 * The CLI's session for an org, cached; fresh = ask the CLI again (it refreshes the login). The org's address from
 * sf org display; its token from there on a CLI that still shows it - otherwise, since the CLI hides it there (May
 * 2026), from sf org auth show-access-token. A redacted placeholder is never sent as a token.
 */
async function loginFor(sfPath, org, cwd, fresh) {
  if (fresh) logins.delete(org);
  let login = logins.get(org);
  if (login) return login;
  const shown = await run(sfPath, ['org', 'display', '--target-org', org], { cwd });
  const r = shown.json && shown.json.result;
  if (!r || !r.instanceUrl) throw new Error((shown.json && shown.json.message) || 'Could not read the login for ' + org + ' from the Salesforce CLI.');
  let token = usable(r.accessToken);
  if (!token) {
    const t = await run(sfPath, ['org', 'auth', 'show-access-token', '--target-org', org, '--no-prompt'], { cwd });
    token = usable(t.json && t.json.result && t.json.result.accessToken);
    if (!token && t.json && t.json.message && !isMissingCommand(String(t.json.message))) throw new Error('The Salesforce CLI did not give a session for ' + org + ': ' + t.json.message);
  }
  if (!token) throw new Error('The Salesforce CLI did not give a session for ' + org + ' \u2013 log in again (sf org login web --alias ' + org + '), or update the CLI.');
  login = { token, url: r.instanceUrl.replace(/\/+$/, '') };
  logins.set(org, login);
  return login;
}

/**
 * PATCH a record through the REST API with the CLI's session. Bodies can be
 * hundreds of kilobytes - too long for a command line - so this always goes direct.
 */
async function restPatch(sfPath, org, restPath, fields, cwd) {
  const body = Buffer.from(JSON.stringify(fields), 'utf8');
  for (let attempt = 0; attempt < 2; attempt++) {
    const login = await loginFor(sfPath, org, cwd, attempt > 0);
    try { return await httpSend('PATCH', login.url + restPath, login.token, body); } catch (e) {
      if (/^HTTP 401/.test(e.message) && attempt === 0) continue;
      throw e;
    }
  }
}

/** A REST call with the CLI's session, through the shared client (proxy included). */
async function httpSend(method, url, token, body) {
  const r = await require('../net/http').request(url, { method, body, timeout: 120000,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' } });
  const text = r.body.toString('utf8');
  if (r.status >= 200 && r.status < 300) return text;
  throw new Error('HTTP ' + r.status + ': ' + text.slice(0, 300));
}

/**
 * PATCH a record's blob field. mode: 'multipart-gzip' | 'multipart' | 'json-gzip' | 'json' - multipart carries the
 * bytes as they are (Salesforce's own advice for blobs); gzip compresses the request (Content-Encoding), which the REST
 * API decompresses before processing; json carries base64, limited to 37.5 MB.
 */
async function httpPatchBlob(url, token, mode, fields, field, buffer, filename) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(String(buffer), 'utf8');
  let body, type;
  if (/^multipart/.test(mode)) {
    const b = 'cra' + require('crypto').randomBytes(12).toString('hex');
    const name = String(filename || 'file').replace(/["\r\n]/g, '_');
    body = Buffer.concat([
      Buffer.from('--' + b + '\r\nContent-Disposition: form-data; name="entity_content";\r\nContent-Type: application/json\r\n\r\n' + JSON.stringify(fields || {}) + '\r\n' +
        '--' + b + '\r\nContent-Disposition: form-data; name="' + field + '"; filename="' + name + '"\r\nContent-Type: application/octet-stream\r\n\r\n', 'utf8'),
      bytes, Buffer.from('\r\n--' + b + '--\r\n', 'utf8')]);
    type = 'multipart/form-data; boundary="' + b + '"';
  } else {
    body = Buffer.from(JSON.stringify(Object.assign({}, fields, { [field]: bytes.toString('base64') })), 'utf8');
    type = 'application/json';
  }
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': type };
  if (/gzip$/.test(mode)) { body = await new Promise((res, rej) => require('zlib').gzip(body, { level: 6 }, (e, z) => e ? rej(e) : res(z))); headers['Content-Encoding'] = 'gzip'; }
  const r = await require('../net/http').request(url, { method: 'PATCH', body, timeout: 300000, headers });
  const text = r.body.toString('utf8');
  if (r.status >= 200 && r.status < 300) return { mode, sent: body.length };
  throw new Error('HTTP ' + r.status + ': ' + text.slice(0, 300));
}

/** GET with the CLI's session. A redirect elsewhere is followed without the token - it never leaves Salesforce. */
async function httpGet(url, token) {
  const r = await require('../net/http').request(url, { headers: { Authorization: 'Bearer ' + token, Accept: '*/*' }, followCrossHost: true });
  if (r.status >= 200 && r.status < 300) return r.body;
  throw new Error('HTTP ' + r.status + ': ' + r.body.toString('utf8').slice(0, 300));
}

function cleanError(text) {
  return String(text).replace(ANSI, '').split(/\r?\n/).map(l => l.trim()).filter(l => l && !NOISE.test(l)).slice(0, 3).join(' ');
}

/** Records for a SOQL query. Read-only. Errors keep Salesforce's own message, e.g. "No such column". */
async function query(sfPath, org, soql, cwd) {
  const r = await run(sfPath, ['data', 'query', '--query', soql, '--target-org', org], { cwd });
  if (r.json && r.json.status === 0) return (r.json.result && r.json.result.records) || [];
  const e = new Error((r.json && r.json.message) || cleanError(r.stderr) || 'The query failed.');
  e.name = (r.json && r.json.name) || 'QueryError';
  throw e;
}

/** The fields of an object, or null when the org has no such object. */
async function describe(sfPath, org, sobject, cwd) {
  const r = await run(sfPath, ['sobject', 'describe', '--sobject', sobject, '--target-org', org], { cwd });
  if (r.json && r.json.status === 0) return (r.json.result.fields || []).map(f => require('../copado/copadoClient').fieldOf(f));
  const msg = (r.json && r.json.message) || cleanError(r.stderr) || '';
  if (/NOT_FOUND|INVALID_TYPE|not supported|does not exist/i.test(msg + ' ' + ((r.json && r.json.name) || ''))) return null;
  throw new Error(msg || 'Could not describe ' + sobject + '.');
}

/**
 * Normalises a deploy/validate result. The shape differs between CLI
 * versions and between success and failure (result vs data), so this looks
 * for the Metadata API fields wherever they are rather than at one path.
 */
function parseDeploy(json) {
  const failures = [];
  const tests = [];
  const coverage = [];
  const perClass = new Map();
  let id = null;
  let status = null;
  let success = null;

  walk(json, (v, key) => {
    if (!v || typeof v !== 'object') return;
    if (!id && typeof v.id === 'string' && /^0Af/.test(v.id)) id = v.id;
    if (status === null && typeof v.status === 'string' && /Succeeded|Failed|Canceled|SucceededPartial/.test(v.status)) status = v.status;
    if (success === null && typeof v.success === 'boolean' && ('numberComponentErrors' in v || 'checkOnly' in v)) success = v.success;
    if (key === 'componentFailures') for (const f of arr(v)) failures.push(component(f));
    if (key === 'failures' && arr(v).some(t => t && ('methodName' in t || 'stackTrace' in t))) {
      for (const t of arr(v)) tests.push({
        className: t.name || '', method: t.methodName || '', message: t.message || '', stack: t.stackTrace || ''
      });
    }
    if (key === 'codeCoverageWarnings') for (const c of arr(v)) coverage.push({ name: c.name || '', message: c.message || '' });
    if (key === 'codeCoverage') for (const c of arr(v)) {
      if (!c || !c.name || c.numLocations == null) continue;
      const total = toInt(c.numLocations) || 0, missed = toInt(c.numLocationsNotCovered) || 0;
      perClass.set(String(c.name), { name: String(c.name), covered: total - missed, total, percent: total ? Math.round((total - missed) / total * 1000) / 10 : 100 });
    }
  });

  const dedup = new Map();
  for (const f of failures) dedup.set([f.type, f.fullName, f.problem, f.line].join('|'), f);
  const componentFailures = Array.from(dedup.values()).filter(f => f.problem);

  if (success === null) success = componentFailures.length === 0 && tests.length === 0 && (json.status === 0);
  if (json && json.status !== 0 && json.status !== undefined) success = false;
  return {
    id, status, success,
    componentFailures, testFailures: tests, coverageWarnings: coverage, coverage: [...perClass.values()].sort((a, b) => a.name.localeCompare(b.name)),
    message: json && json.message ? String(json.message) : '',
    errorName: json && json.name ? String(json.name) : '',
    actions: json && Array.isArray(json.actions) ? json.actions.map(String) : []
  };
}

function component(f) {
  return {
    type: f.componentType || f.type || '',
    fullName: decodeSafe(f.fullName || ''),
    fileName: f.fileName || '',
    problem: f.problem || f.error || '',
    problemType: f.problemType || 'Error',
    line: toInt(f.lineNumber),
    column: toInt(f.columnNumber)
  };
}

function decodeSafe(s) { try { return decodeURIComponent(s); } catch (e) { return s; } }
function toInt(v) { const n = parseInt(v, 10); return isNaN(n) ? null : n; }
function arr(v) { return Array.isArray(v) ? v : (v && typeof v === 'object' ? [v] : []); }

function walk(v, fn, key, depth) {
  depth = depth || 0;
  if (depth > 12 || v === null || v === undefined) return;
  fn(v, key);
  // array items are not re-reported under the array's key
  if (Array.isArray(v)) { for (const x of v) walk(x, fn, undefined, depth + 1); return; }
  if (typeof v === 'object') for (const k of Object.keys(v)) walk(v[k], fn, k, depth + 1);
}

module.exports = { directLaunch, parseLauncher, httpPatchBlob, run, killTree, cancelDeploy, runRaw,
  version, listOrgs, listMetadata, retrieve, validate, restGet, query, describe, resetRest, isMissingCommand, openPath, restPatch, loginFor, httpGet, display, commandFor, escapeArgument,
  parseJson, parseOrgs, parseDeploy, parseRetrieveText, lineCleaner, reprintFilter, shapeOf, durationMs, orgWaitFrom, deployIdFrom, errorFrom, retrieveArgs, validateArgs
};
