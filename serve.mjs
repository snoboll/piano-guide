// Local preview: http://localhost:4173 (browsers allow the microphone there).
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('.', import.meta.url)), 'app');
const recordings = join(fileURLToPath(new URL('.', import.meta.url)), 'recordings');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const port = process.env.PORT || 4173;
createServer(async (req, res) => {
  if (req.method === 'PUT') {
    // Only this page may save here, and only plainly named recordings.
    const name = req.url.match(/^\/recordings\/(piano-[a-z0-9-]+\.zip)$/)?.[1];
    if (!name || !['localhost', '127.0.0.1'].some((h) => req.headers.origin === `http://${h}:${port}`)) return res.writeHead(403).end();
    const parts = [];
    let size = 0;
    for await (const p of req) {
      size += p.length;
      if (size > 80e6) return res.writeHead(413).end();
      parts.push(p);
    }
    await mkdir(recordings, { recursive: true });
    await writeFile(join(recordings, name), Buffer.concat(parts));
    return res.writeHead(201).end();
  }
  const { pathname } = new URL(req.url, 'http://x');
  const path = normalize(pathname === '/' ? '/index.html' : pathname).replace(/^(\.\.[/\\])+/, '');
  try {
    const body = await readFile(join(root, path));
    res.writeHead(200, { 'content-type': types[extname(path) || '.html'] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(body);
  } catch {
    res.writeHead(404).end('Not found');
  }
}).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}`));
