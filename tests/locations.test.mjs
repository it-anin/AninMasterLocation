import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createLocationsHandler } from '../server/locations.mjs';
import vercelHandler from '../api/locations.mjs';

// Synthetic credentials and rows only; these tests never call the real database.
const KEY_A = 'a'.repeat(43);
const KEY_B = 'b'.repeat(43);
const ENV = {
  LOCATION_API_KEYS: JSON.stringify({ warehouse: KEY_A, packing: KEY_B }),
  SUPABASE_URL: 'https://example.supabase.co',
  SUPABASE_ANON_KEY: 'synthetic-anon-key',
};
const ROW = {
  item_id: '900157', name: 'สินค้าทดสอบ', location: 'J11', zone: 'J',
  aisle: 1, slot: 1, location_updated_at: '2026-11-09T00:00:00Z',
  updated_by: 'not-exposed',
};

async function api(t, options = {}) {
  const calls = [];
  const handler = createLocationsHandler({
    env: ENV,
    fetchImpl: async (url, init) => {
      calls.push({ url: new URL(url), init });
      return Response.json([ROW]);
    },
    ...options,
  });
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return {
    calls,
    request: (query = '?sku=900157', options = {}) => fetch(
      `http://127.0.0.1:${server.address().port}/api/locations${query}`,
      { headers: { Authorization: `Bearer ${KEY_A}` }, ...options },
    ),
  };
}

test('Vercel entry exports a Node HTTP handler and SPA rewrite excludes API paths', async () => {
  assert.equal(typeof vercelHandler, 'function');
  const config = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
  const spa = new RegExp(`^${config.rewrites[0].source}$`);
  assert.ok(spa.test('/'));
  assert.ok(spa.test('/some/spa/page'));
  for (const path of ['/api', '/api/locations', '/api/unknown']) assert.equal(spa.test(path), false);
});

test('returns a stable location contract, with private no-store caching and no internal fields', async t => {
  const { request, calls } = await api(t);
  const response = await request();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(response.headers.get('vercel-cdn-cache-control'), 'no-store');
  assert.match(response.headers.get('content-type'), /application\/json/);
  assert.equal(response.headers.get('access-control-allow-origin'), null);
  assert.deepEqual(await response.json(), { data: {
    sku: '900157', name: 'สินค้าทดสอบ', location: 'J11', zone: 'J',
    shelf: 1, level: 1, updatedAt: '2026-11-09T00:00:00Z',
  } });
  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  assert.equal(url.pathname, '/rest/v1/v_barcode_lookup');
  assert.equal(url.searchParams.get('item_id'), 'eq.900157');
  assert.equal(url.searchParams.get('limit'), '1');
  assert.equal(url.searchParams.get('order'), 'barcode.asc');
  assert.equal(init.method, 'GET');
  assert.equal(init.headers['Accept-Profile'], 'anin_loc');
  assert.equal(init.headers.apikey, ENV.SUPABASE_ANON_KEY);
  assert.equal(init.headers.Authorization, `Bearer ${ENV.SUPABASE_ANON_KEY}`);
  assert.equal(init.redirect, 'error');
});

test('each configured project key works and a revoked key immediately fails', async t => {
  const env = { ...ENV };
  const { request, calls } = await api(t, { env });
  for (const key of [KEY_A, KEY_B]) {
    const res = await request('?sku=900157', { headers: { Authorization: `bEaReR ${key}` } });
    assert.equal(res.status, 200);
    await res.json();
  }
  env.LOCATION_API_KEYS = JSON.stringify({ warehouse: KEY_A });
  const revoked = await request('?sku=900157', { headers: { Authorization: `Bearer ${KEY_B}` } });
  assert.equal(revoked.status, 401);
  assert.equal(calls.length, 2);
});

test('missing, malformed and wrong credentials are denied before any database request', async t => {
  const { request, calls } = await api(t);
  for (const authorization of ['', 'Basic abc', 'Bearer short', `Bearer ${'x'.repeat(43)}`]) {
    const response = await request('?sku=900157', { headers: { Authorization: authorization } });
    assert.equal(response.status, 401);
    assert.equal((await response.json()).error.code, 'UNAUTHORIZED');
  }
  const queryKey = await request(`?sku=900157&api_key=${KEY_A}`, { headers: {} });
  assert.equal(queryKey.status, 401);
  assert.equal(calls.length, 0);
});

test('all write methods, preflight and HEAD are rejected', async t => {
  const { request, calls } = await api(t);
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']) {
    const response = await request('?sku=900157', { method });
    assert.equal(response.status, 405);
    assert.equal(response.headers.get('allow'), 'GET');
    if (method !== 'HEAD') assert.equal((await response.json()).error.code, 'METHOD_NOT_ALLOWED');
  }
  assert.equal(calls.length, 0);
});

test('invalid, duplicate and unexpected query parameters never reach Supabase', async t => {
  const { request, calls } = await api(t);
  for (const query of ['', '?sku=', '?sku=%20', '?barcode=x&sku=x', '?sku=x&sku=y',
    '?name=vitamin', '?sku=x&limit=100', '?sku=x%00y', `?sku=${'x'.repeat(257)}`]) {
    const response = await request(query);
    assert.equal(response.status, 400, query);
    assert.equal((await response.json()).error.code, 'INVALID_QUERY');
  }
  assert.equal(calls.length, 0);
});

