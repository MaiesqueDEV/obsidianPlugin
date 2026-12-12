export const PROTOCOL_VERSION = 1 as const;

export const DEFAULT_CHUNK_SIZE_BYTES = 2 * 1024 * 1024; // 2 MiB
export const MAX_CHUNK_SIZE_BYTES = 2_621_440; // ~2.5 MiB (includes encryption overhead)
export const MAX_PATH_LENGTH = 1024;

export const PLATFORMS = ['windows', 'linux', 'macos', 'android', 'ios'] as const;
export type Platform = (typeof PLATFORMS)[number];

export const ENTRY_TYPES = ['file', 'folder'] as const;
export type EntryType = (typeof ENTRY_TYPES)[number];

export const REGISTRATION_MODES = ['open', 'invite_only', 'disabled'] as const;
export type RegistrationMode = (typeof REGISTRATION_MODES)[number];

export const ERROR_CODES = {
  INVALID_INPUT: 'INVALID_INPUT',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  DEVICE_REVOKED: 'DEVICE_REVOKED',
  TOKEN_REUSE_DETECTED: 'TOKEN_REUSE_DETECTED',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  PATH_CONFLICT: 'PATH_CONFLICT',
  RATE_LIMITED: 'RATE_LIMITED',
  QUOTA_EXCEEDED: 'QUOTA_EXCEEDED',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  INTEGRITY_ERROR: 'INTEGRITY_ERROR',
  REGISTRATION_DISABLED: 'REGISTRATION_DISABLED',
  INVALID_INVITE: 'INVALID_INVITE',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];
