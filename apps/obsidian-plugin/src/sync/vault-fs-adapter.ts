import { normalizePath, TFile, TFolder, type App } from 'obsidian';
import { DEFAULT_CONFIG_SYNC, type ObsidianConfigSyncOptions } from '../settings/types.js';
import { shouldIgnoreVaultPath } from './ignore-matcher.js';

const IGNORABLE_OS_FOLDER_FILES = new Set(['desktop.ini', 'thumbs.db', '.ds_store']);

function isIgnorableOsFile(filePath: string): boolean {
  const base = filePath.split('/').pop()?.toLowerCase() ?? '';
  return IGNORABLE_OS_FOLDER_FILES.has(base);
}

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
  listFolders(): Promise<string[]>;
  exists(path: string): Promise<boolean>;
  stat(path: string): Promise<VaultFileInfo | null>;
  readBinary(path: string): Promise<Uint8Array>;
  writeBinary(path: string, data: Uint8Array): Promise<void>;
  deleteFile(path: string): Promise<void>;
  renameFile(oldPath: string, newPath: string): Promise<void>;
  createFolder(path: string): Promise<void>;
  deleteFolderIfEmpty(path: string): Promise<boolean>;
  renameFolder(oldPath: string, newPath: string): Promise<void>;
}

export class ObsidianVaultFsAdapter implements VaultFsAdapter {
  private readonly app: App;
  private readonly getConfigSync: () => ObsidianConfigSyncOptions;

  constructor(app: App, getConfigSync?: () => ObsidianConfigSyncOptions) {
    this.app = app;
    this.getConfigSync = getConfigSync ?? (() => DEFAULT_CONFIG_SYNC);
  }

  private async ensureDir(dirPath: string): Promise<void> {
    const parts = dirPath.split('/').filter(Boolean);
    let current = '';
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      if (!(await this.app.vault.adapter.exists(current))) {
        try {
          await this.app.vault.createFolder(current);
        } catch {
          if (!(await this.app.vault.adapter.exists(current))) {
            await this.app.vault.adapter.mkdir(current);
          }
        }
      }
    }
  }

  private async ensureParentDir(filePath: string): Promise<void> {
    const lastSlash = filePath.lastIndexOf('/');
    if (lastSlash <= 0) return;
    await this.ensureDir(filePath.slice(0, lastSlash));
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

  async listFolders(): Promise<string[]> {
    const folders: string[] = [];
    for (const item of this.app.vault.getAllLoadedFiles()) {
      if (item instanceof TFolder && item.path && item.path !== '/') {
        folders.push(item.path);
      }
    }
    return folders;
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
    const abstract = this.app.vault.getAbstractFileByPath(path);
    if (abstract instanceof TFile) {
      await this.app.vault.delete(abstract);
      return;
    }
    if (await this.app.vault.adapter.exists(path)) {
      await this.app.vault.adapter.remove(path);
    }
  }

  async renameFile(oldPath: string, newPath: string): Promise<void> {
    await this.ensureParentDir(newPath);
    const abstract = this.app.vault.getAbstractFileByPath(oldPath);
    if (abstract instanceof TFile) {
      await this.app.vault.rename(abstract, newPath);
      return;
    }
    await this.app.vault.adapter.rename(oldPath, newPath);
  }

  async createFolder(path: string): Promise<void> {
    await this.ensureDir(path);
  }

  async deleteFolderIfEmpty(path: string): Promise<boolean> {
    const norm = normalizePath(path);
    if (!(await this.app.vault.adapter.exists(norm))) {
      return true;
    }
    const st = await this.app.vault.adapter.stat(norm);
    if (!st || st.type !== 'folder') {
      return false;
    }
    const listed = await this.app.vault.adapter.list(norm);
    const realFiles = listed.files.filter((f) => !isIgnorableOsFile(f));
    if (realFiles.length > 0 || listed.folders.length > 0) {
      return false;
    }

    const existsStill = async (): Promise<boolean> => this.app.vault.adapter.exists(norm);
    const getFolder = (): TFolder | null => {
      const abstract = this.app.vault.getAbstractFileByPath(norm);
      return abstract instanceof TFolder ? abstract : null;
    };

    // 1. Tenta API oficial do Obsidian com force=true (já validamos acima que não há arquivos reais nem subpastas).
    // No Windows, `force=false` falha se houver arquivos ocultos de SO (desktop.ini) ou handle do watcher.
    let lastErr: unknown = null;
    try {
      const folder = getFolder();
      if (folder) {
        await this.app.vault.delete(folder, true);
      } else {
        await this.app.vault.adapter.rmdir(norm, true);
      }
      if (!(await existsStill())) {
        return true;
      }
    } catch (err) {
      lastErr = err;
    }

    // 2. Retry após breve pausa (no Windows, antivírus/indexador/chokidar podem segurar o handle brevemente)
    await new Promise((resolve) => setTimeout(resolve, 200));
    if (!(await existsStill())) {
      return true;
    }

    try {
      await this.app.vault.adapter.rmdir(norm, true);
      if (!(await existsStill())) {
        return true;
      }
    } catch (err) {
      lastErr = err;
    }

    // 3. Fallback final para Windows: mover para a lixeira local do Obsidian (.trash)
    // (rename/move frequentemente funciona no Windows mesmo quando rmdir retorna EPERM/EBUSY)
    await new Promise((resolve) => setTimeout(resolve, 200));
    if (!(await existsStill())) {
      return true;
    }

    try {
      const folder = getFolder();
      if (folder) {
        await this.app.vault.trash(folder, false);
        if (!(await existsStill())) {
          return true;
        }
      }
    } catch (err) {
      lastErr = err;
    }

    if (lastErr) {
      console.warn('[VaultSINC] Não foi possível remover pasta vazia localmente:', lastErr);
    }
    return !(await existsStill());
  }

  async renameFolder(oldPath: string, newPath: string): Promise<void> {
    if (!(await this.app.vault.adapter.exists(oldPath))) {
      await this.createFolder(newPath);
      return;
    }
    if (await this.app.vault.adapter.exists(newPath)) {
      await this.deleteFolderIfEmpty(oldPath);
      return;
    }
    await this.ensureParentDir(newPath);
    const abstract = this.app.vault.getAbstractFileByPath(oldPath);
    if (abstract instanceof TFolder) {
      await this.app.vault.rename(abstract, newPath);
      return;
    }
    await this.app.vault.adapter.rename(oldPath, newPath);
  }
}

