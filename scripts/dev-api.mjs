import { createServer } from 'node:http';
import handler from '../api/locations.mjs';

const port = Number(process.env.LOCATION_API_PORT || 3001);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid LOCATION_API_PORT');

// Local API runner only. Vercel invokes api/locations.mjs directly in deployment.
createServer((req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  if (pathname === '/api/locations') {
    Promise.resolve(handler(req, res)).catch(() => {
      res.statusCode = 500;
      res.end(JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'Unexpected server error.' } }));
    });
  } else {
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Unknown API route.' } }));
  }
}).listen(port, '127.0.0.1', () => {
  console.log(`Location API listening on 127.0.0.1:${port}`);
});
