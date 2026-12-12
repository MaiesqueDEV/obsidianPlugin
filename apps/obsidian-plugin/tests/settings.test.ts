import { describe, expect, it } from 'vitest';
import { getTranslations } from '../src/i18n/pt-BR.js';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../src/settings/types.js';

describe('VaultBridge Obsidian Plugin — Settings & i18n', () => {
  it('remove chaves sensíveis acidentais de data.json', () => {
    const sanitized = sanitizeSettings({
      serverUrl: 'https://sync.exemplo.com///',
      password: 'segredo-nao-deve-persistir',
      refreshToken: 'token-secreto',
      masterKey: 'chave-privada',
      reconcileIntervalSeconds: 5, // abaixo do mínimo 30
    }) as unknown as Record<string, unknown>;

    expect(sanitized.serverUrl).toBe('https://sync.exemplo.com');
    expect(sanitized.reconcileIntervalSeconds).toBe(30);
    expect(sanitized.password).toBeUndefined();
    expect(sanitized.refreshToken).toBeUndefined();
    expect(sanitized.masterKey).toBeUndefined();
  });

  it('retorna defaults seguros quando data.json está vazio', () => {
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS);
  });

  it('fornece traduções em português brasileiro (pt-BR) e inglês (en)', () => {
    const pt = getTranslations('pt-BR');
    expect(pt.status.synced).toBe('Sincronizado');
    expect(pt.settings.title).toContain('VaultBridge');

    const en = getTranslations('en');
    expect(en.status.synced).toBe('Synced');
    expect(en.settings.title).toContain('VaultBridge');
  });
});
