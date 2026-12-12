import { z } from 'zod';
import { ENTRY_TYPES, PLATFORMS } from './constants.js';

export const uuidSchema = z.string().uuid();

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email('E-mail inválido.')
  .max(254);

export const accountPasswordSchema = z
  .string()
  .min(10, 'A senha da conta deve ter pelo menos 10 caracteres.')
  .max(256);

export const deviceNameSchema = z.string().trim().min(1).max(100);
export const platformSchema = z.enum(PLATFORMS);
export const entryTypeSchema = z.enum(ENTRY_TYPES);

export const kdfParamsSchema = z.object({
  algorithm: z.literal('argon2id'),
  memoryKiB: z.number().int().min(16384).max(524288),
  iterations: z.number().int().min(1).max(20),
  parallelism: z.number().int().min(1).max(8),
  hashLength: z.literal(32),
});

export type KdfParams = z.infer<typeof kdfParamsSchema>;

export const chunkManifestEntrySchema = z.object({
  index: z.number().int().min(0),
  blobId: uuidSchema,
  encryptedSize: z.number().int().min(1),
  ciphertextSha256: z.string().regex(/^[a-f0-9]{64}$/),
});

export type ChunkManifestEntry = z.infer<typeof chunkManifestEntrySchema>;

export const apiErrorResponseSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});

export type ApiErrorResponse = z.infer<typeof apiErrorResponseSchema>;
