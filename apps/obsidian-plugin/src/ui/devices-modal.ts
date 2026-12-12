import { App, Modal, Notice, Setting } from 'obsidian';
import type { RemoteDeviceInfo } from '../auth/auth-service.js';
import type VaultBridgePlugin from '../main.js';

function formatPlatform(platform: string): string {
  const labels: Record<string, string> = {
    windows: 'Windows',
    linux: 'Linux',
    macos: 'macOS',
    android: 'Android',
    ios: 'iOS',
  };
  return labels[platform] ?? platform;
}

export class DevicesModal extends Modal {
  private readonly plugin: VaultBridgePlugin;

  constructor(app: App, plugin: VaultBridgePlugin) {
    super(app);
    this.plugin = plugin;
  }

  override async onOpen(): Promise<void> {
    await this.render();
  }

  private async render(): Promise<void> {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl('h2', { text: 'Dispositivos conectados' });

    if (!this.plugin.authService.getSessionState().authenticated) {
      contentEl.createDiv({
        cls: 'vaultbridge-muted',
        text: 'Conecte sua conta para visualizar e gerenciar dispositivos.',
      });
      return;
    }

    const loading = contentEl.createDiv({ text: 'Carregando dispositivos...' });
    let devices: RemoteDeviceInfo[] = [];
    try {
      devices = await this.plugin.authService.listDevices();
    } catch (err) {
      loading.setText(err instanceof Error ? err.message : 'Erro ao listar dispositivos.');
      return;
    }
    loading.remove();

    if (devices.length === 0) {
      contentEl.createDiv({ cls: 'vaultbridge-muted', text: 'Nenhum dispositivo registrado.' });
      return;
    }

    for (const dev of devices) {
      const card = contentEl.createDiv({ cls: 'vaultbridge-list-item' });
      const title = dev.isCurrent ? `${dev.name} (Este dispositivo)` : dev.name;
      card.createDiv({ cls: 'vaultbridge-card-title', text: title });

      const statusLabel = dev.status === 'active' ? 'Ativo' : 'Revogado';
      card.createDiv({
        cls: 'vaultbridge-muted',
        text: `Plataforma: ${formatPlatform(dev.platform)} • Status: ${statusLabel} • Versão: ${dev.appVersion}`,
      });
      card.createDiv({
        cls: 'vaultbridge-muted',
        text: `Vinculado em: ${new Date(dev.createdAt).toLocaleString('pt-BR')} • Última atividade: ${new Date(dev.lastSeenAt).toLocaleString('pt-BR')}`,
      });

      if (dev.status === 'active') {
        new Setting(card).addButton((btn) =>
          btn
            .setButtonText(dev.isCurrent ? 'Revogar este dispositivo' : 'Revogar acesso')
            .setWarning()
            .onClick(async () => {
              btn.setDisabled(true);
              try {
                await this.plugin.authService.revokeDevice(dev.id);
                new Notice(`Dispositivo "${dev.name}" revogado imediatamente.`);
                if (dev.isCurrent) {
                  await this.plugin.logoutAccount();
                  this.close();
                  return;
                }
                await this.render();
              } catch (err) {
                new Notice(err instanceof Error ? err.message : 'Erro ao revogar dispositivo.');
                btn.setDisabled(false);
              }
            }),
        );
      }
    }
  }
}
