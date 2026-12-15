// Data files that never go stale while the page is open. Every check (once a minute, and when the
// page comes back to the front: app.js) allows each file to be asked for once more, with its ETag:
// GitHub Pages answers 304 with no body when it has not changed, so asking often costs next to nothing.
// The same object is returned while the content is the same, so pages can compare with ===.
// No dependency on other modules and no DOM, so it can be tested with node (tests/web/).

export const TIMEOUT_MS = 20000;

// fetch with a limit that also covers the body: a request left hanging (a phone that was locked, a
// dead Wi-Fi) must end, or nothing asks for data again. read: 'text' | 'json'.
export async function request(url, { read = 'text', headers, cache = 'no-store', timeout = TIMEOUT_MS } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const res = await fetch(url, { cache, headers, signal: ctl.signal });
    const body = res.ok ? await res[read]() : null;
    return { ok: res.ok, status: res.status, etag: res.headers.get('etag'), modified: res.headers.get('last-modified'), body };
  } finally { clearTimeout(timer); }
}

const files = new Map(); // name -> { check, promise, etag, text, data, error }
let check = 0;

// From now on every file may be out of date: the next loadJson of each one asks the server.
export function newCheck() { check++; }

async function revalidate(f, name) {
  const r = await request(`data/${name}.json?t=${Date.now()}`, { headers: f.etag ? { 'If-None-Match': f.etag } : undefined });
  if (r.status === 304 && f.data !== undefined) return null;
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r;
}

// data/<name>.json, asked for at most once per check. A failed refresh keeps the last good data
// (lastError says it failed); with none yet it rejects, and the next call tries again.
export function loadJson(name) {
  let f = files.get(name);
  if (!f) files.set(name, f = { check: -1, promise: null, etag: null, text: null, data: undefined, error: null });
  if (f.promise && f.check === check) return f.promise;
  f.check = check;
  const mine = f.promise = revalidate(f, name).then(r => {
    const late = f.promise !== mine && f.data !== undefined; // a newer request has already answered
    if (r && !late) {
      if (r.body !== f.text) { f.data = JSON.parse(r.body); f.text = r.body; }
      f.etag = r.etag;
    }
    if (!late) f.error = null;
    return f.data;
  }).catch(e => {
    if (f.promise === mine) f.error = e;
    if (f.data !== undefined) return f.data;
    if (f.promise === mine) f.promise = null;
    throw e;
  });
  return mine;
}
export const lastError = name => files.get(name)?.error || null;

// Pure: the relative paths a module imports or re-exports from (build-check.js follows them).
export const importsOf = code => [...code.matchAll(/^\s*(?:import|export|\})[^'"\n]*['"](\.{1,2}\/[^'"]+\.js)['"]/gm)].map(m => m[1]);
