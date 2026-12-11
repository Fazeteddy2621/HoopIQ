import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rm, stat, rename } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import { S3Client, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, DeleteObjectsCommand } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { AppConfig } from '../app.ts';

/**
 * Private object storage for original recordings and derived files (poster, thumbnails, playback copy).
 * Nothing in storage is ever public: the API checks team membership on every read, and the S3
 * driver only hands out short-lived presigned URLs after that check.
 */
export interface Storage {
  readonly driver: 'local' | 's3';
  /** Store a stream under `key` and return the stored size in bytes. */
  putStream(key: string, body: Readable, contentType: string): Promise<number>;
  putFile(key: string, file: string, contentType: string): Promise<number>;
  size(key: string): Promise<number | null>;
  /** Local driver: absolute path. S3: null. */
  localPath(key: string): string | null;
  /** Something ffmpeg/ffprobe can read: a path (local) or a presigned URL (S3). */
  readerInput(key: string): Promise<string>;
  /** Presigned GET URL (S3 only). */
  signedUrl(key: string, seconds: number, contentType?: string): Promise<string | null>;
  readStream(key: string, range?: { start: number; end: number }): Promise<Readable>;
  /** Delete every object whose key starts with `prefix` (used for secure deletion of a video). */
  deletePrefix(prefix: string): Promise<void>;
}

export function createStorage(config: AppConfig): Storage {
  return config.storageDriver === 's3' ? new S3Storage(config) : new LocalStorage(path.join(config.videoDir, 'objects'));
}

/** Where upload parts are staged until the upload completes (always local disk). */
export const stagingDir = (config: AppConfig, videoId: string) => path.join(config.videoDir, 'staging', videoId);

function safeKey(key: string) {
  if (key.includes('..') || key.startsWith('/') || !/^[\w./-]+$/.test(key)) throw new Error(`Unsafe storage key: ${key}`);
  return key;
}

class LocalStorage implements Storage {
  readonly driver = 'local' as const;
  constructor(private root: string) {}

  localPath(key: string) { return path.join(this.root, safeKey(key)); }

  async putStream(key: string, body: Readable, _contentType?: string) {
    const dest = this.localPath(key);
    await mkdir(path.dirname(dest), { recursive: true });
    // Write to a temporary name and rename, so a crash never leaves a truncated file under the real key.
    const tmp = `${dest}.${process.pid}.tmp`;
    try {
      await pipeline(body, createWriteStream(tmp));
      await rename(tmp, dest);
    } catch (e) {
      await rm(tmp, { force: true });
      throw e;
    }
    return (await stat(dest)).size;
  }

  putFile(key: string, file: string, contentType: string) { return this.putStream(key, createReadStream(file), contentType); }

  async size(key: string) {
    try { return (await stat(this.localPath(key))).size; } catch { return null; }
  }

  async readerInput(key: string) { return this.localPath(key); }
  async signedUrl() { return null; }

  async readStream(key: string, range?: { start: number; end: number }) {
    return createReadStream(this.localPath(key), range);
  }

  async deletePrefix(prefix: string) {
    await rm(path.join(this.root, safeKey(prefix)), { recursive: true, force: true });
  }
}

class S3Storage implements Storage {
  readonly driver = 's3' as const;
  private client: S3Client;
  private bucket: string;

  constructor(config: AppConfig) {
    const s3 = config.s3;
    if (!s3.bucket) throw new Error('STORAGE_DRIVER=s3 requires S3_BUCKET');
    this.bucket = s3.bucket;
    this.client = new S3Client({
      region: s3.region,
      endpoint: s3.endpoint,
      forcePathStyle: s3.forcePathStyle,
      credentials: s3.accessKeyId && s3.secretAccessKey ? { accessKeyId: s3.accessKeyId, secretAccessKey: s3.secretAccessKey } : undefined,
    });
  }

  localPath() { return null; }

  async putStream(key: string, body: Readable, contentType: string) {
    const upload = new Upload({
      client: this.client,
      params: { Bucket: this.bucket, Key: safeKey(key), Body: body, ContentType: contentType },
      partSize: 16 * 1024 ** 2,
      queueSize: 4,
    });
    await upload.done();
    const size = await this.size(key);
    if (size === null) throw new Error(`Upload of ${key} did not produce an object`);
    return size;
  }

  putFile(key: string, file: string, contentType: string) { return this.putStream(key, createReadStream(file), contentType); }

  async size(key: string) {
    try {
      const r = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: safeKey(key) }));
      return r.ContentLength ?? null;
    } catch (e) {
      if ((e as { name?: string }).name === 'NotFound' || (e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return null;
      throw e;
    }
  }

  async signedUrl(key: string, seconds: number, contentType?: string) {
    return getSignedUrl(this.client, new GetObjectCommand({ Bucket: this.bucket, Key: safeKey(key), ResponseContentType: contentType }), { expiresIn: seconds });
  }

  async readerInput(key: string) { return (await this.signedUrl(key, 6 * 3600))!; }

  async readStream(key: string, range?: { start: number; end: number }) {
    const r = await this.client.send(new GetObjectCommand({
      Bucket: this.bucket, Key: safeKey(key), Range: range ? `bytes=${range.start}-${range.end}` : undefined,
    }));
    return r.Body as Readable;
  }

  async deletePrefix(prefix: string) {
    let token: string | undefined;
    do {
      const list = await this.client.send(new ListObjectsV2Command({ Bucket: this.bucket, Prefix: safeKey(prefix), ContinuationToken: token }));
      const keys = (list.Contents ?? []).map((o) => ({ Key: o.Key! }));
      if (keys.length) await this.client.send(new DeleteObjectsCommand({ Bucket: this.bucket, Delete: { Objects: keys } }));
      token = list.IsTruncated ? list.NextContinuationToken : undefined;
    } while (token);
  }
}
