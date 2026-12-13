import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Request, type Response } from 'express';
import { markDeviceOffline } from './src/server/aiBridge.ts';
import { openAuthDatabase } from './src/server/authDatabase.ts';
import { openCaptureDeletions } from './src/server/captureDeletions.ts';
import { openResearchArchive } from './src/server/researchArchive.ts';
import { createRhizoGuardApp } from './src/server/createApp.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === 'production';

const dataDirectory = path.resolve(process.env.RHIZOGUARD_DATA_DIR || path.join(__dirname, '.rhizoguard'));

const { app, store, broadcastSseEvent, saveMonitoringState } = createRhizoGuardApp({
  isServerless: false,
  port: PORT,
  authDatabase: openAuthDatabase(path.join(dataDirectory, 'accounts.sqlite')),
  researchArchive: openResearchArchive(path.join(dataDirectory, 'research.sqlite')),
  captureDeletions: openCaptureDeletions(path.join(dataDirectory, 'capture-deletions.sqlite')),
});

async function startServer() {
  if (!isProduction) {
    // HMR & Vite WebSockets are disabled in this hosted environment; serve a lightweight
    // client shim preserving CSS style helpers so @vite/client never opens a failing WebSocket.
    app.get('/@vite/client', (_req: Request, res: Response) => {
      res.type('application/javascript').send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style && style.parentNode) {
    style.parentNode.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url) { return url; }
export class ErrorOverlay extends HTMLElement {}
`);
    });
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      const indexPath = path.join(distDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  // Periodic missed-heartbeat watchdog when live hardware gateway mode is active
  setInterval(() => {
    for (const device of Object.values(store.stationDevices)) {
      if (device.firmware_mode !== 'GATEWAY_READY' || device.status !== 'ONLINE') continue;
      const elapsedSec = (Date.now() - Date.parse(device.last_heartbeat_at)) / 1000;
      if (elapsedSec <= device.offline_threshold_seconds) continue;
      const result = markDeviceOffline(store, 'ADMIN', 'Raspberry Pi 5 gateway missed heartbeat window', device.device_id);
      saveMonitoringState();
      broadcastSseEvent('device_offline', result);
    }
  }, 15000);

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`RhizoGuard server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
