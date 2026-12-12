import {
  AES_GCM_IV_LENGTH,
  AES_GCM_TAG_LENGTH,
  CHUNK_SALT_LENGTH,
  CRYPTO_ENVELOPE_ALG_AES_256_GCM,
  CRYPTO_ENVELOPE_MAGIC,
  ENVELOPE_HEADER_LENGTH,
  HKDF_INFO,
} from './constants.js';
import {
  bytesToUtf8,
  concatBytes,
  getWebCrypto,
  randomBytes,
  utf8ToBytes,
} from './encoding.js';
import { CryptoAuthenticationError, toBuffer, zeroize } from './kdf.js';

export interface ChunkAadContext {
  vaultId: string;
  fileId: string;
  chunkIndex: number;
  totalChunks: number;
}

export interface MetadataAadContext {
  vaultId: string;
  fileId: string;
  revision: number;
}

export interface StoredVaultCryptoKeys {
  vaultId: string;
  contentBaseKey: CryptoKey;
  metadataBaseKey: CryptoKey;
  pathHmacKey: CryptoKey;
}

function buildChunkAad(ctx: ChunkAadContext): Uint8Array {
  return utf8ToBytes(
    `VB01|chunk|${ctx.vaultId}|${ctx.fileId}|${ctx.chunkIndex}|${ctx.totalChunks}`,
  );
}

function buildMetadataAad(ctx: MetadataAadContext): Uint8Array {
  return utf8ToBytes(`VB01|meta|${ctx.vaultId}|${ctx.fileId}|${ctx.revision}`);
}

function buildVaultNameAad(vaultId: string): Uint8Array {
  return utf8ToBytes(`VB01|vault-name|${vaultId}`);
}

async function derivePerObjectAesKey(
  baseHkdfKey: CryptoKey,
  objectSalt: Uint8Array,
  info: string,
): Promise<CryptoKey> {
  return getWebCrypto().subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: toBuffer(objectSalt),
      info: toBuffer(utf8ToBytes(info)),
    },
    baseHkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function encryptEnvelope(
  baseHkdfKey: CryptoKey,
  info: string,
  plaintext: Uint8Array,
  aad: Uint8Array,
): Promise<Uint8Array> {
  const objectSalt = randomBytes(CHUNK_SALT_LENGTH);
  const iv = randomBytes(AES_GCM_IV_LENGTH);
  const aesKey = await derivePerObjectAesKey(baseHkdfKey, objectSalt, info);

  const cipherBuf = await getWebCrypto().subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: toBuffer(iv),
      additionalData: toBuffer(aad),
    },
    aesKey,
    toBuffer(plaintext),
  );

  return concatBytes(
    CRYPTO_ENVELOPE_MAGIC,
    new Uint8Array([CRYPTO_ENVELOPE_ALG_AES_256_GCM]),
    objectSalt,
    iv,
    new Uint8Array(cipherBuf),
  );
}

async function decryptEnvelope(
  baseHkdfKey: CryptoKey,
  info: string,
  envelope: Uint8Array,
  aad: Uint8Array,
): Promise<Uint8Array> {
  if (envelope.byteLength < ENVELOPE_HEADER_LENGTH + AES_GCM_TAG_LENGTH) {
    throw new CryptoAuthenticationError('Envelope criptográfico truncado ou inválido.');
  }

  for (let i = 0; i < CRYPTO_ENVELOPE_MAGIC.length; i++) {
    if (envelope[i] !== CRYPTO_ENVELOPE_MAGIC[i]) {
      throw new CryptoAuthenticationError('Magic bytes do envelope inválidos.');
    }
  }

  const algOffset = CRYPTO_ENVELOPE_MAGIC.length;
  if (envelope[algOffset] !== CRYPTO_ENVELOPE_ALG_AES_256_GCM) {
    throw new CryptoAuthenticationError('Versão ou algoritmo de envelope não suportado.');
  }

  const saltStart = algOffset + 1;
  const ivStart = saltStart + CHUNK_SALT_LENGTH;
  const cipherStart = ivStart + AES_GCM_IV_LENGTH;

  const objectSalt = envelope.subarray(saltStart, ivStart);
  const iv = envelope.subarray(ivStart, cipherStart);
  const ciphertext = envelope.subarray(cipherStart);

  const aesKey = await derivePerObjectAesKey(baseHkdfKey, objectSalt, info);

  try {
    const plainBuf = await getWebCrypto().subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toBuffer(iv),
        additionalData: toBuffer(aad),
      },
      aesKey,
      toBuffer(ciphertext),
    );
    return new Uint8Array(plainBuf);
  } catch {
    throw new CryptoAuthenticationError(
      'Falha na verificação de autenticidade (dados corrompidos, adulterados ou contexto AAD divergente).',
    );
  }
}

