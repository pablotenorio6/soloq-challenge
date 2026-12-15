// Tests of docs/js/fresh.js (the data layer of the open page). Run by tests/test_web.py.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('../../docs/js/fresh.js', import.meta.url), 'utf8');
let n = 0;
// A clean copy of the module for each test (it keeps its files in memory).
const fresh = () => import(`data:text/javascript;base64,${Buffer.from(`${source}\n// ${n++}`).toString('base64')}`);

// A tiny GitHub Pages: ETag per content, 304 when the browser already has it.
function server() {
  const s = { files: {}, log: [], down: false };
  globalThis.fetch = async (url, { headers } = {}) => {
    const path = url.split('?')[0];
    if (s.down) { s.log.push('down'); throw new TypeError('Failed to fetch'); }
    const f = s.files[path];
    if (!f) { s.log.push(404); return new Response('', { status: 404 }); }
    if (headers?.['If-None-Match'] === f.etag) { s.log.push(304); return new Response(null, { status: 304 }); }
    s.log.push(200);
    return new Response(f.body, { status: 200, headers: { etag: f.etag } });
  };
  return s;
}

test('asks once per check and returns the same object while nothing changes', async () => {
  const s = server(), { loadJson, newCheck } = await fresh();
  s.files['data/stats.json'] = { etag: '"1"', body: '{"a":1}' };
  const [a, b] = await Promise.all([loadJson('stats'), loadJson('stats')]);
  assert.equal(a, b);
  assert.deepEqual(s.log, [200]);
  newCheck();
  assert.equal(await loadJson('stats'), a);
  assert.deepEqual(s.log, [200, 304]);
  // every deployment changes the ETag, also of the files whose content is the same
  s.files['data/stats.json'].etag = '"2"';
  newCheck();
  assert.equal(await loadJson('stats'), a);
  s.files['data/stats.json'] = { etag: '"3"', body: '{"a":2}' };
  assert.equal(await loadJson('stats'), a, 'same check: not asked again');
  newCheck();
  assert.deepEqual(await loadJson('stats'), { a: 2 });
});

test('a failed refresh keeps the last good data and says so', async () => {
  const s = server(), { loadJson, newCheck, lastError } = await fresh();
  s.files['data/state.json'] = { etag: '"1"', body: '{"a":1}' };
  const a = await loadJson('state');
  s.down = true; newCheck();
  assert.equal(await loadJson('state'), a);
  assert.match(lastError('state').message, /Failed/);
  s.down = false; newCheck();
  assert.equal(await loadJson('state'), a);
  assert.equal(lastError('state'), null);
});

test('a file that was not there is asked for again until it is', async () => {
  const s = server(), { loadJson } = await fresh();
  await assert.rejects(loadJson('picks'), /404/);
  s.files['data/picks.json'] = { etag: '"1"', body: '{"bets":[]}' };
  assert.deepEqual(await loadJson('picks'), { bets: [] });
});

test('an old answer that arrives late does not replace a newer one', async () => {
  const { loadJson, newCheck } = await fresh();
  const answers = [];
  globalThis.fetch = () => new Promise(res => answers.push(body => res(new Response(body, { status: 200, headers: { etag: body } }))));
  const old = loadJson('state');
  newCheck();
  const now = loadJson('state');
  answers[1]('{"v":2}');
  assert.deepEqual(await now, { v: 2 });
  answers[0]('{"v":1}');
  assert.deepEqual(await old, { v: 2 });
  assert.deepEqual(await loadJson('state'), { v: 2 });
});

test('a request left hanging is cut, also while its body arrives', async () => {
  const { request } = await fresh();
  const hang = signal => new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason)));
  globalThis.fetch = (url, { signal }) => hang(signal);
  await assert.rejects(request('x', { timeout: 20 }), { name: 'AbortError' });
  globalThis.fetch = async (url, { signal }) => ({ ok: true, status: 200, headers: new Headers(), text: () => hang(signal) });
  await assert.rejects(request('x', { timeout: 20 }), { name: 'AbortError' });
});

test('following the imports from app.js reaches every module (a reload for new code brings them all)', async () => {
  const { importsOf } = await fresh();
  const docs = new URL('../../docs/', import.meta.url);
  const seen = new Set();
  const visit = url => {
    if (seen.has(url.href)) return;
    seen.add(url.href);
    importsOf(readFileSync(url, 'utf8')).forEach(path => visit(new URL(path, url)));
  };
  visit(new URL('app.js', docs));
  const missing = readdirSync(new URL('js/', docs)).filter(name => !seen.has(new URL(`js/${name}`, docs).href));
  assert.deepEqual(missing, []);
});
