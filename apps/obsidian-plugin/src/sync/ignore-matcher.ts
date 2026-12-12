const ALWAYS_IGNORED_PREFIXES = ['.obsidian/', '.trash/', '.git/'];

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

export function shouldIgnoreVaultPath(path: string, customPatterns: string[] = []): boolean {
  const normalized = path.replace(/\\/g, '/').replace(/^\/+/, '');

  if (
    normalized === '.obsidian' ||
    normalized === '.trash' ||
    normalized === '.git' ||
    ALWAYS_IGNORED_PREFIXES.some((prefix) => normalized.startsWith(prefix))
  ) {
    return true;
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
