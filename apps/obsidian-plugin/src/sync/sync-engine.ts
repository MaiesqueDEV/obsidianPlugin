import {
  bytesToHex,
  concatBytes,
  deserializeBytesBase64,
  serializeBytesBase64,
  sha256Hex,
  toBuffer,
  type VaultKeyring,
} from '@vaultbridge/crypto';
import {
  DEFAULT_CHUNK_SIZE_BYTES,
  ERROR_CODES,
  normalizeAndValidateVaultPath,
  type ChunkManifestEntry,
} from '@vaultbridge/shared';
import {
  buildConflictCopyPath,
  buildInitialSyncPlan,
  sliceIntoChunks,
  type DecryptedRemoteEntry,
  type InitialSyncDivergentStrategy,
  type InitialSyncPlan,
  type LocalFileSnapshot,
  type LocalSyncEntry,
  type PendingSyncOperation,
  type PlaintextFileMetadata,
  type RemoteEncryptedChange,
  type SyncStatusIndicator,
} from '@vaultbridge/sync-protocol';
import type { VaultBridgeHttpClient } from '../network/http-client.js';
import { ApiClientError } from '../network/http-client.js';
import type { KeyValueStore } from '../storage/kv-store.js';
import type { ConflictStrategy } from '@vaultbridge/sync-protocol';
import { EchoSuppressionRegistry } from './echo-suppression.js';
import { shouldIgnoreVaultPath } from './ignore-matcher.js';
import type { VaultFsAdapter } from './vault-fs-adapter.js';
import type { ObsidianConfigSyncOptions } from '../settings/types.js';

const META_CURSOR_KEY = '__vault_cursor_seq__';

export interface SyncConflictRecord {
  id: string;
  fileId: string;
  path: string;
  conflictCopyPath: string | null;
  kind: 'edit_vs_edit' | 'edit_vs_delete' | 'manual_staged';
  remoteRevision: number;
  remoteSeq: number;
  remoteChunks: ChunkManifestEntry[];
  remoteMetadata: PlaintextFileMetadata;
  createdAt: string;
}

export interface TrashItemDecrypted {
  fileId: string;
  path: string;
  currentRevision: number;
  restorableRevision: number | null;
  deletedAt: string | null;
  retentionUntil: string | null;
}

export interface SyncMetricsSnapshot {
  status: SyncStatusIndicator;
  connectedWs: boolean;
  lastSyncAt: string | null;
  lastSyncedSeq: number;
  pendingCount: number;
  uploadedCount: number;
  downloadedCount: number;
  conflictCount: number;
  lastError: string | null;
}

export interface SyncEngineConfig {
  vaultId: string;
  deviceId: string;
  deviceName: string;
  maxFileSizeMb: number;
  conflictStrategy: ConflictStrategy;
  ignorePatterns: string[];
  configSync?: ObsidianConfigSyncOptions;
  chunkSizeBytes?: number;
}

export interface SyncEngineDeps {
  config: SyncEngineConfig;
  fs: VaultFsAdapter;
  store: KeyValueStore;
  http: VaultBridgeHttpClient;
  keyring: VaultKeyring;
  echoSuppression?: EchoSuppressionRegistry;
  onMetricsChanged?: (metrics: SyncMetricsSnapshot) => void;
}

interface ExtendedLocalSyncEntry extends LocalSyncEntry {
  baseChunks?: ChunkManifestEntry[];
}

function generateUuid(): string {
  return globalThis.crypto.randomUUID();
}

export class SyncEngine {
  private readonly deps: SyncEngineDeps;
  readonly echoSuppression: EchoSuppressionRegistry;
  private readonly chunkSizeBytes: number;
  private syncInFlight: Promise<void> | null = null;
  private resyncRequested = false;
  private metrics: SyncMetricsSnapshot = {
    status: 'offline',
    connectedWs: false,
    lastSyncAt: null,
    lastSyncedSeq: 0,
    pendingCount: 0,
    uploadedCount: 0,
    downloadedCount: 0,
    conflictCount: 0,
    lastError: null,
  };

  constructor(deps: SyncEngineDeps) {
    this.deps = deps;
    this.echoSuppression = deps.echoSuppression ?? new EchoSuppressionRegistry();
    this.chunkSizeBytes = deps.config.chunkSizeBytes ?? DEFAULT_CHUNK_SIZE_BYTES;
  }

  getMetrics(): SyncMetricsSnapshot {
    return { ...this.metrics };
  }

  setWsConnected(connected: boolean): void {
    this.metrics.connectedWs = connected;
    this.emitMetrics();
  }

  private emitMetrics(): void {
    this.deps.onMetricsChanged?.(this.getMetrics());
  }

  private async refreshCounters(): Promise<void> {
    const [ops, conflicts, cursor] = await Promise.all([
      this.deps.store.listKeys('op_queue'),
      this.deps.store.listKeys('conflicts'),
      this.getCursorSeq(),
    ]);
    this.metrics.pendingCount = ops.length;
    this.metrics.conflictCount = conflicts.length;
    this.metrics.lastSyncedSeq = cursor;
  }

  private async getCursorSeq(): Promise<number> {
    return (await this.deps.store.get<number>('sync_state', META_CURSOR_KEY)) ?? 0;
  }

  private async setCursorSeq(seq: number): Promise<void> {
    await this.deps.store.set('sync_state', META_CURSOR_KEY, seq);
    this.metrics.lastSyncedSeq = seq;
  }

  private async loadAllSyncEntries(): Promise<ExtendedLocalSyncEntry[]> {
    const all = await this.deps.store.getAll<ExtendedLocalSyncEntry | number>('sync_state');
    return all
      .filter((entry) => entry.key !== META_CURSOR_KEY)
      .map((entry) => entry.value as ExtendedLocalSyncEntry);
  }

  private async findEntryByPath(path: string): Promise<ExtendedLocalSyncEntry | null> {
    const all = await this.loadAllSyncEntries();
    return all.find((e) => !e.isDeleted && e.path === path) ?? null;
  }

  private async findEntryByFileId(fileId: string): Promise<ExtendedLocalSyncEntry | null> {
    return (await this.deps.store.get<ExtendedLocalSyncEntry>('sync_state', fileId)) ?? null;
  }

  private async saveEntry(entry: ExtendedLocalSyncEntry): Promise<void> {
    await this.deps.store.set('sync_state', entry.fileId, entry);
  }

  private async getPendingOps(): Promise<PendingSyncOperation[]> {
    const all = await this.deps.store.getAll<PendingSyncOperation>('op_queue');
    return all.map((a) => a.value).sort((a, b) => a.createdAtMs - b.createdAtMs);
  }

  private async hasConflictForFile(fileId: string): Promise<boolean> {
    const conflicts = await this.listConflicts();
    return conflicts.some((c) => c.fileId === fileId);
  }

  async listConflicts(): Promise<SyncConflictRecord[]> {
    const all = await this.deps.store.getAll<SyncConflictRecord>('conflicts');
    return all.map((a) => a.value);
  }

