import type { ServerRepositories } from '../database/repositories/types.js';
import type { BlobStorageAdapter } from './blob-storage.js';

export interface GcRunSummary {
  expiredSessions: number;
  deletedBlobs: number;
}

/**
 * Remove sessões de upload expiradas e blobs pendentes órfãos do disco/storage.
 */
export async function runStorageGarbageCollection(
  repos: ServerRepositories,
  storage: BlobStorageAdapter,
  now = new Date(),
): Promise<GcRunSummary> {
  const { expiredSessions, orphanBlobKeys } =
    await repos.sync.cleanupExpiredUploadsAndOrphanBlobs(now);

  let deletedBlobs = 0;
  for (const key of orphanBlobKeys) {
    try {
      await storage.delete(key);
      deletedBlobs++;
    } catch {
      // Melhor esforço: se o arquivo já não existir, continua
    }
  }

  return { expiredSessions, deletedBlobs };
}
