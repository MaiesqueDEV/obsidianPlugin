import { describe, expect, it } from 'vitest';
import {
  bytesToUtf8,
  createVaultKeyBundle,
  sha256Hex,
  utf8ToBytes,
  VaultKeyring,
} from '@vaultbridge/crypto';
import type { ChunkManifestEntry } from '@vaultbridge/shared';
import type { RemoteEncryptedChange } from '@vaultbridge/sync-protocol';
import {
  VaultBridgeHttpClient,
  type HttpRequestOptions,
  type HttpResponse,
  type HttpTransport,
} from '../src/network/http-client.js';
import { TFolder, type App } from 'obsidian';
import { InMemoryKeyValueStore } from '../src/storage/kv-store.js';
import { shouldIgnoreVaultPath } from '../src/sync/ignore-matcher.js';
import { SyncEngine } from '../src/sync/sync-engine.js';
import { InMemoryVaultFsAdapter, ObsidianVaultFsAdapter } from '../src/sync/vault-fs-adapter.js';

const FAST_KDF = {
  algorithm: 'argon2id' as const,
  memoryKiB: 16384,
  iterations: 2,
  parallelism: 1,
  hashLength: 32 as const,
};

/**
 * Servidor de sincronização in-memory fiel ao protocolo HTTP v1 do VaultBridge,
 * permitindo testar 2+ dispositivos completos (Windows <-> Android <-> Linux) em E2E determinístico.
 */
class InMemorySyncProtocolServer {
  private seq = 0;
  private readonly blobs = new Map<string, { data: Uint8Array; sha256: string }>();
  private readonly uploads = new Map<
    string,
    { fileId: string; totalChunks: number; received: Record<string, ChunkManifestEntry> }
  >();
  private readonly files = new Map<
    string,
    {
      fileId: string;
      entryType: 'file' | 'folder';
      revision: number;
      seq: number;
      pathHmac: string;
      encryptedMetadataBase64: string;
      chunks: ChunkManifestEntry[];
      isDeleted: boolean;
      deletedAt: string | null;
      retentionUntil: string | null;
    }
  >();
  private readonly revisions: RemoteEncryptedChange[] = [];
  offline = false;

  getAllStoredBlobs(): Uint8Array[] {
    return Array.from(this.blobs.values()).map((b) => b.data);
  }

  corruptBlob(blobId: string): void {
    const b = this.blobs.get(blobId);
    if (b && b.data.byteLength > 0) {
      b.data[b.data.byteLength - 1] = (b.data[b.data.byteLength - 1] ?? 0) ^ 0xff;
    }
  }