  /**
   * Enfileira criação ou modificação local (funciona perfeitamente offline).
   */
  async enqueueLocalUpsert(rawPath: string): Promise<void> {
    if (shouldIgnoreVaultPath(rawPath, this.deps.config.ignorePatterns, this.deps.config.configSync)) return;

    const validation = normalizeAndValidateVaultPath(rawPath);
    if (!validation.valid || !validation.normalized) return;
    const normalizedPath = validation.normalized;

    if (await this.deps.fs.exists(normalizedPath)) {
      const currentBytes = await this.deps.fs.readBinary(normalizedPath);
      const currentHash = await sha256Hex(currentBytes);
      if (this.echoSuppression.isSuppressed(normalizedPath, currentHash)) {
        return;
      }
    } else if (this.echoSuppression.isSuppressed(normalizedPath)) {
      return;
    }

    const existingEntry = await this.findEntryByPath(normalizedPath);
    const fileId = existingEntry?.fileId ?? generateUuid();
    const expectedBaseRevision = existingEntry?.baseRevision ?? 0;

    // Coalescing: uma única operação pendente por fileId
    const op: PendingSyncOperation = {
      id: fileId,
      idempotencyKey: generateUuid(),
      fileId,
      type: 'upsert',
      path: normalizedPath,
      entryType: 'file',
      expectedBaseRevision,
      createdAtMs: Date.now(),
      attempts: 0,
    };

    await this.deps.store.set('op_queue', fileId, op);
    await this.refreshCounters();
    this.emitMetrics();
  }

  /**
   * Enfileira exclusão local (tombstone). Protegida contra propagação se houver conflito aberto.
   */
  async enqueueLocalDelete(rawPath: string): Promise<void> {
    if (this.echoSuppression.isSuppressed(rawPath)) return;
    if (shouldIgnoreVaultPath(rawPath, this.deps.config.ignorePatterns, this.deps.config.configSync)) return;

    const validation = normalizeAndValidateVaultPath(rawPath);
    if (!validation.valid || !validation.normalized) return;
    const normalizedPath = validation.normalized;

    const existingEntry = await this.findEntryByPath(normalizedPath);
    if (!existingEntry) {
      // Arquivo nunca sincronizado: remove eventual upsert pendente
      const ops = await this.getPendingOps();
      for (const op of ops) {
        if (op.path === normalizedPath) {
          await this.deps.store.delete('op_queue', op.fileId);
        }
      }
      await this.refreshCounters();
      this.emitMetrics();
      return;
    }

    const op: PendingSyncOperation = {
      id: existingEntry.fileId,
      idempotencyKey: generateUuid(),
      fileId: existingEntry.fileId,
      type: 'delete',
      path: normalizedPath,
      entryType: existingEntry.entryType,
      expectedBaseRevision: existingEntry.baseRevision,
      createdAtMs: Date.now(),
      attempts: 0,
    };

    await this.deps.store.set('op_queue', existingEntry.fileId, op);
    await this.refreshCounters();
    this.emitMetrics();
  }

  /**
   * Enfileira renomeação local preservando o `fileId` (evita reupload de conteúdo binário).
   */
  async enqueueLocalRename(oldRawPath: string, newRawPath: string): Promise<void> {
    if (this.echoSuppression.isSuppressed(newRawPath)) return;
    if (shouldIgnoreVaultPath(newRawPath, this.deps.config.ignorePatterns, this.deps.config.configSync)) {
      await this.enqueueLocalDelete(oldRawPath);
      return;
    }

    const oldVal = normalizeAndValidateVaultPath(oldRawPath);
    const newVal = normalizeAndValidateVaultPath(newRawPath);
    if (!newVal.valid || !newVal.normalized) return;

    const existingEntry =
      oldVal.valid && oldVal.normalized
        ? await this.findEntryByPath(oldVal.normalized)
        : null;

    if (!existingEntry) {
      if (oldVal.valid && oldVal.normalized) {
        const ops = await this.getPendingOps();
        for (const op of ops) {
          if (op.entryType !== 'folder' && op.path === oldVal.normalized) {
            await this.deps.store.delete('op_queue', op.fileId);
          }
        }
      }
      await this.enqueueLocalUpsert(newVal.normalized);
      return;
    }

    const op: PendingSyncOperation = {
      id: existingEntry.fileId,
      idempotencyKey: generateUuid(),
      fileId: existingEntry.fileId,
      type: 'rename',
      path: newVal.normalized,
      previousPath: existingEntry.path,
      entryType: existingEntry.entryType,
      expectedBaseRevision: existingEntry.baseRevision,
      createdAtMs: Date.now(),
      attempts: 0,
    };

    await this.deps.store.set('op_queue', existingEntry.fileId, op);
    await this.refreshCounters();
    this.emitMetrics();
  }

  /**
   * Enfileira criação de pasta (incluindo pastas vazias).
   */
  async enqueueLocalFolderCreate(rawPath: string): Promise<void> {
    if (this.echoSuppression.isSuppressed(rawPath)) return;
    if (shouldIgnoreVaultPath(rawPath, this.deps.config.ignorePatterns, this.deps.config.configSync)) return;

    const validation = normalizeAndValidateVaultPath(rawPath);
    if (!validation.valid || !validation.normalized) return;
    const normalizedPath = validation.normalized;
    if (this.echoSuppression.isSuppressed(normalizedPath)) return;

    const existingEntry = await this.findEntryByPath(normalizedPath);
    if (existingEntry && existingEntry.entryType === 'folder') {
      return;
    }

    const fileId = existingEntry?.fileId ?? generateUuid();
    const expectedBaseRevision = existingEntry?.baseRevision ?? 0;

    const op: PendingSyncOperation = {
      id: fileId,
      idempotencyKey: generateUuid(),
      fileId,
      type: 'upsert',
      path: normalizedPath,
      entryType: 'folder',
      expectedBaseRevision,
      createdAtMs: Date.now(),
      attempts: 0,
    };

    await this.deps.store.set('op_queue', fileId, op);
    await this.refreshCounters();
    this.emitMetrics();
  }

  /**
   * Enfileira exclusão de pasta (tombstone de pasta).
   */
  async enqueueLocalFolderDelete(rawPath: string): Promise<void> {
    if (this.echoSuppression.isSuppressed(rawPath)) return;
    if (shouldIgnoreVaultPath(rawPath, this.deps.config.ignorePatterns, this.deps.config.configSync)) return;

    const validation = normalizeAndValidateVaultPath(rawPath);
    if (!validation.valid || !validation.normalized) return;
    const normalizedPath = validation.normalized;
    if (this.echoSuppression.isSuppressed(normalizedPath)) return;

    const allEntries = await this.loadAllSyncEntries();
    const existingEntry = allEntries.find(
      (e) => !e.isDeleted && e.entryType === 'folder' && e.path === normalizedPath,
    );

    if (!existingEntry) {
      const ops = await this.getPendingOps();
      for (const op of ops) {
        if (op.entryType === 'folder' && op.path === normalizedPath) {
          await this.deps.store.delete('op_queue', op.fileId);
        }
      }
      await this.refreshCounters();
      this.emitMetrics();
      return;
    }

    const op: PendingSyncOperation = {
      id: existingEntry.fileId,
      idempotencyKey: generateUuid(),
      fileId: existingEntry.fileId,
      type: 'delete',
      path: normalizedPath,
      entryType: 'folder',
      expectedBaseRevision: existingEntry.baseRevision,
      createdAtMs: Date.now(),
      attempts: 0,
    };

    await this.deps.store.set('op_queue', existingEntry.fileId, op);
    await this.refreshCounters();
    this.emitMetrics();
  }

