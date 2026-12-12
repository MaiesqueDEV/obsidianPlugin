import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp, REDACT_PATHS } from '../src/app.js';
import { loadConfig } from '../src/config/env.js';
import { LocalFsBlobStorageAdapter } from '../src/storage/blob-storage.js';

const tempStorageDir = mkdtempSync(path.join(tmpdir(), 'vaultbridge-test-'));

afterAll(() => {
  rmSync(tempStorageDir, { recursive: true, force: true });
});

function createTestConfig() {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://vaultbridge:test@localhost:5432/vaultbridge_test',
    JWT_SECRET: 'test-secret-with-more-than-32-characters-0123456789',
    STORAGE_LOCAL_PATH: tempStorageDir,
  });
}

describe('VaultBridge Server — Fundação e Health', () => {
  it('responde 200 em /health com headers de segurança helmet', async () => {
    const app = await buildApp({
      config: createTestConfig(),
      storage: new LocalFsBlobStorageAdapter(tempStorageDir),
      checkDbHealth: async () => true,
    });

    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'ok', service: 'vaultbridge-server' });
    expect(res.headers['x-content-type-options']).toBe('nosniff');

    await app.close();
  });

  it('responde 200 em /health/ready quando DB e storage estão saudáveis e 503 quando degradado', async () => {
    const healthyApp = await buildApp({
      config: createTestConfig(),
      storage: new LocalFsBlobStorageAdapter(tempStorageDir),
      checkDbHealth: async () => true,
    });
    const okRes = await healthyApp.inject({ method: 'GET', url: '/health/ready' });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json().status).toBe('ready');
    await healthyApp.close();

    const degradedApp = await buildApp({
      config: createTestConfig(),
      storage: new LocalFsBlobStorageAdapter(tempStorageDir),
      checkDbHealth: async () => false,
    });
    const badRes = await degradedApp.inject({ method: 'GET', url: '/health/ready' });
    expect(badRes.statusCode).toBe(503);
    expect(badRes.json().status).toBe('degraded');
    await degradedApp.close();
  });

  it('retorna 404 estruturado para rotas inexistentes e configura redaction de segredos', async () => {
    const app = await buildApp({
      config: createTestConfig(),
      storage: new LocalFsBlobStorageAdapter(tempStorageDir),
      checkDbHealth: async () => true,
    });

    const res = await app.inject({ method: 'GET', url: '/rota-inexistente' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: 'Recurso não encontrado.',
      },
    });
    expect(REDACT_PATHS).toContain('req.headers.authorization');
    expect(REDACT_PATHS).toContain('*.password');
    expect(REDACT_PATHS).toContain('*.refreshToken');

    await app.close();
  });

  it('rejeita JWT_SECRET de exemplo em produção', () => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://vaultbridge:strong@db:5432/vaultbridge',
        JWT_SECRET: 'CHANGE_ME_GENERATE_RANDOM_SECRET_AT_LEAST_32_CHARS',
      }),
    ).toThrow(/JWT_SECRET/);
  });
});
