import {
  AES_GCM_IV_LENGTH,
  bytesToUtf8,
  getWebCrypto,
  randomBytes,
  toBuffer,
  utf8ToBytes,
  VaultKeyring,
  type StoredVaultCryptoKeys,
} from '@vaultbridge/crypto';
import type { KeyValueStore } from '../storage/kv-store.js';

const DEVICE_STORAGE_KEY_ID = 'device_storage_aes_key_v1';
const ENCRYPTED_REFRESH_TOKEN_ID = 'encrypted_refresh_token_v1';
const VAULT_KEY_PREFIX = 'vault_keyring:';

interface EncryptedSecretPayload {
  iv: Uint8Array;
  ciphertext: Uint8Array;
}

/**
 * Gerenciador seguro de chaves locais do dispositivo.
 * - `VaultKeyring` é mantido com `CryptoKey`s não-exportáveis (`extractable: false`).
 * - `refreshToken` é sempre cifrado em repouso com uma `CryptoKey` local não-exportável do dispositivo.
 * - Nenhuma credencial ou chave é gravada em `data.json`.
 */
export class DeviceKeyStore {
  private readonly store: KeyValueStore;
  private readonly memoryKeyrings = new Map<string, VaultKeyring>();

  constructor(store: KeyValueStore) {
    this.store = store;
  }

  private async getOrCreateDeviceStorageKey(): Promise<CryptoKey> {
    const existing = await this.store.get<CryptoKey>('secrets', DEVICE_STORAGE_KEY_ID);
    if (existing) {
      return existing;
    }

    const generated = await getWebCrypto().subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false, // extractable = false: material bruto jamais exportável
      ['encrypt', 'decrypt'],
    );
    await this.store.set('secrets', DEVICE_STORAGE_KEY_ID, generated);
    return generated;
  }

  async saveRefreshToken(refreshToken: string): Promise<void> {
    const key = await this.getOrCreateDeviceStorageKey();
    const iv = randomBytes(AES_GCM_IV_LENGTH);
    const cipherBuf = await getWebCrypto().subtle.encrypt(
      {
        name: 'AES-GCM',
        iv: toBuffer(iv),
        additionalData: toBuffer(utf8ToBytes('VB01|local-refresh-token')),
      },
      key,
      toBuffer(utf8ToBytes(refreshToken)),
    );

    const payload: EncryptedSecretPayload = {
      iv,
      ciphertext: new Uint8Array(cipherBuf),
    };
    await this.store.set('secrets', ENCRYPTED_REFRESH_TOKEN_ID, payload);
  }

  async loadRefreshToken(): Promise<string | null> {
    const payload = await this.store.get<EncryptedSecretPayload>(
      'secrets',
      ENCRYPTED_REFRESH_TOKEN_ID,
    );
    if (!payload) {
      return null;
    }
    const key = await this.store.get<CryptoKey>('secrets', DEVICE_STORAGE_KEY_ID);
    if (!key) {
      return null;
    }

    try {
      const plainBuf = await getWebCrypto().subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: toBuffer(payload.iv),
          additionalData: toBuffer(utf8ToBytes('VB01|local-refresh-token')),
        },
        key,
        toBuffer(payload.ciphertext),
      );
      return bytesToUtf8(new Uint8Array(plainBuf));
    } catch {
      await this.store.delete('secrets', ENCRYPTED_REFRESH_TOKEN_ID);
      return null;
    }
  }

  async clearRefreshToken(): Promise<void> {
    await this.store.delete('secrets', ENCRYPTED_REFRESH_TOKEN_ID);
  }

  async saveVaultKeyring(keyring: VaultKeyring, keepInMemoryOnly: boolean): Promise<void> {
    this.memoryKeyrings.set(keyring.vaultId, keyring);
    if (keepInMemoryOnly) {
      await this.store.delete('secrets', `${VAULT_KEY_PREFIX}${keyring.vaultId}`);
      return;
    }
    await this.store.set('secrets', `${VAULT_KEY_PREFIX}${keyring.vaultId}`, keyring.toStoredKeys());
  }

  async loadVaultKeyring(vaultId: string): Promise<VaultKeyring | null> {
    const inMem = this.memoryKeyrings.get(vaultId);
    if (inMem) {
      return inMem;
    }
    const stored = await this.store.get<StoredVaultCryptoKeys>(
      'secrets',
      `${VAULT_KEY_PREFIX}${vaultId}`,
    );
    if (!stored) {
      return null;
    }
    const keyring = VaultKeyring.fromStoredKeys(stored);
    this.memoryKeyrings.set(vaultId, keyring);
    return keyring;
  }

  async removeVaultKeyring(vaultId: string): Promise<void> {
    const existing = this.memoryKeyrings.get(vaultId);
    existing?.clear();
    this.memoryKeyrings.delete(vaultId);
    await this.store.delete('secrets', `${VAULT_KEY_PREFIX}${vaultId}`);
  }

  /**
   * Limpeza imediata de todos os segredos em RAM e IndexedDB (logout ou revogação de dispositivo).
   */
  async wipeAllSecrets(): Promise<void> {
    for (const keyring of this.memoryKeyrings.values()) {
      keyring.clear();
    }
    this.memoryKeyrings.clear();
    await this.store.clear('secrets');
  }
}
