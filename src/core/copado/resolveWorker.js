'use strict';

/** One worker of src/resolvePool.js: the automatic pass over one conflict file at a time. */
const { parentPort } = require('worker_threads');
const W = require('./promotionWork');

parentPort.on('message', async m => {
  try { parentPort.postMessage({ id: m.id, r: await W.autoResolve(m.rel, m.text, m.auto) }); }
  catch (e) { parentPort.postMessage({ id: m.id, error: (e && e.message) || String(e) }); }
});
