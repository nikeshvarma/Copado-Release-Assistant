'use strict';

/**
 * One session per Copado org. Logs in once through the Salesforce CLI, then
 * sends queries, describes and downloads straight to the REST API, a few at a
 * time - far faster than one CLI process per call. Describes are cached on disk
 * for a day. Requests go through the configured proxy (src/http.js); when the
 * direct route fails anyway, it falls back to the CLI for the rest of the session.
 *
 * Same interface as before: describe, query, download, patch.
 */
const fs = require('fs');
const path = require('path');

const DAY = 24 * 60 * 60 * 1000;
// how a blob is sent - fastest first; see patchBlob
const BLOB_MODES = ['multipart-gzip', 'multipart', 'json-gzip', 'json'];

function limiter(max) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= max || !queue.length) return;
    active++;
    const { fn, resolve, reject } = queue.shift();
    Promise.resolve().then(fn).then(resolve, reject).finally(() => { active--; next(); });
  };
  return fn => new Promise((resolve, reject) => { queue.push({ fn, resolve, reject }); next(); });
}

function createClient(o) {
  const sf = o.sfcli;
  const v = o.version || '62.0';
  const base = '/services/data/v' + v;
  const limit = limiter(o.parallel || 6);
  let direct = o.direct !== undefined ? o.direct : true;
  let blobMode = 0, lastWas401 = false, probed = false;
  const memo = new Map();
  let disk = null;
  const cacheFile = o.cacheFile;

  const loadDisk = () => {
    if (disk || !cacheFile) return disk || {};
    try { disk = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch (e) { disk = {}; }
    return disk;
  };
  const saveDisk = () => {
    if (!cacheFile) return;
    try { fs.mkdirSync(path.dirname(cacheFile), { recursive: true }); fs.writeFileSync(cacheFile, JSON.stringify(disk)); } catch (e) { /* a cache only */ }
  };

  // a busy org - 429, or a server error - answers again after a pause: up to three more tries; a refusal is never retried
  const delays = o.retryDelays || [1000, 3000, 8000];
  const pause = ms => new Promise(r => { const t = setTimeout(r, ms); if (t.unref) t.unref(); });
  const transient = e => /^HTTP (429|500|502|503|504)\b/.test(e && e.message);
  async function retrying(fn) {
    for (let i = 0; ; i++) {
      try { return await fn(); } catch (e) { if (!transient(e) || i >= delays.length) throw e; await pause(delays[i]); }
    }
  }
  async function get(restPath) {
    return retrying(async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const login = await sf.loginFor(o.sfPath, o.org, o.cwd, attempt > 0);
        try { return await sf.httpGet(login.url + restPath, login.token); } catch (e) {
          if (/^HTTP 401/.test(e.message) && attempt === 0) continue;
          throw e;
        }
      }
    });
  }
  // network trouble (not an answer from Salesforce) switches the session to the CLI
  // an answer from Salesforce - even an error, once put in its own words - never counts as network trouble
  const networkError = e => !(e && e.fromSalesforce) && !/^HTTP \d+/.test(e && e.message);

  // 6.6.1: a name lookup that fails once (VPN, DNS) does not end direct requests for the session - tried again twice
  // first, and after a switch to the CLI, direct requests are tried again every five minutes
  let directAgainAt = 0;
  async function viaDirectOr(directFn, cliFn) {
    if (!direct && directAgainAt && Date.now() >= directAgainAt) { direct = true; directAgainAt = 0; }
    if (direct) {
      for (let attempt = 0; ; attempt++) {
        try { return await limit(directFn); } catch (e) {
          if (!networkError(e)) throw e;
          if (attempt < 2) { await new Promise(r => setTimeout(r, (o.retryDelays || [1000, 3000])[attempt] || 1000)); continue; }
          direct = false;
          directAgainAt = Date.now() + (o.directRetryMs || 5 * 60 * 1000);
          if (o.onNote) o.onNote('direct requests failed (' + e.message + ') - using the Salesforce CLI, which reached the org; direct requests are tried again in five minutes');
          break;
        }
      }
    }
    return limit(cliFn);
  }

  const restError = e => {
    // Salesforce answers errors as [{ message, errorCode }]
    const m = /^HTTP \d+: (.*)$/s.exec(e.message);
    if (m) { try { const j = JSON.parse(m[1]); if (Array.isArray(j) && j[0]) { const err = new Error(j[0].message); err.name = j[0].errorCode || 'Error'; err.fromSalesforce = true; return err; } } catch (x) { /* not JSON */ } }
    return e;
  };

  const client = {
    get mode() { return direct ? 'direct' : 'cli'; },
    async describe(sobject) {
      if (memo.has(sobject)) return memo.get(sobject);
      const cache = loadDisk();
      const key = 'v3|' + o.org + '|' + sobject;   // v3: with labels, field types and references
      const hit = cache[key];
      if (hit && Date.now() - hit.at < DAY) { memo.set(sobject, hit.fields); return hit.fields; }
      const fields = await viaDirectOr(async () => {
        try {
          const d = JSON.parse((await get(base + '/sobjects/' + encodeURIComponent(sobject) + '/describe')).toString('utf8'));
          return (d.fields || []).map(fieldOf);
        } catch (e) { if (/^HTTP 404/.test(e.message)) return null; throw restError(e); }
      }, () => sf.describe(o.sfPath, o.org, sobject, o.cwd));
      memo.set(sobject, fields);
      loadDisk()[key] = { at: Date.now(), fields };
      saveDisk();
      return fields;
    },
    async query(soql) {
      return viaDirectOr(async () => {
        const records = [];
        let next = base + '/query?q=' + encodeURIComponent(soql);
        try {
          while (next) {
            const page = JSON.parse((await get(next)).toString('utf8'));
            records.push(...(page.records || []).map(stripAttributes));
            next = page.done === false && page.nextRecordsUrl ? page.nextRecordsUrl : null;
          }
        } catch (e) { throw restError(e); }
        return records;
      }, () => sf.query(o.sfPath, o.org, soql, o.cwd));
    },
    async download(kind, id) {
      const p = base + '/sobjects/' + kind + '/' + String(id).replace(/[^A-Za-z0-9]/g, '') + (kind === 'Attachment' ? '/Body' : '/VersionData');
      return viaDirectOr(() => get(p), () => sf.restGet(o.sfPath, o.org, p, o.cwd));
    },
    /**
     * A record's blob field - an attachment's Body - with its other fields. Sent as Salesforce recommends for blobs:
     * multipart, raw bytes rather than base64 (a third smaller), and gzip-compressed (Content-Encoding) - an XML file is a
     * tenth of its size on the wire. Should the org refuse that form, the next is tried and kept for the session:
     * multipart, then JSON with base64, compressed, then plain - each a form Salesforce documents.
     */
    patchBlob(sobject, id, fields, field, buffer, filename) {
      const p = base + '/sobjects/' + sobject + '/' + String(id).replace(/[^A-Za-z0-9]/g, '');
      // 6.6.1: the org reached only through the CLI - the blob goes through it too, as base64 JSON
      if (!direct) return client.patch(sobject, id, Object.assign({}, fields, { [field]: (Buffer.isBuffer(buffer) ? buffer : Buffer.from(String(buffer), 'utf8')).toString('base64') }));
      return limit(() => retrying(async () => {
        for (let attempt = 0; ; attempt++) {
          const login = await sf.loginFor(o.sfPath, o.org, o.cwd, attempt > 0 && lastWas401);
          lastWas401 = false;
          try {
            const sent = await sf.httpPatchBlob(login.url + p, login.token, BLOB_MODES[blobMode], fields, field, buffer, filename);
            // the first multipart upload of a session is looked at once: an org that took the bytes but not the other
            // fields - or stored a different size - is sent JSON from then on, and this file again
            if (!probed && /^multipart/.test(BLOB_MODES[blobMode])) {
              probed = true;
              const r = (await client.query('SELECT Id, Name, BodyLength FROM ' + sobject + " WHERE Id = '" + String(id).replace(/[^A-Za-z0-9]/g, '') + "'").catch(() => []))[0];
              const bytes = Buffer.isBuffer(buffer) ? buffer.length : Buffer.byteLength(String(buffer));
              if (r && ((fields && fields.Name && r.Name !== fields.Name) || (r.BodyLength != null && Number(r.BodyLength) !== bytes))) {
                blobMode = BLOB_MODES.indexOf('json-gzip');
                if (o.onNote) o.onNote('uploads: the org did not keep a multipart upload as sent - sending base64 JSON, compressed');
                continue;
              }
            }
            return sent;
          } catch (e) {
            if (/^HTTP 401/.test(e.message) && attempt === 0) { lastWas401 = true; continue; }
            if (/^HTTP (400|415)\b/.test(e.message) && !/INVALID_FIELD|MALFORMED_ID|ENTITY_IS_DELETED|INSUFFICIENT_ACCESS/.test(e.message) && blobMode < BLOB_MODES.length - 1) { blobMode++; if (o.onNote) o.onNote('uploads: the org did not take ' + BLOB_MODES[blobMode - 1] + ' - sending ' + BLOB_MODES[blobMode]); continue; }
            throw e;
          }
        }
      }));
    },
    get blobMode() { return BLOB_MODES[blobMode]; },
    patch(sobject, id, fields) {
      return limit(() => retrying(() => sf.restPatch(o.sfPath, o.org, base + '/sobjects/' + sobject + '/' + String(id).replace(/[^A-Za-z0-9]/g, ''), fields, o.cwd)));
    }
  };
  return client;
}

/** What the extension keeps of a described field: name, relationship, type, what it references, active picklist values. */
function fieldOf(f) {
  return Object.assign({ name: f.name, relationshipName: f.relationshipName || null },
    f.label ? { label: f.label } : {},
    f.type ? { type: f.type } : {},
    Array.isArray(f.referenceTo) && f.referenceTo.length ? { referenceTo: f.referenceTo.slice() } : {},
    Array.isArray(f.picklistValues) && f.picklistValues.length ? { picklist: f.picklistValues.filter(x => x.active !== false).map(x => x.value) } : {});
}

function stripAttributes(r) {
  if (!r || typeof r !== 'object') return r;
  const out = {};
  for (const [k, v] of Object.entries(r)) if (k !== 'attributes') out[k] = v && typeof v === 'object' && !Array.isArray(v) ? stripAttributes(v) : v;
  return out;
}

module.exports = { createClient, limiter, fieldOf };
