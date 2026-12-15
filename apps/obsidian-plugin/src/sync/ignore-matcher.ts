import { DEFAULT_CONFIG_SYNC, type ObsidianConfigSyncOptions } from '../settings/types.js';

const ALWAYS_IGNORED_PREFIXES = ['.trash/', '.git/'];

/**
 * Arquivos e pastas dentro de `.obsidian/` que JAMAIS podem ser sincronizados,
 * independentemente das opções do usuário (evitam loops infinitos e vazamento de estado local).
 */
const FORBIDDEN_OBSIDIAN_PATHS = [
  '.obsidian/workspace.json',
  '.obsidian/workspace-mobile.json',
  '.obsidian/plugins/vaultsinc/',
  '.obsidian/plugins/vaultbridge/',
  '.obsidian/cache/',
];

const EDITOR_CONFIG_FILES = new Set([
  '.obsidian/hotkeys.json',
  '.obsidian/app.json',
  '.obsidian/core-plugins.json',
]);

function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  const escaped = normalized
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '__GLOBSTAR__')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/__GLOBSTAR__/g, '.*');
  return new RegExp(`^${escaped}$`, 'i');
}

function isAllowedObsidianPath(normalized: string, configSync: ObsidianConfigSyncOptions): boolean {
  const lower = normalized.toLowerCase();

  for (const forbidden of FORBIDDEN_OBSIDIAN_PATHS) {
    if (lower === forbidden.replace(/\/$/, '') || lower.startsWith(forbidden)) {
      return false;
    }
  }

  if (configSync.syncThemes) {
    if (lower === '.obsidian/appearance.json' || lower.startsWith('.obsidian/themes/')) {
      return true;
    }
  }

  if (configSync.syncSnippets && lower.startsWith('.obsidian/snippets/')) {
    return true;
  }

  if (configSync.syncHotkeysAndEditor && EDITOR_CONFIG_FILES.has(lower)) {
    return true;
  }

  if (configSync.syncCommunityPlugins) {
    if (lower === '.obsidian/community-plugins.json' || lower.startsWith('.obsidian/plugins/')) {
      return true;
    }
  }

  return false;
}

export function shouldIgnoreVaultPath(
  path: string,
  customPatterns: string[] = [],
  configSync: ObsidianConfigSyncOptions = DEFAULT_CONFIG_SYNC,
): boolean {
  const normalized = path.replace(/\\/g, '/').replace(/^\/+/, '');

  if (
    normalized === '.trash' ||
    normalized === '.git' ||
    ALWAYS_IGNORED_PREFIXES.some((prefix) => normalized.startsWith(prefix))
  ) {
    return true;
  }

  if (normalized === '.obsidian' || normalized.startsWith('.obsidian/')) {
    return !isAllowedObsidianPath(normalized, configSync);
  }

  for (const rawPattern of customPatterns) {
    const trimmed = rawPattern.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (globToRegExp(trimmed).test(normalized)) {
      return true;
    }
  }

  return false;
}
