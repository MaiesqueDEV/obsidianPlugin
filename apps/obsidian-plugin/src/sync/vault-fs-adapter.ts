import type { App } from 'obsidian';
import { DEFAULT_CONFIG_SYNC, type ObsidianConfigSyncOptions } from '../settings/types.js';
import { shouldIgnoreVaultPath } from './ignore-matcher.js';

export interface VaultFileInfo {
  path: string;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
}

/**
 * Abstração de sistema de arquivos do cofre sobre a API oficial do Obsidian.
 * Permite execução 100% compatível com Desktop/Mobile e testes determinísticos em memória.
 */
export interface VaultFsAdapter {
  listFiles(): Promise<VaultFileInfo[]>;
  exists(path: string): Promise<boolean>;
  stat(path: string): Promise<VaultFileInfo | null>;
  readBinary(path: string): Promise<Uint8Array>;
  writeBinary(path: string, data: Uint8Array): Promise<void>;
  deleteFile(path: string): Promise<void>;
  renameFile(oldPath: string, newPath: string): Promise<void>;
}

export class ObsidianVaultFsAdapter implements VaultFsAdapter {
  private readonly app: App;
  private readonly getConfigSync: () => ObsidianConfigSyncOptions;

  constructor(app: App, getConfigSync?: () => ObsidianConfigSyncOptions) {
    this.app = app;
    this.getConfigSync = getConfigSync ?? (() => DEFAULT_CONFIG_SYNC);
  }

  private async ensureParentDir(filePath: string): Promise<void> {
    const parts = filePath.split('/');
    if (parts.length <= 1) return;
    let current = '';
    for (let i = 0; i < parts.length - 1; i++) {
      current = current ? `${current}/${parts[i]}` : (parts[i] ?? '');
      if (current && !(await this.app.vault.adapter.exists(current))) {
        await this.app.vault.adapter.mkdir(current);
      }
    }
  }

  private async walkObsidianDir(
    dirPath: string,
    configSync: ObsidianConfigSyncOptions,
    out: VaultFileInfo[],
  ): Promise<void> {
    if (!(await this.app.vault.adapter.exists(dirPath))) return;
    const listed = await this.app.vault.adapter.list(dirPath);

    for (const filePath of listed.files) {
      if (shouldIgnoreVaultPath(filePath, [], configSync)) continue;
      const st = await this.app.vault.adapter.stat(filePath);
      if (st && st.type === 'file') {
        out.push({
          path: filePath,
          size: st.size,
          mtimeMs: st.mtime,
          ctimeMs: st.ctime,
        });
      }
    }

    for (const subDir of listed.folders) {
      const lower = subDir.toLowerCase();
      if (
        lower.startsWith('.obsidian/plugins/vaultsinc') ||
        lower.startsWith('.obsidian/plugins/vaultbridge') ||
        lower.startsWith('.obsidian/cache')
      ) {
        continue;
      }
      await this.walkObsidianDir(subDir, configSync, out);
    }
  }

