import type { IncomingMessage, ServerResponse } from 'node:http';
import { createRhizoGuardApp } from '../src/server/createApp.ts';

const { app } = createRhizoGuardApp({ isServerless: true });

export default function handler(req: IncomingMessage, res: ServerResponse): void {
  if (req.url && !req.url.startsWith('/api')) {
    req.url = `/api${req.url.startsWith('/') ? '' : '/'}${req.url}`;
  }
  app(req as never, res as never);
}
