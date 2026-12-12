import { caseFoldVaultPath, type EntryType } from '@vaultbridge/shared';
import type { PlaintextFileMetadata, RemoteEncryptedChange } from './types.js';

export interface LocalFileSnapshot {
  path: string;
  entryType: EntryType;
  plaintextHash: string;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
}

export interface DecryptedRemoteEntry {
  remote: RemoteEncryptedChange;
  metadata: PlaintextFileMetadata;
}

export interface InitialSyncPlan {
  onlyLocal: LocalFileSnapshot[];
  onlyRemote: DecryptedRemoteEntry[];
  identical: Array<{ local: LocalFileSnapshot; remote: DecryptedRemoteEntry }>;
  divergent: Array<{ local: LocalFileSnapshot; remote: DecryptedRemoteEntry }>;
  totalUploadBytes: number;
  totalDownloadBytes: number;
}

export type InitialSyncDivergentStrategy =
  | 'keep_both'
  | 'prefer_local'
  | 'prefer_remote';

/**
 * Compara o snapshot completo do vault local com o manifesto remoto descriptografado,
 * classificando cada arquivo sem jamais sobrescrever divergências silenciosamente.
 */
export function buildInitialSyncPlan(
  localFiles: LocalFileSnapshot[],
  remoteEntries: DecryptedRemoteEntry[],
): InitialSyncPlan {
  const localByKey = new Map<string, LocalFileSnapshot>();
  for (const lf of localFiles) {
    localByKey.set(caseFoldVaultPath(lf.path), lf);
  }

  const remoteByKey = new Map<string, DecryptedRemoteEntry>();
  for (const re of remoteEntries) {
    if (re.remote.isDeleted) continue;
    remoteByKey.set(caseFoldVaultPath(re.metadata.path), re);
  }

  const onlyLocal: LocalFileSnapshot[] = [];
  const onlyRemote: DecryptedRemoteEntry[] = [];
  const identical: Array<{ local: LocalFileSnapshot; remote: DecryptedRemoteEntry }> = [];
  const divergent: Array<{ local: LocalFileSnapshot; remote: DecryptedRemoteEntry }> = [];

  for (const [key, local] of localByKey.entries()) {
    const remote = remoteByKey.get(key);
    if (!remote) {
      onlyLocal.push(local);
    } else if (
      local.entryType === remote.metadata.entryType &&
      local.plaintextHash === remote.metadata.plaintextHash
    ) {
      identical.push({ local, remote });
    } else {
      divergent.push({ local, remote });
    }
  }

  for (const [key, remote] of remoteByKey.entries()) {
    if (!localByKey.has(key)) {
      onlyRemote.push(remote);
    }
  }

  const totalUploadBytes = onlyLocal.reduce((acc, f) => acc + f.size, 0);
  const totalDownloadBytes = onlyRemote.reduce((acc, r) => acc + r.metadata.originalSize, 0);

  return {
    onlyLocal,
    onlyRemote,
    identical,
    divergent,
    totalUploadBytes,
    totalDownloadBytes,
  };
}

/**
 * Divide um buffer em fatias zero-copy (`subarray`) para criptografia e upload em chunks.
 */
export function sliceIntoChunks(data: Uint8Array, chunkSize: number): Uint8Array[] {
  if (chunkSize <= 0) {
    throw new Error('chunkSize deve ser maior que zero.');
  }
  if (data.byteLength === 0) {
    return [new Uint8Array(0)];
  }
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < data.byteLength; offset += chunkSize) {
    chunks.push(data.subarray(offset, Math.min(offset + chunkSize, data.byteLength)));
  }
  return chunks;
}