  /**
   * Enfileira renomeação de pasta preservando seu `fileId`.
   */
  async enqueueLocalFolderRename(oldRawPath: string, newRawPath: string): Promise<void> {
    if (this.echoSuppression.isSuppressed(newRawPath)) return;
    if (shouldIgnoreVaultPath(newRawPath, this.deps.config.ignorePatterns, this.deps.config.configSync)) {
      await this.enqueueLocalFolderDelete(oldRawPath);
      return;
    }

    const oldVal = normalizeAndValidateVaultPath(oldRawPath);
    const newVal = normalizeAndValidateVaultPath(newRawPath);
    if (!newVal.valid || !newVal.normalized) return;

    const allEntries = await this.loadAllSyncEntries();
    const existingEntry =
      oldVal.valid && oldVal.normalized
        ? allEntries.find(
            (e) => !e.isDeleted && e.entryType === 'folder' && e.path === oldVal.normalized,
          )
        : undefined;

    if (!existingEntry) {
      if (oldVal.valid && oldVal.normalized) {
        const ops = await this.getPendingOps();
        for (const op of ops) {
          if (op.entryType === 'folder' && op.path === oldVal.normalized) {
            await this.deps.store.delete('op_queue', op.fileId);
          }
        }
      }
      await this.enqueueLocalFolderCreate(newVal.normalized);
      return;
    }

    const op: PendingSyncOperation = {
      id: existingEntry.fileId,
      idempotencyKey: generateUuid(),
      fileId: existingEntry.fileId,
      type: 'rename',
      path: newVal.normalized,
      previousPath: existingEntry.path,
      entryType: 'folder',
      expectedBaseRevision: existingEntry.baseRevision,
      createdAtMs: Date.now(),
      attempts: 0,
    };

    await this.deps.store.set('op_queue', existingEntry.fileId, op);
    await this.refreshCounters();
    this.emitMetrics();
  }

  /**
   * Varredura de reconciliação completa comparando arquivos e pastas no disco com o `sync_state` local.
   * Detecta modificações feitas offline ou não capturadas pelos eventos do Obsidian.
   */
  async reconcileLocalVault(): Promise<{ queued: number }> {
    const [diskFiles, diskFolders] = await Promise.all([
      this.deps.fs.listFiles(),
      this.deps.fs.listFolders(),
    ]);
    const stateEntries = await this.loadAllSyncEntries();
    const fileStateByPath = new Map<string, ExtendedLocalSyncEntry>();
    const folderStateByPath = new Map<string, ExtendedLocalSyncEntry>();
    for (const entry of stateEntries) {
      if (!entry.isDeleted) {
        if (entry.entryType === 'folder') {
          folderStateByPath.set(entry.path, entry);
        } else {
          fileStateByPath.set(entry.path, entry);
        }
      }
    }

    const seenFilePaths = new Set<string>();
    const seenFolderPaths = new Set<string>();
    let queued = 0;

    for (const folderPath of diskFolders) {
      if (shouldIgnoreVaultPath(folderPath, this.deps.config.ignorePatterns, this.deps.config.configSync)) continue;
      const val = normalizeAndValidateVaultPath(folderPath);
      if (!val.valid || !val.normalized) continue;
      const path = val.normalized;
      seenFolderPaths.add(path);

      if (!folderStateByPath.has(path)) {
        await this.enqueueLocalFolderCreate(path);
        queued++;
      }
    }

    for (const file of diskFiles) {
      if (shouldIgnoreVaultPath(file.path, this.deps.config.ignorePatterns, this.deps.config.configSync)) continue;
      const val = normalizeAndValidateVaultPath(file.path);
      if (!val.valid || !val.normalized) continue;
      const path = val.normalized;
      seenFilePaths.add(path);

      const tracked = fileStateByPath.get(path);
      if (!tracked) {
        await this.enqueueLocalUpsert(path);
        queued++;
        continue;
      }

      if (file.size !== tracked.baseSize || file.mtimeMs !== tracked.baseMtimeMs) {
        const bytes = await this.deps.fs.readBinary(path);
        const hash = await sha256Hex(bytes);
        if (hash !== tracked.basePlaintextHash) {
          await this.enqueueLocalUpsert(path);
          queued++;
        } else {
          // Apenas mtime mudou, conteúdo idêntico -> atualiza cache local sem trafegar
          tracked.baseMtimeMs = file.mtimeMs;
          tracked.baseSize = file.size;
          await this.saveEntry(tracked);
        }
      }
    }

    for (const [trackedPath] of fileStateByPath.entries()) {
      if (!seenFilePaths.has(trackedPath)) {
        await this.enqueueLocalDelete(trackedPath);
        queued++;
      }
    }

    for (const [trackedFolder] of folderStateByPath.entries()) {
      if (!seenFolderPaths.has(trackedFolder)) {
        await this.enqueueLocalFolderDelete(trackedFolder);
        queued++;
      }
    }

    return { queued };
  }

  /**
   * Calcula o plano de Sincronização Inicial comparando arquivos e pastas locais com o manifesto remoto.
   */
  async computeInitialSyncPlan(): Promise<{ plan: InitialSyncPlan; latestSeq: number }> {
    const [diskFiles, diskFolders] = await Promise.all([
      this.deps.fs.listFiles(),
      this.deps.fs.listFolders(),
    ]);
    const localSnapshots: LocalFileSnapshot[] = [];

    for (const folderPath of diskFolders) {
      if (shouldIgnoreVaultPath(folderPath, this.deps.config.ignorePatterns, this.deps.config.configSync)) continue;
      const val = normalizeAndValidateVaultPath(folderPath);
      if (!val.valid || !val.normalized) continue;
      localSnapshots.push({
        path: val.normalized,
        entryType: 'folder',
        plaintextHash: '',
        size: 0,
        mtimeMs: 0,
        ctimeMs: 0,
      });
    }

    for (const file of diskFiles) {
      if (shouldIgnoreVaultPath(file.path, this.deps.config.ignorePatterns, this.deps.config.configSync)) continue;
      const val = normalizeAndValidateVaultPath(file.path);
      if (!val.valid || !val.normalized) continue;
      const bytes = await this.deps.fs.readBinary(val.normalized);
      const hash = await sha256Hex(bytes);
      localSnapshots.push({
        path: val.normalized,
        entryType: 'file',
        plaintextHash: hash,
        size: bytes.byteLength,
        mtimeMs: file.mtimeMs,
        ctimeMs: file.ctimeMs,
      });
    }

    const remoteEntries: DecryptedRemoteEntry[] = [];
    let offset = 0;
    let latestSeq = 0;
    let hasMore = true;

    while (hasMore) {
      const page = await this.deps.http.requestJson<{
        latestSeq: number;
        hasMore: boolean;
        entries: RemoteEncryptedChange[];
      }>('GET', `/api/v1/vaults/${this.deps.config.vaultId}/manifest?limit=500&offset=${offset}`);

      latestSeq = page.latestSeq;
      hasMore = page.hasMore;
      offset += page.entries.length;

      for (const remote of page.entries) {
        const metadata = await this.decryptRemoteMetadata(remote);
        remoteEntries.push({ remote, metadata });
      }
      if (page.entries.length === 0) break;
    }

    return {
      plan: buildInitialSyncPlan(localSnapshots, remoteEntries),
      latestSeq,
    };
  }

