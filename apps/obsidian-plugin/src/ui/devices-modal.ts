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
  private showRevokedHistory = false;

  constructor(app: App, plugin: VaultBridgePlugin) {
    super(app);
    this.plugin = plugin;
  }

  override async onOpen(): Promise<void> {
    await this.render();
  }

  private renderDeviceCard(container: HTMLElement, dev: RemoteDeviceInfo): void {
    const card = container.createDiv({ cls: 'vaultbridge-list-item' });
    const title = dev.isCurrent ? `${dev.name} (Este dispositivo)` : dev.name;
    card.createDiv({ cls: 'vaultbridge-card-title', text: title });

    const statusLabel = dev.status === 'active' ? 'Ativo' : 'Revogado';
    card.createDiv({
      cls: 'vaultbridge-muted',
      text: `Plataforma: ${formatPlatform(dev.platform)} • Status: ${statusLabel} • Versão: ${dev.appVersion}`,
    });

    const activityLine =
      dev.status === 'revoked' && dev.revokedAt
        ? `Revogado em: ${new Date(dev.revokedAt).toLocaleString('pt-BR')}`
        : `Vinculado em: ${new Date(dev.createdAt).toLocaleString('pt-BR')} • Última atividade: ${new Date(dev.lastSeenAt).toLocaleString('pt-BR')}`;

    card.createDiv({
      cls: 'vaultbridge-muted',
      text: activityLine,
    });

    if (dev.status === 'active') {
      new Setting(card).addButton((btn) =>
        btn
          .setButtonText(dev.isCurrent ? 'Desconectar e revogar este dispositivo' : 'Revogar acesso')
          .setWarning()
          .onClick(async () => {
            btn.setDisabled(true);
            try {
              await this.plugin.authService.revokeDevice(dev.id);
              new Notice(`Acesso revogado: "${dev.name}" foi desconectado imediatamente.`);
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
    } else {
      new Setting(card).addButton((btn) =>
        btn
          .setButtonText('Excluir do histórico')
          .setWarning()
          .onClick(async () => {
            btn.setDisabled(true);
            try {
              await this.plugin.authService.deleteRevokedDevice(dev.id);
              new Notice(`Dispositivo "${dev.name}" removido permanentemente do histórico.`);
              await this.render();
            } catch (err) {
              new Notice(
                err instanceof Error ? err.message : 'Erro ao excluir dispositivo do histórico.',
              );
              btn.setDisabled(false);
            }
          }),
      );
    }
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

    const activeDevices = devices.filter((d) => d.status === 'active');
    const revokedDevices = devices.filter((d) => d.status === 'revoked');

    if (activeDevices.length === 0) {
      contentEl.createDiv({
        cls: 'vaultbridge-muted',
        text: 'Nenhum dispositivo ativo no momento.',
      });
    } else {
      for (const dev of activeDevices) {
        this.renderDeviceCard(contentEl, dev);
      }
    }

    if (revokedDevices.length > 0) {
      const toggleSetting = new Setting(contentEl)
        .setName(`Histórico de dispositivos revogados (${revokedDevices.length})`)
        .setDesc('Dispositivos revogados não possuem mais acesso aos seus cofres.');

      toggleSetting.addButton((btn) =>
        btn
          .setButtonText(this.showRevokedHistory ? 'Ocultar histórico' : 'Mostrar histórico')
          .onClick(async () => {
            this.showRevokedHistory = !this.showRevokedHistory;
            await this.render();
          }),
      );

      if (this.showRevokedHistory) {
        for (const dev of revokedDevices) {
          this.renderDeviceCard(contentEl, dev);
        }
      }
    }
  }
}