/**
 * Keyring de um cofre específico contendo APENAS chaves CryptoKey não-exportáveis (`extractable: false`).
 * Seguro para persistência direta em IndexedDB sem jamais gravar material bruto em texto puro.
 */
export class VaultKeyring {
  readonly vaultId: string;
  private contentBaseKey: CryptoKey | null;
  private metadataBaseKey: CryptoKey | null;
  private pathHmacKey: CryptoKey | null;

  private constructor(keys: StoredVaultCryptoKeys) {
    this.vaultId = keys.vaultId;
    this.contentBaseKey = keys.contentBaseKey;
    this.metadataBaseKey = keys.metadataBaseKey;
    this.pathHmacKey = keys.pathHmacKey;
  }

  /**
   * Deriva todas as subchaves não-exportáveis a partir da VMK bruta e zera o buffer `rawVmk` em seguida.
   */
  static async fromRawVmk(vaultId: string, rawVmk: Uint8Array): Promise<VaultKeyring> {
    if (rawVmk.byteLength !== 32) {
      throw new Error('VMK deve ter exatamente 32 bytes.');
    }

    const subtle = getWebCrypto().subtle;
    const vaultSalt = utf8ToBytes(vaultId);

    try {
      const rootHkdf = await subtle.importKey('raw', toBuffer(rawVmk), 'HKDF', false, [
        'deriveBits',
        'deriveKey',
      ]);

      const contentBits = new Uint8Array(
        await subtle.deriveBits(
          {
            name: 'HKDF',
            hash: 'SHA-256',
            salt: toBuffer(vaultSalt),
            info: toBuffer(utf8ToBytes(HKDF_INFO.CONTENT)),
          },
          rootHkdf,
          256,
        ),
      );
      const metadataBits = new Uint8Array(
        await subtle.deriveBits(
          {
            name: 'HKDF',
            hash: 'SHA-256',
            salt: toBuffer(vaultSalt),
            info: toBuffer(utf8ToBytes(HKDF_INFO.METADATA)),
          },
          rootHkdf,
          256,
        ),
      );

      let contentBaseKey: CryptoKey;
      let metadataBaseKey: CryptoKey;
      try {
        contentBaseKey = await subtle.importKey('raw', toBuffer(contentBits), 'HKDF', false, [
          'deriveKey',
        ]);
        metadataBaseKey = await subtle.importKey('raw', toBuffer(metadataBits), 'HKDF', false, [
          'deriveKey',
        ]);
      } finally {
        zeroize(contentBits);
        zeroize(metadataBits);
      }

      const pathHmacKey = await subtle.deriveKey(
        {
          name: 'HKDF',
          hash: 'SHA-256',
          salt: toBuffer(vaultSalt),
          info: toBuffer(utf8ToBytes(HKDF_INFO.PATH_HMAC)),
        },
        rootHkdf,
        { name: 'HMAC', hash: 'SHA-256', length: 256 },
        false,
        ['sign'],
      );

      return new VaultKeyring({
        vaultId,
        contentBaseKey,
        metadataBaseKey,
        pathHmacKey,
      });
    } finally {
      zeroize(rawVmk);
    }
  }

  static fromStoredKeys(keys: StoredVaultCryptoKeys): VaultKeyring {
    return new VaultKeyring(keys);
  }

  toStoredKeys(): StoredVaultCryptoKeys {
    if (!this.contentBaseKey || !this.metadataBaseKey || !this.pathHmacKey) {
      throw new Error('VaultKeyring já foi limpo da memória.');
    }
    return {
      vaultId: this.vaultId,
      contentBaseKey: this.contentBaseKey,
      metadataBaseKey: this.metadataBaseKey,
      pathHmacKey: this.pathHmacKey,
    };
  }

