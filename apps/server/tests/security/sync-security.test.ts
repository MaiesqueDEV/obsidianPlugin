import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import Fastify from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import {
  bytesToHex,
  createVaultKeyBundle,
  deserializeBytesBase64,
  serializeBytesBase64,
  sha256Hex,
  utf8ToBytes,
  VaultKeyring,
} from '@vaultbridge/crypto';
import { buildApp, REDACT_PATHS } from '../../src/app.js';
import { loadConfig } from '../../src/config/env.js';
import { LocalFsBlobStorageAdapter } from '../../src/storage/blob-storage.js';
import { runStorageGarbageCollection } from '../../src/storage/gc.js';
import { createInMemoryRepositories } from '../helpers/in-memory-repos.js';

const tempStorageDir = mkdtempSync(path.join(tmpdir(), 'vaultbridge-sync-sec-'));

afterAll(() => {
  rmSync(tempStorageDir, { recursive: true, force: true });
});

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

const FAST_KDF = {
  algorithm: 'argon2id' as const,
  memoryKiB: 16384,
  iterations: 2,
  parallelism: 1,
  hashLength: 32 as const,
};

function makeConfig(overrides: Partial<NodeJS.ProcessEnv> = {}) {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://vaultbridge:test@localhost:5432/vaultbridge_test',
    JWT_SECRET: 'super-secret-jwt-key-for-sync-security-tests-at-least-32-chars',
    STORAGE_LOCAL_PATH: tempStorageDir,
    REGISTRATION_MODE: 'open',
    AUTH_RATE_LIMIT_MAX_REQUESTS: '200',
    ...overrides,
  });
}

