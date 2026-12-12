import { z } from 'zod';
import {
  chunkManifestEntrySchema,
  entryTypeSchema,
  uuidSchema,
} from './schemas.js';

const base64Required = z
  .string()
  .min(1)
  .max(131072)
  .regex(/^[A-Za-z0-9+/=]+$/, 'Base64 inválido.');

export const hexSha256Schema = z.string().regex(/^[a-f0-9]{64}$/i, 'SHA-256 hexadecimal inválido.');

export const initUploadRequestSchema = z.object({
  fileId: uuidSchema,
  totalChunks: z.number().int().min(0).max(512),
  totalEncryptedSize: z.number().int().min(0),
});

export const commitFileRequestSchema = z.object({
  expectedBaseRevision: z.number().int().min(0),
  idempotencyKey: uuidSchema,
  entryType: entryTypeSchema.default('file'),
  pathHmacHex: hexSha256Schema,
  encryptedMetadataBase64: base64Required,
  uploadSessionId: uuidSchema.optional(),
  reuseChunkManifest: z.array(chunkManifestEntrySchema).max(512).optional(),
});

export const deleteFileRequestSchema = z.object({
  expectedBaseRevision: z.number().int().min(1),
  idempotencyKey: uuidSchema,
  encryptedMetadataBase64: base64Required,
});

export const restoreFileRequestSchema = z.object({
  targetRevision: z.number().int().min(1).optional(),
  idempotencyKey: uuidSchema,
  pathHmacHex: hexSha256Schema,
  encryptedMetadataBase64: base64Required,
});

export const changesQuerySchema = z.object({
  sinceSeq: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

export const manifestQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(1000).default(500),
  offset: z.coerce.number().int().min(0).default(0),
});

export type InitUploadRequest = z.infer<typeof initUploadRequestSchema>;
export type CommitFileRequest = z.infer<typeof commitFileRequestSchema>;
export type DeleteFileRequest = z.infer<typeof deleteFileRequestSchema>;
export type RestoreFileRequest = z.infer<typeof restoreFileRequestSchema>;
