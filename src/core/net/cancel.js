'use strict';

/**
 * Cancel for the action in progress: whatever it is waiting on - a Salesforce CLI process, a request to Copado or an
 * org - is stopped, and the action ends with "Cancelled" instead of waiting on. Each such wait registers itself here
 * while it runs (track); cancel() stops all of them at once.
 */
const live = new Set();

/** A wait that can be stopped - stop(error) - kept while it runs; call the returned function when it is done. */
function track(stop) {
  live.add(stop);
  return () => live.delete(stop);
}

function cancel() {
  const n = live.size;
  for (const stop of [...live]) { try { stop(Object.assign(new Error('Cancelled'), { cancelled: true })); } catch (e) { /* already gone */ } }
  live.clear();
  return n;
}

const running = () => live.size;

module.exports = { track, cancel, running };