  createTransport(deviceId: string): HttpTransport {
    return {
      request: async (opts: HttpRequestOptions): Promise<HttpResponse> => {
        if (this.offline) {
          throw new Error('Sem conexão com a internet (offline).');
        }

        const url = new URL(opts.url);
        const p = url.pathname;
        const jsonResp = (status: number, body: unknown): HttpResponse => ({
          status,
          headers: {},
          json: body,
          arrayBuffer: new ArrayBuffer(0),
          text: JSON.stringify(body),
        });

        // POST /uploads/init
        if (opts.method === 'POST' && p.endsWith('/uploads/init')) {
          const body = JSON.parse(opts.body as string) as {
            fileId: string;
            totalChunks: number;
          };
          const uploadSessionId = globalThis.crypto.randomUUID();
          this.uploads.set(uploadSessionId, {
            fileId: body.fileId,
            totalChunks: body.totalChunks,
            received: {},
          });
          return jsonResp(201, { uploadSessionId, receivedChunkIndices: [] });
        }

        // PUT /uploads/:sid/chunks/:idx
        const chunkMatch = p.match(/\/uploads\/([^/]+)\/chunks\/(\d+)$/);
        if (opts.method === 'PUT' && chunkMatch) {
          const sid = chunkMatch[1]!;
          const idx = Number.parseInt(chunkMatch[2]!, 10);
          const session = this.uploads.get(sid);
          if (!session) return jsonResp(404, { error: { code: 'NOT_FOUND', message: 'Upload não encontrado' } });

          const data = new Uint8Array(opts.body as ArrayBuffer);
          const sha256 = await sha256Hex(data);
          const blobId = globalThis.crypto.randomUUID();
          this.blobs.set(blobId, { data, sha256 });
          const entry: ChunkManifestEntry = {
            index: idx,
            blobId,
            encryptedSize: data.byteLength,
            ciphertextSha256: sha256,
          };
          session.received[String(idx)] = entry;
          return jsonResp(200, { chunk: entry });
        }

        // POST /files/:fileId/commit
        const commitMatch = p.match(/\/files\/([^/]+)\/commit$/);
        if (opts.method === 'POST' && commitMatch) {
          const fileId = commitMatch[1]!;
          const body = JSON.parse(opts.body as string) as {
            expectedBaseRevision: number;
            entryType?: 'file' | 'folder';
            pathHmacHex: string;
            encryptedMetadataBase64: string;
            uploadSessionId?: string;
            reuseChunkManifest?: ChunkManifestEntry[];
          };
          const entryType = body.entryType ?? 'file';

          const existing = this.files.get(fileId);
          const currentRev = existing?.revision ?? 0;
          if (currentRev !== body.expectedBaseRevision) {
            return jsonResp(409, {
              error: { code: 'CONFLICT', message: 'Revisão divergente' },
            });
          }

          let chunks: ChunkManifestEntry[] = [];
          if (body.uploadSessionId) {
            const session = this.uploads.get(body.uploadSessionId)!;
            for (let i = 0; i < session.totalChunks; i++) {
              chunks.push(session.received[String(i)]!);
            }
            this.uploads.delete(body.uploadSessionId);
          } else if (body.reuseChunkManifest) {
            chunks = body.reuseChunkManifest;
          }

          this.seq += 1;
          const nextRev = currentRev + 1;
          const now = new Date().toISOString();
          this.files.set(fileId, {
            fileId,
            entryType,
            revision: nextRev,
            seq: this.seq,
            pathHmac: body.pathHmacHex,
            encryptedMetadataBase64: body.encryptedMetadataBase64,
            chunks,
            isDeleted: false,
            deletedAt: null,
            retentionUntil: null,
          });
          this.revisions.push({
            fileId,
            entryType,
            revision: nextRev,
            seq: this.seq,
            pathHmac: body.pathHmacHex,
            encryptedMetadataBase64: body.encryptedMetadataBase64,
            chunks,
            isDeleted: false,
            retentionUntil: null,
            deviceId,
            updatedAt: now,
          });
          return jsonResp(200, { fileId, revision: nextRev, seq: this.seq, chunks });
        }

        // DELETE /files/:fileId ou POST /files/:fileId/delete
        const delMatch =
          opts.method === 'DELETE'
            ? p.match(/\/files\/([^/]+)$/)
            : opts.method === 'POST'
              ? p.match(/\/files\/([^/]+)\/delete$/)
              : null;
        if (delMatch) {
          const fileId = delMatch[1]!;
          if (!opts.body) {
            return jsonResp(400, {
              error: { code: 'INVALID_INPUT', message: 'Dados de exclusão inválidos.' },
            });
          }
          const body = JSON.parse(opts.body as string) as {
            expectedBaseRevision: number;
            encryptedMetadataBase64: string;
          };
          const existing = this.files.get(fileId);
          if (!existing || existing.revision !== body.expectedBaseRevision) {
            return jsonResp(409, { error: { code: 'CONFLICT', message: 'Conflito na exclusão' } });
          }

          this.seq += 1;
          const nextRev = existing.revision + 1;
          const now = new Date().toISOString();
          const retain = new Date(Date.now() + 30 * 86400_000).toISOString();
          existing.revision = nextRev;
          existing.seq = this.seq;
          existing.isDeleted = true;
          existing.deletedAt = now;
          existing.retentionUntil = retain;
          existing.encryptedMetadataBase64 = body.encryptedMetadataBase64;
          existing.chunks = [];

          this.revisions.push({
            fileId,
            entryType: existing.entryType,
            revision: nextRev,
            seq: this.seq,
            pathHmac: existing.pathHmac,
            encryptedMetadataBase64: body.encryptedMetadataBase64,
            chunks: [],
            isDeleted: true,
            retentionUntil: retain,
            deviceId,
            updatedAt: now,
          });
          return jsonResp(200, { fileId, revision: nextRev, seq: this.seq, isDeleted: true });
        }

        // GET /manifest
        if (opts.method === 'GET' && p.endsWith('/manifest')) {
          const entries: RemoteEncryptedChange[] = Array.from(this.files.values())
            .filter((f) => !f.isDeleted)
            .map((f) => ({
              fileId: f.fileId,
              entryType: f.entryType,
              revision: f.revision,
              seq: f.seq,
              pathHmac: f.pathHmac,
              encryptedMetadataBase64: f.encryptedMetadataBase64,
              chunks: f.chunks,
              isDeleted: false,
              retentionUntil: null,
              deviceId,
              updatedAt: new Date().toISOString(),
            }));
          return jsonResp(200, { latestSeq: this.seq, hasMore: false, entries });
        }

        // GET /changes
        if (opts.method === 'GET' && p.endsWith('/changes')) {
          const sinceSeq = Number.parseInt(url.searchParams.get('sinceSeq') ?? '0', 10);
          const changes = this.revisions.filter((r) => r.seq > sinceSeq);
          return jsonResp(200, { latestSeq: this.seq, hasMore: false, changes });
        }

        // GET /trash
        if (opts.method === 'GET' && p.endsWith('/trash')) {
          const items = Array.from(this.files.values())
            .filter((f) => f.isDeleted)
            .map((f) => {
              const lastActive = [...this.revisions]
                .reverse()
                .find((r) => r.fileId === f.fileId && !r.isDeleted);
              return {
                fileId: f.fileId,
                currentRevision: f.revision,
                deletedAt: f.deletedAt,
                retentionUntil: f.retentionUntil,
                encryptedMetadataBase64: lastActive?.encryptedMetadataBase64 ?? f.encryptedMetadataBase64,
                restorableRevision: lastActive?.revision ?? null,
              };
            });
          return jsonResp(200, { items });
        }

        // GET /files/:fileId/revisions
        const revsMatch = p.match(/\/files\/([^/]+)\/revisions$/);
        if (opts.method === 'GET' && revsMatch) {
          const fileId = revsMatch[1]!;
          const revs = this.revisions.filter((r) => r.fileId === fileId).reverse();
          return jsonResp(200, { revisions: revs });
        }

        // POST /files/:fileId/restore
        const restoreMatch = p.match(/\/files\/([^/]+)\/restore$/);
        if (opts.method === 'POST' && restoreMatch) {
          const fileId = restoreMatch[1]!;
          const body = JSON.parse(opts.body as string) as {
            targetRevision: number;
            pathHmacHex: string;
            encryptedMetadataBase64: string;
          };
          const existing = this.files.get(fileId)!;
          const srcRev = this.revisions.find(
            (r) => r.fileId === fileId && r.revision === body.targetRevision,
          )!;
          this.seq += 1;
          const nextRev = existing.revision + 1;
          const now = new Date().toISOString();
          existing.revision = nextRev;
          existing.seq = this.seq;
          existing.isDeleted = false;
          existing.deletedAt = null;
          existing.retentionUntil = null;
          existing.chunks = srcRev.chunks;
          existing.encryptedMetadataBase64 = body.encryptedMetadataBase64;
          const restored: RemoteEncryptedChange = {
            fileId,
            entryType: 'file',
            revision: nextRev,
            seq: this.seq,
            pathHmac: body.pathHmacHex,
            encryptedMetadataBase64: body.encryptedMetadataBase64,
            chunks: srcRev.chunks,
            isDeleted: false,
            retentionUntil: null,
            deviceId,
            updatedAt: now,
          };
          this.revisions.push(restored);
          return jsonResp(200, { restored });
        }

        // GET /blobs/:blobId
        const blobMatch = p.match(/\/blobs\/([^/]+)$/);
        if (opts.method === 'GET' && blobMatch) {
          const blob = this.blobs.get(blobMatch[1]!);
          if (!blob) return jsonResp(404, { error: { code: 'NOT_FOUND', message: 'Blob ausente' } });
          const copy = new Uint8Array(blob.data.byteLength);
          copy.set(blob.data);
          return {
            status: 200,
            headers: { 'x-chunk-sha256': blob.sha256 },
            json: null,
            arrayBuffer: copy.buffer,
            text: '',
          };
        }

        return jsonResp(404, { error: { code: 'NOT_FOUND', message: `Rota ${opts.method} ${p}` } });
      },
    };
  }
}