  async listFiles(): Promise<VaultFileInfo[]> {
    const files: VaultFileInfo[] = this.app.vault.getFiles().map((f) => ({
      path: f.path,
      size: f.stat.size,
      mtimeMs: f.stat.mtime,
      ctimeMs: f.stat.ctime,
    }));

    const configSync = this.getConfigSync();
    const anyConfigSync =
      configSync.syncThemes ||
      configSync.syncSnippets ||
      configSync.syncHotkeysAndEditor ||
      configSync.syncCommunityPlugins;

    if (anyConfigSync) {
      const configFiles: VaultFileInfo[] = [];
      // Lista arquivos de nível raiz de `.obsidian/` (ex: appearance.json, hotkeys.json, community-plugins.json)
      if (await this.app.vault.adapter.exists('.obsidian')) {
        const rootListed = await this.app.vault.adapter.list('.obsidian');
        for (const f of rootListed.files) {
          if (shouldIgnoreVaultPath(f, [], configSync)) continue;
          const st = await this.app.vault.adapter.stat(f);
          if (st && st.type === 'file') {
            configFiles.push({ path: f, size: st.size, mtimeMs: st.mtime, ctimeMs: st.ctime });
          }
        }
      }
      if (configSync.syncThemes) {
        await this.walkObsidianDir('.obsidian/themes', configSync, configFiles);
      }
      if (configSync.syncSnippets) {
        await this.walkObsidianDir('.obsidian/snippets', configSync, configFiles);
      }
      if (configSync.syncCommunityPlugins) {
        await this.walkObsidianDir('.obsidian/plugins', configSync, configFiles);
      }

      const existingPaths = new Set(files.map((f) => f.path));
      for (const cf of configFiles) {
        if (!existingPaths.has(cf.path)) {
          files.push(cf);
        }
      }
    }

    return files;
  }

  async exists(path: string): Promise<boolean> {
    return this.app.vault.adapter.exists(path);
  }

  async stat(path: string): Promise<VaultFileInfo | null> {
    const st = await this.app.vault.adapter.stat(path);
    if (!st || st.type !== 'file') return null;
    return {
      path,
      size: st.size,
      mtimeMs: st.mtime,
      ctimeMs: st.ctime,
    };
  }

  async readBinary(path: string): Promise<Uint8Array> {
    const buf = await this.app.vault.adapter.readBinary(path);
    return new Uint8Array(buf);
  }

  async writeBinary(path: string, data: Uint8Array): Promise<void> {
    await this.ensureParentDir(path);
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    await this.app.vault.adapter.writeBinary(path, copy.buffer);
  }

  async deleteFile(path: string): Promise<void> {
    if (await this.app.vault.adapter.exists(path)) {
      await this.app.vault.adapter.remove(path);
    }
  }

  async renameFile(oldPath: string, newPath: string): Promise<void> {
    await this.ensureParentDir(newPath);
    await this.app.vault.adapter.rename(oldPath, newPath);
  }
}

export class InMemoryVaultFsAdapter implements VaultFsAdapter {
  private readonly files = new Map<
    string,
    { data: Uint8Array; mtimeMs: number; ctimeMs: number }
  >();

  async listFiles(): Promise<VaultFileInfo[]> {
    return Array.from(this.files.entries()).map(([path, entry]) => ({
      path,
      size: entry.data.byteLength,
      mtimeMs: entry.mtimeMs,
      ctimeMs: entry.ctimeMs,
    }));
  }

  async exists(path: string): Promise<boolean> {
    return this.files.has(path);
  }

  async stat(path: string): Promise<VaultFileInfo | null> {
    const entry = this.files.get(path);
    if (!entry) return null;
    return {
      path,
      size: entry.data.byteLength,
      mtimeMs: entry.mtimeMs,
      ctimeMs: entry.ctimeMs,
    };
  }

  async readBinary(path: string): Promise<Uint8Array> {
    const entry = this.files.get(path);
    if (!entry) throw new Error(`Arquivo não encontrado: ${path}`);
    return new Uint8Array(entry.data);
  }

  async writeBinary(path: string, data: Uint8Array): Promise<void> {
    const now = Date.now();
    const existing = this.files.get(path);
    this.files.set(path, {
      data: new Uint8Array(data),
      mtimeMs: now,
      ctimeMs: existing?.ctimeMs ?? now,
    });
  }

  async deleteFile(path: string): Promise<void> {
    this.files.delete(path);
  }

  async renameFile(oldPath: string, newPath: string): Promise<void> {
    const entry = this.files.get(oldPath);
    if (!entry) throw new Error(`Arquivo não encontrado para renomear: ${oldPath}`);
    this.files.delete(oldPath);
    this.files.set(newPath, { ...entry, mtimeMs: Date.now() });
  }
}
