import type { IncomingMessage, ServerResponse } from 'node:http';
import { createRhizoGuardApp } from './createApp.ts';

const { app } = createRhizoGuardApp({ isServerless: true });

export function normalizeVercelRequestUrl(rawUrl?: string): string {
  const urlStr = typeof rawUrl === 'string' && rawUrl.trim() ? rawUrl.trim() : '/api/health';
  try {
    const parsed = new URL(urlStr, 'http://localhost');
    const decodedPath = decodeURIComponent(parsed.pathname);

    if (decodedPath === '/api/[...path]' || decodedPath === '/api/[...path]/') {
      const catchAllSegments = [
        ...parsed.searchParams.getAll('...path'),
        ...parsed.searchParams.getAll('path'),
      ].filter((seg) => seg.length > 0);
      parsed.searchParams.delete('...path');
      parsed.searchParams.delete('path');
      const joined = catchAllSegments.join('/');
      const qs = parsed.searchParams.toString();
      return `/api/${joined}${qs ? `?${qs}` : ''}`;
    }

    if (!decodedPath.startsWith('/api')) {
      const qs = parsed.searchParams.toString();
      return `/api${decodedPath.startsWith('/') ? '' : '/'}${decodedPath}${qs ? `?${qs}` : ''}`;
    }

    return urlStr;
  } catch {
    return urlStr.startsWith('/api')
      ? urlStr
      : `/api${urlStr.startsWith('/') ? '' : '/'}${urlStr}`;
  }
}

export default function handler(req: IncomingMessage, res: ServerResponse): void {
  req.url = normalizeVercelRequestUrl(req.url);
  app(req as never, res as never);
}
