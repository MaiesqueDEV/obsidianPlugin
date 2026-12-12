import type { ConflictStrategy } from '@vaultbridge/sync-protocol';
import type { SupportedLocale } from '../i18n/pt-BR.js';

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
  autoSync: boolean;
  reconcileIntervalSeconds: number;
  maxFileSizeMb: number;
  conflictStrategy: ConflictStrategy;
  keepKeyInMemoryOnly: boolean;
  retentionDaysHint: number;
  ignorePatterns: string[];
}

export const DEFAULT_SETTINGS: VaultBridgeSettings = {
  locale: 'pt-BR',
  serverUrl: '',
  deviceId: null,
  deviceName: 'Meu Dispositivo Obsidian',
  linkedVaultId: null,
  autoSync: true,
  reconcileIntervalSeconds: 300,
  maxFileSizeMb: 50,
  conflictStrategy: 'safe_auto_copy',
  keepKeyInMemoryOnly: false,
  retentionDaysHint: 30,
  ignorePatterns: ['.obsidian/**', '.trash/**', '.git/**'],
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

  const merged: VaultBridgeSettings = {
    ...DEFAULT_SETTINGS,
    ...(cleaned as Partial<VaultBridgeSettings>),
  };

  merged.serverUrl = typeof merged.serverUrl === 'string' ? merged.serverUrl.trim().replace(/\/+$/, '') : '';
  merged.reconcileIntervalSeconds = Math.max(30, Math.min(86400, Number(merged.reconcileIntervalSeconds) || 300));
  merged.maxFileSizeMb = Math.max(1, Math.min(500, Number(merged.maxFileSizeMb) || 50));
  merged.retentionDaysHint = Math.max(1, Math.min(365, Number(merged.retentionDaysHint) || 30));

  return merged;
}