describe('Plugin Obsidian — Sincronização Bidirecional E2E (Windows ↔ Android ↔ Linux)', () => {
  it('sincroniza notas, anexos grandes multi-chunk, renomeações, modo offline, conflitos simultâneos, exclusões e restauração', async () => {
    const server = new InMemorySyncProtocolServer();
    const vaultId = globalThis.crypto.randomUUID();
    const bundle = await createVaultKeyBundle(vaultId, 'Senha-Mestra-Sync-E2E!', FAST_KDF);
    const vmkCopy1 = new Uint8Array(bundle.vmkRaw);
    const vmkCopy2 = new Uint8Array(bundle.vmkRaw);
    const vmkCopy3 = new Uint8Array(bundle.vmkRaw);
    const keyringWin = await VaultKeyring.fromRawVmk(vaultId, vmkCopy1);
    const keyringAndroid = await VaultKeyring.fromRawVmk(vaultId, vmkCopy2);
    const keyringLinux = await VaultKeyring.fromRawVmk(vaultId, vmkCopy3);

    const makeDevice = (deviceId: string, deviceName: string, keyring: VaultKeyring) => {
      const fs = new InMemoryVaultFsAdapter();
      const store = new InMemoryKeyValueStore();
      const http = new VaultBridgeHttpClient({
        getServerUrl: () => 'https://sync.example.com',
        getAccessToken: () => 'valid-jwt',
        refreshAccessToken: async () => false,
        onSessionRevoked: async () => {},
        transport: server.createTransport(deviceId),
      });
      const engine = new SyncEngine({
        config: {
          vaultId,
          deviceId,
          deviceName,
          maxFileSizeMb: 50,
          conflictStrategy: 'safe_auto_copy',
          ignorePatterns: ['.obsidian/**', '.trash/**', '.git/**'],
          chunkSizeBytes: 64 * 1024, // 64 KiB para testar multi-chunk rapidamente
        },
        fs,
        store,
        http,
        keyring,
      });
      return { fs, store, engine };
    };

    const win = makeDevice('dev-win', 'PC-Windows', keyringWin);
    const android = makeDevice('dev-android', 'Celular-Android', keyringAndroid);

    // 1. Windows cria nota e anexo binário grande (180 KiB -> 3 chunks)
    await win.fs.writeBinary('Notas/Boas-vindas.md', utf8ToBytes('# Olá do Windows!\nNota criptografada.'));
    const pdfBytes = new Uint8Array(180 * 1024);
    for (let i = 0; i < pdfBytes.length; i++) pdfBytes[i] = i % 251;
    await win.fs.writeBinary('Anexos/documento.pdf', pdfBytes);

    // Arquivo dentro de .obsidian deve ser ignorado
    expect(shouldIgnoreVaultPath('.obsidian/workspace.json')).toBe(true);
    await win.fs.writeBinary('.obsidian/workspace.json', utf8ToBytes('{}'));

    await win.engine.reconcileLocalVault();
    await win.engine.syncNow();

    // Verifica que todos os blobs no servidor estão cifrados (sem texto claro)
    for (const blob of server.getAllStoredBlobs()) {
      const raw = new TextDecoder('latin1').decode(blob);
      expect(raw).not.toContain('Olá do Windows');
      expect(raw).not.toContain('Boas-vindas');
    }

    // 2. Android sincroniza e recebe nota + PDF idêntico byte-a-byte (e NÃO recebe .obsidian/workspace.json)
    await android.engine.syncNow();
    expect(bytesToUtf8(await android.fs.readBinary('Notas/Boas-vindas.md'))).toBe(
      '# Olá do Windows!\nNota criptografada.',
    );
    expect(await android.fs.readBinary('Anexos/documento.pdf')).toEqual(pdfBytes);
    expect(await android.fs.exists('.obsidian/workspace.json')).toBe(false);

    // 3. Android modifica a nota -> Windows recebe a alteração
    await android.fs.writeBinary(
      'Notas/Boas-vindas.md',
      utf8ToBytes('# Olá do Windows!\nEditado no Celular Android.'),
    );
    await android.engine.enqueueLocalUpsert('Notas/Boas-vindas.md');
    await android.engine.syncNow();

    await win.engine.syncNow();
    expect(bytesToUtf8(await win.fs.readBinary('Notas/Boas-vindas.md'))).toBe(
      '# Olá do Windows!\nEditado no Celular Android.',
    );

    // 4. Windows renomeia o PDF grande (reusa chunks sem reenviar!) -> Android acompanha
    const blobCountBeforeRename = server.getAllStoredBlobs().length;
    await win.fs.renameFile('Anexos/documento.pdf', 'Anexos/contrato-final.pdf');
    await win.engine.enqueueLocalRename('Anexos/documento.pdf', 'Anexos/contrato-final.pdf');
    await win.engine.syncNow();
    expect(server.getAllStoredBlobs().length).toBe(blobCountBeforeRename);

    await android.engine.syncNow();
    expect(await android.fs.exists('Anexos/documento.pdf')).toBe(false);
    expect(await android.fs.readBinary('Anexos/contrato-final.pdf')).toEqual(pdfBytes);

    // 5. Operação OFFLINE + CONFLITO SIMULTÂNEO (sem perda de dados!)
    server.offline = true;
    await win.fs.writeBinary('Notas/Boas-vindas.md', utf8ToBytes('Versão offline do Windows'));
    await win.engine.enqueueLocalUpsert('Notas/Boas-vindas.md');
    await expect(win.engine.syncNow()).rejects.toThrow(/offline/i);
    expect(win.engine.getMetrics().status).toBe('offline');
    expect(win.engine.getMetrics().pendingCount).toBe(1);

    await android.fs.writeBinary('Notas/Boas-vindas.md', utf8ToBytes('Versão offline do Android'));
    await android.engine.enqueueLocalUpsert('Notas/Boas-vindas.md');

    // Conexão volta: Windows sobe primeiro, Android tenta sincronizar e detecta conflito
    server.offline = false;
    await win.engine.syncNow();
    await android.engine.syncNow();

    const androidFiles = (await android.fs.listFiles()).map((f) => f.path);
    const conflictCopy = androidFiles.find((p) => p.includes('(Conflito - Celular-Android'));
    expect(conflictCopy).toBeDefined();
    // Versão remota no caminho original + versão local preservada na cópia de conflito!
    expect(bytesToUtf8(await android.fs.readBinary('Notas/Boas-vindas.md'))).toBe(
      'Versão offline do Windows',
    );
    expect(bytesToUtf8(await android.fs.readBinary(conflictCopy!))).toBe(
      'Versão offline do Android',
    );
    expect((await android.engine.listConflicts()).length).toBe(1);

    // 6. Exclusão (Tombstone) no Windows -> propaga para Android -> restauração via Lixeira!
    await win.fs.deleteFile('Anexos/contrato-final.pdf');
    await win.engine.enqueueLocalDelete('Anexos/contrato-final.pdf');
    await win.engine.syncNow();

    await android.engine.syncNow();
    expect(await android.fs.exists('Anexos/contrato-final.pdf')).toBe(false);

    const trash = await win.engine.listTrash();
    expect(trash).toHaveLength(1);
    expect(trash[0]!.path).toBe('Anexos/contrato-final.pdf');

    await win.engine.restoreFromTrash(trash[0]!);
    expect(await win.fs.readBinary('Anexos/contrato-final.pdf')).toEqual(pdfBytes);

    await android.engine.syncNow();
    expect(await android.fs.readBinary('Anexos/contrato-final.pdf')).toEqual(pdfBytes);

    // 7. Sincronização Inicial em um 3º dispositivo (Linux) com arquivos divergentes e locais
    const linux = makeDevice('dev-linux', 'Notebook-Linux', keyringLinux);
    await linux.fs.writeBinary('Notas/Boas-vindas.md', utf8ToBytes('Conteúdo divergente no Linux'));
    await linux.fs.writeBinary('Notas/Exclusiva-Linux.md', utf8ToBytes('Apenas no Linux'));

    const { plan, latestSeq } = await linux.engine.computeInitialSyncPlan();
    expect(plan.divergent.map((d) => d.local.path)).toContain('Notas/Boas-vindas.md');
    expect(plan.onlyLocal.map((l) => l.path)).toContain('Notas/Exclusiva-Linux.md');
    expect(plan.onlyRemote.map((r) => r.metadata.path)).toContain('Anexos/contrato-final.pdf');

    await linux.engine.executeInitialSync(plan, latestSeq, 'keep_both');
    const linuxFiles = (await linux.fs.listFiles()).map((f) => f.path);
    expect(linuxFiles.some((p) => p.includes('(Conflito - Notebook-Linux'))).toBe(true);
    expect(await linux.fs.exists('Anexos/contrato-final.pdf')).toBe(true);

    // Windows recebe a nota exclusiva criada inicialmente no Linux
    await win.engine.syncNow();
    expect(bytesToUtf8(await win.fs.readBinary('Notas/Exclusiva-Linux.md'))).toBe(
      'Apenas no Linux',
    );
  });

  it('sincroniza criação de pastas vazias, renomeação de pastas e exclusão completa de pastas + arquivos sem apagar arquivos locais não-sincronizados', async () => {
    const server = new InMemorySyncProtocolServer();
    const vaultId = globalThis.crypto.randomUUID();
    const bundle = await createVaultKeyBundle(vaultId, 'Senha-Pastas-E2EE!', FAST_KDF);
    const keyringWin = await VaultKeyring.fromRawVmk(vaultId, new Uint8Array(bundle.vmkRaw));
    const keyringAndroid = await VaultKeyring.fromRawVmk(vaultId, new Uint8Array(bundle.vmkRaw));

    const makeDev = (deviceId: string, deviceName: string, keyring: VaultKeyring) => {
      const fs = new InMemoryVaultFsAdapter();
      const store = new InMemoryKeyValueStore();
      const http = new VaultBridgeHttpClient({
        getServerUrl: () => 'https://sync.example.com',
        getAccessToken: () => 'valid-jwt',
        refreshAccessToken: async () => false,
        onSessionRevoked: async () => {},
        transport: server.createTransport(deviceId),
      });
      const engine = new SyncEngine({
        config: {
          vaultId,
          deviceId,
          deviceName,
          maxFileSizeMb: 50,
          conflictStrategy: 'safe_auto_copy',
          ignorePatterns: ['.trash/**', '.git/**'],
        },
        fs,
        store,
        http,
        keyring,
      });
      return { fs, engine };
    };

    const win = makeDev('dev-win', 'PC-Windows', keyringWin);
    const android = makeDev('dev-android', 'Celular-Android', keyringAndroid);

    // 1. Windows cria pasta vazia "teste" -> Android recebe a pasta vazia!
    await win.fs.createFolder('teste');
    await win.engine.enqueueLocalFolderCreate('teste');
    await win.engine.syncNow();

    await android.engine.syncNow();
    expect(await android.fs.listFolders()).toContain('teste');

    // 2. Android cria pasta vazia "Ideias" -> Windows recebe!
    await android.fs.createFolder('Ideias');
    await android.engine.enqueueLocalFolderCreate('Ideias');
    await android.engine.syncNow();

    await win.engine.syncNow();
    expect(await win.fs.listFolders()).toContain('Ideias');

    // 3. Windows renomeia pasta vazia "Ideias" -> "Ideias-2026" -> Android acompanha!
    await win.fs.renameFolder('Ideias', 'Ideias-2026');
    await win.engine.enqueueLocalFolderRename('Ideias', 'Ideias-2026');
    await win.engine.syncNow();

    await android.engine.syncNow();
    expect(await android.fs.listFolders()).not.toContain('Ideias');
    expect(await android.fs.listFolders()).toContain('Ideias-2026');

    // 4. Windows cria subpasta + nota dentro de "teste/sub/nota.md", sincroniza, e depois apaga tudo
    await win.fs.createFolder('teste/sub');
    await win.fs.writeBinary('teste/sub/nota.md', utf8ToBytes('conteudo'));
    await win.engine.reconcileLocalVault();
    await win.engine.syncNow();

    await android.engine.syncNow();
    expect(await android.fs.exists('teste/sub/nota.md')).toBe(true);
    expect(await android.fs.listFolders()).toContain('teste/sub');

    // Apaga pasta pai, subpasta e nota no Windows (em ordem arbitrária: pasta pai antes dos filhos!)
    await win.fs.deleteFile('teste/sub/nota.md');
    await win.fs.deleteFolderIfEmpty('teste/sub');
    await win.fs.deleteFolderIfEmpty('teste');
    await win.engine.enqueueLocalFolderDelete('teste');
    await win.engine.enqueueLocalFolderDelete('teste/sub');
    await win.engine.enqueueLocalDelete('teste/sub/nota.md');
    await win.engine.syncNow();

    // Android deve apagar a nota E remover completamente teste/sub e teste (sem sobrar pasta vazia!)
    await android.engine.syncNow();
    expect(await android.fs.exists('teste/sub/nota.md')).toBe(false);
    expect(await android.fs.listFolders()).not.toContain('teste/sub');
    expect(await android.fs.listFolders()).not.toContain('teste');

    // 5. Proteção: se Android tiver arquivo local não-sincronizado dentro de "Ideias-2026",
    // apagar "Ideias-2026" no Windows NÃO apaga o arquivo local do Android!
    await android.fs.writeBinary('Ideias-2026/rascunho-local.md', utf8ToBytes('importante'));
    await win.fs.deleteFolderIfEmpty('Ideias-2026');
    await win.engine.enqueueLocalFolderDelete('Ideias-2026');
    await win.engine.syncNow();

    await android.engine.syncNow();
    expect(await android.fs.exists('Ideias-2026/rascunho-local.md')).toBe(true);
    expect(await android.fs.listFolders()).toContain('Ideias-2026');
  });

  it('sincroniza criação + renomeação + exclusão de pasta iniciada no Android (mesmo quando stack mobile descarta body em DELETE) e remove no Windows', async () => {
    const server = new InMemorySyncProtocolServer();
    const vaultId = globalThis.crypto.randomUUID();
    const bundle = await createVaultKeyBundle(vaultId, 'Senha-Android-Win!', FAST_KDF);
    const keyringWin = await VaultKeyring.fromRawVmk(vaultId, new Uint8Array(bundle.vmkRaw));
    const keyringAndroid = await VaultKeyring.fromRawVmk(vaultId, new Uint8Array(bundle.vmkRaw));

    const winFs = new InMemoryVaultFsAdapter();
    const androidFs = new InMemoryVaultFsAdapter();

    // Simula stack HTTP Android/proxy que descarta body em requisições DELETE (retornando 400),
    // forçando o fallback automático `POST /files/:fileId/delete`.
    const rawAndroidTransport = server.createTransport('dev-android');
    const androidTransport: HttpTransport = {
      async request(opts) {
        if (opts.method === 'DELETE') {
          return rawAndroidTransport.request({ ...opts, body: undefined });
        }
        return rawAndroidTransport.request(opts);
      },
    };

    const win = new SyncEngine({
      config: {
        vaultId,
        deviceId: 'dev-win',
        deviceName: 'PC-Windows',
        maxFileSizeMb: 50,
        conflictStrategy: 'safe_auto_copy',
        ignorePatterns: ['.trash/**'],
      },
      fs: winFs,
      store: new InMemoryKeyValueStore(),
      http: new VaultBridgeHttpClient({
        getServerUrl: () => 'https://sync.example.com',
        getAccessToken: () => 'valid-jwt',
        refreshAccessToken: async () => false,
        onSessionRevoked: async () => {},
        transport: server.createTransport('dev-win'),
      }),
      keyring: keyringWin,
    });

    const android = new SyncEngine({
      config: {
        vaultId,
        deviceId: 'dev-android',
        deviceName: 'Celular-Android',
        maxFileSizeMb: 50,
        conflictStrategy: 'safe_auto_copy',
        ignorePatterns: ['.trash/**'],
      },
      fs: androidFs,
      store: new InMemoryKeyValueStore(),
      http: new VaultBridgeHttpClient({
        getServerUrl: () => 'https://sync.example.com',
        getAccessToken: () => 'valid-jwt',
        refreshAccessToken: async () => false,
        onSessionRevoked: async () => {},
        transport: androidTransport,
      }),
      keyring: keyringAndroid,
    });

    // 1. Android cria pasta padrão "Sem título" e rapidamente renomeia para "Só um teste" antes do primeiro sync
    await androidFs.createFolder('Sem título');
    await android.enqueueLocalFolderCreate('Sem título');
    await androidFs.renameFolder('Sem título', 'Só um teste');
    await android.enqueueLocalFolderRename('Sem título', 'Só um teste');
    await android.syncNow();

    // Windows recebe apenas "Só um teste" (sem pasta fantasma "Sem título")
    await win.syncNow();
    expect(await winFs.listFolders()).toContain('Só um teste');
    expect(await winFs.listFolders()).not.toContain('Sem título');

    // 2. Android apaga "Só um teste" (usando fallback POST /delete quando DELETE perde body)
    await androidFs.deleteFolderIfEmpty('Só um teste');
    await android.enqueueLocalFolderDelete('Só um teste');
    await android.syncNow();

    // Windows recebe a exclusão e remove "Só um teste" completamente
    await win.syncNow();
    expect(await winFs.listFolders()).not.toContain('Só um teste');
    expect(win.getMetrics().status).toBe('synced');
  });

  it('ObsidianVaultFsAdapter.deleteFolderIfEmpty remove pasta no Windows com desktop.ini usando vault.delete(folder, true) e fallback trash', async () => {
    const existingFolders = new Set<string>(['Só um teste']);
    const folderFiles = new Map<string, string[]>([['Só um teste', ['Só um teste/desktop.ini']]]);
    const deletedCalls: Array<{ force: boolean }> = [];
    const trashedPaths: string[] = [];

    const folderObj = new TFolder();
    folderObj.path = 'Só um teste';
    folderObj.name = 'Só um teste';

    const fakeApp = {
      vault: {
        getAbstractFileByPath: (p: string) => (existingFolders.has(p) ? folderObj : null),
        delete: async (abstract: TFolder, force?: boolean) => {
          deletedCalls.push({ force: Boolean(force) });
          if (!force) {
            throw new Error('ENOTEMPTY: directory not empty');
          }
          existingFolders.delete(abstract.path);
          folderFiles.delete(abstract.path);
        },
        trash: async (abstract: TFolder) => {
          trashedPaths.push(abstract.path);
          existingFolders.delete(abstract.path);
        },
        adapter: {
          exists: async (p: string) => existingFolders.has(p),
          stat: async (p: string) =>
            existingFolders.has(p) ? { type: 'folder', size: 0, mtime: 0, ctime: 0 } : null,
          list: async (p: string) => ({
            files: folderFiles.get(p) ?? [],
            folders: [],
          }),
          rmdir: async (p: string) => {
            existingFolders.delete(p);
          },
        },
      },
    } as unknown as App;

    const adapter = new ObsidianVaultFsAdapter(fakeApp);
    const removed = await adapter.deleteFolderIfEmpty('Só um teste');
    expect(removed).toBe(true);
    expect(existingFolders.has('Só um teste')).toBe(false);
    expect(deletedCalls).toEqual([{ force: true }]);
    expect(trashedPaths).toEqual([]);
  });
});
