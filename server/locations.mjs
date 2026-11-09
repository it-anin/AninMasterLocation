import { createHash, timingSafeEqual } from 'node:crypto';

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,256}$/;
const SELECT = 'item_id,name,location,zone,aisle,slot,location_updated_at';

function digest(value) {
  return createHash('sha256').update(value).digest();
}

function configuredKeys(raw) {
  const keys = JSON.parse(raw ?? 'null');
  if (!keys || Array.isArray(keys) || typeof keys !== 'object') throw new Error('Invalid key configuration');
  const entries = Object.entries(keys);
  if (!entries.length || entries.some(([name, key]) =>
    !/^[A-Za-z0-9_-]{1,64}$/.test(name) || typeof key !== 'string' || !TOKEN_PATTERN.test(key)
  )) throw new Error('Invalid key configuration');
  if (new Set(Object.values(keys)).size !== entries.length) throw new Error('Duplicate API keys');
  return entries.map(([, key]) => digest(key));
}

function validRow(row) {
  return row && typeof row.item_id === 'string' && typeof row.name === 'string' &&
    ['location', 'zone', 'location_updated_at'].every(key => row[key] === null || typeof row[key] === 'string') &&
    ['aisle', 'slot'].every(key => row[key] === null || Number.isInteger(row[key]));
}

/** Only GET requests to the fixed anin_loc view are ever sent upstream. */
export function createLocationsHandler({ env = process.env, fetchImpl = fetch, timeoutMs = 8000 } = {}) {
  return async function locations(req, res) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Vercel-CDN-Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const send = (status, body) => {
      res.statusCode = status;
      res.end(JSON.stringify(body));
    };
    const error = (status, code, message) => send(status, { error: { code, message } });

    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return error(405, 'METHOD_NOT_ALLOWED', 'Only GET is supported.');
    }

    let keys;
    try {
      keys = configuredKeys(env.LOCATION_API_KEYS);
    } catch {
      return error(503, 'API_NOT_CONFIGURED', 'The location API is not configured.');
    }

    const authorization = req.headers.authorization;
    const token = typeof authorization === 'string' && /^Bearer ([A-Za-z0-9_-]{32,256})$/i.exec(authorization)?.[1];
    if (!token) return error(401, 'UNAUTHORIZED', 'A valid Bearer API key is required.');
    const candidate = digest(token);
    // Compare every configured digest; do not expose which project key matched.
    const authorized = keys.reduce((matched, key) => Number(timingSafeEqual(candidate, key)) | matched, 0);
    if (!authorized) return error(401, 'UNAUTHORIZED', 'A valid Bearer API key is required.');

    let params;
    try {
      params = new URL(req.url, 'http://localhost').searchParams;
    } catch {
      return error(400, 'INVALID_QUERY', 'Provide exactly one barcode or sku.');
    }
    const names = [...params.keys()];
    if (names.length !== 1 || !['barcode', 'sku'].includes(names[0])) {
      return error(400, 'INVALID_QUERY', 'Provide exactly one barcode or sku.');
    }
    const field = names[0];
    const value = params.get(field).trim();
    // Preserve leading zeroes and short/alphanumeric codes. Never coerce to Number.
    if (!value || value.length > 256 || /[\u0000-\u001f\u007f]/u.test(value)) {
      return error(400, 'INVALID_QUERY', 'The barcode or sku must contain 1–256 characters without control characters.');
    }

    let url;
    let anonKey;
    try {
      const base = new URL(env.SUPABASE_URL || env.VITE_SUPABASE_URL);
      anonKey = env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY;
      if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash ||
          base.pathname !== '/' || !anonKey?.trim()) throw new Error('Invalid Supabase configuration');
      url = new URL('/rest/v1/v_barcode_lookup', base);
      url.search = new URLSearchParams({
        select: SELECT,
        [field === 'sku' ? 'item_id' : 'barcode']: `eq.${value}`,
        order: 'barcode.asc',
        limit: '1',
      }).toString();
    } catch {
      return error(503, 'API_NOT_CONFIGURED', 'The location API is not configured.');
    }

    try {
      const upstream = await fetchImpl(url, {
        method: 'GET',
        headers: {
          apikey: anonKey,
          Authorization: `Bearer ${anonKey}`,
          'Accept-Profile': 'anin_loc',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
        cache: 'no-store',
      });
      if (!upstream.ok) throw new Error('Upstream unavailable');
      const rows = await upstream.json();
      if (!Array.isArray(rows) || rows.length > 1) throw new Error('Invalid upstream response');
      if (!rows.length) return error(404, 'NOT_FOUND', 'No product was found for this barcode or sku.');
      const row = rows[0];
      if (!validRow(row)) throw new Error('Invalid upstream response');
      return send(200, {
        data: {
          sku: row.item_id,
          name: row.name,
          location: row.location,
          zone: row.zone,
          shelf: row.aisle,
          level: row.slot,
          updatedAt: row.location_updated_at,
        },
      });
    } catch {
      // Never return database errors, credentials or internal URLs to consumers.
      return error(503, 'UPSTREAM_UNAVAILABLE', 'The location database is temporarily unavailable.');
    }
  };
}
