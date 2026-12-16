import { Notice, Platform as ObsidianPlatform, Plugin, TFile, TFolder } from 'obsidian';
import type { VaultKeyring } from '@vaultbridge/crypto';
import type { Platform } from '@vaultbridge/shared';
import type { SyncStatusIndicator } from '@vaultbridge/sync-protocol';
import { AuthService } from './auth/auth-service.js';
import { DeviceKeyStore } from './crypto/keystore.js';
import { getTranslations } from './i18n/pt-BR.js';
import { VaultBridgeSettingTab } from './settings/settings-tab.js';
import {
  DEFAULT_SETTINGS,
  sanitizeSettings,
  type VaultBridgeSettings,
} from './settings/types.js';
import { IndexedDbKeyValueStore } from './storage/kv-store.js';
import { SyncEngine } from './sync/sync-engine.js';
import { ObsidianVaultFsAdapter } from './sync/vault-fs-adapter.js';
import { VaultBridgeWsClient } from './sync/ws-client.js';
import { ConflictsModal } from './ui/conflicts-modal.js';
import { DevicesModal } from './ui/devices-modal.js';
import { SyncPanelView, VAULTBRIDGE_PANEL_VIEW_TYPE } from './ui/sync-panel-view.js';
import { TrashModal } from './ui/trash-modal.js';
import { VaultsModal } from './ui/vaults-modal.js';

function detectObsidianPlatform(): Platform {
  if (ObsidianPlatform.isAndroidApp) return 'android';
  if (ObsidianPlatform.isIosApp) return 'ios';
  if (ObsidianPlatform.isWin) return 'windows';
  if (ObsidianPlatform.isMacOS) return 'macos';
  return 'linux';
}

export default class VaultBridgePlugin extends Plugin {
  override settings: VaultBridgeSettings = { ...DEFAULT_SETTINGS };
  kvStore!: IndexedDbKeyValueStore;
  keyStore!: DeviceKeyStore;
  authService!: AuthService;

  private syncEngine: SyncEngine | null = null;
  private wsClient: VaultBridgeWsClient | null = null;
  private statusBarEl: HTMLElement | null = null;
  private currentStatus: SyncStatusIndicator = 'offline';
  private debounceSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private boundOnlineHandler: (() => void) | null = null;
  private boundVisibilityHandler: (() => void) | null = null;

  override async onload(): Promise<void> {
    await this.loadSettings();
    const t = getTranslations(this.settings.locale);

    const vaultScope = this.app.vault.getName() || 'default';
    this.kvStore = new IndexedDbKeyValueStore(vaultScope);
    this.keyStore = new DeviceKeyStore(this.kvStore);

    this.authService = new AuthService({
      getServerUrl: () => this.settings.serverUrl,
      keyStore: this.keyStore,
      onDeviceIdAssigned: async (deviceId) => {
        if (this.settings.deviceId !== deviceId) {
          this.settings.deviceId = deviceId;
          await this.saveSettings();
        }
      },
      onSessionRevoked: () => {
        this.teardownSyncRuntime();
        this.updateStatusBar('offline');
        new Notice(t.notices.deviceRevoked);
      },
    });

    this.registerView(VAULTBRIDGE_PANEL_VIEW_TYPE, (leaf) => new SyncPanelView(leaf, this));
    this.addSettingTab(new VaultBridgeSettingTab(this.app, this));

    this.addRibbonIcon('refresh-cw', 'VaultSINC — Painel de Sincronização', () => {
      void this.activateSyncPanelView();
    });

    this.statusBarEl = this.addStatusBarItem();
    this.updateStatusBar('offline');

    this.registerCommands();
    this.registerVaultWatchers();
    this.registerLifecycleHooks();

    // Tenta restaurar sessão e cofre desbloqueado de forma silenciosa ao abrir
    this.app.workspace.onLayoutReady(() => {
      void this.bootstrapSessionAndSync();
    });
  }