  clear(): void {
    this.contentBaseKey = null;
    this.metadataBaseKey = null;
    this.pathHmacKey = null;
  }

  private assertUnlocked(): {
    contentBaseKey: CryptoKey;
    metadataBaseKey: CryptoKey;
    pathHmacKey: CryptoKey;
  } {
    if (!this.contentBaseKey || !this.metadataBaseKey || !this.pathHmacKey) {
      throw new Error('Cofre bloqueado: chaves não disponíveis em memória.');
    }
    return {
      contentBaseKey: this.contentBaseKey,
      metadataBaseKey: this.metadataBaseKey,
      pathHmacKey: this.pathHmacKey,
    };
  }

  async encryptChunk(plaintext: Uint8Array, ctx: ChunkAadContext): Promise<Uint8Array> {
    if (ctx.vaultId !== this.vaultId) {
      throw new Error('Contexto de vaultId divergente da chave do cofre.');
    }
    const { contentBaseKey } = this.assertUnlocked();
    return encryptEnvelope(contentBaseKey, HKDF_INFO.CHUNK, plaintext, buildChunkAad(ctx));
  }

  async decryptChunk(envelope: Uint8Array, ctx: ChunkAadContext): Promise<Uint8Array> {
    if (ctx.vaultId !== this.vaultId) {
      throw new Error('Contexto de vaultId divergente da chave do cofre.');
    }
    const { contentBaseKey } = this.assertUnlocked();
    return decryptEnvelope(contentBaseKey, HKDF_INFO.CHUNK, envelope, buildChunkAad(ctx));
  }

  async encryptMetadata<T extends object>(metadata: T, ctx: MetadataAadContext): Promise<Uint8Array> {
    if (ctx.vaultId !== this.vaultId) {
      throw new Error('Contexto de vaultId divergente da chave do cofre.');
    }
    const { metadataBaseKey } = this.assertUnlocked();
    const jsonBytes = utf8ToBytes(JSON.stringify(metadata));
    return encryptEnvelope(metadataBaseKey, HKDF_INFO.METADATA, jsonBytes, buildMetadataAad(ctx));
  }

  async decryptMetadata<T>(envelope: Uint8Array, ctx: MetadataAadContext): Promise<T> {
    if (ctx.vaultId !== this.vaultId) {
      throw new Error('Contexto de vaultId divergente da chave do cofre.');
    }
    const { metadataBaseKey } = this.assertUnlocked();
    const plainBytes = await decryptEnvelope(
      metadataBaseKey,
      HKDF_INFO.METADATA,
      envelope,
      buildMetadataAad(ctx),
    );
    return JSON.parse(bytesToUtf8(plainBytes)) as T;
  }

  async encryptVaultName(name: string): Promise<Uint8Array> {
    const { metadataBaseKey } = this.assertUnlocked();
    return encryptEnvelope(
      metadataBaseKey,
      HKDF_INFO.METADATA,
      utf8ToBytes(name),
      buildVaultNameAad(this.vaultId),
    );
  }

  async decryptVaultName(envelope: Uint8Array): Promise<string> {
    const { metadataBaseKey } = this.assertUnlocked();
    const plain = await decryptEnvelope(
      metadataBaseKey,
      HKDF_INFO.METADATA,
      envelope,
      buildVaultNameAad(this.vaultId),
    );
    return bytesToUtf8(plain);
  }

  /**
   * Calcula HMAC-SHA256 determinístico do caminho normalizado para detecção de colisão
   * sem revelar o nome real do arquivo ao servidor.
   */
  async computePathHmac(normalizedPath: string): Promise<Uint8Array> {
    const { pathHmacKey } = this.assertUnlocked();
    const macBuf = await getWebCrypto().subtle.sign(
      'HMAC',
      pathHmacKey,
      toBuffer(utf8ToBytes(normalizedPath.normalize('NFC').toLowerCase())),
    );
    return new Uint8Array(macBuf);
  }
}
