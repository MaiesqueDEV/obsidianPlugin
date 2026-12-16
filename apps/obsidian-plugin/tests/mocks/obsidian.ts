/**
 * Stub mínimo da API do Obsidian exclusivamente para execução de testes unitários em Node/Vitest.
 * Em produção, o esbuild mantém `obsidian` como módulo externo provido pelo runtime real do Obsidian.
 */

export function normalizePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\/|\/$/g, '');
}

export async function requestUrl(): Promise<never> {
  throw new Error('Obsidian requestUrl não disponível fora do runtime Obsidian; injete HttpTransport nos testes.');
}

export class Notice {
  readonly message: string;
  constructor(message: string) {
    this.message = message;
  }
}

export class Plugin {
  app: unknown;
  manifest: unknown;
  async loadData(): Promise<unknown> {
    return null;
  }
  async saveData(_data: unknown): Promise<void> {}
  addSettingTab(_tab: unknown): void {}
  addCommand(_cmd: unknown): void {}
  addStatusBarItem(): null {
    return null;
  }
  registerEvent(_ref: unknown): void {}
  registerView(_type: string, _creator: unknown): void {}
  registerInterval(_id: number): number {
    return _id;
  }
}

export class PluginSettingTab {
  app: unknown;
  containerEl: unknown;
  constructor(app: unknown, _plugin: unknown) {
    this.app = app;
  }
  display(): void {}
}

export class Modal {
  app: unknown;
  contentEl: unknown;
  constructor(app: unknown) {
    this.app = app;
  }
  open(): void {}
  close(): void {}
}

export class ItemView {
  leaf: unknown;
  contentEl: unknown;
  constructor(leaf: unknown) {
    this.leaf = leaf;
  }
}

export class Setting {
  constructor(_containerEl: unknown) {}
  setName(_name: string) { return this; }
  setDesc(_desc: string) { return this; }
  setHeading() { return this; }
  addText(_cb: unknown) { return this; }
  addToggle(_cb: unknown) { return this; }
  addDropdown(_cb: unknown) { return this; }
  addButton(_cb: unknown) { return this; }
}

export class TAbstractFile {
  path = '';
  name = '';
}

export class TFile extends TAbstractFile {
  stat = { mtime: 0, ctime: 0, size: 0 };
}

export class TFolder extends TAbstractFile {
  children: TAbstractFile[] = [];
}

export const Platform = {
  isDesktop: true,
  isMobile: false,
  isWin: true,
  isMacOS: false,
  isLinux: false,
  isAndroidApp: false,
  isIosApp: false,
};
