import { argon2id } from '@noble/hashes/argon2';
import type { KdfParams } from '@vaultbridge/shared';
import {
  AES_GCM_IV_LENGTH,
  CRYPTO_ENVELOPE_ALG_AES_256_GCM,
  CRYPTO_ENVELOPE_MAGIC,
  DEFAULT_CLIENT_KDF_PARAMS,
  ENVELOPE_HEADER_LENGTH,
  HKDF_INFO,
} from './constants.js';
import {
  base64ToBytes,
  bytesToBase64,
  concatBytes,
  getWebCrypto,
  randomBytes,
  utf8ToBytes,
} from './encoding.js';

export class CryptoAuthenticationError extends Error {
  constructor(message = 'Falha na autenticação criptográfica (chave incorreta ou dados adulterados).') {
    super(message);
    this.name = 'CryptoAuthenticationError';
  }
}

export function zeroize(bytes: Uint8Array): void {
  bytes.fill(0);
}

/**
 * Converte Uint8Array em ArrayBuffer isolado para compatibilidade estrita com Web Crypto API.
 */
export function toBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/**
 * Deriva uma KEK de 256 bits a partir de uma senha usando Argon2id (@noble/hashes, pure TS).
 * Funciona de forma idêntica em Desktop (Electron), Android WebView, iOS WKWebView e Node.js.
 */
export function deriveKekBytesFromPassphrase(
  passphrase: string,
  salt: Uint8Array,
  params: KdfParams = DEFAULT_CLIENT_KDF_PARAMS,
): Uint8Array {
  if (!passphrase || passphrase.length === 0) {
    throw new Error('A senha de criptografia não pode ser vazia.');
  }
  if (salt.byteLength < 16) {
    throw new Error('Salt criptográfico deve ter pelo menos 16 bytes.');
  }

  return argon2id(utf8ToBytes(passphrase), salt, {
    m: params.memoryKiB,
    t: params.iterations,
    p: params.parallelism,
    dkLen: params.hashLength,
  });
}

const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // Base32 sem ambiguidades (0/O, 1/I)

/**
 * Formata 32 bytes (256 bits) em uma Chave de Recuperação legível (grupos separados por hífen).
 */
export function formatRecoveryKey(rawKey: Uint8Array): string {
  if (rawKey.byteLength !== 32) {
    throw new Error('Recovery key deve ter exatamente 32 bytes (256 bits).');
  }
  let bits = 0;
  let value = 0;
  let chars = '';

  for (const byte of rawKey) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      chars += RECOVERY_ALPHABET[(value >>> bits) & 31] ?? '';
    }
  }
  if (bits > 0) {
    chars += RECOVERY_ALPHABET[(value << (5 - bits)) & 31] ?? '';
  }

  const groups: string[] = [];
  for (let i = 0; i < chars.length; i += 4) {
    groups.push(chars.slice(i, i + 4));
  }
  return `VB-${groups.join('-')}`;
}

export function parseRecoveryKey(formatted: string): Uint8Array {
  const cleaned = formatted.trim().toUpperCase().replace(/^VB-/, '').replace(/[-\s]/g, '');
  if (cleaned.length !== 52) {
    throw new Error('Formato de Chave de Recuperação inválido.');
  }

  let bits = 0;
  let value = 0;
  const out: number[] = [];

  for (const ch of cleaned) {
    const idx = RECOVERY_ALPHABET.indexOf(ch);
    if (idx === -1) {
      throw new Error('Chave de Recuperação contém caracteres inválidos.');
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 0xff);
    }
  }

  if (out.length !== 32) {
    throw new Error('Tamanho decodificado da Chave de Recuperação inválido.');
  }

  return new Uint8Array(out);
}

export function generateRecoveryKeyBytes(): Uint8Array {
  return randomBytes(32);
}

async function importAesGcmKey(rawBytes: Uint8Array, extractable = false): Promise<CryptoKey> {
  return getWebCrypto().subtle.importKey(
    'raw',
    toBuffer(rawBytes),
    { name: 'AES-GCM', length: 256 },
    extractable,
    ['encrypt', 'decrypt'],
  );
}

async function deriveRecoveryKek(recoveryKeyBytes: Uint8Array, vaultSalt: Uint8Array): Promise<CryptoKey> {
  const subtle = getWebCrypto().subtle;
  const baseKey = await subtle.importKey('raw', toBuffer(recoveryKeyBytes), 'HKDF', false, ['deriveKey']);
  return subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: toBuffer(vaultSalt),
      info: toBuffer(utf8ToBytes(HKDF_INFO.RECOVERY)),
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function wrapRawKeyWithAesGcm(
  wrappingKey: CryptoKey,
  targetRawKey: Uint8Array,
  aad: Uint8Array,
): Promise<Uint8Array> {
  const iv = randomBytes(AES_GCM_IV_LENGTH);
  const cipherBuf = await getWebCrypto().subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: toBuffer(iv),
      additionalData: toBuffer(aad),
    },
    wrappingKey,
    toBuffer(targetRawKey),
  );
  // Formato do wrapped key: [magic "VB01" (4B)] [alg 0x01 (1B)] [iv (12B)] [ciphertext+tag]
  return concatBytes(
    CRYPTO_ENVELOPE_MAGIC,
    new Uint8Array([CRYPTO_ENVELOPE_ALG_AES_256_GCM]),
    iv,
    new Uint8Array(cipherBuf),
  );
}

