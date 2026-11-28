'use strict';

/**
 * The automatic pass over a conflict file, in worker threads for large files: a 100,000-line permission set takes
 * seconds and hundreds of megabytes to join, and on the extension's own thread it would hold everything else up.
 * Small files are done here, at once. A worker that fails - or cannot start - falls back to doing it here.
 *
 *   autoResolve(rel, text, auto, { threshold }) -> the result of promotionWork.autoResolve
 *
 * 6.0: as many workers as the machine has cores to spare - all but one, which VS Code keeps - up to eight, each with
 * a share of the memory; idle ones end after half a minute. While any works, the process asks the system for a higher
 * priority, and gives it back when they are done (where the system allows it - never an error where it does not).
 */
const os = require('os');
const path = require('path');

const THRESHOLD = 256 * 1024;   // bytes: below this, here
const CORES = typeof os.availableParallelism === 'function' ? os.availableParallelism() : (os.cpus() || []).length || 1;
const MAX = Math.max(1, Math.min(8, CORES - 1));
// each worker's heap: a fair share of the memory, between 1 and 4 GB - a 100,000-line join takes about 150 MB
const HEAP_MB = Math.max(1024, Math.min(4096, Math.floor(os.totalmem() / 1048576 / (MAX + 2))));
let raised = null;
/** A higher priority while workers work - ABOVE_NORMAL; the system may refuse (Linux without rights): then as it was. */
function priority(up) {
  try {
    if (up && raised == null) { const was = os.getPriority(); const want = Math.max(os.constants.priority.PRIORITY_ABOVE_NORMAL, was - 7); if (want < was) { os.setPriority(want); raised = was; } }
    else if (!up && raised != null) { os.setPriority(raised); raised = null; }
  } catch (e) { raised = null; }
}
const IDLE_MS = 30000;
const idle = [], busy = new Set(), queue = [];
let seq = 0;

function spawn() {
  const { Worker } = require('worker_threads');
  const w = new Worker(path.join(__dirname, 'resolveWorker.js'), { resourceLimits: { maxOldGenerationSizeMb: HEAP_MB } });
  w.unref();
  w.jobs = new Map();
  w.on('message', m => { const j = w.jobs.get(m.id); if (!j) return; w.jobs.delete(m.id); if (m.error) j.reject(new Error(m.error)); else j.resolve(m.r); release(w); });
  const fail = e => { for (const j of w.jobs.values()) j.reject(e || new Error('the worker stopped')); w.jobs.clear(); busy.delete(w); const i = idle.indexOf(w); if (i >= 0) idle.splice(i, 1); next(); };
  w.on('error', fail);
  w.on('exit', code => { if (w.jobs.size) fail(new Error('the worker stopped (' + code + ')')); });
  return w;
}
function release(w) {
  busy.delete(w);
  idle.push(w);
  if (!busy.size && !queue.length) priority(false);
  clearTimeout(w.timer);
  w.timer = setTimeout(() => { const i = idle.indexOf(w); if (i >= 0) { idle.splice(i, 1); w.terminate().catch(() => {}); } }, IDLE_MS);
  if (w.timer.unref) w.timer.unref();
  next();
}
function next() {
  while (queue.length && (idle.length || busy.size < MAX)) {
    const job = queue.shift();
    let w = idle.pop();
    if (w) clearTimeout(w.timer);
    else { try { w = spawn(); } catch (e) { job.inline(); continue; } }
    busy.add(w);
    priority(true);
    w.jobs.set(job.id, job);
    w.postMessage({ id: job.id, rel: job.rel, text: job.text, auto: job.auto });
  }
}

function autoResolve(rel, text, auto, opts) {
  const W = require('./promotionWork');
  const threshold = opts && opts.threshold != null ? opts.threshold : THRESHOLD;
  if (Buffer.byteLength(String(text)) < threshold) return W.autoResolve(rel, text, auto);
  return new Promise((resolve, reject) => {
    const inline = () => W.autoResolve(rel, text, auto).then(resolve, reject);
    // a worker that fails is not the file's fault: done here instead
    queue.push({ id: ++seq, rel, text: String(text), auto, inline, resolve, reject: () => inline() });
    next();
  });
}

module.exports = { autoResolve, MAX, HEAP_MB };
