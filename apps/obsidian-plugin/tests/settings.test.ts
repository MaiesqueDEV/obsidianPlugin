import { describe, expect, it } from 'vitest';
import { getTranslations } from '../src/i18n/pt-BR.js';
import { DEFAULT_CONFIG_SYNC, DEFAULT_SETTINGS, sanitizeSettings } from '../src/settings/types.js';
import { shouldIgnoreVaultPath } from '../src/sync/ignore-matcher.js';

describe('VaultSINC Obsidian Plugin — Settings, i18n e Sync Seletivo de .obsidian/', () => {
  it('remove chaves sensíveis acidentais de data.json', () => {
    const sanitized = sanitizeSettings({
      serverUrl: 'https://sync.exemplo.com///',
      password: 'segredo-nao-deve-persistir',
      refreshToken: 'token-secreto',
      masterKey: 'chave-privada',
      reconcileIntervalSeconds: 5,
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
    expect(pt.settings.title).toContain('VaultSINC');

    const en = getTranslations('en');
    expect(en.status.synced).toBe('Synced');
    expect(en.settings.title).toContain('VaultSINC');
  });

  it('ignora toda pasta .obsidian/ por padrão e libera apenas categorias habilitadas sem nunca liberar VaultSINC ou workspace.json', () => {
    // Por padrão, tudo em .obsidian/ é ignorado
    expect(shouldIgnoreVaultPath('.obsidian/themes/Minimal/theme.css')).toBe(true);
    expect(shouldIgnoreVaultPath('.obsidian/snippets/custom.css')).toBe(true);
    expect(shouldIgnoreVaultPath('.obsidian/hotkeys.json')).toBe(true);
    expect(shouldIgnoreVaultPath('.obsidian/plugins/calendar/main.js')).toBe(true);

    // Ativando temas e snippets
    const withThemesAndSnippets = {
      ...DEFAULT_CONFIG_SYNC,
      syncThemes: true,
      syncSnippets: true,
    };
    expect(shouldIgnoreVaultPath('.obsidian/appearance.json', [], withThemesAndSnippets)).toBe(false);
    expect(shouldIgnoreVaultPath('.obsidian/themes/Minimal/theme.css', [], withThemesAndSnippets)).toBe(false);
    expect(shouldIgnoreVaultPath('.obsidian/snippets/custom.css', [], withThemesAndSnippets)).toBe(false);
    expect(shouldIgnoreVaultPath('.obsidian/plugins/calendar/main.js', [], withThemesAndSnippets)).toBe(true);
    expect(shouldIgnoreVaultPath('.obsidian/workspace.json', [], withThemesAndSnippets)).toBe(true);

    // Ativando tudo (incluindo plugins da comunidade e atalhos)
    const allEnabled = {
      syncThemes: true,
      syncSnippets: true,
      syncHotkeysAndEditor: true,
      syncCommunityPlugins: true,
    };
    expect(shouldIgnoreVaultPath('.obsidian/hotkeys.json', [], allEnabled)).toBe(false);
    expect(shouldIgnoreVaultPath('.obsidian/community-plugins.json', [], allEnabled)).toBe(false);
    expect(shouldIgnoreVaultPath('.obsidian/plugins/calendar/main.js', [], allEnabled)).toBe(false);

    // PROIBIDOS SEMPRE (mesmo com tudo habilitado!)
    expect(shouldIgnoreVaultPath('.obsidian/workspace.json', [], allEnabled)).toBe(true);
    expect(shouldIgnoreVaultPath('.obsidian/workspace-mobile.json', [], allEnabled)).toBe(true);
    expect(shouldIgnoreVaultPath('.obsidian/plugins/vaultsinc/data.json', [], allEnabled)).toBe(true);
    expect(shouldIgnoreVaultPath('.obsidian/plugins/vaultbridge/data.json', [], allEnabled)).toBe(true);
    expect(shouldIgnoreVaultPath('.trash/apagado.md', [], allEnabled)).toBe(true);
  });
});
