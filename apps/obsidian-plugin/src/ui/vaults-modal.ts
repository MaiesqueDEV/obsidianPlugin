import { App, Modal, Notice, Setting } from 'obsidian';
import {
  createVaultKeyBundle,
  DEFAULT_CLIENT_KDF_PARAMS,
  deserializeBytesBase64,
  serializeBytesBase64,
  unwrapVaultMasterKey,
  unwrapVaultMasterKeyWithRecoveryKey,
  VaultKeyring,
} from '@vaultbridge/crypto';
import type { RemoteVaultInfo } from '../auth/auth-service.js';
import type VaultBridgePlugin from '../main.js';
import { InitialSyncModal } from './initial-sync-modal.js';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export class VaultsModal extends Modal {
  private readonly plugin: VaultBridgePlugin;

  constructor(app: App, plugin: VaultBridgePlugin) {
    super(app);
    this.plugin = plugin;
  }

  override async onOpen(): Promise<void> {
    await this.renderList();
  }

  private async renderList(): Promise<void> {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl('h2', { text: 'Gerenciar Cofres Sincronizados' });

    if (!this.plugin.authService.getSessionState().authenticated) {
      contentEl.createDiv({
        cls: 'vaultbridge-muted',
        text: 'Conecte sua conta primeiro para criar ou vincular espaços de sincronização.',
      });
      return;
    }

    const actions = contentEl.createDiv({ cls: 'vaultbridge-actions' });
    const createBtn = actions.createEl('button', {
      text: 'Criar novo espaço de sincronização',
      cls: 'mod-cta',
    });
    createBtn.onclick = () => this.renderCreateVaultForm();

    if (this.plugin.settings.linkedVaultId) {
      const unlinkBtn = actions.createEl('button', {
        text: 'Desvincular cofre atual',
        cls: 'mod-warning',
      });
      unlinkBtn.onclick = async () => {
        await this.plugin.unlinkCurrentVault();
        new Notice('Cofre desvinculado deste dispositivo.');
        await this.renderList();
      };
    }

    contentEl.createEl('h3', { text: 'Espaços existentes na sua conta' });
    const loading = contentEl.createDiv({ text: 'Carregando cofres...' });

    let vaults: RemoteVaultInfo[] = [];
    try {
      vaults = await this.plugin.authService.listVaults();
    } catch (err) {
      loading.setText(err instanceof Error ? err.message : 'Erro ao carregar cofres.');
      return;
    }
    loading.remove();

    if (vaults.length === 0) {
      contentEl.createDiv({
        cls: 'vaultbridge-muted',
        text: 'Nenhum espaço de sincronização criado ainda.',
      });
      return;
    }

    for (const vault of vaults) {
      const card = contentEl.createDiv({ cls: 'vaultbridge-list-item' });
      const isLinked = this.plugin.settings.linkedVaultId === vault.id;

      let displayName = `Cofre ${vault.id.slice(0, 8)}`;
      const existingKeyring = await this.plugin.keyStore.loadVaultKeyring(vault.id);
      if (existingKeyring) {
        try {
          displayName = await existingKeyring.decryptVaultName(
            deserializeBytesBase64(vault.encryptedNameBase64),
          );
        } catch {
          // Mantém fallback
        }
      }

      card.createDiv({
        cls: 'vaultbridge-card-title',
        text: isLinked ? `${displayName} (Vinculado)` : displayName,
      });
      card.createDiv({
        cls: 'vaultbridge-muted',
        text: `ID: ${vault.id} • Arquivos: ${vault.stats?.fileCount ?? 0} • Armazenamento: ${formatBytes(vault.stats?.totalEncryptedBytes ?? 0)} • Dispositivos: ${vault.stats?.deviceCount ?? 0}`,
      });

      new Setting(card).addButton((btn) =>
        btn
          .setButtonText(isLinked ? 'Desbloquear / Re-sincronizar' : 'Vincular este cofre')
          .setCta()
          .onClick(() => this.renderUnlockVaultForm(vault)),
      );
    }
  }

  private renderCreateVaultForm(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl('h2', { text: 'Criar Espaço de Sincronização (E2EE)' });
    contentEl.createDiv({
      cls: 'vaultbridge-muted',
      text: 'A senha de criptografia protege suas notas localmente e NUNCA é enviada ao servidor.',
    });

    let vaultName = this.app.vault.getName() || 'Meu Cofre';
    let passphrase = '';
    let confirmPassphrase = '';

    new Setting(contentEl).setName('Nome do espaço').addText((t) =>
      t.setValue(vaultName).onChange((v) => {
        vaultName = v.trim();
      }),
    );

    new Setting(contentEl)
      .setName('Senha de criptografia do cofre (E2EE)')
      .setDesc('Mínimo de 12 caracteres recomendados. Guarde-a em local seguro.')
      .addText((t) => {
        t.inputEl.type = 'password';
        t.onChange((v) => {
          passphrase = v;
        });
      });

    new Setting(contentEl).setName('Confirmar senha de criptografia').addText((t) => {
      t.inputEl.type = 'password';
      t.onChange((v) => {
        confirmPassphrase = v;
      });
    });

    new Setting(contentEl)
      .addButton((b) => b.setButtonText('Voltar').onClick(() => void this.renderList()))
      .addButton((btn) =>
        btn
          .setButtonText('Criar e criptografar')
          .setCta()
          .onClick(async () => {
            if (!vaultName || passphrase.length < 8) {
              new Notice('Informe um nome e uma senha de criptografia com pelo menos 8 caracteres.');
              return;
            }
            if (passphrase !== confirmPassphrase) {
              new Notice('As senhas de criptografia não coincidem.');
              return;
            }

            btn.setDisabled(true);
            try {
              const vaultId = globalThis.crypto.randomUUID();
              const bundle = await createVaultKeyBundle(
                vaultId,
                passphrase,
                DEFAULT_CLIENT_KDF_PARAMS,
              );
              const keyring = await VaultKeyring.fromRawVmk(vaultId, bundle.vmkRaw);
              const encryptedName = await keyring.encryptVaultName(vaultName);

              await this.plugin.authService.createVault({
                vaultId,
                encryptedNameBase64: serializeBytesBase64(encryptedName),
                vaultSaltBase64: serializeBytesBase64(bundle.vaultSalt),
                kdfParams: bundle.kdfParams,
                wrappedVmkBase64: serializeBytesBase64(bundle.wrappedVmk),
                recoveryWrappedVmkBase64: serializeBytesBase64(bundle.recoveryWrappedVmk),
                retentionDays: this.plugin.settings.retentionDaysHint,
              });

              await this.plugin.activateVaultSync(vaultId, keyring);
              this.renderRecoveryKeyScreen(vaultName, bundle.recoveryKeyFormatted);
            } catch (err) {
              new Notice(err instanceof Error ? err.message : 'Erro ao criar cofre.');
              btn.setDisabled(false);
            }
          }),
      );
  }

  private renderRecoveryKeyScreen(vaultName: string, recoveryKey: string): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl('h2', { text: 'Guarde sua Chave de Recuperação' });
    contentEl.createDiv({
      cls: 'vaultbridge-error-box',
      text: `ATENÇÃO: Esta Chave de Recuperação para "${vaultName}" será exibida apenas UMA VEZ. Se você esquecer a senha de criptografia, o servidor não poderá recuperar suas notas sem esta chave.`,
    });

    contentEl.createDiv({ cls: 'vaultbridge-recovery-box', text: recoveryKey });

    new Setting(contentEl)
      .addButton((btn) =>
        btn.setButtonText('Copiar Chave de Recuperação').onClick(async () => {
          await navigator.clipboard.writeText(recoveryKey);
          new Notice('Chave de Recuperação copiada para a área de transferência.');
        }),
      )
      .addButton((btn) =>
        btn
          .setButtonText('Guardei em local seguro — Iniciar Sincronização')
          .setCta()
          .onClick(async () => {
            this.close();
            await this.launchInitialSync();
          }),
      );
  }

  private renderUnlockVaultForm(vault: RemoteVaultInfo): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl('h2', { text: 'Desbloquear e Vincular Cofre (E2EE)' });

    let mode: 'passphrase' | 'recovery' = 'passphrase';
    let secret = '';

    new Setting(contentEl)
      .setName('Método de desbloqueio')
      .addDropdown((dd) =>
        dd
          .addOption('passphrase', 'Senha de criptografia do cofre')
          .addOption('recovery', 'Chave de Recuperação (VB-...)')
          .setValue(mode)
          .onChange((val) => {
            mode = val as 'passphrase' | 'recovery';
          }),
      );

    new Setting(contentEl)
      .setName('Senha ou Chave de Recuperação')
      .setDesc('Usada apenas localmente para desembrulhar a chave do cofre.')
      .addText((t) => {
        t.inputEl.type = 'password';
        t.onChange((v) => {
          secret = v;
        });
      });

    new Setting(contentEl)
      .addButton((b) => b.setButtonText('Voltar').onClick(() => void this.renderList()))
      .addButton((btn) =>
        btn
          .setButtonText('Desbloquear e Vincular')
          .setCta()
          .onClick(async () => {
            if (!secret) {
              new Notice('Informe a senha de criptografia ou a Chave de Recuperação.');
              return;
            }
            btn.setDisabled(true);
            try {
              const salt = deserializeBytesBase64(vault.vaultSaltBase64);
              const rawVmk =
                mode === 'passphrase'
                  ? await unwrapVaultMasterKey(
                      vault.id,
                      deserializeBytesBase64(vault.wrappedVmkBase64),
                      salt,
                      vault.kdfParams,
                      secret,
                    )
                  : await unwrapVaultMasterKeyWithRecoveryKey(
                      vault.id,
                      deserializeBytesBase64(vault.recoveryWrappedVmkBase64 ?? ''),
                      salt,
                      secret,
                    );

              const keyring = await VaultKeyring.fromRawVmk(vault.id, rawVmk);
              await this.plugin.authService.linkCurrentDeviceToVault(vault.id);
              await this.plugin.activateVaultSync(vault.id, keyring);
              new Notice('Cofre desbloqueado e vinculado!');
              this.close();
              await this.launchInitialSync();
            } catch (err) {
              new Notice(err instanceof Error ? err.message : 'Senha ou chave incorreta.');
              btn.setDisabled(false);
            }
          }),
      );
  }

  private async launchInitialSync(): Promise<void> {
    const engine = this.plugin.getSyncEngine();
    if (!engine) return;
    try {
      const { plan, latestSeq } = await engine.computeInitialSyncPlan();
      new InitialSyncModal(this.app, this.plugin, plan, latestSeq).open();
    } catch (err) {
      new Notice(err instanceof Error ? err.message : 'Erro ao preparar sincronização inicial.');
    }
  }
}
