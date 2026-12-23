import { createHash, timingSafeEqual } from 'node:crypto';

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,256}$/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/u;
const SELECT = 'item_id,name,location,zone,aisle,slot,location_updated_at';
const BULK_SELECT = 'item_id,location,zone,aisle,slot,updated_at';
const MAX_BULK_SKUS = 1000;
const DEFAULT_BULK_CHUNK_SIZE = 150;
const MAX_BODY_BYTES = 128 * 1024;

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

function validBulkRow(row) {
  return row && typeof row.item_id === 'string' &&
    ['location', 'zone', 'updated_at'].every(key => row[key] === null || typeof row[key] === 'string') &&
    ['aisle', 'slot'].every(key => row[key] === null || Number.isInteger(row[key]));
}

function normalizeCode(raw) {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  // Preserve leading zeroes and short/alphanumeric codes. Never coerce to Number.
  if (!value || value.length > 256 || CONTROL_CHAR_PATTERN.test(value)) return null;
  return value;
}

function resolveSupabaseConfig(env) {
  const base = new URL(env.SUPABASE_URL || env.VITE_SUPABASE_URL);
  const anonKey = env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY;
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash ||
      base.pathname !== '/' || !anonKey?.trim()) {
    throw new Error('Invalid Supabase configuration');
  }
  return { base, anonKey };
}

function postgrestInFilter(values) {
  const quoted = values.map(v => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`);
  return `in.(${quoted.join(',')})`;
}

async function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  if (req.body !== undefined) {
    if (typeof req.body === 'string') {
      if (Buffer.byteLength(req.body, 'utf8') > maxBytes) {
        const err = new Error('Payload too large');
        err.code = 'PAYLOAD_TOO_LARGE';
        throw err;
      }
      return JSON.parse(req.body);
    }
    if (Buffer.isBuffer(req.body)) {
      if (req.body.byteLength > maxBytes) {
        const err = new Error('Payload too large');
        err.code = 'PAYLOAD_TOO_LARGE';
        throw err;
      }
      return JSON.parse(req.body.toString('utf8'));
    }
    return req.body;
  }

  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    total += buf.byteLength;
    if (total > maxBytes) {
      const err = new Error('Payload too large');
      err.code = 'PAYLOAD_TOO_LARGE';
      throw err;
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw.trim()) {
    const err = new Error('Empty body');
    err.code = 'INVALID_BODY';
    throw err;
  }
  return JSON.parse(raw);
}

/** Only GET requests to fixed anin_loc read endpoints are ever sent upstream. */
export function createLocationsHandler({
  env = process.env,
  fetchImpl = fetch,
  timeoutMs = 8000,
  bulkChunkSize = DEFAULT_BULK_CHUNK_SIZE,
} = {}) {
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

    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST');
      return error(405, 'METHOD_NOT_ALLOWED', 'Only GET and POST are supported.');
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
      return error(400, 'INVALID_QUERY', 'Invalid request query.');
    }

    if (req.method === 'POST') {
      if ([...params.keys()].length > 0) {
        return error(400, 'INVALID_QUERY', 'POST requests must send skus in the JSON body without query parameters.');
      }

      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        if (err?.code === 'PAYLOAD_TOO_LARGE') {
          return error(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
        }
        return error(400, 'INVALID_BODY', 'Provide a JSON object with a non-empty skus string array.');
      }

      if (!body || Array.isArray(body) || typeof body !== 'object') {
        return error(400, 'INVALID_BODY', 'Provide a JSON object with a non-empty skus string array.');
      }
      const bodyKeys = Object.keys(body);
      if (bodyKeys.length !== 1 || bodyKeys[0] !== 'skus' || !Array.isArray(body.skus)) {
        return error(400, 'INVALID_BODY', 'Provide a JSON object containing only a skus array.');
      }
      if (body.skus.length === 0 || body.skus.length > MAX_BULK_SKUS) {
        return error(400, 'INVALID_BODY', `Provide between 1 and ${MAX_BULK_SKUS} skus.`);
      }

      const uniqueSkus = [];
      const seen = new Set();
      for (const rawSku of body.skus) {
        const sku = normalizeCode(rawSku);
        if (!sku) {
          return error(400, 'INVALID_BODY', 'Each sku must be a string of 1–256 characters without control characters.');
        }
        if (!seen.has(sku)) {
          seen.add(sku);
          uniqueSkus.push(sku);
        }
      }

      let supabase;
      try {
        supabase = resolveSupabaseConfig(env);
      } catch {
        return error(503, 'API_NOT_CONFIGURED', 'The location API is not configured.');
      }

      const chunkSize = Math.max(1, Math.min(MAX_BULK_SKUS, Number(bulkChunkSize) || DEFAULT_BULK_CHUNK_SIZE));
      const chunks = [];
      for (let i = 0; i < uniqueSkus.length; i += chunkSize) {
        chunks.push(uniqueSkus.slice(i, i + chunkSize));
      }

      try {
        const signal = AbortSignal.timeout(timeoutMs);
        const chunkRowsList = await Promise.all(chunks.map(async chunk => {
          const url = new URL('/rest/v1/item_locations', supabase.base);
          url.search = new URLSearchParams({
            select: BULK_SELECT,
            item_id: postgrestInFilter(chunk),
          }).toString();

          const upstream = await fetchImpl(url, {
            method: 'GET',
            headers: {
              apikey: supabase.anonKey,
              Authorization: `Bearer ${supabase.anonKey}`,
              'Accept-Profile': 'anin_loc',
              Accept: 'application/json',
            },
            signal,
            redirect: 'error',
            cache: 'no-store',
          });
          if (!upstream.ok) throw new Error('Upstream unavailable');
          const rows = await upstream.json();
          if (!Array.isArray(rows) || rows.length > chunk.length) throw new Error('Invalid upstream response');
          for (const row of rows) {
            if (!validBulkRow(row)) throw new Error('Invalid upstream response');
          }
          return rows;
        }));

        const locations = Object.create(null);
        for (const sku of uniqueSkus) locations[sku] = null;
        for (const rows of chunkRowsList) {
          for (const row of rows) {
            if (Object.hasOwn(locations, row.item_id)) {
              locations[row.item_id] = {
                sku: row.item_id,
                location: row.location,
                zone: row.zone,
                shelf: row.aisle,
                level: row.slot,
                updatedAt: row.updated_at,
              };
            }
          }
        }
        return send(200, { data: { locations } });
      } catch {
        // Never return database errors, credentials or internal URLs to consumers.
        return error(503, 'UPSTREAM_UNAVAILABLE', 'The location database is temporarily unavailable.');
      }
    }

    const names = [...params.keys()];
    if (names.length !== 1 || !['barcode', 'sku'].includes(names[0])) {
      return error(400, 'INVALID_QUERY', 'Provide exactly one barcode or sku.');
    }
    const field = names[0];
    const value = normalizeCode(params.get(field));
    if (!value) {
      return error(400, 'INVALID_QUERY', 'The barcode or sku must contain 1–256 characters without control characters.');
    }

    let url;
    let supabase;
    try {
      supabase = resolveSupabaseConfig(env);
      url = new URL('/rest/v1/v_barcode_lookup', supabase.base);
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
          apikey: supabase.anonKey,
          Authorization: `Bearer ${supabase.anonKey}`,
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
