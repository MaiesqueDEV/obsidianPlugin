import { describe, expect, it } from 'vitest';
import { createVaultKeyBundle, VaultKeyring } from '@vaultbridge/crypto';
import { AuthService } from '../src/auth/auth-service.js';
import { DeviceKeyStore } from '../src/crypto/keystore.js';
import type { HttpRequestOptions, HttpResponse, HttpTransport } from '../src/network/http-client.js';
import { InMemoryKeyValueStore } from '../src/storage/kv-store.js';

const FAST_KDF = {
  algorithm: 'argon2id' as const,
  memoryKiB: 16384,
  iterations: 2,
  parallelism: 1,
  hashLength: 32 as const,
};

describe('Plugin Obsidian — KeyStore Seguro, Single-Flight Refresh e Auto-Wipe', () => {
  it('cifra o refreshToken no armazenamento local e suporta modo keepInMemoryOnly para chaves do cofre', async () => {
    const kv = new InMemoryKeyValueStore();
    const keyStore = new DeviceKeyStore(kv);

    const rawRefresh = 'refresh-token-secreto-1234567890abcdef';
    await keyStore.saveRefreshToken(rawRefresh);

    // Inspeciona o conteúdo bruto armazenado: NÃO pode estar em texto claro
    const rawStoredEntries = await kv.getAll<unknown>('secrets');
    const serialized = JSON.stringify(rawStoredEntries);
    expect(serialized).not.toContain(rawRefresh);

    // Mas deve ser recuperado corretamente pelo DeviceKeyStore
    expect(await keyStore.loadRefreshToken()).toBe(rawRefresh);

    // Testa persistência de VaultKeyring vs modo somente memória
    const vaultId = '33333333-3333-4333-8333-333333333333';
    const bundle = await createVaultKeyBundle(vaultId, 'MinhaPassphrase!', FAST_KDF);
    const keyring = await VaultKeyring.fromRawVmk(vaultId, bundle.vmkRaw);

    await keyStore.saveVaultKeyring(keyring, true);
    expect(await kv.get('secrets', `vault_keyring:${vaultId}`)).toBeUndefined();
    expect(await keyStore.loadVaultKeyring(vaultId)).not.toBeNull();

    // Modo persistente salva CryptoKeys não-exportáveis
    await keyStore.saveVaultKeyring(keyring, false);
    expect(await kv.get('secrets', `vault_keyring:${vaultId}`)).toBeDefined();

    // Wipe remove tudo da RAM e do storage
    await keyStore.wipeAllSecrets();
    expect(await keyStore.loadRefreshToken()).toBeNull();
    expect(await keyStore.loadVaultKeyring(vaultId)).toBeNull();
  });

  it('executa single-flight refresh em requisições 401 simultâneas e limpa segredos ao receber DEVICE_REVOKED', async () => {
    const kv = new InMemoryKeyValueStore();
    const keyStore = new DeviceKeyStore(kv);
    await keyStore.saveRefreshToken('refresh-inicial-valido-0123456789abcdef');

    let refreshCount = 0;
    let revokedCode: string | null = null;
    let shouldRevoke = false;

    const transport: HttpTransport = {
      async request(options: HttpRequestOptions): Promise<HttpResponse> {
        const makeResp = (status: number, json: unknown): HttpResponse => ({
          status,
          headers: {},
          json,
          arrayBuffer: new ArrayBuffer(0),
          text: JSON.stringify(json),
        });

        if (options.url.endsWith('/api/v1/auth/refresh')) {
          refreshCount++;
          return makeResp(200, {
            accessToken: 'novo-access-token',
            accessTokenExpiresIn: 900,
            refreshToken: 'refresh-rotacionado-0123456789abcdef',
            user: {
              id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
              email: 'teste@example.com',
              role: 'user',
              storageQuotaBytes: 1000,
            },
            device: {
              id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
              name: 'Android',
              platform: 'android',
              appVersion: '0.1.0',
              createdAt: new Date().toISOString(),
              lastSeenAt: new Date().toISOString(),
            },
          });
        }

        if (shouldRevoke) {
          return makeResp(403, {
            error: {
              code: 'DEVICE_REVOKED',
              message: 'Dispositivo revogado.',
            },
          });
        }

        if (options.headers?.Authorization !== 'Bearer novo-access-token') {
          return makeResp(401, {
            error: { code: 'UNAUTHORIZED', message: 'Token expirado.' },
          });
        }

        return makeResp(200, { devices: [] });
      },
    };

    const auth = new AuthService({
      getServerUrl: () => 'https://sync.example.com',
      keyStore,
      transport,
      onSessionRevoked: (code) => {
        revokedCode = code;
      },
    });

    // Dispara 3 chamadas simultâneas enquanto sem accessToken válido -> apenas 1 refresh!
    const results = await Promise.all([
      auth.listDevices(),
      auth.listDevices(),
      auth.listDevices(),
    ]);
    expect(results).toEqual([[], [], []]);
    expect(refreshCount).toBe(1);
    expect(auth.getSessionState().authenticated).toBe(true);
    expect(await keyStore.loadRefreshToken()).toBe('refresh-rotacionado-0123456789abcdef');

    // Simula revogação remota do dispositivo -> auto-wipe imediato
    shouldRevoke = true;
    await expect(auth.listDevices()).rejects.toThrow(/revogado/i);
    expect(revokedCode).toBe('DEVICE_REVOKED');
    expect(auth.getSessionState().authenticated).toBe(false);
    expect(auth.getAccessToken()).toBeNull();
    expect(await keyStore.loadRefreshToken()).toBeNull();
  });
});