  override onunload(): void {
    this.teardownSyncRuntime();
    if (this.boundOnlineHandler && typeof window !== 'undefined') {
      window.removeEventListener('online', this.boundOnlineHandler);
    }
    if (this.boundVisibilityHandler && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.boundVisibilityHandler);
    }
    this.statusBarEl = null;
  }

  private registerCommands(): void {
    const t = getTranslations(this.settings.locale);

    this.addCommand({
      id: 'vaultbridge-open-panel',
      name: t.commands.openSyncPanel,
      callback: () => void this.activateSyncPanelView(),
    });

    this.addCommand({
      id: 'vaultbridge-sync-now',
      name: t.commands.syncNow,
      callback: () => void this.triggerManualSync(),
    });

    this.addCommand({
      id: 'vaultbridge-manage-vaults',
      name: t.commands.manageVaults,
      callback: () => new VaultsModal(this.app, this).open(),
    });

    this.addCommand({
      id: 'vaultbridge-manage-devices',
      name: t.commands.manageDevices,
      callback: () => new DevicesModal(this.app, this).open(),
    });

    this.addCommand({
      id: 'vaultbridge-open-conflicts',
      name: t.commands.openConflicts,
      callback: () => new ConflictsModal(this.app, this).open(),
    });

    this.addCommand({
      id: 'vaultbridge-open-trash',
      name: t.commands.openTrash,
      callback: () => new TrashModal(this.app, this).open(),
    });
  }

  private registerVaultWatchers(): void {
    const scheduleAutoSync = () => {
      if (!this.settings.autoSync || !this.syncEngine) return;
      if (this.debounceSyncTimer) clearTimeout(this.debounceSyncTimer);
      this.debounceSyncTimer = setTimeout(() => {
        this.debounceSyncTimer = null;
        void this.syncEngine?.syncNow().catch(() => {});
      }, 1500);
    };

    this.registerEvent(
      this.app.vault.on('create', (file) => {
        if (!this.syncEngine) return;
        if (file instanceof TFile) {
          void this.syncEngine.enqueueLocalUpsert(file.path).then(scheduleAutoSync);
        } else if (file instanceof TFolder && file.path && file.path !== '/') {
          void this.syncEngine.enqueueLocalFolderCreate(file.path).then(scheduleAutoSync);
        }
      }),
    );

    this.registerEvent(
      this.app.vault.on('modify', (file) => {
        if (!(file instanceof TFile) || !this.syncEngine) return;
        void this.syncEngine.enqueueLocalUpsert(file.path).then(scheduleAutoSync);
      }),
    );

    this.registerEvent(
      this.app.vault.on('delete', (file) => {
        if (!this.syncEngine) return;
        if (file instanceof TFile) {
          void this.syncEngine.enqueueLocalDelete(file.path).then(scheduleAutoSync);
        } else if (file instanceof TFolder && file.path && file.path !== '/') {
          void this.syncEngine.enqueueLocalFolderDelete(file.path).then(scheduleAutoSync);
        }
      }),
    );

    this.registerEvent(
      this.app.vault.on('rename', (file, oldPath) => {
        if (!this.syncEngine) return;
        if (file instanceof TFile) {
          void this.syncEngine.enqueueLocalRename(oldPath, file.path).then(scheduleAutoSync);
        } else if (file instanceof TFolder && file.path && file.path !== '/') {
          void this.syncEngine.enqueueLocalFolderRename(oldPath, file.path).then(scheduleAutoSync);
        }
      }),
    );
  }

  private registerLifecycleHooks(): void {
    // Retoma sincronização imediatamente quando a rede volta ou o app Mobile volta ao primeiro plano
    if (typeof window !== 'undefined') {
      this.boundOnlineHandler = () => {
        if (!this.settings.autoSync) return;
        void (async () => {
          if (!this.authService.getSessionState().authenticated) {
            const restored = await this.authService.refreshSession().catch(() => false);
            if (restored) {
              await this.tryAutoUnlockLinkedVault(true);
            }
          }
          await this.syncEngine?.syncNow().catch(() => {});
        })();
      };
      window.addEventListener('online', this.boundOnlineHandler);
    }

    if (typeof document !== 'undefined') {
      this.boundVisibilityHandler = () => {
        if (document.visibilityState === 'visible' && this.settings.autoSync && this.syncEngine) {
          void this.syncEngine.syncNow().catch(() => {});
        }
      };
      document.addEventListener('visibilitychange', this.boundVisibilityHandler);
    }

    // Reconciliação periódica segura
    this.registerInterval(
      window.setInterval(() => {
        if (!this.settings.autoSync || !this.syncEngine) return;
        void this.syncEngine
          .reconcileLocalVault()
          .then(() => this.syncEngine?.syncNow())
          .catch(() => {});
      }, this.settings.reconcileIntervalSeconds * 1000),
    );
  }

  private async tryAutoUnlockLinkedVault(startNetwork: boolean): Promise<boolean> {
    if (!this.settings.linkedVaultId || this.settings.keepKeyInMemoryOnly) {
      return false;
    }
    const keyring = await this.keyStore.loadVaultKeyring(this.settings.linkedVaultId);
    if (!keyring) {
      return false;
    }
    await this.activateVaultSync(
      this.settings.linkedVaultId,
      keyring,
      this.settings.linkedVaultName ?? undefined,
      startNetwork,
    );
    return true;
  }

  private async bootstrapSessionAndSync(): Promise<void> {
    if (!this.settings.serverUrl) return;

    const restored = await this.authService.refreshSession().catch(() => false);
    const unlocked = await this.tryAutoUnlockLinkedVault(restored);

    if (restored && unlocked && this.settings.autoSync) {
      await this.syncEngine?.reconcileLocalVault();
      await this.syncEngine?.syncNow().catch(() => {});
    }
    this.refreshOpenPanels();
  }

  async loginAccount(email: string, password: string): Promise<void> {
    await this.authService.login({
      email,
      password,
      deviceId: this.settings.deviceId ?? undefined,
      deviceName: this.settings.deviceName || 'Dispositivo Obsidian',
      platform: detectObsidianPlatform(),
      appVersion: this.manifest.version,
    });
    const unlocked = await this.tryAutoUnlockLinkedVault(true);
    if (unlocked && this.settings.autoSync) {
      void this.syncEngine
        ?.reconcileLocalVault()
        .then(() => this.syncEngine?.syncNow())
        .catch(() => {});
    }
    this.refreshOpenPanels();
  }

  async registerAccount(email: string, password: string, inviteCode?: string): Promise<void> {
    await this.authService.register({
      email,
      password,
      deviceName: this.settings.deviceName || 'Dispositivo Obsidian',
      platform: detectObsidianPlatform(),
      appVersion: this.manifest.version,
      inviteCode,
    });
    this.refreshOpenPanels();
  }

  async logoutAccount(): Promise<void> {
    this.teardownSyncRuntime();
    await this.authService.logout();
    this.settings.linkedVaultId = null;
    this.settings.linkedVaultName = null;
    await this.saveSettings();
    this.updateStatusBar('offline');
    this.refreshOpenPanels();
  }

  async activateVaultSync(
    vaultId: string,
    keyring: VaultKeyring,
    vaultName?: string,
    startNetwork = true,
  ): Promise<void> {
    this.teardownSyncRuntime();

    this.settings.linkedVaultId = vaultId;
    if (vaultName && vaultName.trim().length > 0) {
      this.settings.linkedVaultName = vaultName.trim();
    }
    await this.saveSettings();
    await this.keyStore.saveVaultKeyring(keyring, this.settings.keepKeyInMemoryOnly);

    const session = this.authService.getSessionState();
    this.syncEngine = new SyncEngine({
      config: {
        vaultId,
        deviceId: session.device?.id ?? this.settings.deviceId ?? 'unknown',
        deviceName: this.settings.deviceName || 'Dispositivo Obsidian',
        maxFileSizeMb: this.settings.maxFileSizeMb,
        conflictStrategy: this.settings.conflictStrategy,
        ignorePatterns: this.settings.ignorePatterns,
        configSync: this.settings.configSync,
      },
      fs: new ObsidianVaultFsAdapter(this.app, () => this.settings.configSync),
      store: this.kvStore,
      http: this.authService.http,
      keyring,
      onMetricsChanged: (metrics) => {
        this.updateStatusBar(metrics.status);
        this.refreshOpenPanels();
      },
    });

    if (startNetwork && this.authService.getSessionState().authenticated) {
      this.wsClient = new VaultBridgeWsClient({
        getServerUrl: () => this.settings.serverUrl,
        getAccessToken: () => this.authService.getAccessToken(),
        getVaultId: () => this.settings.linkedVaultId,
        onVaultChanged: () => {
          if (this.settings.autoSync) {
            void this.syncEngine?.syncNow().catch(() => {});
          }
        },
        onConnectionStateChange: (connected) => {
          this.syncEngine?.setWsConnected(connected);
        },
        onRevoked: () => {
          const t = getTranslations(this.settings.locale);
          this.teardownSyncRuntime();
          void this.keyStore.wipeAllSecrets();
          this.updateStatusBar('offline');
          new Notice(t.notices.deviceRevoked);
        },
      });
      this.wsClient.start();
    }
    this.refreshOpenPanels();
  }

  async unlinkCurrentVault(): Promise<void> {
    const oldVaultId = this.settings.linkedVaultId;
    this.teardownSyncRuntime();
    if (oldVaultId) {
      await this.keyStore.removeVaultKeyring(oldVaultId);
    }
    await this.kvStore.clear('sync_state');
    await this.kvStore.clear('op_queue');
    await this.kvStore.clear('conflicts');
    this.settings.linkedVaultId = null;
    this.settings.linkedVaultName = null;
    await this.saveSettings();
    this.updateStatusBar('offline');
    this.refreshOpenPanels();
  }

  private teardownSyncRuntime(): void {
    if (this.debounceSyncTimer) {
      clearTimeout(this.debounceSyncTimer);
      this.debounceSyncTimer = null;
    }
    this.wsClient?.stop();
    this.wsClient = null;
    this.syncEngine = null;
  }

  getSyncEngine(): SyncEngine | null {
    return this.syncEngine;
  }

  async triggerManualSync(): Promise<void> {
    const t = getTranslations(this.settings.locale);
    if (!this.settings.serverUrl || !this.authService.getSessionState().authenticated) {
      new Notice(t.notices.syncNotConfigured);
      return;
    }
    if (!this.syncEngine) {
      new Notice(t.notices.vaultLocked);
      new VaultsModal(this.app, this).open();
      return;
    }
    await this.syncEngine.reconcileLocalVault();
    await this.syncEngine.syncNow();
    new Notice(t.notices.syncCompleted);
  }

  async activateSyncPanelView(): Promise<void> {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VAULTBRIDGE_PANEL_VIEW_TYPE)[0];
    if (!leaf) {
      leaf = workspace.getRightLeaf(false) ?? workspace.getLeaf(true);
      await leaf.setViewState({ type: VAULTBRIDGE_PANEL_VIEW_TYPE, active: true });
    }
    workspace.revealLeaf(leaf);
  }

  private refreshOpenPanels(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VAULTBRIDGE_PANEL_VIEW_TYPE)) {
      if (leaf.view instanceof SyncPanelView) {
        leaf.view.render();
      }
    }
  }

  async loadSettings(): Promise<void> {
    const raw = await this.loadData();
    this.settings = sanitizeSettings(raw);
  }

  async saveSettings(): Promise<void> {
    this.settings = sanitizeSettings(this.settings);
    await this.saveData(this.settings);
  }

  updateStatusBar(status: SyncStatusIndicator): void {
    this.currentStatus = status;
    if (!this.statusBarEl) return;
    const t = getTranslations(this.settings.locale);
    this.statusBarEl.empty();

    const lastError = this.syncEngine?.getMetrics().lastError;
    if (lastError) {
      this.statusBarEl.setAttribute('title', `VaultSINC: ${lastError}`);
    } else {
      this.statusBarEl.removeAttribute('title');
    }

    const badge = this.statusBarEl.createSpan({ cls: 'vaultbridge-status-badge' });
    badge.createSpan({ cls: `vaultbridge-status-dot vaultbridge-status-dot--${status}` });
    badge.createSpan({ text: `${t.pluginName}: ${t.status[status]}` });
  }

  getStatus(): SyncStatusIndicator {
    return this.currentStatus;
  }
}
