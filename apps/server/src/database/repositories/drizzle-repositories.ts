import { and, asc, count, desc, eq, gt, inArray, isNotNull, isNull, lt, ne, sql } from 'drizzle-orm';
import type { ChunkManifestEntry, EntryType, Platform } from '@vaultbridge/shared';
import type { Database } from '../client.js';
import {
  auditLogs,
  blobs,
  devices,
  fileRevisions,
  inviteCodes,
  refreshTokens,
  uploadSessions,
  users,
  vaultDevices,
  vaultFiles,
  vaults,
} from '../schema.js';
import type {
  BlobRecord,
  DeviceRecord,
  FileRevisionRecord,
  ServerRepositories,
  UserRecord,
  VaultFileRecord,
  VaultRecord,
  VaultStats,
} from './types.js';

function mapUser(row: typeof users.$inferSelect): UserRecord {
  return {
    ...row,
    role: row.role === 'admin' ? 'admin' : 'user',
  };
}

function mapDevice(row: typeof devices.$inferSelect): DeviceRecord {
  return {
    ...row,
    platform: row.platform as Platform,
  };
}

function mapVault(row: typeof vaults.$inferSelect): VaultRecord {
  return {
    ...row,
  };
}

function mapVaultFile(row: typeof vaultFiles.$inferSelect): VaultFileRecord {
  return {
    ...row,
    entryType: row.entryType as EntryType,
  };
}

function mapFileRevision(row: typeof fileRevisions.$inferSelect): FileRevisionRecord {
  return {
    ...row,
    entryType: row.entryType as EntryType,
  };
}

function mapBlob(row: typeof blobs.$inferSelect): BlobRecord {
  return {
    ...row,
    status: row.status as BlobRecord['status'],
  };
}

