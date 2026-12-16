import type { ChunkManifestEntry, EntryType, KdfParams, Platform } from '@vaultbridge/shared';

export interface UserRecord {
  id: string;
  email: string;
  passwordHash: string;
  role: 'admin' | 'user';
  isActive: boolean;
  storageQuotaBytes: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface InviteCodeRecord {
  id: string;
  codeHash: string;
  createdByUserId: string | null;
  usedByUserId: string | null;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
}

export interface DeviceRecord {
  id: string;
  userId: string;
  name: string;
  platform: Platform;
  appVersion: string;
  lastSeenAt: Date;
  revokedAt: Date | null;
  createdAt: Date;
}

export interface RefreshTokenRecord {
  id: string;
  userId: string;
  deviceId: string;
  tokenHash: string;
  familyId: string;
  replacedById: string | null;
  expiresAt: Date;
  revokedAt: Date | null;
  createdAt: Date;
}

export interface VaultRecord {
  id: string;
  ownerUserId: string;
  displayName: string | null;
  encryptedName: Buffer;
  vaultSalt: Buffer;
  kdfParams: KdfParams;
  wrappedVmk: Buffer;
  recoveryWrappedVmk: Buffer | null;
  keyVersion: number;
  currentSeq: number;
  retentionDays: number;
  maxRevisionsPerFile: number;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

export interface VaultDeviceRecord {
  vaultId: string;
  deviceId: string;
  lastSyncedSeq: number;
  linkedAt: Date;
  lastSyncedAt: Date | null;
}

export interface VaultStats {
  deviceCount: number;
  fileCount: number;
  totalEncryptedBytes: number;
}

export interface AuditLogInput {
  userId?: string | null;
  deviceId?: string | null;
  eventType: string;
  ipAddress?: string | null;
  metadata?: Record<string, unknown>;
}

export interface VaultFileRecord {
  id: string;
  vaultId: string;
  entryType: EntryType;
  pathHmac: Buffer;
  currentRevision: number;
  currentSeq: number;
  encryptedMetadata: Buffer;
  totalEncryptedSize: number;
  isDeleted: boolean;
  deletedAt: Date | null;
  retentionUntil: Date | null;
  updatedByDeviceId: string | null;
  updatedAt: Date;
}

export interface FileRevisionRecord {
  id: string;
  vaultId: string;
  fileId: string;
  revision: number;
  seq: number;
  entryType: EntryType;
  pathHmac: Buffer;
  encryptedMetadata: Buffer;
  chunkManifest: ChunkManifestEntry[];
  isDeleted: boolean;
  deviceId: string | null;
  idempotencyKey: string;
  createdAt: Date;
}

export interface BlobRecord {
  id: string;
  vaultId: string;
  storageKey: string;
  encryptedSize: number;
  ciphertextSha256: string;
  status: 'pending' | 'committed' | 'orphaned';
  createdAt: Date;
}

export interface UploadSessionRecord {
  id: string;
  vaultId: string;
  userId: string;
  deviceId: string;
  fileId: string;
  totalChunks: number;
  receivedChunks: Record<string, ChunkManifestEntry>;
  expiresAt: Date;
  createdAt: Date;
}

export type CommitResult =
  | { status: 'committed'; revision: FileRevisionRecord }
  | { status: 'idempotent_replay'; revision: FileRevisionRecord }
  | { status: 'revision_conflict'; currentRevision: number; currentSeq: number }
  | { status: 'path_conflict'; conflictingFileId: string };

export interface ServerRepositories {
  users: {
    findByEmail(email: string): Promise<UserRecord | null>;
    findById(id: string): Promise<UserRecord | null>;
    countAll(): Promise<number>;
    create(input: {
      email: string;
      passwordHash: string;
      role: 'admin' | 'user';
      storageQuotaBytes: number;
    }): Promise<UserRecord>;
  };

  invites: {
    findValidByHash(codeHash: string, now: Date): Promise<InviteCodeRecord | null>;
    create(input: {
      codeHash: string;
      createdByUserId?: string | null;
      expiresAt: Date;
    }): Promise<InviteCodeRecord>;
    markUsed(inviteId: string, usedByUserId: string): Promise<boolean>;
  };

  devices: {
    findByIdForUser(deviceId: string, userId: string): Promise<DeviceRecord | null>;
    findById(deviceId: string): Promise<DeviceRecord | null>;
    listByUser(userId: string): Promise<DeviceRecord[]>;
    create(input: {
      userId: string;
      name: string;
      platform: Platform;
      appVersion: string;
    }): Promise<DeviceRecord>;
    touch(deviceId: string, update?: { name?: string; appVersion?: string }): Promise<DeviceRecord | null>;
    renameForUser(deviceId: string, userId: string, name: string): Promise<DeviceRecord | null>;
    revokeForUser(deviceId: string, userId: string): Promise<DeviceRecord | null>;
    deleteRevokedForUser(deviceId: string, userId: string): Promise<boolean>;
  };

