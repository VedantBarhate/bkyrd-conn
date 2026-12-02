import http from 'node:http';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMemoryStores } from '../../adapters/memory/dist/index.js';
import { createRoomsServer, toNodeHttpListener } from '../../packages/rooms/dist/server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');
const protocolRequire = createRequire(path.join(rootDir, 'packages/protocol/package.json'));
const zodDir = path.dirname(protocolRequire.resolve('zod/package.json'));
const port = Number(process.env.PORT ?? 4101);
const passphrase = process.env.BACKYARD_OWNER_PASSPHRASE ?? 'backyard-rooms-demo';
const sessionSecret = process.env.BACKYARD_SESSION_SECRET ?? 'dev-session-secret-at-least-32-chars!!';

const { roomStore, signalingStore } = createMemoryStores();
const apiHandler = createRoomsServer({
  roomStore,
  signalingStore,
  ownerPassphrase: passphrase,
  sessionSecret,
  appId: 'backyard-rooms-demo',
  appVersion: '0.1.0',
});
const apiListener = toNodeHttpListener(apiHandler);

const STATIC_MODULES = new Map([
  ['/vendor/protocol.js', path.join(rootDir, 'packages/protocol/dist/index.js')],
  ['/vendor/core.js', path.join(rootDir, 'packages/core/dist/index.js')],
  ['/vendor/rooms.js', path.join(rootDir, 'packages/rooms/dist/index.js')],
]);

const server = http.createServer(async (req, res) => {
  const urlPath = (req.url ?? '/').split('?')[0];
  if (urlPath.startsWith('/api/backyard')) {
    await apiListener(req, res);
    return;
  }

  const modPath = STATIC_MODULES.get(urlPath);
  if (modPath) {
    const content = await fs.readFile(modPath, 'utf8');
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
    res.end(content);
    return;
  }

  if (urlPath.startsWith('/vendor/zod/')) {
    const rel = path.normalize(urlPath.slice('/vendor/zod/'.length)).replace(/^(\.\.[/\\])+/, '');
    const filePath = path.join(zodDir, rel);
    if (filePath.startsWith(zodDir)) {
      try {
        const content = await fs.readFile(filePath, 'utf8');
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        res.end(content);
        return;
      } catch {
        // Fall through to 404
      }
    }
  }

  if (urlPath === '/' || urlPath === '/index.html') {
    const html = await fs.readFile(path.join(__dirname, 'index.html'), 'utf8');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
    return;
  }

  res.writeHead(404);
  res.end('Not found');
});

server.listen(port, () => {
  console.log(`[Rooms Demo] Listening on http://localhost:${port}`);
  console.log(`[Rooms Demo] Owner passphrase: ${passphrase}`);
});
