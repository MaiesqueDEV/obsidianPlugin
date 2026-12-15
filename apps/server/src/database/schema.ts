import {
  bigint,
  boolean,
  char,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type { ChunkManifestEntry, KdfParams } from '@vaultbridge/shared';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return 'bytea';
  },
});

export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  role: text('role').notNull().default('user'),
  isActive: boolean('is_active').notNull().default(true),
  storageQuotaBytes: bigint('storage_quota_bytes', { mode: 'number' })
    .notNull()
    .default(5_368_709_120),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const inviteCodes = pgTable('invite_codes', {
  id: uuid('id').defaultRandom().primaryKey(),
  codeHash: char('code_hash', { length: 64 }).notNull().unique(),
  createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  usedByUserId: uuid('used_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const devices = pgTable(
  'devices',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    platform: text('platform').notNull(),
    appVersion: text('app_version').notNull().default('0.1.0'),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('idx_devices_user_id').on(table.userId)],
);

export const refreshTokens = pgTable(
  'refresh_tokens',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    deviceId: uuid('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    tokenHash: char('token_hash', { length: 64 }).notNull().unique(),
    familyId: uuid('family_id').notNull(),
    replacedById: uuid('replaced_by_id'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_refresh_tokens_family_id').on(table.familyId),
    index('idx_refresh_tokens_device_id').on(table.deviceId),
  ],
);

export const vaults = pgTable(
  'vaults',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    ownerUserId: uuid('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    displayName: text('display_name'),
    encryptedName: bytea('encrypted_name').notNull(),
    vaultSalt: bytea('vault_salt').notNull(),
    kdfParams: jsonb('kdf_params').$type<KdfParams>().notNull(),
    wrappedVmk: bytea('wrapped_vmk').notNull(),
    recoveryWrappedVmk: bytea('recovery_wrapped_vmk'),
    keyVersion: integer('key_version').notNull().default(1),
    currentSeq: bigint('current_seq', { mode: 'number' }).notNull().default(0),
    retentionDays: integer('retention_days').notNull().default(30),
    maxRevisionsPerFile: integer('max_revisions_per_file').notNull().default(20),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [index('idx_vaults_owner_user_id').on(table.ownerUserId)],
);

export const vaultDevices = pgTable(
  'vault_devices',
  {
    vaultId: uuid('vault_id')
      .notNull()
      .references(() => vaults.id, { onDelete: 'cascade' }),
    deviceId: uuid('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    lastSyncedSeq: bigint('last_synced_seq', { mode: 'number' }).notNull().default(0),
    linkedAt: timestamp('linked_at', { withTimezone: true }).notNull().defaultNow(),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
  },
  (table) => [primaryKey({ columns: [table.vaultId, table.deviceId] })],
);

export const vaultFiles = pgTable(
  'vault_files',
  {
    id: uuid('id').primaryKey(),
    vaultId: uuid('vault_id')
      .notNull()
      .references(() => vaults.id, { onDelete: 'cascade' }),
    entryType: text('entry_type').notNull().default('file'),
    pathHmac: bytea('path_hmac').notNull(),
    currentRevision: integer('current_revision').notNull().default(1),
    currentSeq: bigint('current_seq', { mode: 'number' }).notNull(),
    encryptedMetadata: bytea('encrypted_metadata').notNull(),
    totalEncryptedSize: bigint('total_encrypted_size', { mode: 'number' }).notNull().default(0),
    isDeleted: boolean('is_deleted').notNull().default(false),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    retentionUntil: timestamp('retention_until', { withTimezone: true }),
    updatedByDeviceId: uuid('updated_by_device_id').references(() => devices.id, {
      onDelete: 'set null',
    }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_vault_files_active_path_hmac')
      .on(table.vaultId, table.pathHmac)
      .where(sql`${table.isDeleted} = false`),
    index('idx_vault_files_vault_seq').on(table.vaultId, table.currentSeq),
  ],
);

export const fileRevisions = pgTable(
  'file_revisions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    vaultId: uuid('vault_id')
      .notNull()
      .references(() => vaults.id, { onDelete: 'cascade' }),
    fileId: uuid('file_id')
      .notNull()
      .references(() => vaultFiles.id, { onDelete: 'cascade' }),
    revision: integer('revision').notNull(),
    seq: bigint('seq', { mode: 'number' }).notNull(),
    entryType: text('entry_type').notNull().default('file'),
    pathHmac: bytea('path_hmac').notNull(),
    encryptedMetadata: bytea('encrypted_metadata').notNull(),
    chunkManifest: jsonb('chunk_manifest').$type<ChunkManifestEntry[]>().notNull().default([]),
    isDeleted: boolean('is_deleted').notNull().default(false),
    deviceId: uuid('device_id').references(() => devices.id, { onDelete: 'set null' }),
    idempotencyKey: uuid('idempotency_key').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_file_revisions_vault_file_rev').on(table.vaultId, table.fileId, table.revision),
    uniqueIndex('uq_file_revisions_idempotency').on(table.vaultId, table.fileId, table.idempotencyKey),
    index('idx_file_revisions_vault_seq').on(table.vaultId, table.seq),
  ],
);

export const blobs = pgTable(
  'blobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    vaultId: uuid('vault_id')
      .notNull()
      .references(() => vaults.id, { onDelete: 'cascade' }),
    storageKey: text('storage_key').notNull().unique(),
    encryptedSize: bigint('encrypted_size', { mode: 'number' }).notNull(),
    ciphertextSha256: char('ciphertext_sha256', { length: 64 }).notNull(),
    status: text('status').notNull().default('pending'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('idx_blobs_vault_status').on(table.vaultId, table.status)],
);

export const uploadSessions = pgTable(
  'upload_sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    vaultId: uuid('vault_id')
      .notNull()
      .references(() => vaults.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    deviceId: uuid('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    fileId: uuid('file_id').notNull(),
    totalChunks: integer('total_chunks').notNull(),
    receivedChunks: jsonb('received_chunks')
      .$type<Record<string, ChunkManifestEntry>>()
      .notNull()
      .default({}),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('idx_upload_sessions_expires_at').on(table.expiresAt)],
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    deviceId: uuid('device_id').references(() => devices.id, { onDelete: 'set null' }),
    eventType: text('event_type').notNull(),
    ipAddress: text('ip_address'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_audit_logs_user_created').on(table.userId, table.createdAt),
    index('idx_audit_logs_event_type').on(table.eventType),
  ],
);