  refreshTokens: {
    create(input: {
      userId: string;
      deviceId: string;
      tokenHash: string;
      familyId: string;
      expiresAt: Date;
    }): Promise<RefreshTokenRecord>;
    findByHash(tokenHash: string): Promise<RefreshTokenRecord | null>;
    rotate(oldTokenId: string, nextInput: {
      userId: string;
      deviceId: string;
      tokenHash: string;
      familyId: string;
      expiresAt: Date;
    }): Promise<RefreshTokenRecord>;
    revokeFamily(familyId: string): Promise<void>;
    revokeByDevice(deviceId: string): Promise<string[]>;
  };

  vaults: {
    listByOwner(ownerUserId: string): Promise<Array<VaultRecord & { stats: VaultStats }>>;
    findByIdForOwner(vaultId: string, ownerUserId: string): Promise<VaultRecord | null>;
    create(input: {
      id?: string;
      ownerUserId: string;
      displayName?: string | null;
      encryptedName: Buffer;
      vaultSalt: Buffer;
      kdfParams: KdfParams;
      wrappedVmk: Buffer;
      recoveryWrappedVmk?: Buffer | null;
      retentionDays: number;
      maxRevisionsPerFile: number;
    }): Promise<VaultRecord>;
    updateForOwner(
      vaultId: string,
      ownerUserId: string,
      patch: {
        displayName?: string | null;
        encryptedName?: Buffer;
        retentionDays?: number;
        maxRevisionsPerFile?: number;
      },
    ): Promise<VaultRecord | null>;
    softDeleteForOwner(vaultId: string, ownerUserId: string): Promise<boolean>;
    linkDevice(vaultId: string, deviceId: string): Promise<VaultDeviceRecord>;
    unlinkDevice(vaultId: string, deviceId: string): Promise<boolean>;
    listDevicesForVault(vaultId: string): Promise<Array<DeviceRecord & { lastSyncedSeq: number; linkedAt: Date; lastSyncedAt: Date | null }>>;
    getStats(vaultId: string): Promise<VaultStats>;
  };

  auditLogs: {
    record(entry: AuditLogInput): Promise<void>;
  };

  sync: {
    getUserTotalEncryptedBytes(userId: string): Promise<number>;
    createUploadSession(input: {
      vaultId: string;
      userId: string;
      deviceId: string;
      fileId: string;
      totalChunks: number;
      expiresAt: Date;
    }): Promise<UploadSessionRecord>;
    findUploadSessionForOwner(
      uploadId: string,
      vaultId: string,
      userId: string,
    ): Promise<UploadSessionRecord | null>;
    recordUploadedChunk(input: {
      uploadId: string;
      vaultId: string;
      chunkIndex: number;
      blobId: string;
      storageKey: string;
      encryptedSize: number;
      ciphertextSha256: string;
    }): Promise<ChunkManifestEntry>;
    deleteUploadSession(uploadId: string): Promise<void>;
    findBlobForVault(blobId: string, vaultId: string): Promise<BlobRecord | null>;
    commitFileRevision(input: {
      vaultId: string;
      fileId: string;
      deviceId: string;
      entryType: EntryType;
      expectedBaseRevision: number;
      idempotencyKey: string;
      pathHmac: Buffer;
      encryptedMetadata: Buffer;
      chunks: ChunkManifestEntry[];
      isDeleted: boolean;
      retentionUntil: Date | null;
    }): Promise<CommitResult>;
    getManifest(
      vaultId: string,
      limit: number,
      offset: number,
    ): Promise<{ entries: Array<{ file: VaultFileRecord; chunks: ChunkManifestEntry[] }>; latestSeq: number; hasMore: boolean }>;
    getChangesSince(
      vaultId: string,
      sinceSeq: number,
      limit: number,
    ): Promise<{ changes: FileRevisionRecord[]; latestSeq: number; hasMore: boolean }>;
    listTrash(vaultId: string): Promise<Array<{ file: VaultFileRecord; lastNonDeletedRevision: FileRevisionRecord | null }>>;
    listFileRevisions(vaultId: string, fileId: string): Promise<FileRevisionRecord[]>;
    findFileRevision(vaultId: string, fileId: string, revision: number): Promise<FileRevisionRecord | null>;
    findLatestNonDeletedRevision(vaultId: string, fileId: string): Promise<FileRevisionRecord | null>;
    findFile(vaultId: string, fileId: string): Promise<VaultFileRecord | null>;
    updateDeviceSyncCursor(vaultId: string, deviceId: string, seq: number): Promise<void>;
    cleanupExpiredUploadsAndOrphanBlobs(now: Date): Promise<{ expiredSessions: number; orphanBlobKeys: string[] }>;
  };
}
