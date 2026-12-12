import { App, Modal, Notice, Setting } from 'obsidian';
import type VaultBridgePlugin from '../main.js';
import type { SyncConflictRecord } from '../sync/sync-engine.js';

export class ConflictsModal extends Modal {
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
    contentEl.createEl('h2', { text: 'Conflitos de Sincronização' });

    const engine = this.plugin.getSyncEngine();
    if (!engine) {
      contentEl.createDiv({
        cls: 'vaultbridge-muted',
        text: 'Nenhum cofre ativo para inspecionar conflitos.',
      });
      return;
    }

    const conflicts: SyncConflictRecord[] = await engine.listConflicts();
    if (conflicts.length === 0) {
      contentEl.createDiv({
        cls: 'vaultbridge-muted',
        text: 'Nenhum conflito pendente. Todas as notas estão consistentes.',
      });
      return;
    }

    const kindLabels: Record<SyncConflictRecord['kind'], string> = {
      edit_vs_edit: 'Edição simultânea (cópia de conflito preservada)',
      edit_vs_delete: 'Editado localmente enquanto excluído em outro dispositivo',
      manual_staged: 'Aguardando resolução manual antes de aplicar versão remota',
    };

    for (const conflict of conflicts) {
      const card = contentEl.createDiv({ cls: 'vaultbridge-list-item' });
      card.createDiv({ cls: 'vaultbridge-card-title', text: conflict.path });
      card.createDiv({ cls: 'vaultbridge-muted', text: kindLabels[conflict.kind] });
      if (conflict.conflictCopyPath) {
        card.createDiv({
          cls: 'vaultbridge-muted',
          text: `Cópia preservada: ${conflict.conflictCopyPath}`,
        });
      }

      new Setting(card)
        .addButton((b) =>
          b.setButtonText('Manter Local').onClick(async () => {
            await engine.resolveConflict(conflict.id, 'keep_local');
            await engine.syncNow().catch(() => {});
            new Notice(`Conflito resolvido (versão local mantida): ${conflict.path}`);
            await this.render();
          }),
        )
        .addButton((b) =>
          b.setButtonText('Manter Remoto').onClick(async () => {
            await engine.resolveConflict(conflict.id, 'keep_remote');
            await engine.syncNow().catch(() => {});
            new Notice(`Conflito resolvido (versão remota mantida): ${conflict.path}`);
            await this.render();
          }),
        )
        .addButton((b) =>
          b
            .setButtonText('Manter Ambos')
            .setCta()
            .onClick(async () => {
              await engine.resolveConflict(conflict.id, 'keep_both');
              await engine.syncNow().catch(() => {});
              new Notice(`Conflito resolvido mantendo ambas as versões: ${conflict.path}`);
              await this.render();
            }),
        );
    }
  }
}
