import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import {
  createVaultKeyBundle,
  serializeBytesBase64,
  VaultKeyring,
} from '@vaultbridge/crypto';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config/env.js';
import { TokenService } from '../../src/security/tokens.js';
import { LocalFsBlobStorageAdapter } from '../../src/storage/blob-storage.js';
import { createInMemoryRepositories } from '../helpers/in-memory-repos.js';

const tempStorageDir = mkdtempSync(path.join(tmpdir(), 'vaultbridge-sec-test-'));

afterAll(() => {
  rmSync(tempStorageDir, { recursive: true, force: true });
});

function makeConfig(registrationMode: 'open' | 'invite_only' | 'disabled' = 'open') {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://vaultbridge:test@localhost:5432/vaultbridge_test',
    JWT_SECRET: 'super-secret-jwt-key-for-security-tests-at-least-32-bytes',
    STORAGE_LOCAL_PATH: tempStorageDir,
    REGISTRATION_MODE: registrationMode,
    AUTH_RATE_LIMIT_MAX_REQUESTS: '200',
  });
}

describe('Segurança — Autenticação, Rotação de Tokens, Revogação e Isolamento (IDOR)', () => {
  it('aplica REGISTRATION_MODE=invite_only e impede reutilização de convite', async () => {
    const config = makeConfig('invite_only');
    const { repos } = createInMemoryRepositories();
    const tokenService = new TokenService(config.JWT_SECRET, config.ACCESS_TOKEN_TTL_SECONDS);
    const rawInvite = 'VBI-convite-unico-valido-123456';
    await repos.invites.create({
      codeHash: tokenService.hashToken(rawInvite),
      expiresAt: new Date(Date.now() + 3600_000),
    });

    const app = await buildApp({
      config,
      storage: new LocalFsBlobStorageAdapter(tempStorageDir),
      checkDbHealth: async () => true,
      repos,
    });

    // Sem convite -> 403
    const noInvite = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        email: 'alice@example.com',
        password: 'SenhaSuperForte123!',
        deviceName: 'PC Windows',
        platform: 'windows',
      },
    });
    expect(noInvite.statusCode).toBe(403);
    expect(noInvite.json().error.code).toBe('INVALID_INVITE');

    // Com convite válido -> 201
    const okRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        email: 'alice@example.com',
        password: 'SenhaSuperForte123!',
        deviceName: 'PC Windows',
        platform: 'windows',
        inviteCode: rawInvite,
      },
    });
    expect(okRes.statusCode).toBe(201);
    expect(okRes.json().user.role).toBe('admin');

    // Reutilizar o mesmo convite -> 403
    const reuseInvite = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        email: 'bob@example.com',
        password: 'OutraSenhaForte123!',
        deviceName: 'Android',
        platform: 'android',
        inviteCode: rawInvite,
      },
    });
    expect(reuseInvite.statusCode).toBe(403);

    await app.close();
  });

  it('bloqueia força bruta no login após 5 tentativas falhas consecutivas', async () => {
    const config = makeConfig('open');
    const { repos } = createInMemoryRepositories();
    const app = await buildApp({
      config,
      storage: new LocalFsBlobStorageAdapter(tempStorageDir),
      checkDbHealth: async () => true,
      repos,
    });

    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        email: 'victim@example.com',
        password: 'SenhaCorretaMuitoForte123!',
        deviceName: 'Desktop',
        platform: 'windows',
      },
    });

    for (let i = 0; i < 5; i++) {
      const fail = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: {
          email: 'victim@example.com',
          password: `senha-errada-${i}`,
          deviceName: 'Atacante',
          platform: 'linux',
        },
      });
      expect(fail.statusCode).toBe(401);
    }

    // 6ª tentativa deve ser bloqueada com 429 + Retry-After
    const blocked = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: {
        email: 'victim@example.com',
        password: 'SenhaCorretaMuitoForte123!',
        deviceName: 'Atacante',
        platform: 'linux',
      },
    });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.headers['retry-after']).toBeDefined();

    await app.close();
  });

  it('rotaciona refresh tokens e revoga toda a família ao detectar reutilização (Token Reuse Detection)', async () => {
    const config = makeConfig('open');
    const { repos, auditEvents } = createInMemoryRepositories();
    const app = await buildApp({
      config,
      storage: new LocalFsBlobStorageAdapter(tempStorageDir),
      checkDbHealth: async () => true,
      repos,
    });

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        email: 'rotacao@example.com',
        password: 'SenhaSeguraRotacao123!',
        deviceName: 'Notebook',
        platform: 'windows',
      },
    });
    const session1 = reg.json();

    // Refresh legítimo -> gera session2 e invalida refreshToken 1
    const ref1 = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: session1.refreshToken },
    });
    expect(ref1.statusCode).toBe(200);
    const session2 = ref1.json();
    expect(session2.refreshToken).not.toBe(session1.refreshToken);

    // Atacante tenta reutilizar refreshToken 1 já consumido -> TOKEN_REUSE_DETECTED
    const reuse = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: session1.refreshToken },
    });
    expect(reuse.statusCode).toBe(401);
    expect(reuse.json().error.code).toBe('TOKEN_REUSE_DETECTED');
    expect(auditEvents.some((e) => e.eventType === 'token_reuse_detected')).toBe(true);

    // O refreshToken 2 da mesma família também foi revogado automaticamente!
    const ref2AfterCompromise = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: session2.refreshToken },
    });
    expect(ref2AfterCompromise.statusCode).toBe(401);

    // E até o Access Token 2 ativo é rejeitado imediatamente via RevocationStore!
    const meBlocked = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${session2.accessToken}` },
    });
    expect(meBlocked.statusCode).toBe(403);
    expect(meBlocked.json().error.code).toBe('DEVICE_REVOKED');

    await app.close();
  });

  it('revoga um dispositivo perdido instantaneamente sem afetar os demais dispositivos', async () => {
    const config = makeConfig('open');
    const { repos } = createInMemoryRepositories();
    const revokedCallbacks: string[] = [];

    const app = await buildApp({
      config,
      storage: new LocalFsBlobStorageAdapter(tempStorageDir),
      checkDbHealth: async () => true,
      repos,
      onDeviceRevoked: (id) => revokedCallbacks.push(id),
    });

    // Dispositivo 1: PC Windows
    const pcRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        email: 'usuario@example.com',
        password: 'SenhaForteDispositivos123!',
        deviceName: 'PC Principal',
        platform: 'windows',
      },
    });
    const pcSession = pcRes.json();

    // Dispositivo 2: Celular Android
    const phoneRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: {
        email: 'usuario@example.com',
        password: 'SenhaForteDispositivos123!',
        deviceName: 'Celular Android',
        platform: 'android',
      },
    });
    const phoneSession = phoneRes.json();

    // Ambos funcionam antes da revogação
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/auth/me',
          headers: { authorization: `Bearer ${phoneSession.accessToken}` },
        })
      ).statusCode,
    ).toBe(200);

    // PC revoga o Celular Android perdido
    const revokeRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/devices/${phoneSession.device.id}`,
      headers: { authorization: `Bearer ${pcSession.accessToken}` },
    });
    expect(revokeRes.statusCode).toBe(200);
    expect(revokedCallbacks).toContain(phoneSession.device.id);

    // Celular Android perde acesso IMEDIATAMENTE (mesmo com JWT ainda não expirado)
    const phoneAfter = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${phoneSession.accessToken}` },
    });
    expect(phoneAfter.statusCode).toBe(403);
    expect(phoneAfter.json().error.code).toBe('DEVICE_REVOKED');

    // Refresh do Celular Android também falha
    const phoneRefresh = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refreshToken: phoneSession.refreshToken },
    });
    expect([401, 403]).toContain(phoneRefresh.statusCode);

    // PC Principal continua funcionando normalmente
    const pcAfter = await app.inject({
      method: 'GET',
      url: '/api/v1/devices',
      headers: { authorization: `Bearer ${pcSession.accessToken}` },
    });
    expect(pcAfter.statusCode).toBe(200);
    expect(pcAfter.json().devices).toHaveLength(2);

    // PC pode remover permanentemente o Celular Android já revogado do histórico
    const purgeRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/devices/${phoneSession.device.id}?permanent=true`,
      headers: { authorization: `Bearer ${pcSession.accessToken}` },
    });
    expect(purgeRes.statusCode).toBe(204);

    const pcAfterPurge = await app.inject({
      method: 'GET',
      url: '/api/v1/devices',
      headers: { authorization: `Bearer ${pcSession.accessToken}` },
    });
    expect(pcAfterPurge.json().devices).toHaveLength(1);

    await app.close();
  });

  it('garante isolamento total entre usuários (bloqueia todos os vetores IDOR) e armazena apenas metadados E2EE', async () => {
    const config = makeConfig('open');
    const { repos } = createInMemoryRepositories();
    const app = await buildApp({
      config,
      storage: new LocalFsBlobStorageAdapter(tempStorageDir),
      checkDbHealth: async () => true,
      repos,
    });

    const alice = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/auth/register',
        payload: {
          email: 'alice.idor@example.com',
          password: 'AlicePasswordStrong123!',
          deviceName: 'Alice PC',
          platform: 'windows',
        },
      })
    ).json();

    const bob = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/auth/register',
        payload: {
          email: 'bob.idor@example.com',
          password: 'BobPasswordStrong123!',
          deviceName: 'Bob Android',
          platform: 'android',
        },
      })
    ).json();

    // Alice cria um cofre cifrado ponta a ponta
    const vaultId = randomUUID();
    const bundle = await createVaultKeyBundle(vaultId, 'Senha-E2EE-Da-Alice', {
      algorithm: 'argon2id',
      memoryKiB: 16384,
      iterations: 2,
      parallelism: 1,
      hashLength: 32,
    });
    const keyring = await VaultKeyring.fromRawVmk(vaultId, bundle.vmkRaw);
    const encName = await keyring.encryptVaultName('Cofre Ultra Secreto da Alice');

    const createVaultRes = await app.inject({
      method: 'POST',
      url: '/api/v1/vaults',
      headers: { authorization: `Bearer ${alice.accessToken}` },
      payload: {
        vaultId,
        encryptedNameBase64: serializeBytesBase64(encName),
        vaultSaltBase64: serializeBytesBase64(bundle.vaultSalt),
        kdfParams: bundle.kdfParams,
        wrappedVmkBase64: serializeBytesBase64(bundle.wrappedVmk),
        recoveryWrappedVmkBase64: serializeBytesBase64(bundle.recoveryWrappedVmk),
      },
    });
    expect(createVaultRes.statusCode).toBe(201);

    // Comprova que o servidor não armazenou o nome em texto claro
    const rawVaultPayload = JSON.stringify(createVaultRes.json());
    expect(rawVaultPayload).not.toContain('Ultra Secreto');
    expect(rawVaultPayload).not.toContain('Senha-E2EE-Da-Alice');

    // Bob tenta ler o cofre da Alice -> 404
    const bobGetVault = await app.inject({
      method: 'GET',
      url: `/api/v1/vaults/${vaultId}`,
      headers: { authorization: `Bearer ${bob.accessToken}` },
    });
    expect(bobGetVault.statusCode).toBe(404);

    // Bob tenta modificar o cofre da Alice -> 404
    const bobPatchVault = await app.inject({
      method: 'PATCH',
      url: `/api/v1/vaults/${vaultId}`,
      headers: { authorization: `Bearer ${bob.accessToken}` },
      payload: { retentionDays: 1 },
    });
    expect(bobPatchVault.statusCode).toBe(404);

    // Bob tenta deletar o cofre da Alice -> 404
    const bobDeleteVault = await app.inject({
      method: 'DELETE',
      url: `/api/v1/vaults/${vaultId}`,
      headers: { authorization: `Bearer ${bob.accessToken}` },
    });
    expect(bobDeleteVault.statusCode).toBe(404);

    // Bob tenta vincular seu dispositivo ao cofre da Alice -> 404
    const bobLinkVault = await app.inject({
      method: 'POST',
      url: `/api/v1/vaults/${vaultId}/devices`,
      headers: { authorization: `Bearer ${bob.accessToken}` },
      payload: { deviceId: bob.device.id },
    });
    expect(bobLinkVault.statusCode).toBe(404);

    // Alice tenta vincular o dispositivo do Bob ao cofre dela -> 404
    const aliceLinkBobDevice = await app.inject({
      method: 'POST',
      url: `/api/v1/vaults/${vaultId}/devices`,
      headers: { authorization: `Bearer ${alice.accessToken}` },
      payload: { deviceId: bob.device.id },
    });
    expect(aliceLinkBobDevice.statusCode).toBe(404);

    // Bob tenta revogar o dispositivo da Alice -> 404
    const bobRevokeAlice = await app.inject({
      method: 'DELETE',
      url: `/api/v1/devices/${alice.device.id}`,
      headers: { authorization: `Bearer ${bob.accessToken}` },
    });
    expect(bobRevokeAlice.statusCode).toBe(404);

    // Listagem do Bob não retorna nenhum cofre da Alice
    const bobVaults = await app.inject({
      method: 'GET',
      url: '/api/v1/vaults',
      headers: { authorization: `Bearer ${bob.accessToken}` },
    });
    expect(bobVaults.statusCode).toBe(200);
    expect(bobVaults.json().vaults).toHaveLength(0);

    await app.close();
  });
});
