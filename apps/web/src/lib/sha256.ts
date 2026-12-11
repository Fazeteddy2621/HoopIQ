/**
 * SHA-256 of an upload part. Uses Web Crypto when available; falls back to a small pure-JS
 * implementation because Web Crypto only exists in secure contexts (an iPad opening the dev
 * server over plain http on the local network has none).
 */
import { sha256js } from '@hoopiq/shared';

export async function sha256Hex(buf: ArrayBuffer): Promise<string> {
  if (globalThis.crypto?.subtle) {
    const d = await crypto.subtle.digest('SHA-256', buf);
    return toHex(new Uint8Array(d));
  }
  return toHex(sha256js(new Uint8Array(buf)));
}

const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

