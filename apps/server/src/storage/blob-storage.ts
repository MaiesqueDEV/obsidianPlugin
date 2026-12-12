import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const SAFE_STORAGE_KEY_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.enc$/;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface BlobStorageAdapter {
  buildStorageKey(vaultId: string, blobId: string): string;
  put(storageKey: string, data: Uint8Array): Promise<void>;
  get(storageKey: string): Promise<Uint8Array | null>;
  delete(storageKey: string): Promise<void>;
  checkHealth(): Promise<boolean>;
}

/**
 * Armazenamento local em disco com proteção estrita contra path traversal.
 * Jamais utiliza nomes de arquivos enviados pelo usuário; apenas UUIDs validados.
 */
export class LocalFsBlobStorageAdapter implements BlobStorageAdapter {
  private readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
  }

  buildStorageKey(vaultId: string, blobId: string): string {
    const normalizedVault = vaultId.toLowerCase();
    const normalizedBlob = blobId.toLowerCase();
    if (!UUID_REGEX.test(normalizedVault) || !UUID_REGEX.test(normalizedBlob)) {
      throw new Error('Identificadores inválidos para chave de armazenamento.');
    }
    const shard1 = normalizedBlob.slice(0, 2);
    const shard2 = normalizedBlob.slice(2, 4);
    return `${normalizedVault}/${shard1}/${shard2}/${normalizedBlob}.enc`;
  }

  private resolveSafePath(storageKey: string): string {
    if (!SAFE_STORAGE_KEY_REGEX.test(storageKey)) {
      throw new Error('Chave de armazenamento inválida ou não permitida.');
    }
    const resolved = path.resolve(this.rootDir, storageKey);
    const relative = path.relative(this.rootDir, resolved);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error('Tentativa de path traversal bloqueada.');
    }
    return resolved;
  }

  async put(storageKey: string, data: Uint8Array): Promise<void> {
    const targetPath = this.resolveSafePath(storageKey);
    await mkdir(path.dirname(targetPath), { recursive: true });
    await writeFile(targetPath, data, { mode: 0o600 });
  }

  async get(storageKey: string): Promise<Uint8Array | null> {
    const targetPath = this.resolveSafePath(storageKey);
    try {
      const buf = await readFile(targetPath);
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  }

  async delete(storageKey: string): Promise<void> {
    const targetPath = this.resolveSafePath(storageKey);
    await rm(targetPath, { force: true });
  }

  async checkHealth(): Promise<boolean> {
    try {
      await mkdir(this.rootDir, { recursive: true });
      const info = await stat(this.rootDir);
      return info.isDirectory();
    } catch {
      return false;
    }
  }
}
