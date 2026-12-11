import { describe, it, expect } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { sha256js } from '../src/sha256.ts';

describe('sha256js', () => {
  it('matches Node crypto across padding boundaries and large inputs', () => {
    for (const n of [0, 1, 55, 56, 63, 64, 65, 1000, 8 * 1024 * 1024 + 3]) {
      const b = randomBytes(n);
      expect(Buffer.from(sha256js(new Uint8Array(b))).toString('hex')).toBe(createHash('sha256').update(b).digest('hex'));
    }
  });
  it('known vector', () => {
    expect(Buffer.from(sha256js(new TextEncoder().encode('abc'))).toString('hex')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});
