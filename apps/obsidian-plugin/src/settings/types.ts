import type { ConflictStrategy } from '@vaultbridge/sync-protocol';
import type { SupportedLocale } from '../i18n/pt-BR.js';

export interface ObsidianConfigSyncOptions {
  /** Sincroniza `.obsidian/appearance.json` e `.obsidian/themes/**` */
  syncThemes: boolean;
  /** Sincroniza `.obsidian/snippets/**` */
  syncSnippets: boolean;
  /** Sincroniza `.obsidian/hotkeys.json`, `.obsidian/app.json` e `.obsidian/core-plugins.json` */
  syncHotkeysAndEditor: boolean;
  /**
   * Sincroniza `.obsidian/community-plugins.json` e `.obsidian/plugins/**`
   * (SEMPRE excluindo o próprio VaultSINC/VaultBridge por segurança).
   */
  syncCommunityPlugins: boolean;
}

export const DEFAULT_CONFIG_SYNC: ObsidianConfigSyncOptions = {
  syncThemes: false,
  syncSnippets: false,
  syncHotkeysAndEditor: false,
  syncCommunityPlugins: false,
};

/**
 * Configurações NÃO-SENSÍVEIS salvas em `data.json`.
 * NENHUMA senha, token de autenticação ou chave privada deve ser armazenada aqui.
 */
export interface VaultBridgeSettings {
  locale: SupportedLocale;
  serverUrl: string;
  deviceId: string | null;
  deviceName: string;
  linkedVaultId: string | null;
  linkedVaultName: string | null;
  autoSync: boolean;
  reconcileIntervalSeconds: number;
  maxFileSizeMb: number;
  conflictStrategy: ConflictStrategy;
  keepKeyInMemoryOnly: boolean;
  retentionDaysHint: number;
  ignorePatterns: string[];
  configSync: ObsidianConfigSyncOptions;
}

export const DEFAULT_SETTINGS: VaultBridgeSettings = {
  locale: 'pt-BR',
  serverUrl: '',
  deviceId: null,
  deviceName: '',
  linkedVaultId: null,
  linkedVaultName: null,
  autoSync: true,
  reconcileIntervalSeconds: 300,
  maxFileSizeMb: 50,
  conflictStrategy: 'safe_auto_copy',
  keepKeyInMemoryOnly: false,
  retentionDaysHint: 30,
  ignorePatterns: ['.trash/**', '.git/**'],
  configSync: { ...DEFAULT_CONFIG_SYNC },
};

const FORBIDDEN_SECRET_KEYS = new Set([
  'password',
  'passphrase',
  'accessToken',
  'refreshToken',
  'masterKey',
  'vmk',
  'privateKey',
  'recoveryKey',
]);

/**
 * Sanitiza dados carregados/salvos em `data.json`, removendo qualquer chave sensível acidental
 * e validando intervalos numéricos básicos.
 */
export function sanitizeSettings(raw: unknown): VaultBridgeSettings {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const cleaned: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(input)) {
    if (!FORBIDDEN_SECRET_KEYS.has(key)) {
      cleaned[key] = value;
    }
  }

  const rawConfigSync = (
    cleaned.configSync && typeof cleaned.configSync === 'object' ? cleaned.configSync : {}
  ) as Partial<ObsidianConfigSyncOptions>;

  const merged: VaultBridgeSettings = {
    ...DEFAULT_SETTINGS,
    ...(cleaned as Partial<VaultBridgeSettings>),
    configSync: {
      syncThemes: Boolean(rawConfigSync.syncThemes),
      syncSnippets: Boolean(rawConfigSync.syncSnippets),
      syncHotkeysAndEditor: Boolean(rawConfigSync.syncHotkeysAndEditor),
      syncCommunityPlugins: Boolean(rawConfigSync.syncCommunityPlugins),
    },
  };

  merged.serverUrl =
    typeof merged.serverUrl === 'string' ? merged.serverUrl.trim().replace(/\/+$/, '') : '';
  merged.deviceName =
    typeof merged.deviceName === 'string' &&
    merged.deviceName.trim() !== 'Meu Dispositivo Obsidian'
      ? merged.deviceName.trim()
      : '';
  merged.linkedVaultName =
    typeof merged.linkedVaultName === 'string' && merged.linkedVaultName.trim().length > 0
      ? merged.linkedVaultName.trim()
      : null;
  merged.reconcileIntervalSeconds = Math.max(
    30,
    Math.min(86400, Number(merged.reconcileIntervalSeconds) || 300),
  );
  merged.maxFileSizeMb = Math.max(1, Math.min(500, Number(merged.maxFileSizeMb) || 50));
  merged.retentionDaysHint = Math.max(1, Math.min(365, Number(merged.retentionDaysHint) || 30));

  // Migração suave: remove '.obsidian/**' da lista legada de ignorePatterns pois
  // a política de `.obsidian/` agora é gerenciada de forma granular por `configSync`.
  if (Array.isArray(merged.ignorePatterns)) {
    merged.ignorePatterns = merged.ignorePatterns.filter((p) => p !== '.obsidian/**');
  } else {
    merged.ignorePatterns = [...DEFAULT_SETTINGS.ignorePatterns];
  }

  return merged;
}