  /**
   * Executa a Sincronização Inicial respeitando a estratégia escolhida pelo usuário para divergentes.
   */
  async executeInitialSync(
    plan: InitialSyncPlan,
    latestSeq: number,
    divergentStrategy: InitialSyncDivergentStrategy = 'keep_both',
  ): Promise<void> {
    this.metrics.status = 'syncing';
    this.metrics.lastError = null;
    this.emitMetrics();

    try {
      // 1. Idênticos: vincula estado local sem trafegar bytes
      for (const { local, remote } of plan.identical) {
        await this.saveEntry({
          fileId: remote.remote.fileId,
          path: remote.metadata.path,
          entryType: remote.metadata.entryType,
          baseRevision: remote.remote.revision,
          baseSeq: remote.remote.seq,
          basePlaintextHash: local.plaintextHash,
          baseMtimeMs: local.mtimeMs,
          baseSize: local.size,
          isDeleted: false,
          baseChunks: remote.remote.chunks,
        });
      }

      // 2. Somente remotos: baixa arquivos e cria pastas vazias localmente
      for (const remote of plan.onlyRemote) {
        if (remote.remote.entryType === 'folder') {
          this.echoSuppression.suppress(remote.metadata.path);
          await this.deps.fs.createFolder(remote.metadata.path);
          await this.saveEntry({
            fileId: remote.remote.fileId,
            path: remote.metadata.path,
            entryType: 'folder',
            baseRevision: remote.remote.revision,
            baseSeq: remote.remote.seq,
            basePlaintextHash: '',
            baseMtimeMs: 0,
            baseSize: 0,
            isDeleted: false,
            baseChunks: [],
          });
        } else {
          await this.downloadAndWriteRemoteFile(remote.remote, remote.metadata);
        }
      }

      // 3. Divergentes: nunca sobrescreve silenciosamente
      for (const { local, remote } of plan.divergent) {
        if (divergentStrategy === 'keep_both') {
          const localBytes = await this.deps.fs.readBinary(local.path);
          const conflictPath = buildConflictCopyPath(
            local.path,
            this.deps.config.deviceName,
            new Date(),
          );
          await this.deps.fs.writeBinary(conflictPath, localBytes);
          await this.downloadAndWriteRemoteFile(remote.remote, remote.metadata);
          await this.enqueueLocalUpsert(conflictPath);
        } else if (divergentStrategy === 'prefer_local') {
          await this.saveEntry({
            fileId: remote.remote.fileId,
            path: local.path,
            entryType: local.entryType,
            baseRevision: remote.remote.revision,
            baseSeq: remote.remote.seq,
            basePlaintextHash: remote.metadata.plaintextHash,
            baseMtimeMs: local.mtimeMs,
            baseSize: local.size,
            isDeleted: false,
            baseChunks: remote.remote.chunks,
          });
          await this.enqueueLocalUpsert(local.path);
        } else {
          await this.downloadAndWriteRemoteFile(remote.remote, remote.metadata);
        }
      }

      // 4. Somente locais: enfileira para upload
      for (const local of plan.onlyLocal) {
        if (local.entryType === 'folder') {
          await this.enqueueLocalFolderCreate(local.path);
        } else {
          await this.enqueueLocalUpsert(local.path);
        }
      }

      await this.setCursorSeq(latestSeq);
      await this.pushPendingOperations();

      this.metrics.lastSyncAt = new Date().toISOString();
      await this.refreshCounters();
      this.metrics.status = this.metrics.conflictCount > 0 ? 'conflict_pending' : 'synced';
      this.emitMetrics();
    } catch (err) {
      this.metrics.lastError = err instanceof Error ? err.message : 'Erro na sincronização inicial.';
      this.metrics.status = 'error';
      this.emitMetrics();
      throw err;
    }
  }

  /**
   * Ciclo principal de sincronização incremental: Pull -> Push.
   */
  async syncNow(): Promise<void> {
    if (this.syncInFlight) {
      this.resyncRequested = true;
      return this.syncInFlight;
    }

    const executeLoop = async (): Promise<void> => {
      do {
        this.resyncRequested = false;
        await this.runSyncCycle();
      } while (this.resyncRequested);
    };

    this.syncInFlight = executeLoop().finally(() => {
      this.syncInFlight = null;
    });
    return this.syncInFlight;
  }

  private async runSyncCycle(): Promise<void> {
    this.metrics.status = 'syncing';
    this.metrics.lastError = null;
    this.emitMetrics();

    try {
      await this.pullChanges();
      await this.pushPendingOperations();
      await this.refreshCounters();
      this.metrics.lastSyncAt = new Date().toISOString();
      this.metrics.status = this.metrics.conflictCount > 0 ? 'conflict_pending' : 'synced';
      this.emitMetrics();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro de sincronização.';
      const looksLikeNetworkFailure =
        (err instanceof ApiClientError && (err.status === 0 || err.status >= 502)) ||
        /offline|network|failed to fetch|net::err|econnrefused|enotfound|etimedout/i.test(msg) ||
        (typeof navigator !== 'undefined' && navigator.onLine === false);

      this.metrics.lastError = msg;
      this.metrics.status = looksLikeNetworkFailure ? 'offline' : 'error';
      await this.refreshCounters();
      this.emitMetrics();
      throw err;
    }
  }

  private async decryptRemoteMetadata(remote: RemoteEncryptedChange): Promise<PlaintextFileMetadata> {
    const encMeta = deserializeBytesBase64(remote.encryptedMetadataBase64);
    const meta = await this.deps.keyring.decryptMetadata<PlaintextFileMetadata>(encMeta, {
      vaultId: this.deps.config.vaultId,
      fileId: remote.fileId,
      revision: remote.revision,
    });
    const pathVal = normalizeAndValidateVaultPath(meta.path);
    if (!pathVal.valid || !pathVal.normalized) {
      throw new Error(`Caminho remoto inválido bloqueado por segurança: ${pathVal.reason}`);
    }
    return { ...meta, path: pathVal.normalized };
  }

  private async downloadAndDecryptChunks(
    remote: RemoteEncryptedChange,
    expectedPlaintextHash: string,
  ): Promise<Uint8Array> {
    if (remote.chunks.length === 0) {
      return new Uint8Array(0);
    }

    const sorted = [...remote.chunks].sort((a, b) => a.index - b.index);
    const decryptedParts: Uint8Array[] = [];

    for (const chunk of sorted) {
      const rawBuf = await this.deps.http.requestBinary(
        'GET',
        `/api/v1/vaults/${this.deps.config.vaultId}/blobs/${chunk.blobId}`,
      );
      const encryptedBytes = new Uint8Array(rawBuf);

      const downloadedSha = await sha256Hex(encryptedBytes);
      if (downloadedSha !== chunk.ciphertextSha256) {
        throw new Error('Falha de integridade: hash do bloco baixado não confere.');
      }

      const plainChunk = await this.deps.keyring.decryptChunk(encryptedBytes, {
        vaultId: this.deps.config.vaultId,
        fileId: remote.fileId,
        chunkIndex: chunk.index,
        totalChunks: sorted.length,
      });
      decryptedParts.push(plainChunk);
    }

    const fullPlaintext = concatBytes(...decryptedParts);
    const actualPlainHash = await sha256Hex(fullPlaintext);
    if (actualPlainHash !== expectedPlaintextHash) {
      throw new Error(
        'Falha de integridade E2EE: hash do arquivo reconstruído diverge do manifesto.',
      );
    }

    return fullPlaintext;
  }

