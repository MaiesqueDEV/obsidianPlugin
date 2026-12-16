import { randomUUID } from 'node:crypto';
import type { ChunkManifestEntry } from '@vaultbridge/shared';
import type {
  AuditLogInput,
  BlobRecord,
  DeviceRecord,
  FileRevisionRecord,
  InviteCodeRecord,
  RefreshTokenRecord,
  ServerRepositories,
  UploadSessionRecord,
  UserRecord,
  VaultDeviceRecord,
  VaultFileRecord,
  VaultRecord,
} from '../../src/database/repositories/types.js';

/**
 * Implementação em memória dos repositórios para testes rápidos e determinísticos
 * das regras de negócio, segurança, tokens e isolamento multi-usuário sem exigir Docker local.
 */
export function createInMemoryRepositories(): {
  repos: ServerRepositories;
  auditEvents: AuditLogInput[];
} {
  const users = new Map<string, UserRecord>();
  const invites = new Map<string, InviteCodeRecord>();
  const devices = new Map<string, DeviceRecord>();
  const refreshTokens = new Map<string, RefreshTokenRecord>();
  const vaults = new Map<string, VaultRecord>();
  const vaultDevices = new Map<string, VaultDeviceRecord>();
  const vaultFiles = new Map<string, VaultFileRecord>();
  const fileRevisions: FileRevisionRecord[] = [];
  const blobs = new Map<string, BlobRecord>();
  const uploadSessions = new Map<string, UploadSessionRecord>();
  const auditEvents: AuditLogInput[] = [];

  const repos: ServerRepositories = {
    users: {
      async findByEmail(email) {
        const lower = email.toLowerCase();
        for (const u of users.values()) {
          if (u.email === lower) return u;
        }
        return null;
      },
      async findById(id) {
        return users.get(id) ?? null;
      },
      async countAll() {
        return users.size;
      },
      async create(input) {
        const now = new Date();
        const user: UserRecord = {
          id: randomUUID(),
          email: input.email.toLowerCase(),
          passwordHash: input.passwordHash,
          role: input.role,
          isActive: true,
          storageQuotaBytes: input.storageQuotaBytes,
          createdAt: now,
          updatedAt: now,
        };
        users.set(user.id, user);
        return user;
      },
    },

    invites: {
      async findValidByHash(codeHash, now) {
        for (const inv of invites.values()) {
          if (inv.codeHash === codeHash && inv.usedAt === null && inv.expiresAt > now) {
            return inv;
          }
        }
        return null;
      },
      async create(input) {
        const inv: InviteCodeRecord = {
          id: randomUUID(),
          codeHash: input.codeHash,
          createdByUserId: input.createdByUserId ?? null,
          usedByUserId: null,
          expiresAt: input.expiresAt,
          usedAt: null,
          createdAt: new Date(),
        };
        invites.set(inv.id, inv);
        return inv;
      },
      async markUsed(inviteId, usedByUserId) {
        const inv = invites.get(inviteId);
        if (!inv || inv.usedAt !== null) return false;
        inv.usedAt = new Date();
        inv.usedByUserId = usedByUserId;
        return true;
      },
    },

    devices: {
      async findByIdForUser(deviceId, userId) {
        const d = devices.get(deviceId);
        return d && d.userId === userId ? d : null;
      },
      async findById(deviceId) {
        return devices.get(deviceId) ?? null;
      },
      async listByUser(userId) {
        return Array.from(devices.values())
          .filter((d) => d.userId === userId)
          .sort((a, b) => b.lastSeenAt.getTime() - a.lastSeenAt.getTime());
      },
      async create(input) {
        const now = new Date();
        const d: DeviceRecord = {
          id: randomUUID(),
          userId: input.userId,
          name: input.name,
          platform: input.platform,
          appVersion: input.appVersion,
          lastSeenAt: now,
          revokedAt: null,
          createdAt: now,
        };
        devices.set(d.id, d);
        return d;
      },
      async touch(deviceId, update) {
        const d = devices.get(deviceId);
        if (!d) return null;
        d.lastSeenAt = new Date();
        if (update?.name) d.name = update.name;
        if (update?.appVersion) d.appVersion = update.appVersion;
        return d;
      },
      async renameForUser(deviceId, userId, name) {
        const d = devices.get(deviceId);
        if (!d || d.userId !== userId || d.revokedAt !== null) return null;
        d.name = name;
        return d;
      },
      async revokeForUser(deviceId, userId) {
        const d = devices.get(deviceId);
        if (!d || d.userId !== userId || d.revokedAt !== null) return null;
        d.revokedAt = new Date();
        return d;
      },
      async deleteRevokedForUser(deviceId, userId) {
        const d = devices.get(deviceId);
        if (!d || d.userId !== userId || d.revokedAt === null) return false;
        devices.delete(deviceId);
        return true;
      },
    },

    refreshTokens: {
      async create(input) {
        const rec: RefreshTokenRecord = {
          id: randomUUID(),
          userId: input.userId,
          deviceId: input.deviceId,
          tokenHash: input.tokenHash,
          familyId: input.familyId,
          replacedById: null,
          expiresAt: input.expiresAt,
          revokedAt: null,
          createdAt: new Date(),
        };
        refreshTokens.set(rec.id, rec);
        return rec;
      },
      async findByHash(tokenHash) {
        for (const rt of refreshTokens.values()) {
          if (rt.tokenHash === tokenHash) return rt;
        }
        return null;
      },
      async rotate(oldTokenId, nextInput) {
        const old = refreshTokens.get(oldTokenId);
        const next = await repos.refreshTokens.create(nextInput);
        if (old) {
          old.replacedById = next.id;
          old.revokedAt = new Date();
        }
        return next;
      },
      async revokeFamily(familyId) {
        const now = new Date();
        for (const rt of refreshTokens.values()) {
          if (rt.familyId === familyId && rt.revokedAt === null) {
            rt.revokedAt = now;
          }
        }
      },
      async revokeByDevice(deviceId) {
        const now = new Date();
        const families = new Set<string>();
        for (const rt of refreshTokens.values()) {
          if (rt.deviceId === deviceId && rt.revokedAt === null) {
            rt.revokedAt = now;
            families.add(rt.familyId);
          }
        }
        return Array.from(families);
      },
    },

    vaults: {
      async listByOwner(ownerUserId) {
        const list = Array.from(vaults.values()).filter(
          (v) => v.ownerUserId === ownerUserId && v.deletedAt === null,
        );
        return Promise.all(
          list.map(async (v) => ({ ...v, stats: await repos.vaults.getStats(v.id) })),
        );
      },
      async findByIdForOwner(vaultId, ownerUserId) {
        const v = vaults.get(vaultId);
        if (!v || v.ownerUserId !== ownerUserId || v.deletedAt !== null) return null;
        return v;
      },
      async create(input) {
        const now = new Date();
        const v: VaultRecord = {
          id: input.id ?? randomUUID(),
          ownerUserId: input.ownerUserId,
          displayName: input.displayName ?? null,
          encryptedName: input.encryptedName,
          vaultSalt: input.vaultSalt,
          kdfParams: input.kdfParams,
          wrappedVmk: input.wrappedVmk,
          recoveryWrappedVmk: input.recoveryWrappedVmk ?? null,
          keyVersion: 1,
          currentSeq: 0,
          retentionDays: input.retentionDays,
          maxRevisionsPerFile: input.maxRevisionsPerFile,
          createdAt: now,
          updatedAt: now,
          deletedAt: null,
        };
        vaults.set(v.id, v);
        return v;
      },
      async updateForOwner(vaultId, ownerUserId, patch) {
        const v = vaults.get(vaultId);
        if (!v || v.ownerUserId !== ownerUserId || v.deletedAt !== null) return null;
        if (patch.displayName !== undefined) v.displayName = patch.displayName;
        if (patch.encryptedName) v.encryptedName = patch.encryptedName;
        if (patch.retentionDays !== undefined) v.retentionDays = patch.retentionDays;
        if (patch.maxRevisionsPerFile !== undefined) {
          v.maxRevisionsPerFile = patch.maxRevisionsPerFile;
        }
        v.updatedAt = new Date();
        return v;
      },
      async softDeleteForOwner(vaultId, ownerUserId) {
        const v = vaults.get(vaultId);
        if (!v || v.ownerUserId !== ownerUserId || v.deletedAt !== null) return false;
        v.deletedAt = new Date();
        return true;
      },
      async linkDevice(vaultId, deviceId) {
        const key = `${vaultId}:${deviceId}`;
        const existing = vaultDevices.get(key);
        if (existing) return existing;
        const rec: VaultDeviceRecord = {
          vaultId,
          deviceId,
          lastSyncedSeq: 0,
          linkedAt: new Date(),
          lastSyncedAt: null,
        };
        vaultDevices.set(key, rec);
        return rec;
      },
      async unlinkDevice(vaultId, deviceId) {
        return vaultDevices.delete(`${vaultId}:${deviceId}`);
      },
      async listDevicesForVault(vaultId) {
        const result = [];
        for (const vd of vaultDevices.values()) {
          if (vd.vaultId === vaultId) {
            const dev = devices.get(vd.deviceId);
            if (dev) {
              result.push({
                ...dev,
                lastSyncedSeq: vd.lastSyncedSeq,
                linkedAt: vd.linkedAt,
                lastSyncedAt: vd.lastSyncedAt,
              });
            }
          }
        }
        return result;
      },
      async getStats(vaultId) {
        let deviceCount = 0;
        for (const vd of vaultDevices.values()) {
          if (vd.vaultId === vaultId) deviceCount++;
        }
        let fileCount = 0;
        let totalEncryptedBytes = 0;
        for (const f of vaultFiles.values()) {
          if (f.vaultId === vaultId && !f.isDeleted) {
            fileCount++;
            totalEncryptedBytes += f.totalEncryptedSize;
          }
        }
        return { deviceCount, fileCount, totalEncryptedBytes };
      },
    },

    auditLogs: {
      async record(entry) {
        auditEvents.push(entry);
      },
    },

    sync: {
      async getUserTotalEncryptedBytes(userId) {
        let total = 0;
        for (const f of vaultFiles.values()) {
          const v = vaults.get(f.vaultId);
          if (v && v.ownerUserId === userId && !v.deletedAt && !f.isDeleted) {
            total += f.totalEncryptedSize;
          }
        }
        return total;
      },

      async createUploadSession(input) {
        const rec: UploadSessionRecord = {
          id: randomUUID(),
          vaultId: input.vaultId,
          userId: input.userId,
          deviceId: input.deviceId,
          fileId: input.fileId,
          totalChunks: input.totalChunks,
          receivedChunks: {},
          expiresAt: input.expiresAt,
          createdAt: new Date(),
        };
        uploadSessions.set(rec.id, rec);
        return rec;
      },

      async findUploadSessionForOwner(uploadId, vaultId, userId) {
        const rec = uploadSessions.get(uploadId);
        if (!rec || rec.vaultId !== vaultId || rec.userId !== userId) return null;
        return rec;
      },

      async recordUploadedChunk(input) {
        const entry: ChunkManifestEntry = {
          index: input.chunkIndex,
          blobId: input.blobId,
          encryptedSize: input.encryptedSize,
          ciphertextSha256: input.ciphertextSha256,
        };
        blobs.set(input.blobId, {
          id: input.blobId,
          vaultId: input.vaultId,
          storageKey: input.storageKey,
          encryptedSize: input.encryptedSize,
          ciphertextSha256: input.ciphertextSha256,
          status: 'pending',
          createdAt: new Date(),
        });
        const session = uploadSessions.get(input.uploadId);
        if (!session) throw new Error('Sessão de upload não encontrada.');
        session.receivedChunks[String(input.chunkIndex)] = entry;
        return entry;
      },

      async deleteUploadSession(uploadId) {
        uploadSessions.delete(uploadId);
      },

      async findBlobForVault(blobId, vaultId) {
        const b = blobs.get(blobId);
        return b && b.vaultId === vaultId ? b : null;
      },

      async commitFileRevision(input) {
        const existingIdempotent = fileRevisions.find(
          (r) =>
            r.vaultId === input.vaultId &&
            r.fileId === input.fileId &&
            r.idempotencyKey === input.idempotencyKey,
        );
        if (existingIdempotent) {
          return { status: 'idempotent_replay', revision: existingIdempotent };
        }

        const vault = vaults.get(input.vaultId);
        if (!vault) throw new Error('Cofre não encontrado.');

        const existingFile = vaultFiles.get(input.fileId);
        const currentRev =
          existingFile && existingFile.vaultId === input.vaultId ? existingFile.currentRevision : 0;

        if (currentRev !== input.expectedBaseRevision) {
          return {
            status: 'revision_conflict',
            currentRevision: currentRev,
            currentSeq: existingFile ? existingFile.currentSeq : vault.currentSeq,
          };
        }

        if (!input.isDeleted) {
          for (const f of vaultFiles.values()) {
            if (
              f.vaultId === input.vaultId &&
              !f.isDeleted &&
              f.id !== input.fileId &&
              f.pathHmac.equals(input.pathHmac)
            ) {
              return { status: 'path_conflict', conflictingFileId: f.id };
            }
          }
        }

        const nextSeq = vault.currentSeq + 1;
        const nextRevision = currentRev + 1;
        const now = new Date();
        const totalSize = input.chunks.reduce((acc, c) => acc + c.encryptedSize, 0);

        vault.currentSeq = nextSeq;
        vault.updatedAt = now;

        const fileRec: VaultFileRecord = {
          id: input.fileId,
          vaultId: input.vaultId,
          entryType: input.entryType,
          pathHmac: input.pathHmac,
          currentRevision: nextRevision,
          currentSeq: nextSeq,
          encryptedMetadata: input.encryptedMetadata,
          totalEncryptedSize: input.isDeleted ? 0 : totalSize,
          isDeleted: input.isDeleted,
          deletedAt: input.isDeleted ? now : null,
          retentionUntil: input.isDeleted ? input.retentionUntil : null,
          updatedByDeviceId: input.deviceId,
          updatedAt: now,
        };
        vaultFiles.set(input.fileId, fileRec);

        const revRec: FileRevisionRecord = {
          id: randomUUID(),
          vaultId: input.vaultId,
          fileId: input.fileId,
          revision: nextRevision,
          seq: nextSeq,
          entryType: input.entryType,
          pathHmac: input.pathHmac,
          encryptedMetadata: input.encryptedMetadata,
          chunkManifest: input.chunks,
          isDeleted: input.isDeleted,
          deviceId: input.deviceId,
          idempotencyKey: input.idempotencyKey,
          createdAt: now,
        };
        fileRevisions.push(revRec);

        for (const chunk of input.chunks) {
          const b = blobs.get(chunk.blobId);
          if (b && b.vaultId === input.vaultId) {
            b.status = 'committed';
          }
        }

        return { status: 'committed', revision: revRec };
      },

      async getManifest(vaultId, limit, offset) {
        const vault = vaults.get(vaultId);
        const active = Array.from(vaultFiles.values())
          .filter((f) => f.vaultId === vaultId && !f.isDeleted)
          .sort((a, b) => a.currentSeq - b.currentSeq);

        const page = active.slice(offset, offset + limit);
        const entries = page.map((file) => {
          const rev = fileRevisions.find(
            (r) =>
              r.vaultId === vaultId &&
              r.fileId === file.id &&
              r.revision === file.currentRevision,
          );
          return { file, chunks: rev?.chunkManifest ?? [] };
        });

        return {
          entries,
          latestSeq: vault?.currentSeq ?? 0,
          hasMore: offset + limit < active.length,
        };
      },

      async getChangesSince(vaultId, sinceSeq, limit) {
        const vault = vaults.get(vaultId);
        const filtered = fileRevisions
          .filter((r) => r.vaultId === vaultId && r.seq > sinceSeq)
          .sort((a, b) => a.seq - b.seq);

        return {
          changes: filtered.slice(0, limit),
          latestSeq: vault?.currentSeq ?? 0,
          hasMore: filtered.length > limit,
        };
      },

      async listTrash(vaultId) {
        const deleted = Array.from(vaultFiles.values())
          .filter((f) => f.vaultId === vaultId && f.isDeleted)
          .sort((a, b) => (b.deletedAt?.getTime() ?? 0) - (a.deletedAt?.getTime() ?? 0));

        return deleted.map((file) => {
          const lastNonDeletedRevision =
            fileRevisions
              .filter((r) => r.vaultId === vaultId && r.fileId === file.id && !r.isDeleted)
              .sort((a, b) => b.revision - a.revision)[0] ?? null;
          return { file, lastNonDeletedRevision };
        });
      },

      async listFileRevisions(vaultId, fileId) {
        return fileRevisions
          .filter((r) => r.vaultId === vaultId && r.fileId === fileId)
          .sort((a, b) => b.revision - a.revision);
      },

      async findFileRevision(vaultId, fileId, revision) {
        return (
          fileRevisions.find(
            (r) => r.vaultId === vaultId && r.fileId === fileId && r.revision === revision,
          ) ?? null
        );
      },

      async findLatestNonDeletedRevision(vaultId, fileId) {
        return (
          fileRevisions
            .filter((r) => r.vaultId === vaultId && r.fileId === fileId && !r.isDeleted)
            .sort((a, b) => b.revision - a.revision)[0] ?? null
        );
      },

      async findFile(vaultId, fileId) {
        const f = vaultFiles.get(fileId);
        return f && f.vaultId === vaultId ? f : null;
      },

      async updateDeviceSyncCursor(vaultId, deviceId, seq) {
        const vd = vaultDevices.get(`${vaultId}:${deviceId}`);
        if (vd) {
          vd.lastSyncedSeq = seq;
          vd.lastSyncedAt = new Date();
        }
      },

      async cleanupExpiredUploadsAndOrphanBlobs(now) {
        let expiredSessions = 0;
        for (const [id, session] of uploadSessions.entries()) {
          if (session.expiresAt < now) {
            uploadSessions.delete(id);
            expiredSessions++;
          }
        }
        const pendingCutoff = new Date(now.getTime() - 2 * 60 * 60 * 1000);
        const orphanBlobKeys: string[] = [];
        for (const [id, blob] of blobs.entries()) {
          if (blob.status === 'pending' && blob.createdAt < pendingCutoff) {
            orphanBlobKeys.push(blob.storageKey);
            blobs.delete(id);
          }
        }
        return { expiredSessions, orphanBlobKeys };
      },
    },
  };

  return { repos, auditEvents };
}
