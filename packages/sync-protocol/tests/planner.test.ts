import { describe, expect, it } from 'vitest';
import { buildInitialSyncPlan, sliceIntoChunks } from '../src/planner.js';

describe('@vaultbridge/sync-protocol — Planner & Chunking', () => {
  it('classifica corretamente arquivos onlyLocal, onlyRemote, identical e divergent', () => {
    const plan = buildInitialSyncPlan(
      [
        { path: 'Igual.md', entryType: 'file', plaintextHash: 'h1', size: 10, mtimeMs: 1, ctimeMs: 1 },
        { path: 'SoLocal.md', entryType: 'file', plaintextHash: 'h2', size: 25, mtimeMs: 1, ctimeMs: 1 },
        { path: 'Divergente.md', entryType: 'file', plaintextHash: 'h3-local', size: 30, mtimeMs: 1, ctimeMs: 1 },
      ],
      [
        {
          remote: {
            fileId: 'f1',
            entryType: 'file',
            revision: 1,
            seq: 1,
            pathHmac: 'x1',
            encryptedMetadataBase64: '',
            chunks: [],
            isDeleted: false,
            retentionUntil: null,
            deviceId: 'd1',
            updatedAt: new Date().toISOString(),
          },
          metadata: {
            path: 'Igual.md',
            entryType: 'file',
            plaintextHash: 'h1',
            originalSize: 10,
            mtimeMs: 1,
            ctimeMs: 1,
          },
        },
        {
          remote: {
            fileId: 'f2',
            entryType: 'file',
            revision: 1,
            seq: 2,
            pathHmac: 'x2',
            encryptedMetadataBase64: '',
            chunks: [],
            isDeleted: false,
            retentionUntil: null,
            deviceId: 'd1',
            updatedAt: new Date().toISOString(),
          },
          metadata: {
            path: 'SoRemoto.md',
            entryType: 'file',
            plaintextHash: 'h4',
            originalSize: 50,
            mtimeMs: 1,
            ctimeMs: 1,
          },
        },
        {
          remote: {
            fileId: 'f3',
            entryType: 'file',
            revision: 2,
            seq: 3,
            pathHmac: 'x3',
            encryptedMetadataBase64: '',
            chunks: [],
            isDeleted: false,
            retentionUntil: null,
            deviceId: 'd1',
            updatedAt: new Date().toISOString(),
          },
          metadata: {
            path: 'Divergente.md',
            entryType: 'file',
            plaintextHash: 'h3-remote',
            originalSize: 40,
            mtimeMs: 2,
            ctimeMs: 1,
          },
        },
      ],
    );

    expect(plan.identical).toHaveLength(1);
    expect(plan.onlyLocal).toHaveLength(1);
    expect(plan.onlyRemote).toHaveLength(1);
    expect(plan.divergent).toHaveLength(1);
    expect(plan.totalUploadBytes).toBe(25);
    expect(plan.totalDownloadBytes).toBe(50);
  });

  it('fatia arquivos grandes em chunks exatos e suporta arquivo vazio', () => {
    const empty = sliceIntoChunks(new Uint8Array(0), 1024);
    expect(empty).toHaveLength(1);
    expect(empty[0]!.byteLength).toBe(0);

    const big = new Uint8Array(2500);
    big.fill(42);
    const chunks = sliceIntoChunks(big, 1000);
    expect(chunks.map((c) => c.byteLength)).toEqual([1000, 1000, 500]);
  });
});