  private async downloadAndWriteRemoteFile(
    remote: RemoteEncryptedChange,
    metadata: PlaintextFileMetadata,
  ): Promise<void> {
    const content = await this.downloadAndDecryptChunks(remote, metadata.plaintextHash);
    this.echoSuppression.suppress(metadata.path, metadata.plaintextHash);
    await this.deps.fs.writeBinary(metadata.path, content);
    const st = await this.deps.fs.stat(metadata.path);

    await this.saveEntry({
      fileId: remote.fileId,
      path: metadata.path,
      entryType: metadata.entryType,
      baseRevision: remote.revision,
      baseSeq: remote.seq,
      basePlaintextHash: metadata.plaintextHash,
      baseMtimeMs: st?.mtimeMs ?? Date.now(),
      baseSize: content.byteLength,
      isDeleted: false,
      baseChunks: remote.chunks,
    });

    this.metrics.downloadedCount++;
  }

  /**
   * Busca e aplica mudanças incrementais do servidor a partir de `lastSyncedSeq`.
   */
  async pullChanges(): Promise<number> {
    let sinceSeq = await this.getCursorSeq();
    let hasMore = true;
    let applied = 0;

    while (hasMore) {
      const page = await this.deps.http.requestJson<{
        latestSeq: number;
        hasMore: boolean;
        changes: RemoteEncryptedChange[];
      }>(
        'GET',
        `/api/v1/vaults/${this.deps.config.vaultId}/changes?sinceSeq=${sinceSeq}&limit=200`,
      );

      const pendingFolderRemovals = new Set<string>();
      for (const remote of page.changes) {
        await this.applySingleRemoteChange(remote, pendingFolderRemovals);
        sinceSeq = Math.max(sinceSeq, remote.seq);
        applied++;
      }

      // Remove pastas marcadas como excluídas da mais profunda para a mais rasa
      // (garante limpeza completa após exclusão dos arquivos internos, sem apagar nada não-sincronizado)
      if (pendingFolderRemovals.size > 0) {
        const sortedFolders = Array.from(pendingFolderRemovals).sort(
          (a, b) => b.split('/').length - a.split('/').length,
        );
        for (const folderPath of sortedFolders) {
          this.echoSuppression.suppress(folderPath);
          await this.deps.fs.deleteFolderIfEmpty(folderPath);
        }
      }

      if (!page.hasMore) {
        sinceSeq = Math.max(sinceSeq, page.latestSeq);
      }
      await this.setCursorSeq(sinceSeq);
      hasMore = page.hasMore && page.changes.length > 0;
    }

    return applied;
  }

  private async applySingleRemoteChange(
    remote: RemoteEncryptedChange,
    pendingFolderRemovals?: Set<string>,
  ): Promise<void> {
    const existing = await this.findEntryByFileId(remote.fileId);

    // Já aplicamos esta revisão ou uma mais nova
    if (existing && existing.baseRevision >= remote.revision) {
      return;
    }

    const metadata = await this.decryptRemoteMetadata(remote);
    if (
      shouldIgnoreVaultPath(
        metadata.path,
        this.deps.config.ignorePatterns,
        this.deps.config.configSync,
      )
    ) {
      return;
    }

    // Tratamento dedicado para pastas (`entryType === 'folder'`)
    if (remote.entryType === 'folder' || metadata.entryType === 'folder') {
      const candidatePath = existing?.path ?? metadata.path;

      if (remote.isDeleted) {
        const pathsToRemove =
          existing?.path && existing.path !== metadata.path
            ? [existing.path, metadata.path]
            : [candidatePath];

        for (const targetPath of pathsToRemove) {
          this.echoSuppression.suppress(targetPath);
          const removedNow = await this.deps.fs.deleteFolderIfEmpty(targetPath);
          if (!removedNow && pendingFolderRemovals) {
            pendingFolderRemovals.add(targetPath);
          }
        }
        await this.deps.store.delete('op_queue', remote.fileId);
        await this.saveEntry({
          fileId: remote.fileId,
          path: metadata.path,
          entryType: 'folder',
          baseRevision: remote.revision,
          baseSeq: remote.seq,
          basePlaintextHash: '',
          baseMtimeMs: 0,
          baseSize: 0,
          isDeleted: true,
          baseChunks: [],
        });
        return;
      }

      if (
        existing &&
        !existing.isDeleted &&
        existing.path !== metadata.path &&
        (await this.deps.fs.exists(existing.path))
      ) {
        this.echoSuppression.suppress(existing.path);
        this.echoSuppression.suppress(metadata.path);
        await this.deps.fs.renameFolder(existing.path, metadata.path);
      } else {
        this.echoSuppression.suppress(metadata.path);
        await this.deps.fs.createFolder(metadata.path);
      }

      await this.deps.store.delete('op_queue', remote.fileId);
      await this.saveEntry({
        fileId: remote.fileId,
        path: metadata.path,
        entryType: 'folder',
        baseRevision: remote.revision,
        baseSeq: remote.seq,
        basePlaintextHash: '',
        baseMtimeMs: 0,
        baseSize: 0,
        isDeleted: false,
        baseChunks: [],
      });
      return;
    }

    const pendingOp = await this.deps.store.get<PendingSyncOperation>('op_queue', remote.fileId);

    // Verifica se houve edição local efetiva no arquivo no disco
    // (checa `stat` primeiro para jamais chamar `readBinary` em uma pasta -> evita EISDIR!)
    let localModified = false;
    let localCurrentHash: string | null = null;
    let localBytes: Uint8Array | null = null;
    const candidatePath = existing?.path ?? metadata.path;

    const candidateStat = await this.deps.fs.stat(candidatePath);
    if (candidateStat !== null) {
      localBytes = await this.deps.fs.readBinary(candidatePath);
      localCurrentHash = await sha256Hex(localBytes);
      if (existing) {
        localModified = localCurrentHash !== existing.basePlaintextHash;
      } else {
        // Arquivo existe localmente no mesmo caminho mas com outro/nenhum fileId
        localModified = localCurrentHash !== metadata.plaintextHash;
      }
    }

    // Caso 1: Tombstone remoto (exclusão)
    if (remote.isDeleted) {
      if (localModified && localBytes) {
        // Edição local vs Exclusão remota: PRESERVA arquivo local e registra conflito!
        const conflict: SyncConflictRecord = {
          id: generateUuid(),
          fileId: remote.fileId,
          path: candidatePath,
          conflictCopyPath: null,
          kind: 'edit_vs_delete',
          remoteRevision: remote.revision,
          remoteSeq: remote.seq,
          remoteChunks: [],
          remoteMetadata: metadata,
          createdAt: new Date().toISOString(),
        };
        await this.deps.store.set('conflicts', conflict.id, conflict);
        await this.saveEntry({
          fileId: remote.fileId,
          path: candidatePath,
          entryType: metadata.entryType,
          baseRevision: remote.revision,
          baseSeq: remote.seq,
          basePlaintextHash: existing?.basePlaintextHash ?? '',
          baseMtimeMs: existing?.baseMtimeMs ?? 0,
          baseSize: existing?.baseSize ?? 0,
          isDeleted: true,
          baseChunks: [],
        });
        return;
      }

      // Exclusão limpa (sem alteração local pendente)
      if (await this.deps.fs.exists(candidatePath)) {
        this.echoSuppression.suppress(candidatePath);
        await this.deps.fs.deleteFile(candidatePath);
      }
      await this.deps.store.delete('op_queue', remote.fileId);
      await this.saveEntry({
        fileId: remote.fileId,
        path: metadata.path,
        entryType: metadata.entryType,
        baseRevision: remote.revision,
        baseSeq: remote.seq,
        basePlaintextHash: '',
        baseMtimeMs: 0,
        baseSize: 0,
        isDeleted: true,
        baseChunks: [],
      });
      return;
    }

    // Caso 2: Exclusão local pendente vs Edição remota -> cancela exclusão local e aplica remoto
    if (pendingOp?.type === 'delete') {
      await this.deps.store.delete('op_queue', remote.fileId);
      await this.downloadAndWriteRemoteFile(remote, metadata);
      return;
    }

    // Caso 3: Convergência (mesmo hash em texto claro -> sem conflito!)
    if (localCurrentHash && localCurrentHash === metadata.plaintextHash) {
      if (existing && existing.path !== metadata.path && (await this.deps.fs.exists(existing.path))) {
        this.echoSuppression.suppress(existing.path);
        this.echoSuppression.suppress(metadata.path);
        await this.deps.fs.renameFile(existing.path, metadata.path);
      }
      const st = await this.deps.fs.stat(metadata.path);
      await this.saveEntry({
        fileId: remote.fileId,
        path: metadata.path,
        entryType: metadata.entryType,
        baseRevision: remote.revision,
        baseSeq: remote.seq,
        basePlaintextHash: metadata.plaintextHash,
        baseMtimeMs: st?.mtimeMs ?? Date.now(),
        baseSize: st?.size ?? metadata.originalSize,
        isDeleted: false,
        baseChunks: remote.chunks,
      });
      await this.deps.store.delete('op_queue', remote.fileId);
      return;
    }

    // Caso 4: Conflito real Edição Local vs Edição Remota
    if (localModified && localBytes) {
      await this.deps.store.delete('op_queue', remote.fileId);

      if (this.deps.config.conflictStrategy === 'manual_resolution') {
        const conflict: SyncConflictRecord = {
          id: generateUuid(),
          fileId: remote.fileId,
          path: metadata.path,
          conflictCopyPath: null,
          kind: 'manual_staged',
          remoteRevision: remote.revision,
          remoteSeq: remote.seq,
          remoteChunks: remote.chunks,
          remoteMetadata: metadata,
          createdAt: new Date().toISOString(),
        };
        await this.deps.store.set('conflicts', conflict.id, conflict);
        return;
      }

      // Modo Seguro Automático: preserva versão local em cópia de conflito e aplica remoto
      const conflictCopyPath = buildConflictCopyPath(
        metadata.path,
        this.deps.config.deviceName,
        new Date(),
      );
      await this.deps.fs.writeBinary(conflictCopyPath, localBytes);
      await this.downloadAndWriteRemoteFile(remote, metadata);
      await this.enqueueLocalUpsert(conflictCopyPath);

      const conflict: SyncConflictRecord = {
        id: generateUuid(),
        fileId: remote.fileId,
        path: metadata.path,
        conflictCopyPath,
        kind: 'edit_vs_edit',
        remoteRevision: remote.revision,
        remoteSeq: remote.seq,
        remoteChunks: remote.chunks,
        remoteMetadata: metadata,
        createdAt: new Date().toISOString(),
      };
      await this.deps.store.set('conflicts', conflict.id, conflict);
      return;
    }

    // Caso 5: Renomeação remota limpa (mesmo conteúdo, caminho novo -> não precisa baixar blobs!)
    if (
      existing &&
      !existing.isDeleted &&
      existing.path !== metadata.path &&
      existing.basePlaintextHash === metadata.plaintextHash &&
      (await this.deps.fs.exists(existing.path))
    ) {
      this.echoSuppression.suppress(existing.path);
      this.echoSuppression.suppress(metadata.path);
      await this.deps.fs.renameFile(existing.path, metadata.path);
      const st = await this.deps.fs.stat(metadata.path);
      await this.saveEntry({
        ...existing,
        path: metadata.path,
        baseRevision: remote.revision,
        baseSeq: remote.seq,
        baseMtimeMs: st?.mtimeMs ?? existing.baseMtimeMs,
        baseChunks: remote.chunks,
      });
      return;
    }

    // Caso 6: Download limpo do arquivo remoto
    await this.downloadAndWriteRemoteFile(remote, metadata);
  }

