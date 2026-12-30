import { createServer } from 'node:http';
import { createServiceHost } from '@openchamber/sdk';
import { MAX_INPUT } from '../shared.ts';
import { Problem, check } from './errors.ts';
import { operations } from './operations.ts';

const env = process.env;
const port = Number(env.OPENCHAMBER_SERVICE_PORT);
const token = env.OPENCHAMBER_SERVICE_TOKEN;
const dir = env.OPENCHAMBER_SERVICE_DATA_DIR;
if (!port || !token || !dir) throw new Error('Start this service through OpenChamber.');
const host = createServiceHost({ env });
const execute = operations(dir, host.readSettings);

createServer(async (req, res) => {
  function send(status: number, body: unknown) {
    const encoded = JSON.stringify(body);
    if (Buffer.byteLength(encoded) > 7_900_000) throw new Problem('Page is too large to display safely.', 413);
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(encoded);
  }
  try {
    if (req.headers.authorization !== `Bearer ${token}`) return send(401, {});
    if (req.method === 'GET' && req.url === '/health') return send(200, { ok: true });
    if (req.method !== 'POST') return send(405, {});
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_INPUT) throw new Problem('Request exceeds the service byte limit.', 413);
      chunks.push(chunk);
    }
    const input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
    check(input && typeof input === 'object' && !Array.isArray(input));
    send(200, await execute(req.url!, input));
  } catch (e) {
    if (e instanceof Problem) send(e.status, { error: e.message });
    else send(500, { error: 'Could not complete the operation. Check connection settings or reopen the page.' });
  }
}).listen(port, '127.0.0.1');
