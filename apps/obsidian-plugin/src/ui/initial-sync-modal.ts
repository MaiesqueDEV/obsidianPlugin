import { App, Modal, Notice, Setting } from 'obsidian';
import type { InitialSyncDivergentStrategy, InitialSyncPlan } from '@vaultbridge/sync-protocol';
import type VaultBridgePlugin from '../main.js';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export class InitialSyncModal extends Modal {
  private readonly plugin: VaultBridgePlugin;
  private readonly plan: InitialSyncPlan;
  private readonly latestSeq: number;
  private strategy: InitialSyncDivergentStrategy = 'keep_both';

  constructor(app: App, plugin: VaultBridgePlugin, plan: InitialSyncPlan, latestSeq: number) {
    super(app);
    this.plugin = plugin;
    this.plan = plan;
    this.latestSeq = latestSeq;
  }

  override onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();

    contentEl.createEl('h2', { text: 'Resumo da Sincronização Inicial' });
    contentEl.createDiv({
      cls: 'vaultbridge-muted',
      text: 'Revise as diferenças detectadas entre este cofre local e o espaço remoto antes de sincronizar.',
    });

    const grid = contentEl.createDiv({ cls: 'vaultbridge-grid' });
    const addMetric = (label: string, value: string) => {
      const box = grid.createDiv({ cls: 'vaultbridge-metric' });
      box.createDiv({ cls: 'vaultbridge-metric-label', text: label });
      box.createDiv({ cls: 'vaultbridge-metric-value', text: value });
    };

    addMetric('Somente locais (enviar)', `${this.plan.onlyLocal.length} (${formatBytes(this.plan.totalUploadBytes)})`);
    addMetric('Somente remotos (baixar)', `${this.plan.onlyRemote.length} (${formatBytes(this.plan.totalDownloadBytes)})`);
    addMetric('Idênticos (sem tráfego)', String(this.plan.identical.length));
    addMetric('Divergentes (mesmo caminho)', String(this.plan.divergent.length));

    if (this.plan.divergent.length > 0) {
      contentEl.createEl('h3', { text: 'Arquivos divergentes detectados' });
      contentEl.createDiv({
        cls: 'vaultbridge-muted',
        text: 'Nenhum arquivo será sobrescrito silenciosamente. Escolha como tratar arquivos que existem nos dois lados com conteúdos diferentes:',
      });

      new Setting(contentEl)
        .setName('Estratégia para arquivos divergentes')
        .addDropdown((dd) =>
          dd
            .addOption('keep_both', 'Manter ambos criando cópia de conflito (Recomendado)')
            .addOption('prefer_local', 'Priorizar versão local (enviar como nova revisão)')
            .addOption('prefer_remote', 'Priorizar versão remota (substituir local)')
            .setValue(this.strategy)
            .onChange((val) => {
              this.strategy = val as InitialSyncDivergentStrategy;
            }),
        );
    }

    new Setting(contentEl)
      .addButton((btn) =>
        btn.setButtonText('Cancelar').onClick(() => this.close()),
      )
      .addButton((btn) =>
        btn
          .setButtonText('Iniciar sincronização')
          .setCta()
          .onClick(async () => {
            btn.setDisabled(true);
            try {
              const engine = this.plugin.getSyncEngine();
              if (!engine) {
                new Notice('Motor de sincronização não inicializado.');
                return;
              }
              await engine.executeInitialSync(this.plan, this.latestSeq, this.strategy);
              new Notice('Sincronização inicial concluída com segurança!');
              this.close();
            } catch (err) {
              new Notice(err instanceof Error ? err.message : 'Erro na sincronização inicial.');
              btn.setDisabled(false);
            }
          }),
      );
  }
}