test('exact lookup preserves leading zeroes, short/alphanumeric codes and reserved characters', async t => {
  const { request, calls } = await api(t);
  const queries = [
    ['barcode', '0001234567890'], ['barcode', 'A001'], ['sku', 'S00126'],
    ['sku', 'D0037'], ['sku', '50%_*'], ['barcode', 'x&or=(item_id.eq.other)'],
  ];
  for (const [field, value] of queries) {
    const response = await request(`?${field}=${encodeURIComponent(` ${value} `)}`);
    assert.equal(response.status, 200);
    await response.json();
    const params = calls.at(-1).url.searchParams;
    assert.equal(params.get(field === 'sku' ? 'item_id' : 'barcode'), `eq.${value}`);
    assert.equal(params.get('or'), null);
    assert.equal([...params].length, 4);
  }
});

test('different barcodes for the same SKU return the same item location', async t => {
  const { request, calls } = await api(t);
  const a = await (await request('?barcode=90015710')).json();
  const b = await (await request('?barcode=8851881102251')).json();
  assert.deepEqual(a, b);
  assert.equal(calls[0].url.searchParams.get('barcode'), 'eq.90015710');
  assert.equal(calls[1].url.searchParams.get('barcode'), 'eq.8851881102251');
});

test('missing location and special location codes remain distinct from a missing product', async t => {
  for (const location of [null, 'COOL', 'L1']) {
    const { request } = await api(t, { fetchImpl: async () => Response.json([
      { ...ROW, location, zone: null, aisle: null, slot: null, location_updated_at: null },
    ]) });
    const response = await request();
    assert.equal(response.status, 200);
    const { data } = await response.json();
    assert.equal(data.location, location);
    assert.equal(data.zone, null);
    assert.equal(data.shelf, null);
    assert.equal(data.level, null);
  }
  const { request } = await api(t, { fetchImpl: async () => Response.json([]) });
  const missing = await request();
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.code, 'NOT_FOUND');
});

test('invalid API key configuration fails closed', async t => {
  for (const raw of [undefined, '', '{', '{}', '[]', 'null', '"text"',
    '{"project":"short"}', '{"project":null}', JSON.stringify({ a: KEY_A, b: KEY_A })]) {
    const { request, calls } = await api(t, { env: { ...ENV, LOCATION_API_KEYS: raw } });
    const response = await request();
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error.code, 'API_NOT_CONFIGURED');
    assert.equal(calls.length, 0);
  }
});

test('missing or unsafe upstream configuration is rejected', async t => {
  const configs = [
    { SUPABASE_URL: '' }, { SUPABASE_ANON_KEY: '' }, { SUPABASE_URL: 'not-a-url' },
    { SUPABASE_URL: 'http://example.supabase.co' }, { SUPABASE_URL: 'https://example.supabase.co/wrong-path' },
    { SUPABASE_URL: 'https://user:password@example.supabase.co' },
  ];
  for (const config of configs) {
    const { request, calls } = await api(t, { env: { ...ENV, ...config } });
    const response = await request();
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error.code, 'API_NOT_CONFIGURED');
    assert.equal(calls.length, 0);
  }
});

test('existing Vite Supabase bindings are supported, with server-specific overrides taking priority', async t => {
  for (const overrides of [false, true]) {
    const env = {
      LOCATION_API_KEYS: ENV.LOCATION_API_KEYS,
      VITE_SUPABASE_URL: 'https://fallback.supabase.co', VITE_SUPABASE_ANON_KEY: 'fallback-anon',
      ...(overrides ? { SUPABASE_URL: ENV.SUPABASE_URL, SUPABASE_ANON_KEY: ENV.SUPABASE_ANON_KEY } : {}),
    };
    const { request, calls } = await api(t, { env });
    const response = await request();
    assert.equal(response.status, 200);
    await response.json();
    assert.equal(calls[0].url.origin, overrides ? ENV.SUPABASE_URL : env.VITE_SUPABASE_URL);
    assert.equal(calls[0].init.headers.apikey, overrides ? ENV.SUPABASE_ANON_KEY : env.VITE_SUPABASE_ANON_KEY);
  }
});

test('upstream HTTP, transport and malformed-response errors are sanitized', async t => {
  const responses = [
    async () => new Response('credential details', { status: 403 }),
    async () => new Response('database details', { status: 500 }),
    async () => { throw new Error('secret network failure'); },
    async () => new Response('<html>not JSON</html>'),
    async () => Response.json({ message: 'private database details' }),
    async () => Response.json([null]),
    async () => Response.json([{ ...ROW, location: undefined }]),
    async () => Response.json([{ ...ROW, aisle: '1' }]),
    async () => Response.json([ROW, ROW]),
  ];
  for (const fetchImpl of responses) {
    const { request } = await api(t, { fetchImpl });
    const response = await request();
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: {
      code: 'UPSTREAM_UNAVAILABLE', message: 'The location database is temporarily unavailable.',
    } });
  }
});

test('slow upstream requests are aborted and return a recoverable error', async t => {
  const { request } = await api(t, {
    timeoutMs: 20,
    fetchImpl: (_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }),
  });
  const response = await request();
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error.code, 'UPSTREAM_UNAVAILABLE');
});