export function createDrizzleRepositories(db: Database): ServerRepositories {
  async function getVaultStats(vaultId: string): Promise<VaultStats> {
    const [devCountRow] = await db
      .select({ value: count() })
      .from(vaultDevices)
      .where(eq(vaultDevices.vaultId, vaultId));

    const [fileRow] = await db
      .select({
        fileCount: count(),
        totalBytes: sql<number>`COALESCE(SUM(${vaultFiles.totalEncryptedSize}), 0)::bigint`,
      })
      .from(vaultFiles)
      .where(and(eq(vaultFiles.vaultId, vaultId), eq(vaultFiles.isDeleted, false)));

    return {
      deviceCount: Number(devCountRow?.value ?? 0),
      fileCount: Number(fileRow?.fileCount ?? 0),
      totalEncryptedBytes: Number(fileRow?.totalBytes ?? 0),
    };
  }

  return {
    users: {
      async findByEmail(email) {
        const [row] = await db
          .select()
          .from(users)
          .where(eq(users.email, email.toLowerCase()))
          .limit(1);
        return row ? mapUser(row) : null;
      },

      async findById(id) {
        const [row] = await db.select().from(users).where(eq(users.id, id)).limit(1);
        return row ? mapUser(row) : null;
      },

      async countAll() {
        const [row] = await db.select({ value: count() }).from(users);
        return Number(row?.value ?? 0);
      },

      async create(input) {
        const [row] = await db
          .insert(users)
          .values({
            email: input.email.toLowerCase(),
            passwordHash: input.passwordHash,
            role: input.role,
            storageQuotaBytes: input.storageQuotaBytes,
          })
          .returning();
        if (!row) throw new Error('Falha ao criar usuário.');
        return mapUser(row);
      },
    },

    invites: {
      async findValidByHash(codeHash, now) {
        const [row] = await db
          .select()
          .from(inviteCodes)
          .where(
            and(
              eq(inviteCodes.codeHash, codeHash),
              isNull(inviteCodes.usedAt),
              gt(inviteCodes.expiresAt, now),
            ),
          )
          .limit(1);
        return row ?? null;
      },

      async create(input) {
        const [row] = await db
          .insert(inviteCodes)
          .values({
            codeHash: input.codeHash,
            createdByUserId: input.createdByUserId ?? null,
            expiresAt: input.expiresAt,
          })
          .returning();
        if (!row) throw new Error('Falha ao criar convite.');
        return row;
      },

      async markUsed(inviteId, usedByUserId) {
        const updated = await db
          .update(inviteCodes)
          .set({ usedAt: new Date(), usedByUserId })
          .where(and(eq(inviteCodes.id, inviteId), isNull(inviteCodes.usedAt)))
          .returning({ id: inviteCodes.id });
        return updated.length === 1;
      },
    },

    devices: {
      async findByIdForUser(deviceId, userId) {
        const [row] = await db
          .select()
          .from(devices)
          .where(and(eq(devices.id, deviceId), eq(devices.userId, userId)))
          .limit(1);
        return row ? mapDevice(row) : null;
      },

      async findById(deviceId) {
        const [row] = await db.select().from(devices).where(eq(devices.id, deviceId)).limit(1);
        return row ? mapDevice(row) : null;
      },

      async listByUser(userId) {
        const rows = await db
          .select()
          .from(devices)
          .where(eq(devices.userId, userId))
          .orderBy(desc(devices.lastSeenAt));
        return rows.map(mapDevice);
      },

      async create(input) {
        const [row] = await db
          .insert(devices)
          .values({
            userId: input.userId,
            name: input.name,
            platform: input.platform,
            appVersion: input.appVersion,
          })
          .returning();
        if (!row) throw new Error('Falha ao registrar dispositivo.');
        return mapDevice(row);
      },

      async touch(deviceId, update) {
        const [row] = await db
          .update(devices)
          .set({
            lastSeenAt: new Date(),
            ...(update?.name ? { name: update.name } : {}),
            ...(update?.appVersion ? { appVersion: update.appVersion } : {}),
          })
          .where(eq(devices.id, deviceId))
          .returning();
        return row ? mapDevice(row) : null;
      },

      async renameForUser(deviceId, userId, name) {
        const [row] = await db
          .update(devices)
          .set({ name })
          .where(and(eq(devices.id, deviceId), eq(devices.userId, userId), isNull(devices.revokedAt)))
          .returning();
        return row ? mapDevice(row) : null;
      },

      async revokeForUser(deviceId, userId) {
        const [row] = await db
          .update(devices)
          .set({ revokedAt: new Date() })
          .where(and(eq(devices.id, deviceId), eq(devices.userId, userId), isNull(devices.revokedAt)))
          .returning();
        return row ? mapDevice(row) : null;
      },

      async deleteRevokedForUser(deviceId, userId) {
        const rows = await db
          .delete(devices)
          .where(
            and(
              eq(devices.id, deviceId),
              eq(devices.userId, userId),
              isNotNull(devices.revokedAt),
            ),
          )
          .returning({ id: devices.id });
        return rows.length === 1;
      },
    },

    refreshTokens: {
      async create(input) {
        const [row] = await db.insert(refreshTokens).values(input).returning();
        if (!row) throw new Error('Falha ao criar refresh token.');
        return row;
      },

      async findByHash(tokenHash) {
        const [row] = await db
          .select()
          .from(refreshTokens)
          .where(eq(refreshTokens.tokenHash, tokenHash))
          .limit(1);
        return row ?? null;
      },

      async rotate(oldTokenId, nextInput) {
        return db.transaction(async (tx) => {
          const [next] = await tx.insert(refreshTokens).values(nextInput).returning();
          if (!next) throw new Error('Falha ao rotacionar refresh token.');

          await tx
            .update(refreshTokens)
            .set({ replacedById: next.id, revokedAt: new Date() })
            .where(eq(refreshTokens.id, oldTokenId));

          return next;
        });
      },

      async revokeFamily(familyId) {
        await db
          .update(refreshTokens)
          .set({ revokedAt: new Date() })
          .where(and(eq(refreshTokens.familyId, familyId), isNull(refreshTokens.revokedAt)));
      },

      async revokeByDevice(deviceId) {
        const rows = await db
          .update(refreshTokens)
          .set({ revokedAt: new Date() })
          .where(and(eq(refreshTokens.deviceId, deviceId), isNull(refreshTokens.revokedAt)))
          .returning({ familyId: refreshTokens.familyId });
        return Array.from(new Set(rows.map((r) => r.familyId)));
      },
    },

    vaults: {
      async listByOwner(ownerUserId) {
        const rows = await db
          .select()
          .from(vaults)
          .where(and(eq(vaults.ownerUserId, ownerUserId), isNull(vaults.deletedAt)))
          .orderBy(desc(vaults.updatedAt));

        const results = [];
        for (const row of rows) {
          results.push({
            ...mapVault(row),
            stats: await getVaultStats(row.id),
          });
        }
        return results;
      },

      async findByIdForOwner(vaultId, ownerUserId) {
        const [row] = await db
          .select()
          .from(vaults)
          .where(
            and(
              eq(vaults.id, vaultId),
              eq(vaults.ownerUserId, ownerUserId),
              isNull(vaults.deletedAt),
            ),
          )
          .limit(1);
        return row ? mapVault(row) : null;
      },

      async create(input) {
        const [row] = await db
          .insert(vaults)
          .values({
            ...(input.id ? { id: input.id } : {}),
            ownerUserId: input.ownerUserId,
            displayName: input.displayName ?? null,
            encryptedName: input.encryptedName,
            vaultSalt: input.vaultSalt,
            kdfParams: input.kdfParams,
            wrappedVmk: input.wrappedVmk,
            recoveryWrappedVmk: input.recoveryWrappedVmk ?? null,
            retentionDays: input.retentionDays,
            maxRevisionsPerFile: input.maxRevisionsPerFile,
          })
          .returning();
        if (!row) throw new Error('Falha ao criar cofre.');
        return mapVault(row);
      },

      async updateForOwner(vaultId, ownerUserId, patch) {
        const [row] = await db
          .update(vaults)
          .set({
            ...(patch.displayName !== undefined ? { displayName: patch.displayName } : {}),
            ...(patch.encryptedName ? { encryptedName: patch.encryptedName } : {}),
            ...(patch.retentionDays !== undefined ? { retentionDays: patch.retentionDays } : {}),
            ...(patch.maxRevisionsPerFile !== undefined
              ? { maxRevisionsPerFile: patch.maxRevisionsPerFile }
              : {}),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(vaults.id, vaultId),
              eq(vaults.ownerUserId, ownerUserId),
              isNull(vaults.deletedAt),
            ),
          )
          .returning();
        return row ? mapVault(row) : null;
      },

      async softDeleteForOwner(vaultId, ownerUserId) {
        const rows = await db
          .update(vaults)
          .set({ deletedAt: new Date(), updatedAt: new Date() })
          .where(
            and(
              eq(vaults.id, vaultId),
              eq(vaults.ownerUserId, ownerUserId),
              isNull(vaults.deletedAt),
            ),
          )
          .returning({ id: vaults.id });
        return rows.length === 1;
      },

      async linkDevice(vaultId, deviceId) {
        const [existing] = await db
          .select()
          .from(vaultDevices)
          .where(and(eq(vaultDevices.vaultId, vaultId), eq(vaultDevices.deviceId, deviceId)))
          .limit(1);
        if (existing) return existing;

        const [row] = await db
          .insert(vaultDevices)
          .values({ vaultId, deviceId })
          .returning();
        if (!row) throw new Error('Falha ao vincular dispositivo ao cofre.');
        return row;
      },

      async unlinkDevice(vaultId, deviceId) {
        const rows = await db
          .delete(vaultDevices)
          .where(and(eq(vaultDevices.vaultId, vaultId), eq(vaultDevices.deviceId, deviceId)))
          .returning({ deviceId: vaultDevices.deviceId });
        return rows.length === 1;
      },

      async listDevicesForVault(vaultId) {
        const rows = await db
          .select({
            device: devices,
            lastSyncedSeq: vaultDevices.lastSyncedSeq,
            linkedAt: vaultDevices.linkedAt,
            lastSyncedAt: vaultDevices.lastSyncedAt,
          })
          .from(vaultDevices)
          .innerJoin(devices, eq(vaultDevices.deviceId, devices.id))
          .where(eq(vaultDevices.vaultId, vaultId))
          .orderBy(desc(vaultDevices.linkedAt));

        return rows.map((r) => ({
          ...mapDevice(r.device),
          lastSyncedSeq: r.lastSyncedSeq,
          linkedAt: r.linkedAt,
          lastSyncedAt: r.lastSyncedAt,
        }));
      },

      getStats: getVaultStats,
    },

    auditLogs: {
      async record(entry) {
        await db.insert(auditLogs).values({
          userId: entry.userId ?? null,
          deviceId: entry.deviceId ?? null,
          eventType: entry.eventType,
          ipAddress: entry.ipAddress ?? null,
          metadata: entry.metadata ?? {},
        });
      },
    },

    sync: {
      async getUserTotalEncryptedBytes(userId) {
        const [row] = await db
          .select({
            total: sql<number>`COALESCE(SUM(${vaultFiles.totalEncryptedSize}), 0)::bigint`,
          })
          .from(vaultFiles)
          .innerJoin(vaults, eq(vaultFiles.vaultId, vaults.id))
          .where(
            and(
              eq(vaults.ownerUserId, userId),
              isNull(vaults.deletedAt),
              eq(vaultFiles.isDeleted, false),
            ),
          );
        return Number(row?.total ?? 0);
      },

      async createUploadSession(input) {
        const [row] = await db
          .insert(uploadSessions)
          .values({
            vaultId: input.vaultId,
            userId: input.userId,
            deviceId: input.deviceId,
            fileId: input.fileId,
            totalChunks: input.totalChunks,
            receivedChunks: {},
            expiresAt: input.expiresAt,
          })
          .returning();
        if (!row) throw new Error('Falha ao iniciar sessão de upload.');
        return row;
      },

      async findUploadSessionForOwner(uploadId, vaultId, userId) {
        const [row] = await db
          .select()
          .from(uploadSessions)
          .where(
            and(
              eq(uploadSessions.id, uploadId),
              eq(uploadSessions.vaultId, vaultId),
              eq(uploadSessions.userId, userId),
            ),
          )
          .limit(1);
        return row ?? null;
      },

      async recordUploadedChunk(input) {
        const entry: ChunkManifestEntry = {
          index: input.chunkIndex,
          blobId: input.blobId,
          encryptedSize: input.encryptedSize,
          ciphertextSha256: input.ciphertextSha256,
        };

        await db.transaction(async (tx) => {
          await tx.insert(blobs).values({
            id: input.blobId,
            vaultId: input.vaultId,
            storageKey: input.storageKey,
            encryptedSize: input.encryptedSize,
            ciphertextSha256: input.ciphertextSha256,
            status: 'pending',
          });

          const [session] = await tx
            .select()
            .from(uploadSessions)
            .where(eq(uploadSessions.id, input.uploadId))
            .limit(1);
          if (!session) {
            throw new Error('Sessão de upload não encontrada.');
          }
          const updatedChunks: Record<string, ChunkManifestEntry> = {
            ...session.receivedChunks,
            [String(input.chunkIndex)]: entry,
          };
          await tx
            .update(uploadSessions)
            .set({ receivedChunks: updatedChunks })
            .where(eq(uploadSessions.id, input.uploadId));
        });

        return entry;
      },

      async deleteUploadSession(uploadId) {
        await db.delete(uploadSessions).where(eq(uploadSessions.id, uploadId));
      },

      async findBlobForVault(blobId, vaultId) {
        const [row] = await db
          .select()
          .from(blobs)
          .where(and(eq(blobs.id, blobId), eq(blobs.vaultId, vaultId)))
          .limit(1);
        return row ? mapBlob(row) : null;
      },

      async commitFileRevision(input) {
        return db.transaction(async (tx) => {
          // 1. Checa idempotência primeiro (replay seguro)
          const [existingIdempotent] = await tx
            .select()
            .from(fileRevisions)
            .where(
              and(
                eq(fileRevisions.vaultId, input.vaultId),
                eq(fileRevisions.fileId, input.fileId),
                eq(fileRevisions.idempotencyKey, input.idempotencyKey),
              ),
            )
            .limit(1);

          if (existingIdempotent) {
            return {
              status: 'idempotent_replay' as const,
              revision: mapFileRevision(existingIdempotent),
            };
          }

          // 2. Lock pessimista na linha do cofre para sequenciador monotônico estrito
          const vaultLockRes = await tx.execute(
            sql`SELECT current_seq FROM vaults WHERE id = ${input.vaultId} FOR UPDATE`,
          );
          const lockedVaultRow = vaultLockRes.rows[0] as { current_seq: string | number } | undefined;
          if (!lockedVaultRow) {
            throw new Error('Cofre não encontrado na transação.');
          }

          // 3. Verifica revisão atual do arquivo (CAS)
          const [existingFile] = await tx
            .select()
            .from(vaultFiles)
            .where(and(eq(vaultFiles.id, input.fileId), eq(vaultFiles.vaultId, input.vaultId)))
            .limit(1);

          const currentRev = existingFile ? existingFile.currentRevision : 0;
          if (currentRev !== input.expectedBaseRevision) {
            return {
              status: 'revision_conflict' as const,
              currentRevision: currentRev,
              currentSeq: existingFile ? existingFile.currentSeq : Number(lockedVaultRow.current_seq),
            };
          }

          // 4. Verifica colisão de caminho ativo (path_hmac) com outro fileId
          if (!input.isDeleted) {
            const [colliding] = await tx
              .select({ id: vaultFiles.id })
              .from(vaultFiles)
              .where(
                and(
                  eq(vaultFiles.vaultId, input.vaultId),
                  eq(vaultFiles.pathHmac, input.pathHmac),
                  eq(vaultFiles.isDeleted, false),
                  ne(vaultFiles.id, input.fileId),
                ),
              )
              .limit(1);
            if (colliding) {
              return { status: 'path_conflict' as const, conflictingFileId: colliding.id };
            }
          }

          const nextSeq = Number(lockedVaultRow.current_seq) + 1;
          const nextRevision = currentRev + 1;
          const totalSize = input.chunks.reduce((acc, c) => acc + c.encryptedSize, 0);
          const now = new Date();

          await tx
            .update(vaults)
            .set({ currentSeq: nextSeq, updatedAt: now })
            .where(eq(vaults.id, input.vaultId));

          if (existingFile) {
            await tx
              .update(vaultFiles)
              .set({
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
              })
              .where(eq(vaultFiles.id, input.fileId));
          } else {
            await tx.insert(vaultFiles).values({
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
            });
          }

          const [revRow] = await tx
            .insert(fileRevisions)
            .values({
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
            })
            .returning();

          if (!revRow) throw new Error('Falha ao gravar revisão.');

          const blobIds = input.chunks.map((c) => c.blobId);
          if (blobIds.length > 0) {
            await tx
              .update(blobs)
              .set({ status: 'committed' })
              .where(and(eq(blobs.vaultId, input.vaultId), inArray(blobs.id, blobIds)));
          }

          return {
            status: 'committed' as const,
            revision: mapFileRevision(revRow),
          };
        });
      },

      async getManifest(vaultId, limit, offset) {
        const [vaultRow] = await db
          .select({ currentSeq: vaults.currentSeq })
          .from(vaults)
          .where(eq(vaults.id, vaultId))
          .limit(1);

        const rows = await db
          .select()
          .from(vaultFiles)
          .where(and(eq(vaultFiles.vaultId, vaultId), eq(vaultFiles.isDeleted, false)))
          .orderBy(asc(vaultFiles.currentSeq))
          .limit(limit + 1)
          .offset(offset);

        const hasMore = rows.length > limit;
        const page = rows.slice(0, limit);

        const entries = [];
        for (const f of page) {
          const [rev] = await db
            .select({ chunkManifest: fileRevisions.chunkManifest })
            .from(fileRevisions)
            .where(
              and(
                eq(fileRevisions.vaultId, vaultId),
                eq(fileRevisions.fileId, f.id),
                eq(fileRevisions.revision, f.currentRevision),
              ),
            )
            .limit(1);
          entries.push({
            file: mapVaultFile(f),
            chunks: rev?.chunkManifest ?? [],
          });
        }

        return {
          entries,
          latestSeq: Number(vaultRow?.currentSeq ?? 0),
          hasMore,
        };
      },

      async getChangesSince(vaultId, sinceSeq, limit) {
        const [vaultRow] = await db
          .select({ currentSeq: vaults.currentSeq })
          .from(vaults)
          .where(eq(vaults.id, vaultId))
          .limit(1);

        const rows = await db
          .select()
          .from(fileRevisions)
          .where(and(eq(fileRevisions.vaultId, vaultId), gt(fileRevisions.seq, sinceSeq)))
          .orderBy(asc(fileRevisions.seq))
          .limit(limit + 1);

        const hasMore = rows.length > limit;
        return {
          changes: rows.slice(0, limit).map(mapFileRevision),
          latestSeq: Number(vaultRow?.currentSeq ?? 0),
          hasMore,
        };
      },

      async listTrash(vaultId) {
        const deletedFiles = await db
          .select()
          .from(vaultFiles)
          .where(and(eq(vaultFiles.vaultId, vaultId), eq(vaultFiles.isDeleted, true)))
          .orderBy(desc(vaultFiles.deletedAt));

        const results = [];
        for (const f of deletedFiles) {
          const [lastActive] = await db
            .select()
            .from(fileRevisions)
            .where(
              and(
                eq(fileRevisions.vaultId, vaultId),
                eq(fileRevisions.fileId, f.id),
                eq(fileRevisions.isDeleted, false),
              ),
            )
            .orderBy(desc(fileRevisions.revision))
            .limit(1);
          results.push({
            file: mapVaultFile(f),
            lastNonDeletedRevision: lastActive ? mapFileRevision(lastActive) : null,
          });
        }
        return results;
      },

      async listFileRevisions(vaultId, fileId) {
        const rows = await db
          .select()
          .from(fileRevisions)
          .where(and(eq(fileRevisions.vaultId, vaultId), eq(fileRevisions.fileId, fileId)))
          .orderBy(desc(fileRevisions.revision));
        return rows.map(mapFileRevision);
      },

      async findFileRevision(vaultId, fileId, revision) {
        const [row] = await db
          .select()
          .from(fileRevisions)
          .where(
            and(
              eq(fileRevisions.vaultId, vaultId),
              eq(fileRevisions.fileId, fileId),
              eq(fileRevisions.revision, revision),
            ),
          )
          .limit(1);
        return row ? mapFileRevision(row) : null;
      },

      async findLatestNonDeletedRevision(vaultId, fileId) {
        const [row] = await db
          .select()
          .from(fileRevisions)
          .where(
            and(
              eq(fileRevisions.vaultId, vaultId),
              eq(fileRevisions.fileId, fileId),
              eq(fileRevisions.isDeleted, false),
            ),
          )
          .orderBy(desc(fileRevisions.revision))
          .limit(1);
        return row ? mapFileRevision(row) : null;
      },

      async findFile(vaultId, fileId) {
        const [row] = await db
          .select()
          .from(vaultFiles)
          .where(and(eq(vaultFiles.vaultId, vaultId), eq(vaultFiles.id, fileId)))
          .limit(1);
        return row ? mapVaultFile(row) : null;
      },

      async updateDeviceSyncCursor(vaultId, deviceId, seq) {
        await db
          .update(vaultDevices)
          .set({ lastSyncedSeq: seq, lastSyncedAt: new Date() })
          .where(and(eq(vaultDevices.vaultId, vaultId), eq(vaultDevices.deviceId, deviceId)));
      },

      async cleanupExpiredUploadsAndOrphanBlobs(now) {
        const expired = await db
          .delete(uploadSessions)
          .where(lt(uploadSessions.expiresAt, now))
          .returning({ id: uploadSessions.id });

        // Remove blobs pendentes antigos (> 2h) não commitados
        const pendingCutoff = new Date(now.getTime() - 2 * 60 * 60 * 1000);
        const orphanRows = await db
          .delete(blobs)
          .where(and(eq(blobs.status, 'pending'), lt(blobs.createdAt, pendingCutoff)))
          .returning({ storageKey: blobs.storageKey });

        return {
          expiredSessions: expired.length,
          orphanBlobKeys: orphanRows.map((r) => r.storageKey),
        };
      },
    },
  };
}