  /**
   * Envia operações pendentes na `op_queue` com upload em chunks e commit atômico (CAS).
   */
  async pushPendingOperations(): Promise<number> {
    const ops = await this.getPendingOps();
    let pushed = 0;

    for (const op of ops) {
      // Proteção: não propaga exclusão enquanto houver conflito não resolvido no arquivo
      if (op.type === 'delete' && (await this.hasConflictForFile(op.fileId))) {
        continue;
      }

      try {
        if (op.type === 'delete') {
          await this.pushDeleteOp(op);
        } else {
          await this.pushUpsertOrRenameOp(op);
        }
        // Só remove da fila se não houve uma nova operação (ex: delete/edit enquanto o POST estava em voo)
        const latestQueued = await this.deps.store.get<PendingSyncOperation>('op_queue', op.fileId);
        if (!latestQueued || latestQueued.idempotencyKey === op.idempotencyKey) {
          await this.deps.store.delete('op_queue', op.fileId);
        } else {
          this.resyncRequested = true;
        }
        pushed++;
      } catch (err) {
        if (
          err instanceof ApiClientError &&
          (err.code === ERROR_CODES.CONFLICT || err.code === ERROR_CODES.PATH_CONFLICT)
        ) {
          // Servidor rejeitou CAS -> puxa mudanças remotas para resolver o conflito com segurança
          await this.pullChanges();
          continue;
        }
        op.attempts += 1;
        op.lastError = err instanceof Error ? err.message : 'Falha no envio.';
        await this.deps.store.set('op_queue', op.fileId, op);
        throw err;
      }
    }

    return pushed;
  }