async function unwrapRawKeyWithAesGcm(
  wrappingKey: CryptoKey,
  wrapped: Uint8Array,
  aad: Uint8Array,
): Promise<Uint8Array> {
  const headerLen = CRYPTO_ENVELOPE_MAGIC.length + 1 + AES_GCM_IV_LENGTH;
  if (wrapped.byteLength < headerLen + 16) {
    throw new CryptoAuthenticationError('Envelope de chave inválido ou truncado.');
  }
  for (let i = 0; i < CRYPTO_ENVELOPE_MAGIC.length; i++) {
    if (wrapped[i] !== CRYPTO_ENVELOPE_MAGIC[i]) {
      throw new CryptoAuthenticationError('Cabeçalho mágico de chave inválido.');
    }
  }
  if (wrapped[CRYPTO_ENVELOPE_MAGIC.length] !== CRYPTO_ENVELOPE_ALG_AES_256_GCM) {
    throw new CryptoAuthenticationError('Algoritmo de envelope não suportado.');
  }

  const iv = wrapped.subarray(CRYPTO_ENVELOPE_MAGIC.length + 1, headerLen);
  const ciphertext = wrapped.subarray(headerLen);

  try {
    const plainBuf = await getWebCrypto().subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toBuffer(iv),
        additionalData: toBuffer(aad),
      },
      wrappingKey,
      toBuffer(ciphertext),
    );
    return new Uint8Array(plainBuf);
  } catch {
    throw new CryptoAuthenticationError('Senha de criptografia ou Chave de Recuperação incorreta.');
  }
}

export interface VaultKeyCreationBundle {
  vaultSalt: Uint8Array;
  kdfParams: KdfParams;
  wrappedVmk: Uint8Array;
  recoveryWrappedVmk: Uint8Array;
  recoveryKeyFormatted: string;
  vmkRaw: Uint8Array;
}

/**
 * Cria uma nova VMK (Vault Master Key) aleatória de 256 bits e a embrulha tanto
 * com a senha do usuário (via Argon2id) quanto com uma Chave de Recuperação offline.
 * IMPORTANTE: chame `zeroize(bundle.vmkRaw)` assim que construir o `VaultKeyring`.
 */
export async function createVaultKeyBundle(
  vaultId: string,
  passphrase: string,
  kdfParams: KdfParams = DEFAULT_CLIENT_KDF_PARAMS,
): Promise<VaultKeyCreationBundle> {
  const vaultSalt = randomBytes(32);
  const vmkRaw = randomBytes(32);
  const recoveryKeyRaw = generateRecoveryKeyBytes();
  const recoveryKeyFormatted = formatRecoveryKey(recoveryKeyRaw);

  const kekBytes = deriveKekBytesFromPassphrase(passphrase, vaultSalt, kdfParams);
  try {
    const kek = await importAesGcmKey(kekBytes, false);
    const recoveryKek = await deriveRecoveryKek(recoveryKeyRaw, vaultSalt);

    const wrappedVmk = await wrapRawKeyWithAesGcm(
      kek,
      vmkRaw,
      utf8ToBytes(`VB01|vmk-wrap|${vaultId}`),
    );
    const recoveryWrappedVmk = await wrapRawKeyWithAesGcm(
      recoveryKek,
      vmkRaw,
      utf8ToBytes(`VB01|recovery-wrap|${vaultId}`),
    );

    return {
      vaultSalt,
      kdfParams,
      wrappedVmk,
      recoveryWrappedVmk,
      recoveryKeyFormatted,
      vmkRaw,
    };
  } finally {
    zeroize(kekBytes);
    zeroize(recoveryKeyRaw);
  }
}

export async function unwrapVaultMasterKey(
  vaultId: string,
  wrappedVmk: Uint8Array,
  vaultSalt: Uint8Array,
  kdfParams: KdfParams,
  passphrase: string,
): Promise<Uint8Array> {
  const kekBytes = deriveKekBytesFromPassphrase(passphrase, vaultSalt, kdfParams);
  try {
    const kek = await importAesGcmKey(kekBytes, false);
    return await unwrapRawKeyWithAesGcm(
      kek,
      wrappedVmk,
      utf8ToBytes(`VB01|vmk-wrap|${vaultId}`),
    );
  } finally {
    zeroize(kekBytes);
  }
}

export async function unwrapVaultMasterKeyWithRecoveryKey(
  vaultId: string,
  recoveryWrappedVmk: Uint8Array,
  vaultSalt: Uint8Array,
  recoveryKeyFormatted: string,
): Promise<Uint8Array> {
  const recoveryKeyRaw = parseRecoveryKey(recoveryKeyFormatted);
  try {
    const recoveryKek = await deriveRecoveryKek(recoveryKeyRaw, vaultSalt);
    return await unwrapRawKeyWithAesGcm(
      recoveryKek,
      recoveryWrappedVmk,
      utf8ToBytes(`VB01|recovery-wrap|${vaultId}`),
    );
  } finally {
    zeroize(recoveryKeyRaw);
  }
}

export function serializeBytesBase64(bytes: Uint8Array): string {
  return bytesToBase64(bytes);
}

export function deserializeBytesBase64(value: string): Uint8Array {
  return base64ToBytes(value);
}

export { ENVELOPE_HEADER_LENGTH };
