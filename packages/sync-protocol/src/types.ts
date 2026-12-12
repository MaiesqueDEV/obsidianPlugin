import type { ChunkManifestEntry, EntryType } from '@vaultbridge/shared';

/**
 * Metadados em texto claro de um arquivo/pasta — existem APENAS no cliente
 * e são sempre criptografados antes do envio ao servidor.
 */
export interface PlaintextFileMetadata {
  path: string;
  entryType: EntryType;
  plaintextHash: string;
  originalSize: number;
  mtimeMs: number;
  ctimeMs: number;
  mimeType?: string;
}

/**
 * Estado persistido localmente no dispositivo (IndexedDB) para cada arquivo sincronizado.
 */
export interface LocalSyncEntry {
  fileId: string;
  path: string;
  entryType: EntryType;
  baseRevision: number;
  baseSeq: number;
  basePlaintextHash: string;
  baseMtimeMs: number;
  baseSize: number;
  isDeleted: boolean;
}

/**
 * Entrada recebida do servidor no manifesto ou delta sync (antes da descriptografia).
 */
export interface RemoteEncryptedChange {
  fileId: string;
  entryType: EntryType;
  revision: number;
  seq: number;
  pathHmac: string;
  encryptedMetadataBase64: string;
  chunks: ChunkManifestEntry[];
  isDeleted: boolean;
  retentionUntil: string | null;
  deviceId: string | null;
  updatedAt: string;
}

export type PendingOperationType = 'upsert' | 'delete' | 'rename';

export interface PendingSyncOperation {
  id: string;
  idempotencyKey: string;
  fileId: string;
  type: PendingOperationType;
  path: string;
  previousPath?: string;
  entryType: EntryType;
  expectedBaseRevision: number;
  createdAtMs: number;
  attempts: number;
  lastError?: string;
}

export type SyncStatusIndicator =
  | 'synced'
  | 'syncing'
  | 'offline'
  | 'error'
  | 'conflict_pending';

export type ConflictStrategy = 'safe_auto_copy' | 'manual_resolution';

export type WsClientMessage =
  | { type: 'auth'; accessToken: string }
  | { type: 'subscribe'; vaultId: string }
  | { type: 'unsubscribe'; vaultId: string }
  | { type: 'pong'; ts: number };

export type WsServerMessage =
  | { type: 'authenticated'; deviceId: string }
  | { type: 'subscribed'; vaultId: string }
  | { type: 'vault_changed'; vaultId: string; latestSeq: number; originDeviceId: string }
  | { type: 'revoked'; reason: 'device_revoked' | 'session_expired' }
  | { type: 'ping'; ts: number }
  | { type: 'error'; code: string; message: string };
