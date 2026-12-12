import { App, Modal, Notice, Setting } from 'obsidian';
import type VaultBridgePlugin from '../main.js';
import type { TrashItemDecrypted } from '../sync/sync-engine.js';

export class TrashModal extends Modal {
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
    contentEl.createEl('h2', { text: 'Lixeira Remota e Recuperação' });

    const engine = this.plugin.getSyncEngine();
    if (!engine) {
      contentEl.createDiv({
        cls: 'vaultbridge-muted',
        text: 'Vincule e desbloqueie um cofre para visualizar arquivos excluídos recuperáveis.',
      });
      return;
    }

    const loading = contentEl.createDiv({ text: 'Carregando arquivos excluídos...' });
    let items: TrashItemDecrypted[] = [];
    try {
      items = await engine.listTrash();
    } catch (err) {
      loading.setText(err instanceof Error ? err.message : 'Erro ao consultar lixeira.');
      return;
    }
    loading.remove();

    if (items.length === 0) {
      contentEl.createDiv({
        cls: 'vaultbridge-muted',
        text: 'Nenhum arquivo excluído dentro do período de retenção.',
      });
      return;
    }

    for (const item of items) {
      const card = contentEl.createDiv({ cls: 'vaultbridge-list-item' });
      card.createDiv({ cls: 'vaultbridge-card-title', text: item.path });
      const deletedStr = item.deletedAt ? new Date(item.deletedAt).toLocaleString('pt-BR') : '—';
      const retainStr = item.retentionUntil
        ? new Date(item.retentionUntil).toLocaleDateString('pt-BR')
        : '—';
      card.createDiv({
        cls: 'vaultbridge-muted',
        text: `Excluído em: ${deletedStr} • Retenção até: ${retainStr}`,
      });

      if (item.restorableRevision !== null) {
        new Setting(card).addButton((btn) =>
          btn
            .setButtonText('Restaurar arquivo')
            .setCta()
            .onClick(async () => {
              btn.setDisabled(true);
              try {
                await engine.restoreFromTrash(item);
                new Notice(`Arquivo restaurado: ${item.path}`);
                await this.render();
              } catch (err) {
                new Notice(err instanceof Error ? err.message : 'Erro ao restaurar arquivo.');
                btn.setDisabled(false);
              }
            }),
        );
      }
    }
  }
}