export class InMemoryVaultFsAdapter implements VaultFsAdapter {
  private readonly files = new Map<
    string,
    { data: Uint8Array; mtimeMs: number; ctimeMs: number }
  >();
  private readonly folders = new Set<string>();

  private ensureParentFolders(targetPath: string): void {
    const parts = targetPath.split('/').filter(Boolean);
    let current = '';
    for (let i = 0; i < parts.length - 1; i++) {
      current = current ? `${current}/${parts[i]}` : (parts[i] ?? '');
      if (current) this.folders.add(current);
    }
  }

  async listFiles(): Promise<VaultFileInfo[]> {
    return Array.from(this.files.entries()).map(([path, entry]) => ({
      path,
      size: entry.data.byteLength,
      mtimeMs: entry.mtimeMs,
      ctimeMs: entry.ctimeMs,
    }));
  }

  async listFolders(): Promise<string[]> {
    return Array.from(this.folders).sort();
  }

  async exists(path: string): Promise<boolean> {
    return this.files.has(path) || this.folders.has(path);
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
    this.ensureParentFolders(path);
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
    this.ensureParentFolders(newPath);
    this.files.set(newPath, { ...entry, mtimeMs: Date.now() });
  }

  async createFolder(path: string): Promise<void> {
    const parts = path.split('/').filter(Boolean);
    let current = '';
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      this.folders.add(current);
    }
  }

  async deleteFolderIfEmpty(path: string): Promise<boolean> {
    if (!this.folders.has(path)) return false;
    const prefix = `${path}/`;
    for (const f of this.files.keys()) {
      if (f.startsWith(prefix)) return false;
    }
    for (const d of this.folders) {
      if (d.startsWith(prefix)) return false;
    }
    this.folders.delete(path);
    return true;
  }

  async renameFolder(oldPath: string, newPath: string): Promise<void> {
    if (!this.folders.has(oldPath)) {
      await this.createFolder(newPath);
      return;
    }
    if (this.folders.has(newPath)) {
      await this.deleteFolderIfEmpty(oldPath);
      return;
    }

    const oldPrefix = `${oldPath}/`;
    this.folders.delete(oldPath);
    await this.createFolder(newPath);

    for (const d of Array.from(this.folders)) {
      if (d.startsWith(oldPrefix)) {
        this.folders.delete(d);
        this.folders.add(`${newPath}/${d.slice(oldPrefix.length)}`);
      }
    }

    for (const [f, entry] of Array.from(this.files.entries())) {
      if (f.startsWith(oldPrefix)) {
        this.files.delete(f);
        this.files.set(`${newPath}/${f.slice(oldPrefix.length)}`, entry);
      }
    }
  }
}