describe('Servidor — Sincronização E2EE, Segurança de Blobs, Replay, CAS, Cota e Redaction de Logs', () => {
  it('executa upload em chunks, commit CAS, replay idempotente, delta sync, lixeira/restauração e prova Zero-Knowledge no disco', async () => {
    const config = makeConfig();
    const { repos } = createInMemoryRepositories();
    const storage = new LocalFsBlobStorageAdapter(tempStorageDir);
    const app = await buildApp({
      config,
      storage,
      checkDbHealth: async () => true,
      repos,
    });

    const alice = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/auth/register',
        payload: {
          email: 'alice.sync@example.com',
          password: 'AliceSyncPassword123!',
          deviceName: 'Windows PC',
          platform: 'windows',
        },
      })
    ).json();

    const bob = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/auth/register',
        payload: {
          email: 'bob.sync@example.com',
          password: 'BobSyncPassword123!',
          deviceName: 'Bob Phone',
          platform: 'android',
        },
      })
    ).json();

    const vaultId = randomUUID();
    const bundle = await createVaultKeyBundle(vaultId, 'Senha-E2EE-Notas-Privadas!', FAST_KDF);
    const keyring = await VaultKeyring.fromRawVmk(vaultId, bundle.vmkRaw);

    await app.inject({
      method: 'POST',
      url: '/api/v1/vaults',
      headers: { authorization: `Bearer ${alice.accessToken}` },
      payload: {
        vaultId,
        encryptedNameBase64: serializeBytesBase64(await keyring.encryptVaultName('Diário Médico')),
        vaultSaltBase64: serializeBytesBase64(bundle.vaultSalt),
        kdfParams: bundle.kdfParams,
        wrappedVmkBase64: serializeBytesBase64(bundle.wrappedVmk),
      },
    });

    // Alice envia uma nota secreta em 2 chunks
    const fileId = randomUUID();
    const secretContent = 'RELATORIO CONFIDENCIAL: diagnostico_privado_998877';
    const secretPath = 'Saude/Diagnostico_Sigiloso.md';
    const part1 = utf8ToBytes(secretContent.slice(0, 24));
    const part2 = utf8ToBytes(secretContent.slice(24));

    const enc1 = await keyring.encryptChunk(part1, { vaultId, fileId, chunkIndex: 0, totalChunks: 2 });
    const enc2 = await keyring.encryptChunk(part2, { vaultId, fileId, chunkIndex: 1, totalChunks: 2 });

    const initRes = await app.inject({
      method: 'POST',
      url: `/api/v1/vaults/${vaultId}/uploads/init`,
      headers: { authorization: `Bearer ${alice.accessToken}` },
      payload: {
        fileId,
        totalChunks: 2,
        totalEncryptedSize: enc1.byteLength + enc2.byteLength,
      },
    });
    expect(initRes.statusCode).toBe(201);
    const uploadSessionId = initRes.json().uploadSessionId;

    // Teste de integridade: hash errado no header X-Chunk-Sha256 deve falhar com 422
    const badHashRes = await app.inject({
      method: 'PUT',
      url: `/api/v1/vaults/${vaultId}/uploads/${uploadSessionId}/chunks/0`,
      headers: {
        authorization: `Bearer ${alice.accessToken}`,
        'content-type': 'application/octet-stream',
        'x-chunk-sha256': '0'.repeat(64),
      },
      payload: Buffer.from(enc1),
    });
    expect(badHashRes.statusCode).toBe(422);
    expect(badHashRes.json().error.code).toBe('INTEGRITY_ERROR');

    // Envia chunks válidos
    const put0 = await app.inject({
      method: 'PUT',
      url: `/api/v1/vaults/${vaultId}/uploads/${uploadSessionId}/chunks/0`,
      headers: {
        authorization: `Bearer ${alice.accessToken}`,
        'content-type': 'application/octet-stream',
        'x-chunk-sha256': createHash('sha256').update(enc1).digest('hex'),
      },
      payload: Buffer.from(enc1),
    });
    expect(put0.statusCode).toBe(200);
    const blob0Id = put0.json().chunk.blobId as string;

    // Verifica retomada via GET /uploads/:uploadId
    const resumeStatus = await app.inject({
      method: 'GET',
      url: `/api/v1/vaults/${vaultId}/uploads/${uploadSessionId}`,
      headers: { authorization: `Bearer ${alice.accessToken}` },
    });
    expect(resumeStatus.statusCode).toBe(200);
    expect(resumeStatus.json().receivedChunkIndices).toEqual([0]);

    const put1 = await app.inject({
      method: 'PUT',
      url: `/api/v1/vaults/${vaultId}/uploads/${uploadSessionId}/chunks/1`,
      headers: {
        authorization: `Bearer ${alice.accessToken}`,
        'content-type': 'application/octet-stream',
        'x-chunk-sha256': createHash('sha256').update(enc2).digest('hex'),
      },
      payload: Buffer.from(enc2),
    });
    expect(put1.statusCode).toBe(200);

    // Commit atômico (revisão 1)
    const idempotencyKey = randomUUID();
    const metaBytes = await keyring.encryptMetadata(
      {
        path: secretPath,
        entryType: 'file',
        plaintextHash: await sha256Hex(utf8ToBytes(secretContent)),
        originalSize: secretContent.length,
        mtimeMs: Date.now(),
        ctimeMs: Date.now(),
      },
      { vaultId, fileId, revision: 1 },
    );
    const pathHmacHex = bytesToHex(await keyring.computePathHmac(secretPath));

    const commit1 = await app.inject({
      method: 'POST',
      url: `/api/v1/vaults/${vaultId}/files/${fileId}/commit`,
      headers: { authorization: `Bearer ${alice.accessToken}` },
      payload: {
        expectedBaseRevision: 0,
        idempotencyKey,
        entryType: 'file',
        pathHmacHex,
        encryptedMetadataBase64: serializeBytesBase64(metaBytes),
        uploadSessionId,
      },
    });
    expect(commit1.statusCode).toBe(200);
    expect(commit1.json().revision).toBe(1);
    expect(commit1.json().seq).toBe(1);

    // Replay com a mesma idempotencyKey retorna exatamente a mesma revisão sem duplicar
    const replay = await app.inject({
      method: 'POST',
      url: `/api/v1/vaults/${vaultId}/files/${fileId}/commit`,
      headers: { authorization: `Bearer ${alice.accessToken}` },
      payload: {
        expectedBaseRevision: 0,
        idempotencyKey,
        entryType: 'file',
        pathHmacHex,
        encryptedMetadataBase64: serializeBytesBase64(metaBytes),
      },
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json().idempotentReplay).toBe(true);
    expect(replay.json().revision).toBe(1);

    // CAS Conflict: tentar commitar expectedBaseRevision=0 com nova idempotencyKey -> 409 CONFLICT
    const conflictRes = await app.inject({
      method: 'POST',
      url: `/api/v1/vaults/${vaultId}/files/${fileId}/commit`,
      headers: { authorization: `Bearer ${alice.accessToken}` },
      payload: {
        expectedBaseRevision: 0,
        idempotencyKey: randomUUID(),
        entryType: 'file',
        pathHmacHex,
        encryptedMetadataBase64: serializeBytesBase64(metaBytes),
      },
    });
    expect(conflictRes.statusCode).toBe(409);
    expect(conflictRes.json().error.code).toBe('CONFLICT');

    // Path Conflict: outro fileId tentando usar mesmo pathHmac ativo -> 409 PATH_CONFLICT
    const pathConflictRes = await app.inject({
      method: 'POST',
      url: `/api/v1/vaults/${vaultId}/files/${randomUUID()}/commit`,
      headers: { authorization: `Bearer ${alice.accessToken}` },
      payload: {
        expectedBaseRevision: 0,
        idempotencyKey: randomUUID(),
        entryType: 'file',
        pathHmacHex,
        encryptedMetadataBase64: serializeBytesBase64(metaBytes),
      },
    });
    expect(pathConflictRes.statusCode).toBe(409);
    expect(pathConflictRes.json().error.code).toBe('PATH_CONFLICT');

    // PROVA ZERO-KNOWLEDGE: nenhum arquivo salvo no disco do servidor contém o conteúdo nem o nome da nota!
    const diskBlobs = walkFiles(tempStorageDir);
    expect(diskBlobs.length).toBeGreaterThanOrEqual(2);
    for (const file of diskBlobs) {
      const raw = readFileSync(file).toString('latin1');
      expect(raw).not.toContain('diagnostico_privado');
      expect(raw).not.toContain('CONFIDENCIAL');
      expect(raw).not.toContain('Diagnostico_Sigiloso');
    }

    // IDOR: Bob NÃO pode acessar manifesto, changes, trash nem baixar blob0Id da Alice!
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/vaults/${vaultId}/manifest`,
          headers: { authorization: `Bearer ${bob.accessToken}` },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/vaults/${vaultId}/changes?sinceSeq=0`,
          headers: { authorization: `Bearer ${bob.accessToken}` },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/vaults/${vaultId}/blobs/${blob0Id}`,
          headers: { authorization: `Bearer ${bob.accessToken}` },
        })
      ).statusCode,
    ).toBe(404);

    // Exclusão (tombstone) e restauração
    const delMeta = await keyring.encryptMetadata(
      { path: secretPath, entryType: 'file', plaintextHash: '', originalSize: 0, mtimeMs: 0, ctimeMs: 0 },
      { vaultId, fileId, revision: 2 },
    );
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/vaults/${vaultId}/files/${fileId}`,
      headers: { authorization: `Bearer ${alice.accessToken}` },
      payload: {
        expectedBaseRevision: 1,
        idempotencyKey: randomUUID(),
        encryptedMetadataBase64: serializeBytesBase64(delMeta),
      },
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json().isDeleted).toBe(true);

    const trashRes = await app.inject({
      method: 'GET',
      url: `/api/v1/vaults/${vaultId}/trash`,
      headers: { authorization: `Bearer ${alice.accessToken}` },
    });
    expect(trashRes.statusCode).toBe(200);
    expect(trashRes.json().items).toHaveLength(1);
    expect(trashRes.json().items[0].restorableRevision).toBe(1);

    // Restaura a partir da revisão 1
    const restoreMeta = await keyring.encryptMetadata(
      {
        path: secretPath,
        entryType: 'file',
        plaintextHash: await sha256Hex(utf8ToBytes(secretContent)),
        originalSize: secretContent.length,
        mtimeMs: Date.now(),
        ctimeMs: Date.now(),
      },
      { vaultId, fileId, revision: 3 },
    );
    const restoreRes = await app.inject({
      method: 'POST',
      url: `/api/v1/vaults/${vaultId}/files/${fileId}/restore`,
      headers: { authorization: `Bearer ${alice.accessToken}` },
      payload: {
        targetRevision: 1,
        idempotencyKey: randomUUID(),
        pathHmacHex,
        encryptedMetadataBase64: serializeBytesBase64(restoreMeta),
      },
    });
    expect(restoreRes.statusCode).toBe(200);
    expect(restoreRes.json().restored.revision).toBe(3);
    expect(restoreRes.json().restored.isDeleted).toBe(false);

    // Download autorizado do blob pela Alice e verificação E2EE
    const dl0 = await app.inject({
      method: 'GET',
      url: `/api/v1/vaults/${vaultId}/blobs/${blob0Id}`,
      headers: { authorization: `Bearer ${alice.accessToken}` },
    });
    expect(dl0.statusCode).toBe(200);
    const decPart1 = await keyring.decryptChunk(new Uint8Array(dl0.rawPayload), {
      vaultId,
      fileId,
      chunkIndex: 0,
      totalChunks: 2,
    });
    expect(new TextDecoder().decode(decPart1)).toBe(secretContent.slice(0, 24));
    expect(deserializeBytesBase64(restoreRes.json().restored.encryptedMetadataBase64).byteLength).toBeGreaterThan(0);

    await app.close();
  });

  it('impõe limite de arquivo, cota de armazenamento e executa Garbage Collector', async () => {
    const config = makeConfig({
      MAX_FILE_SIZE_BYTES: '1048576', // 1 MiB
    });
    const { repos } = createInMemoryRepositories();
    const storage = new LocalFsBlobStorageAdapter(tempStorageDir);
    const app = await buildApp({
      config,
      storage,
      checkDbHealth: async () => true,
      repos,
    });

    const user = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/auth/register',
        payload: {
          email: 'quota@example.com',
          password: 'QuotaStrongPassword123!',
          deviceName: 'PC',
          platform: 'windows',
        },
      })
    ).json();

    const vaultId = randomUUID();
    const bundle = await createVaultKeyBundle(vaultId, 'Senha-Cota!', FAST_KDF);
    const keyring = await VaultKeyring.fromRawVmk(vaultId, bundle.vmkRaw);

    await app.inject({
      method: 'POST',
      url: '/api/v1/vaults',
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: {
        vaultId,
        encryptedNameBase64: serializeBytesBase64(await keyring.encryptVaultName('Cofre')),
        vaultSaltBase64: serializeBytesBase64(bundle.vaultSalt),
        kdfParams: bundle.kdfParams,
        wrappedVmkBase64: serializeBytesBase64(bundle.wrappedVmk),
      },
    });

    // Arquivo acima de MAX_FILE_SIZE_BYTES -> 413 PAYLOAD_TOO_LARGE
    const tooBig = await app.inject({
      method: 'POST',
      url: `/api/v1/vaults/${vaultId}/uploads/init`,
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: {
        fileId: randomUUID(),
        totalChunks: 1,
        totalEncryptedSize: 2 * 1024 * 1024,
      },
    });
    expect(tooBig.statusCode).toBe(413);
    expect(tooBig.json().error.code).toBe('PAYLOAD_TOO_LARGE');

    // Sessão expirada é limpa pelo GC
    await repos.sync.createUploadSession({
      vaultId,
      userId: user.user.id,
      deviceId: user.device.id,
      fileId: randomUUID(),
      totalChunks: 1,
      expiresAt: new Date(Date.now() - 10_000),
    });
    const gcRes = await runStorageGarbageCollection(repos, storage);
    expect(gcRes.expiredSessions).toBe(1);

    await app.close();
  });

  it('garante que REDACT_PATHS censura tokens, senhas e chaves nos logs estruturados do Fastify/Pino', async () => {
    let logged = '';
    const stream = new Writable({
      write(chunk, _enc, cb) {
        logged += chunk.toString();
        cb();
      },
    });

    const app = Fastify({
      logger: {
        stream,
        redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
      },
    });

    app.log.info({
      req: { headers: { authorization: 'Bearer segredo-jwt-super-privado' } },
      body: {
        password: 'MinhaSenhaSecreta123!',
        refreshToken: 'refresh-token-muito-secreto',
        wrappedVmkBase64: 'chave-embrulhada',
      },
    });

    await app.close();

    expect(logged).toContain('[REDACTED]');
    expect(logged).not.toContain('segredo-jwt-super-privado');
    expect(logged).not.toContain('MinhaSenhaSecreta123!');
    expect(logged).not.toContain('refresh-token-muito-secreto');
    expect(logged).not.toContain('chave-embrulhada');
  });

  it('suporta criação de pasta (entryType=folder) e exclusão via rota compatível POST /files/:fileId/delete', async () => {
    const config = makeConfig();
    const { repos } = createInMemoryRepositories();
    const storage = new LocalFsBlobStorageAdapter(tempStorageDir);
    const app = await buildApp({
      config,
      storage,
      checkDbHealth: async () => true,
      repos,
    });

    const user = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/auth/register',
        payload: {
          email: 'folders@example.com',
          password: 'FoldersStrongPassword123!',
          deviceName: 'Celular',
          platform: 'android',
        },
      })
    ).json();

    const vaultId = randomUUID();
    const bundle = await createVaultKeyBundle(vaultId, 'Senha-Pasta-123!', FAST_KDF);
    const keyring = await VaultKeyring.fromRawVmk(vaultId, new Uint8Array(bundle.vmkRaw));

    const encVaultName = await keyring.encryptVaultName('Cofre Pastas');
    await app.inject({
      method: 'POST',
      url: '/api/v1/vaults',
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: {
        vaultId,
        displayName: 'Cofre Pastas',
        encryptedNameBase64: serializeBytesBase64(encVaultName),
        vaultSaltBase64: serializeBytesBase64(bundle.vaultSalt),
        kdfParams: bundle.kdfParams,
        wrappedVmkBase64: serializeBytesBase64(bundle.wrappedVmk),
      },
    });

    const folderId = randomUUID();
    const pathHmacHex = bytesToHex(await keyring.computePathHmac('Só um teste'));
    const createMeta = await keyring.encryptMetadata(
      { path: 'Só um teste', entryType: 'folder', plaintextHash: '', originalSize: 0, mtimeMs: 0, ctimeMs: 0 },
      { vaultId, fileId: folderId, revision: 1 },
    );

    const createRes = await app.inject({
      method: 'POST',
      url: `/api/v1/vaults/${vaultId}/files/${folderId}/commit`,
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: {
        expectedBaseRevision: 0,
        idempotencyKey: randomUUID(),
        entryType: 'folder',
        pathHmacHex,
        encryptedMetadataBase64: serializeBytesBase64(createMeta),
      },
    });
    expect(createRes.statusCode).toBe(200);

    const delMeta = await keyring.encryptMetadata(
      { path: 'Só um teste', entryType: 'folder', plaintextHash: '', originalSize: 0, mtimeMs: 0, ctimeMs: 0 },
      { vaultId, fileId: folderId, revision: 2 },
    );
    const postDelRes = await app.inject({
      method: 'POST',
      url: `/api/v1/vaults/${vaultId}/files/${folderId}/delete`,
      headers: { authorization: `Bearer ${user.accessToken}` },
      payload: {
        expectedBaseRevision: 1,
        idempotencyKey: randomUUID(),
        encryptedMetadataBase64: serializeBytesBase64(delMeta),
      },
    });
    expect(postDelRes.statusCode).toBe(200);
    expect(postDelRes.json().isDeleted).toBe(true);
    expect(postDelRes.json().revision).toBe(2);

    const changesRes = await app.inject({
      method: 'GET',
      url: `/api/v1/vaults/${vaultId}/changes?sinceSeq=0`,
      headers: { authorization: `Bearer ${user.accessToken}` },
    });
    expect(changesRes.statusCode).toBe(200);
    const lastChange = changesRes.json().changes.at(-1);
    expect(lastChange.entryType).toBe('folder');
    expect(lastChange.isDeleted).toBe(true);

    await app.close();
  });
});
