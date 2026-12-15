import { z } from 'zod';
import {
  accountPasswordSchema,
  deviceNameSchema,
  emailSchema,
  kdfParamsSchema,
  platformSchema,
  uuidSchema,
} from './schemas.js';

const base64StringSchema = z
  .string()
  .min(1)
  .max(65536)
  .regex(/^[A-Za-z0-9+/=]+$/, 'Formato Base64 inválido.');

export const registerRequestSchema = z.object({
  email: emailSchema,
  password: accountPasswordSchema,
  deviceName: deviceNameSchema,
  platform: platformSchema,
  appVersion: z.string().trim().min(1).max(32).default('0.1.0'),
  inviteCode: z.string().trim().min(8).max(128).optional(),
});

export const loginRequestSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(256),
  deviceId: uuidSchema.optional(),
  deviceName: deviceNameSchema,
  platform: platformSchema,
  appVersion: z.string().trim().min(1).max(32).default('0.1.0'),
});

export const refreshRequestSchema = z.object({
  refreshToken: z.string().min(32).max(256),
});

export const authTokensResponseSchema = z.object({
  accessToken: z.string(),
  accessTokenExpiresIn: z.number().int().positive(),
  refreshToken: z.string(),
  user: z.object({
    id: uuidSchema,
    email: emailSchema,
    role: z.enum(['admin', 'user']),
    storageQuotaBytes: z.number().int().nonnegative(),
  }),
  device: z.object({
    id: uuidSchema,
    name: z.string(),
    platform: platformSchema,
    appVersion: z.string(),
    createdAt: z.string(),
    lastSeenAt: z.string(),
  }),
});

export const updateDeviceRequestSchema = z.object({
  name: deviceNameSchema,
});

export const createVaultRequestSchema = z.object({
  vaultId: uuidSchema.optional(),
  displayName: z.string().trim().min(1).max(100).nullable().optional(),
  encryptedNameBase64: base64StringSchema,
  vaultSaltBase64: base64StringSchema,
  kdfParams: kdfParamsSchema,
  wrappedVmkBase64: base64StringSchema,
  recoveryWrappedVmkBase64: base64StringSchema.optional(),
  retentionDays: z.number().int().min(1).max(365).optional(),
  maxRevisionsPerFile: z.number().int().min(1).max(200).optional(),
});

export const updateVaultRequestSchema = z.object({
  displayName: z.string().trim().min(1).max(100).nullable().optional(),
  encryptedNameBase64: base64StringSchema.optional(),
  retentionDays: z.number().int().min(1).max(365).optional(),
  maxRevisionsPerFile: z.number().int().min(1).max(200).optional(),
});

export const linkVaultDeviceRequestSchema = z.object({
  deviceId: uuidSchema.optional(),
});

export type RegisterRequest = z.infer<typeof registerRequestSchema>;
export type LoginRequest = z.infer<typeof loginRequestSchema>;
export type RefreshRequest = z.infer<typeof refreshRequestSchema>;
export type AuthTokensResponse = z.infer<typeof authTokensResponseSchema>;
export type CreateVaultRequest = z.infer<typeof createVaultRequestSchema>;
export type UpdateVaultRequest = z.infer<typeof updateVaultRequestSchema>;
