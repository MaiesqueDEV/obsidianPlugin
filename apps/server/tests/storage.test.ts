import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { LocalFsBlobStorageAdapter } from '../src/storage/blob-storage.js';

const tempDir = mkdtempSync(path.join(tmpdir(), 'vaultbridge-blobs-'));

afterAll(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe('LocalFsBlobStorageAdapter', () => {
  const storage = new LocalFsBlobStorageAdapter(tempDir);
  const vaultId = '11111111-1111-4111-8111-111111111111';
  const blobId = 'abcdef12-3456-4789-8abc-def012345678';

  it('grava, lê e remove blobs com chave sharded válida', async () => {
    const key = storage.buildStorageKey(vaultId, blobId);
    expect(key).toBe(`${vaultId}/ab/cd/${blobId}.enc`);

    const payload = new Uint8Array([1, 2, 3, 4, 255]);
    await storage.put(key, payload);

    const readBack = await storage.get(key);
    expect(readBack).toEqual(payload);

    await storage.delete(key);
    expect(await storage.get(key)).toBeNull();
  });

  it('bloqueia tentativas de path traversal e identificadores maliciosos', async () => {
    expect(() => storage.buildStorageKey('../etc', blobId)).toThrow();
    await expect(storage.put('../../etc/passwd', new Uint8Array([1]))).rejects.toThrow();
    await expect(storage.get('../outside.enc')).rejects.toThrow();
  });
});
