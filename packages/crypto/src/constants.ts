import type { KdfParams } from '@vaultbridge/shared';

export const CRYPTO_ENVELOPE_MAGIC = new Uint8Array([0x56, 0x42, 0x30, 0x31]); // "VB01"
export const CRYPTO_ENVELOPE_ALG_AES_256_GCM = 0x01;
export const CHUNK_SALT_LENGTH = 32;
export const AES_GCM_IV_LENGTH = 12;
export const AES_GCM_TAG_LENGTH = 16;
export const ENVELOPE_HEADER_LENGTH =
  CRYPTO_ENVELOPE_MAGIC.length + 1 + CHUNK_SALT_LENGTH + AES_GCM_IV_LENGTH; // 49 bytes

export const DEFAULT_CLIENT_KDF_PARAMS: KdfParams = {
  algorithm: 'argon2id',
  memoryKiB: 65536, // 64 MiB — seguro e viável em Android/iOS
  iterations: 3,
  parallelism: 1,
  hashLength: 32,
};

export const HKDF_INFO = {
  CONTENT: 'vaultbridge:v1:content',
  METADATA: 'vaultbridge:v1:metadata',
  PATH_HMAC: 'vaultbridge:v1:path-hmac',
  CHUNK: 'vaultbridge:v1:chunk',
  RECOVERY: 'vaultbridge:v1:recovery',
} as const;
