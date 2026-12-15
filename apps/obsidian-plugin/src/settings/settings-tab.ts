import { App, Notice, PluginSettingTab, Setting } from 'obsidian';
import type { ConflictStrategy } from '@vaultbridge/sync-protocol';
import { getTranslations, type SupportedLocale } from '../i18n/pt-BR.js';
import type VaultBridgePlugin from '../main.js';
import { AuthModal } from '../ui/auth-modal.js';
import { ConflictsModal } from '../ui/conflicts-modal.js';
import { DevicesModal } from '../ui/devices-modal.js';
import { TrashModal } from '../ui/trash-modal.js';
import { VaultsModal } from '../ui/vaults-modal.js';

export class VaultBridgeSettingTab extends PluginSettingTab {
  private readonly plugin: VaultBridgePlugin;

  constructor(app: App, plugin: VaultBridgePlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  override display(): void {
    const { containerEl } = this;
    const t = getTranslations(this.plugin.settings.locale);
    const session = this.plugin.authService.getSessionState();

    containerEl.empty();

    // --- Seção 1: Servidor e Conta ---
    new Setting(containerEl).setName(t.settings.sectionAccount).setHeading();

    new Setting(containerEl)
      .setName(t.settings.languageName)
      .setDesc(t.settings.languageDesc)
      .addDropdown((dropdown) =>
        dropdown
          .addOption('pt-BR', 'Português (Brasil)')
          .addOption('en', 'English')
          .setValue(this.plugin.settings.locale)
          .onChange(async (value) => {
            this.plugin.settings.locale = value as SupportedLocale;
            await this.plugin.saveSettings();
            this.display();
          }),
      );

    new Setting(containerEl)
      .setName(t.settings.serverUrlName)
      .setDesc(t.settings.serverUrlDesc)
      .addText((text) =>
        text
          .setPlaceholder('https://sync.seudominio.com')
          .setValue(this.plugin.settings.serverUrl)
          .onChange(async (value) => {
            this.plugin.settings.serverUrl = value.trim().replace(/\/+$/, '');
            await this.plugin.saveSettings();
          }),
      );

    const effectiveDeviceName = this.plugin.settings.deviceName || 'Dispositivo Obsidian';

    new Setting(containerEl)
      .setName(t.settings.connectionStatusName)
      .setDesc(
        session.authenticated
          ? `Conectado • Dispositivo: ${effectiveDeviceName}`
          : 'Nenhuma conta conectada. Faça login ou crie uma conta no seu servidor.',
      )
      .addButton((btn) =>
        btn
          .setButtonText(session.authenticated ? 'Trocar conta' : 'Entrar / Cadastrar')
          .setCta()
          .onClick(() => {
            const modal = new AuthModal(this.app, this.plugin);
            const origClose = modal.onClose.bind(modal);
            modal.onClose = () => {
              origClose();
              this.display();
            };
            modal.open();
          }),
      )
      .addButton((btn) => {
        btn
          .setButtonText('Desconectar')
          .setWarning()
          .setDisabled(!session.authenticated)
          .onClick(async () => {
            await this.plugin.logoutAccount();
            new Notice('Sessão encerrada e chaves locais removidas.');
            this.display();
          });
      });

    // --- Seção 2: Cofre e Dispositivo ---
    new Setting(containerEl).setName(t.settings.sectionVault).setHeading();

    new Setting(containerEl)
      .setName(t.settings.deviceNameName)
      .setDesc(t.settings.deviceNameDesc)
      .addText((text) => {
        text.inputEl.autocomplete = 'off';
        text
          .setPlaceholder('Ex: Notebook Windows ou Celular Android')
          .setValue(this.plugin.settings.deviceName)
          .onChange(async (value) => {
            this.plugin.settings.deviceName = value.trim();
            await this.plugin.saveSettings();
          });
      })
      .addButton((btn) =>
        btn
          .setButtonText('Gerenciar Dispositivos')
          .setDisabled(!session.authenticated)
          .onClick(() => new DevicesModal(this.app, this.plugin).open()),
      );

    const vaultLabel = this.plugin.settings.linkedVaultName ?? 'Cofre conectado';
    const vaultStatusDesc = this.plugin.settings.linkedVaultId
      ? this.plugin.getSyncEngine()
        ? `${vaultLabel} — Sincronização ativa`
        : `${vaultLabel} — Bloqueado (clique em Gerenciar Cofres para digitar a senha E2EE)`
      : 'Nenhum cofre conectado ainda. Clique em Gerenciar Cofres para ativar ou conectar.';

    new Setting(containerEl)
      .setName(t.settings.linkedVaultName)
      .setDesc(vaultStatusDesc)
      .addButton((btn) =>
        btn
          .setButtonText('Gerenciar Cofres')
          .setCta()
          .setDisabled(!session.authenticated)
          .onClick(() => {
            const modal = new VaultsModal(this.app, this.plugin);
            const origClose = modal.onClose.bind(modal);
            modal.onClose = () => {
              origClose();
              this.display();
            };
            modal.open();
          }),
      );

    // --- Seção 3: Aparência, Temas e Plugins (Opcional) ---
    new Setting(containerEl).setName(t.settings.sectionConfigSync).setHeading();

    new Setting(containerEl)
      .setName(t.settings.syncThemesName)
      .setDesc(t.settings.syncThemesDesc)
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.configSync.syncThemes).onChange(async (value) => {
          this.plugin.settings.configSync.syncThemes = value;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName(t.settings.syncSnippetsName)
      .setDesc(t.settings.syncSnippetsDesc)
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.configSync.syncSnippets).onChange(async (value) => {
          this.plugin.settings.configSync.syncSnippets = value;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName(t.settings.syncHotkeysName)
      .setDesc(t.settings.syncHotkeysDesc)
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.configSync.syncHotkeysAndEditor)
          .onChange(async (value) => {
            this.plugin.settings.configSync.syncHotkeysAndEditor = value;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName(t.settings.syncPluginsName)
      .setDesc(t.settings.syncPluginsDesc)
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.configSync.syncCommunityPlugins)
          .onChange(async (value) => {
            this.plugin.settings.configSync.syncCommunityPlugins = value;
            await this.plugin.saveSettings();
          }),
      );

    // --- Seção 4: Sincronização e Segurança ---
    new Setting(containerEl).setName(t.settings.sectionSync).setHeading();

    new Setting(containerEl)
      .setName(t.settings.autoSyncName)
      .setDesc(t.settings.autoSyncDesc)
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.autoSync).onChange(async (value) => {
          this.plugin.settings.autoSync = value;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName(t.settings.reconcileIntervalName)
      .setDesc(t.settings.reconcileIntervalDesc)
      .addText((text) => {
        text.inputEl.addEventListener('focus', () => text.inputEl.select());
        text
          .setPlaceholder('300')
          .setValue(String(this.plugin.settings.reconcileIntervalSeconds))
          .onChange(async (value) => {
            const parsed = Number.parseInt(value, 10);
            if (!Number.isNaN(parsed) && parsed >= 30) {
              this.plugin.settings.reconcileIntervalSeconds = parsed;
              await this.plugin.saveSettings();
            }
          });
      });

    new Setting(containerEl)
      .setName(t.settings.maxFileSizeName)
      .setDesc(t.settings.maxFileSizeDesc)
      .addText((text) => {
        text.inputEl.addEventListener('focus', () => text.inputEl.select());
        text
          .setPlaceholder('50')
          .setValue(String(this.plugin.settings.maxFileSizeMb))
          .onChange(async (value) => {
            const parsed = Number.parseInt(value, 10);
            if (!Number.isNaN(parsed) && parsed >= 1 && parsed <= 500) {
              this.plugin.settings.maxFileSizeMb = parsed;
              await this.plugin.saveSettings();
            }
          });
      });

    new Setting(containerEl)
      .setName(t.settings.conflictStrategyName)
      .setDesc(t.settings.conflictStrategyDesc)
      .addDropdown((dropdown) =>
        dropdown
          .addOption('safe_auto_copy', t.settings.conflictSafeAutoCopy)
          .addOption('manual_resolution', t.settings.conflictManual)
          .setValue(this.plugin.settings.conflictStrategy)
          .onChange(async (value) => {
            this.plugin.settings.conflictStrategy = value as ConflictStrategy;
            await this.plugin.saveSettings();
          }),
      )
      .addButton((btn) =>
        btn
          .setButtonText('Ver Conflitos')
          .onClick(() => new ConflictsModal(this.app, this.plugin).open()),
      );

    new Setting(containerEl)
      .setName(t.settings.retentionDaysName)
      .setDesc(t.settings.retentionDaysDesc)
      .addText((text) => {
        text.inputEl.addEventListener('focus', () => text.inputEl.select());
        text
          .setPlaceholder('30')
          .setValue(String(this.plugin.settings.retentionDaysHint))
          .onChange(async (value) => {
            const parsed = Number.parseInt(value, 10);
            if (!Number.isNaN(parsed) && parsed >= 1 && parsed <= 365) {
              this.plugin.settings.retentionDaysHint = parsed;
              await this.plugin.saveSettings();
            }
          });
      })
      .addButton((btn) =>
        btn
          .setButtonText('Abrir Lixeira')
          .onClick(() => new TrashModal(this.app, this.plugin).open()),
      );

    new Setting(containerEl)
      .setName(t.settings.keepKeyInMemoryName)
      .setDesc(t.settings.keepKeyInMemoryDesc)
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.keepKeyInMemoryOnly).onChange(async (value) => {
          this.plugin.settings.keepKeyInMemoryOnly = value;
          await this.plugin.saveSettings();
        }),
      );
  }
}