  private async pushUpsertOrRenameOp(op: PendingSyncOperation): Promise<void> {
    if (!(await this.deps.fs.exists(op.path))) {
      // Arquivo ou pasta foi removido antes do envio
      return;
    }

    const existing = await this.findEntryByFileId(op.fileId);
    const baseRevision = existing?.baseRevision ?? op.expectedBaseRevision;
    const nextRevision = baseRevision + 1;

    // Commit leve para pastas (sem upload de chunks binários)
    if (op.entryType === 'folder') {
      const metadata: PlaintextFileMetadata = {
        path: op.path,
        entryType: 'folder',
        plaintextHash: '',
        originalSize: 0,
        mtimeMs: Date.now(),
        ctimeMs: Date.now(),
      };
      const encryptedMeta = await this.deps.keyring.encryptMetadata(metadata, {
        vaultId: this.deps.config.vaultId,
        fileId: op.fileId,
        revision: nextRevision,
      });
      const pathHmacHex = bytesToHex(await this.deps.keyring.computePathHmac(op.path));

      const commitRes = await this.deps.http.requestJson<{
        fileId: string;
        revision: number;
        seq: number;
      }>('POST', `/api/v1/vaults/${this.deps.config.vaultId}/files/${op.fileId}/commit`, {
        body: {
          expectedBaseRevision: baseRevision,
          idempotencyKey: op.idempotencyKey,
          entryType: 'folder',
          pathHmacHex,
          encryptedMetadataBase64: serializeBytesBase64(encryptedMeta),
        },
      });

      await this.saveEntry({
        fileId: op.fileId,
        path: op.path,
        entryType: 'folder',
        baseRevision: commitRes.revision,
        baseSeq: commitRes.seq,
        basePlaintextHash: '',
        baseMtimeMs: 0,
        baseSize: 0,
        isDeleted: false,
        baseChunks: [],
      });

      const currentCursor = await this.getCursorSeq();
      if (commitRes.seq === currentCursor + 1) {
        await this.setCursorSeq(commitRes.seq);
      }
      this.metrics.uploadedCount++;

      // Se a pasta foi apagada localmente enquanto o POST estava em voo, enfileira a exclusão imediatamente
      if (!(await this.deps.fs.exists(op.path))) {
        await this.enqueueLocalFolderDelete(op.path);
        this.resyncRequested = true;
      }
      return;
    }

    const bytes = await this.deps.fs.readBinary(op.path);
    const maxBytes = this.deps.config.maxFileSizeMb * 1024 * 1024;
    if (bytes.byteLength > maxBytes) {
      throw new Error(
        `Arquivo "${op.path}" excede o limite configurado de ${this.deps.config.maxFileSizeMb} MB.`,
      );
    }

    const st = await this.deps.fs.stat(op.path);
    const plaintextHash = await sha256Hex(bytes);

    // Se for rename sem mudança de conteúdo e já temos os chunks anteriores, reutiliza!
    const canReuseChunks =
      op.type === 'rename' &&
      existing !== null &&
      existing.basePlaintextHash === plaintextHash &&
      existing.baseChunks !== undefined &&
      existing.baseChunks.length > 0;

    let uploadSessionId: string | undefined;
    let reuseChunkManifest: ChunkManifestEntry[] | undefined;

    if (canReuseChunks) {
      reuseChunkManifest = existing.baseChunks;
    } else {
      const plainChunks = sliceIntoChunks(bytes, this.chunkSizeBytes);
      const encryptedChunks: Array<{ data: Uint8Array; sha256: string }> = [];
      let totalEncryptedSize = 0;

      for (let i = 0; i < plainChunks.length; i++) {
        const encrypted = await this.deps.keyring.encryptChunk(plainChunks[i]!, {
          vaultId: this.deps.config.vaultId,
          fileId: op.fileId,
          chunkIndex: i,
          totalChunks: plainChunks.length,
        });
        const hash = await sha256Hex(encrypted);
        encryptedChunks.push({ data: encrypted, sha256: hash });
        totalEncryptedSize += encrypted.byteLength;
      }

      const initRes = await this.deps.http.requestJson<{
        uploadSessionId: string;
        receivedChunkIndices: number[];
      }>('POST', `/api/v1/vaults/${this.deps.config.vaultId}/uploads/init`, {
        body: {
          fileId: op.fileId,
          totalChunks: encryptedChunks.length,
          totalEncryptedSize,
        },
      });
      uploadSessionId = initRes.uploadSessionId;

      for (let i = 0; i < encryptedChunks.length; i++) {
        const chunk = encryptedChunks[i]!;
        await this.deps.http.requestBinary(
          'PUT',
          `/api/v1/vaults/${this.deps.config.vaultId}/uploads/${uploadSessionId}/chunks/${i}`,
          {
            body: toBuffer(chunk.data),
            headers: { 'X-Chunk-Sha256': chunk.sha256 },
          },
        );
      }
    }

    const metadata: PlaintextFileMetadata = {
      path: op.path,
      entryType: 'file',
      plaintextHash,
      originalSize: bytes.byteLength,
      mtimeMs: st?.mtimeMs ?? Date.now(),
      ctimeMs: st?.ctimeMs ?? Date.now(),
    };

    const encryptedMeta = await this.deps.keyring.encryptMetadata(metadata, {
      vaultId: this.deps.config.vaultId,
      fileId: op.fileId,
      revision: nextRevision,
    });
    const pathHmacHex = bytesToHex(await this.deps.keyring.computePathHmac(op.path));

    const commitRes = await this.deps.http.requestJson<{
      fileId: string;
      revision: number;
      seq: number;
      chunks: ChunkManifestEntry[];
    }>('POST', `/api/v1/vaults/${this.deps.config.vaultId}/files/${op.fileId}/commit`, {
      body: {
        expectedBaseRevision: baseRevision,
        idempotencyKey: op.idempotencyKey,
        entryType: 'file',
        pathHmacHex,
        encryptedMetadataBase64: serializeBytesBase64(encryptedMeta),
        ...(uploadSessionId ? { uploadSessionId } : {}),
        ...(reuseChunkManifest ? { reuseChunkManifest } : {}),
      },
    });

    await this.saveEntry({
      fileId: op.fileId,
      path: op.path,
      entryType: 'file',
      baseRevision: commitRes.revision,
      baseSeq: commitRes.seq,
      basePlaintextHash: plaintextHash,
      baseMtimeMs: st?.mtimeMs ?? Date.now(),
      baseSize: bytes.byteLength,
      isDeleted: false,
      baseChunks: commitRes.chunks,
    });

    const currentCursor = await this.getCursorSeq();
    if (commitRes.seq === currentCursor + 1) {
      await this.setCursorSeq(commitRes.seq);
    }

    this.metrics.uploadedCount++;
  }

  private async pushDeleteOp(op: PendingSyncOperation): Promise<void> {
    const existing = await this.findEntryByFileId(op.fileId);
    const baseRevision = existing?.baseRevision ?? op.expectedBaseRevision;
    if (baseRevision <= 0) return;

    const metadata: PlaintextFileMetadata = {
      path: op.path,
      entryType: op.entryType,
      plaintextHash: '',
      originalSize: 0,
      mtimeMs: Date.now(),
      ctimeMs: Date.now(),
    };

    const encryptedMeta = await this.deps.keyring.encryptMetadata(metadata, {
      vaultId: this.deps.config.vaultId,
      fileId: op.fileId,
      revision: baseRevision + 1,
    });

    const deleteBody = {
      expectedBaseRevision: baseRevision,
      idempotencyKey: op.idempotencyKey,
      encryptedMetadataBase64: serializeBytesBase64(encryptedMeta),
    };

    let res: { revision: number; seq: number };
    try {
      res = await this.deps.http.requestJson<{
        revision: number;
        seq: number;
      }>('DELETE', `/api/v1/vaults/${this.deps.config.vaultId}/files/${op.fileId}`, {
        body: deleteBody,
      });
    } catch (err) {
      // Alguns stacks HTTP móveis / proxies descartam o body em requisições DELETE (retornando 400/405/0).
      // Nesse caso, tenta automaticamente a rota compatível `POST .../delete`.
      const shouldFallbackToPost =
        err instanceof ApiClientError &&
        (err.status === 400 || err.status === 405 || err.status === 0);
      if (!shouldFallbackToPost) {
        throw err;
      }
      res = await this.deps.http.requestJson<{
        revision: number;
        seq: number;
      }>('POST', `/api/v1/vaults/${this.deps.config.vaultId}/files/${op.fileId}/delete`, {
        body: deleteBody,
      });
    }

    await this.saveEntry({
      fileId: op.fileId,
      path: op.path,
      entryType: op.entryType,
      baseRevision: res.revision,
      baseSeq: res.seq,
      basePlaintextHash: '',
      baseMtimeMs: 0,
      baseSize: 0,
      isDeleted: true,
      baseChunks: [],
    });

    const currentCursor = await this.getCursorSeq();
    if (res.seq === currentCursor + 1) {
      await this.setCursorSeq(res.seq);
    }
  }

