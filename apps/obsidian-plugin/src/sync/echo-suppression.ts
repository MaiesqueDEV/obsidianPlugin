/**
 * Impede loops de eco quando o próprio SyncEngine grava, renomeia ou exclui arquivos no cofre
 * e o Obsidian dispara eventos de `vault.on('create' | 'modify' | 'delete' | 'rename')`.
 *
 * Para escritas, compara o hash esperado para garantir que uma edição real do usuário
 * ocorrida imediatamente após o download NUNCA seja descartada.
 */
interface SuppressionEntry {
  expectedHash?: string;
  expiresAt: number;
}

export class EchoSuppressionRegistry {
  private readonly suppressed = new Map<string, SuppressionEntry>();

  suppress(path: string, expectedHash?: string, ttlMs = 3000): void {
    this.suppressed.set(path, {
      expectedHash,
      expiresAt: Date.now() + ttlMs,
    });
  }

  isSuppressed(path: string, currentHash?: string): boolean {
    const entry = this.suppressed.get(path);
    if (!entry) return false;
    if (Date.now() > entry.expiresAt) {
      this.suppressed.delete(path);
      return false;
    }
    // Se temos ambos os hashes e o arquivo já mudou, é uma edição legítima do usuário!
    if (entry.expectedHash !== undefined && currentHash !== undefined) {
      if (entry.expectedHash !== currentHash) {
        this.suppressed.delete(path);
        return false;
      }
      return true;
    }
    return true;
  }

  clear(): void {
    this.suppressed.clear();
  }
}
