import { ItemView, Notice, WorkspaceLeaf } from 'obsidian';
import { getTranslations } from '../i18n/pt-BR.js';
import type VaultBridgePlugin from '../main.js';
import { AuthModal } from './auth-modal.js';
import { ConflictsModal } from './conflicts-modal.js';
import { DevicesModal } from './devices-modal.js';
import { TrashModal } from './trash-modal.js';
import { VaultsModal } from './vaults-modal.js';

export const VAULTBRIDGE_PANEL_VIEW_TYPE = 'vaultbridge-sync-panel';

export class SyncPanelView extends ItemView {
  private readonly plugin: VaultBridgePlugin;

  constructor(leaf: WorkspaceLeaf, plugin: VaultBridgePlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  override getViewType(): string {
    return VAULTBRIDGE_PANEL_VIEW_TYPE;
  }

  override getDisplayText(): string {
    return 'VaultSINC — Sincronização';
  }

  override getIcon(): string {
    return 'refresh-cw';
  }

  override async onOpen(): Promise<void> {
    this.render();
  }

  render(): void {
    const container = this.contentEl;
    container.empty();
    container.addClass('vaultbridge-panel');

    const t = getTranslations(this.plugin.settings.locale);
    const session = this.plugin.authService.getSessionState();
    const engine = this.plugin.getSyncEngine();
    const metrics = engine?.getMetrics() ?? {
      status: this.plugin.getStatus(),
      connectedWs: false,
      lastSyncAt: null,
      lastSyncedSeq: 0,
      pendingCount: 0,
      uploadedCount: 0,
      downloadedCount: 0,
      conflictCount: 0,
      lastError: null,
    };

    container.createEl('h3', { text: 'Painel de Sincronização' });

    // Cartão de Status
    const statusCard = container.createDiv({ cls: 'vaultbridge-card' });
    const badge = statusCard.createDiv({ cls: 'vaultbridge-status-badge' });
    badge.createSpan({ cls: `vaultbridge-status-dot vaultbridge-status-dot--${metrics.status}` });
    badge.createSpan({ text: `Status: ${t.status[metrics.status]}` });

    statusCard.createDiv({
      cls: 'vaultbridge-muted',
      text: metrics.connectedWs ? t.connection.wsOnline : t.connection.wsOffline,
    });
    statusCard.createDiv({
      cls: 'vaultbridge-muted',
      text: session.authenticated
        ? `Conta conectada • Dispositivo: ${this.plugin.settings.deviceName || 'Dispositivo Obsidian'}`
        : 'Conta não conectada',
    });
    if (this.plugin.settings.linkedVaultId) {
      const vaultLabel = this.plugin.settings.linkedVaultName ?? 'Cofre vinculado';
      statusCard.createDiv({
        cls: 'vaultbridge-muted',
        text: engine ? `Cofre ativo: ${vaultLabel}` : `Cofre bloqueado: ${vaultLabel}`,
      });
    }
    statusCard.createDiv({
      cls: 'vaultbridge-muted',
      text: `Última sincronização: ${metrics.lastSyncAt ? new Date(metrics.lastSyncAt).toLocaleString('pt-BR') : 'Nunca'}`,
    });

    if (metrics.lastError) {
      container.createDiv({ cls: 'vaultbridge-error-box', text: `Erro: ${metrics.lastError}` });
    }

    // Métricas
    const grid = container.createDiv({ cls: 'vaultbridge-grid' });
    const addMetric = (label: string, value: string | number) => {
      const m = grid.createDiv({ cls: 'vaultbridge-metric' });
      m.createDiv({ cls: 'vaultbridge-metric-label', text: label });
      m.createDiv({ cls: 'vaultbridge-metric-value', text: String(value) });
    };

    addMetric('Arquivos pendentes', metrics.pendingCount);
    addMetric('Conflitos pendentes', metrics.conflictCount);
    addMetric('Enviados (sessão)', metrics.uploadedCount);
    addMetric('Recebidos (sessão)', metrics.downloadedCount);

    // Ações rápidas
    const actionsCard = container.createDiv({ cls: 'vaultbridge-card' });
    actionsCard.createDiv({ cls: 'vaultbridge-card-title', text: 'Ações rápidas' });
    const actions = actionsCard.createDiv({ cls: 'vaultbridge-actions' });

    const syncBtn = actions.createEl('button', { text: 'Sincronizar agora', cls: 'mod-cta' });
    syncBtn.onclick = async () => {
      try {
        await this.plugin.triggerManualSync();
      } catch (err) {
        new Notice(err instanceof Error ? err.message : 'Falha na sincronização.');
      }
    };

    const reconcileBtn = actions.createEl('button', { text: 'Reconciliar cofre' });
    reconcileBtn.onclick = async () => {
      const activeEngine = this.plugin.getSyncEngine();
      if (!activeEngine) {
        new Notice(t.notices.vaultLocked);
        return;
      }
      const { queued } = await activeEngine.reconcileLocalVault();
      new Notice(`Reconciliação concluída (${queued} operação(ões) enfileirada(s)).`);
      await this.plugin.triggerManualSync();
    };

    const conflictsBtn = actions.createEl('button', {
      text: `Conflitos (${metrics.conflictCount})`,
    });
    conflictsBtn.onclick = () => new ConflictsModal(this.app, this.plugin).open();

    const trashBtn = actions.createEl('button', { text: 'Lixeira / Recuperar' });
    trashBtn.onclick = () => new TrashModal(this.app, this.plugin).open();

    const vaultsBtn = actions.createEl('button', { text: 'Gerenciar Cofres' });
    vaultsBtn.onclick = () => new VaultsModal(this.app, this.plugin).open();

    const devicesBtn = actions.createEl('button', { text: 'Dispositivos' });
    devicesBtn.onclick = () => new DevicesModal(this.app, this.plugin).open();

    if (!session.authenticated) {
      const loginBtn = actions.createEl('button', { text: 'Conectar conta', cls: 'mod-cta' });
      loginBtn.onclick = () => new AuthModal(this.app, this.plugin).open();
    }
  }
}