  /**
   * Lista arquivos excluídos recuperáveis na lixeira remota (decifrando seus caminhos localmente).
   */
  async listTrash(): Promise<TrashItemDecrypted[]> {
    const res = await this.deps.http.requestJson<{
      items: Array<{
        fileId: string;
        currentRevision: number;
        deletedAt: string | null;
        retentionUntil: string | null;
        encryptedMetadataBase64: string;
        restorableRevision: number | null;
      }>;
    }>('GET', `/api/v1/vaults/${this.deps.config.vaultId}/trash`);

    const decrypted: TrashItemDecrypted[] = [];
    for (const item of res.items) {
      let path = `(Arquivo ${item.fileId.slice(0, 8)})`;
      try {
        const revForAad = item.restorableRevision ?? item.currentRevision;
        const meta = await this.deps.keyring.decryptMetadata<PlaintextFileMetadata>(
          deserializeBytesBase64(item.encryptedMetadataBase64),
          {
            vaultId: this.deps.config.vaultId,
            fileId: item.fileId,
            revision: revForAad,
          },
        );
        path = meta.path;
      } catch {
        // Fallback seguro se metadado antigo não puder ser decifrado
      }
      decrypted.push({
        fileId: item.fileId,
        path,
        currentRevision: item.currentRevision,
        restorableRevision: item.restorableRevision,
        deletedAt: item.deletedAt,
        retentionUntil: item.retentionUntil,
      });
    }
    return decrypted;
  }

  /**
   * Restaura um arquivo excluído da lixeira remota e sincroniza imediatamente.
   */
  async restoreFromTrash(item: TrashItemDecrypted): Promise<void> {
    const nextRevision = item.currentRevision + 1;
    const revisionsRes = await this.deps.http.requestJson<{
      revisions: RemoteEncryptedChange[];
    }>('GET', `/api/v1/vaults/${this.deps.config.vaultId}/files/${item.fileId}/revisions`);

    const sourceRev = revisionsRes.revisions.find(
      (r) => !r.isDeleted && (item.restorableRevision === null || r.revision === item.restorableRevision),
    );
    if (!sourceRev) {
      throw new Error('Revisão restaurável não encontrada no servidor.');
    }

    const sourceMeta = await this.decryptRemoteMetadata(sourceRev);
    const encryptedMeta = await this.deps.keyring.encryptMetadata(sourceMeta, {
      vaultId: this.deps.config.vaultId,
      fileId: item.fileId,
      revision: nextRevision,
    });
    const pathHmacHex = bytesToHex(await this.deps.keyring.computePathHmac(sourceMeta.path));

    await this.deps.http.requestJson(
      'POST',
      `/api/v1/vaults/${this.deps.config.vaultId}/files/${item.fileId}/restore`,
      {
        body: {
          targetRevision: sourceRev.revision,
          idempotencyKey: generateUuid(),
          pathHmacHex,
          encryptedMetadataBase64: serializeBytesBase64(encryptedMeta),
        },
      },
    );

    await this.pullChanges();
  }

  /**
   * Resolve um conflito registrado no Painel de Conflitos.
   */
  async resolveConflict(
    conflictId: string,
    choice: 'keep_local' | 'keep_remote' | 'keep_both',
  ): Promise<void> {
    const conflict = await this.deps.store.get<SyncConflictRecord>('conflicts', conflictId);
    if (!conflict) return;

    if (conflict.kind === 'manual_staged') {
      if (choice === 'keep_remote') {
        const fakeRemote: RemoteEncryptedChange = {
          fileId: conflict.fileId,
          entryType: conflict.remoteMetadata.entryType,
          revision: conflict.remoteRevision,
          seq: conflict.remoteSeq,
          pathHmac: '',
          encryptedMetadataBase64: '',
          chunks: conflict.remoteChunks,
          isDeleted: false,
          retentionUntil: null,
          deviceId: null,
          updatedAt: conflict.createdAt,
        };
        await this.downloadAndWriteRemoteFile(fakeRemote, conflict.remoteMetadata);
      } else if (choice === 'keep_local') {
        await this.saveEntry({
          fileId: conflict.fileId,
          path: conflict.path,
          entryType: conflict.remoteMetadata.entryType,
          baseRevision: conflict.remoteRevision,
          baseSeq: conflict.remoteSeq,
          basePlaintextHash: conflict.remoteMetadata.plaintextHash,
          baseMtimeMs: 0,
          baseSize: 0,
          isDeleted: false,
          baseChunks: conflict.remoteChunks,
        });
        await this.enqueueLocalUpsert(conflict.path);
      } else {
        const localBytes = await this.deps.fs.readBinary(conflict.path);
        const copyPath = buildConflictCopyPath(
          conflict.path,
          this.deps.config.deviceName,
          new Date(),
        );
        this.echoSuppression.suppress(copyPath);
        await this.deps.fs.writeBinary(copyPath, localBytes);
        await this.enqueueLocalUpsert(copyPath);

        const fakeRemote: RemoteEncryptedChange = {
          fileId: conflict.fileId,
          entryType: conflict.remoteMetadata.entryType,
          revision: conflict.remoteRevision,
          seq: conflict.remoteSeq,
          pathHmac: '',
          encryptedMetadataBase64: '',
          chunks: conflict.remoteChunks,
          isDeleted: false,
          retentionUntil: null,
          deviceId: null,
          updatedAt: conflict.createdAt,
        };
        await this.downloadAndWriteRemoteFile(fakeRemote, conflict.remoteMetadata);
      }
    } else if (conflict.kind === 'edit_vs_edit' && conflict.conflictCopyPath) {
      if (choice === 'keep_local' && (await this.deps.fs.exists(conflict.conflictCopyPath))) {
        const localCopyBytes = await this.deps.fs.readBinary(conflict.conflictCopyPath);
        await this.deps.fs.writeBinary(conflict.path, localCopyBytes);
        await this.enqueueLocalUpsert(conflict.path);
        await this.deps.fs.deleteFile(conflict.conflictCopyPath);
        await this.enqueueLocalDelete(conflict.conflictCopyPath);
      } else if (choice === 'keep_remote' && (await this.deps.fs.exists(conflict.conflictCopyPath))) {
        await this.deps.fs.deleteFile(conflict.conflictCopyPath);
        await this.enqueueLocalDelete(conflict.conflictCopyPath);
      }
      // keep_both mantém os dois arquivos como estão
    } else if (conflict.kind === 'edit_vs_delete') {
      if (choice === 'keep_remote') {
        if (await this.deps.fs.exists(conflict.path)) {
          this.echoSuppression.suppress(conflict.path);
          await this.deps.fs.deleteFile(conflict.path);
        }
      } else {
        // Restaura mantendo o arquivo local como nova revisão
        await this.enqueueLocalUpsert(conflict.path);
      }
    }

    await this.deps.store.delete('conflicts', conflictId);
    await this.refreshCounters();
    this.metrics.status = this.metrics.conflictCount > 0 ? 'conflict_pending' : 'synced';
    this.emitMetrics();
  }
}
