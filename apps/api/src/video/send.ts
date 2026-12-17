import type { FastifyReply } from 'fastify';
import { notFound } from '../lib/errors.ts';
import type { Storage } from './storage.ts';

export function parseRange(header: string | undefined, size: number) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return 'invalid' as const;
  let start: number;
  let end: number;
  if (m[1] === '') {
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start > end || start >= size) return 'invalid' as const;
  return { start, end };
}

/**
 * Send a stored object with HTTP Range support (needed for video seeking). S3 storage redirects to a
 * short-lived presigned URL instead. `download` sets an attachment filename.
 */
export async function sendStored(storage: Storage, reply: FastifyReply, key: string, contentType: string, range: string | undefined,
  opts: { download?: string; cache?: string; signedSeconds?: number } = {}) {
  const signed = await storage.signedUrl(key, opts.signedSeconds ?? 3600, contentType);
  if (signed) return reply.redirect(signed, 302);
  const size = await storage.size(key);
  if (size === null) throw notFound('File not found in storage');
  reply.header('Accept-Ranges', 'bytes').header('Content-Type', contentType).header('Cache-Control', opts.cache ?? 'private, max-age=3600');
  if (opts.download) reply.header('Content-Disposition', `attachment; filename="${opts.download.replace(/["\\\r\n]/g, '_')}"`);
  const r = parseRange(range, size);
  if (r === 'invalid') return reply.code(416).header('Content-Range', `bytes */${size}`).send();
  if (r) {
    reply.code(206).header('Content-Range', `bytes ${r.start}-${r.end}/${size}`).header('Content-Length', r.end - r.start + 1);
    return reply.send(await storage.readStream(key, r));
  }
  reply.header('Content-Length', size);
  return reply.send(await storage.readStream(key));
}
