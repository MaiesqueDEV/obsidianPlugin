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
        text: 'Conecte sua conta primeiro para ativar ou conectar cofres sincronizados.',
      });
      return;
    }

    const currentLocalName = this.app.vault.getName() || 'este cofre';
    contentEl.createDiv({
      cls: 'vaultbridge-muted',
      text: `Cofre aberto neste dispositivo: "${currentLocalName}". Ative a sincronização dele abaixo para acessá-lo em outros aparelhos, ou conecte-se a um cofre que já está na sua conta.`,
    });

    const actions = contentEl.createDiv({ cls: 'vaultbridge-actions' });
    const createBtn = actions.createEl('button', {
      text: 'Ativar sincronização para este cofre',
      cls: 'mod-cta',
    });
    createBtn.onclick = () => this.renderCreateVaultForm();

    if (this.plugin.settings.linkedVaultId) {
      const unlinkBtn = actions.createEl('button', {
        text: 'Parar de sincronizar este cofre',
        cls: 'mod-warning',
      });
      unlinkBtn.onclick = async () => {
        await this.plugin.unlinkCurrentVault();
        new Notice('Este cofre foi desconectado da sincronização neste dispositivo.');
        await this.renderList();
      };
    }

    contentEl.createEl('h3', { text: 'Cofres já sincronizados na sua conta' });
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
        text: 'Nenhum cofre sincronizado na sua conta ainda. Clique no botão acima para ativar a sincronização deste cofre.',
      });
      return;
    }

    let encryptedIndex = 0;
    const activeEngine = this.plugin.getSyncEngine();

    for (const vault of vaults) {
      const card = contentEl.createDiv({ cls: 'vaultbridge-list-item' });
      const isLinked = this.plugin.settings.linkedVaultId === vault.id;
      const isUnlocked = isLinked && activeEngine !== null;

      let displayName: string | null = null;
      const existingKeyring = await this.plugin.keyStore.loadVaultKeyring(vault.id);
      if (existingKeyring) {
        try {
          displayName = await existingKeyring.decryptVaultName(
            deserializeBytesBase64(vault.encryptedNameBase64),
          );
          if (isLinked && displayName && this.plugin.settings.linkedVaultName !== displayName) {
            this.plugin.settings.linkedVaultName = displayName;
            await this.plugin.saveSettings();
          }
          // Preenche automaticamente o rótulo no servidor para cofres criados antes da v0.2.1
          if (displayName && !vault.displayName) {
            void this.plugin.authService.updateVault(vault.id, { displayName }).catch(() => { });
          }
        } catch {
          displayName = null;
        }
      }

      if (!displayName && vault.displayName && vault.displayName.trim().length > 0) {
        displayName = vault.displayName.trim();
      }

      const nameHidden = displayName === null;
      if (nameHidden) {
        encryptedIndex++;
        displayName = `Cofre criptografado #${encryptedIndex}`;
      }

      const statusTag = isUnlocked
        ? ' (Ativo e sincronizando)'
        : isLinked
          ? ' (Vinculado — bloqueado)'
          : '';

      card.createDiv({
        cls: 'vaultbridge-card-title',
        text: `${displayName}${statusTag}`,
      });

      if (nameHidden) {
        card.createDiv({
          cls: 'vaultbridge-muted',
          text: 'Nome oculto por privacidade — vincule com sua senha E2EE para revelar.',
        });
      }

      const createdDate = new Date(vault.createdAt).toLocaleDateString('pt-BR');
      card.createDiv({
        cls: 'vaultbridge-muted',
        text: `Criado em: ${createdDate} • Arquivos: ${vault.stats?.fileCount ?? 0} • Armazenamento: ${formatBytes(vault.stats?.totalEncryptedBytes ?? 0)} • Dispositivos ativos: ${vault.stats?.deviceCount ?? 0}`,
      });

      const buttonText = isUnlocked
        ? 'Re-sincronizar agora'
        : isLinked
          ? 'Desbloquear cofre'
          : 'Conectar a este cofre';

      new Setting(card)
        .addButton((btn) =>
          btn
            .setButtonText(buttonText)
            .setCta()
            .onClick(async () => {
              if (isUnlocked) {
                this.close();
                await this.launchInitialSync();
                return;
              }
              this.renderUnlockVaultForm(vault);
            }),
        )
        .addButton((btn) =>
          btn
            .setButtonText('Excluir da nuvem')
            .setWarning()
            .onClick(() => this.renderConfirmDeleteVault(vault, displayName!)),
        );
    }
  }

  private renderConfirmDeleteVault(vault: RemoteVaultInfo, displayName: string): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl('h2', { text: 'Excluir Cofre da Nuvem' });
    contentEl.createDiv({
      cls: 'vaultbridge-error-box',
      text: `Tem certeza que deseja excluir "${displayName}" do servidor? Ele deixará de sincronizar em todos os dispositivos. Suas notas salvas localmente no computador ou celular NÃO serão apagadas.`,
    });

    new Setting(contentEl)
      .addButton((b) => b.setButtonText('Cancelar').onClick(() => void this.renderList()))
      .addButton((btn) =>
        btn
          .setButtonText('Sim, excluir da nuvem')
          .setWarning()
          .onClick(async () => {
            btn.setDisabled(true);
            try {
              await this.plugin.authService.deleteVault(vault.id);
              if (this.plugin.settings.linkedVaultId === vault.id) {
                await this.plugin.unlinkCurrentVault();
              }
              new Notice(`Cofre "${displayName}" excluído do servidor.`);
              await this.renderList();
            } catch (err) {
              new Notice(err instanceof Error ? err.message : 'Erro ao excluir cofre.');
              btn.setDisabled(false);
            }
          }),
      );
  }

  private renderCreateVaultForm(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl('h2', { text: 'Ativar Sincronização deste Cofre (E2EE)' });
    contentEl.createDiv({
      cls: 'vaultbridge-muted',
      text: 'Isso habilita o cofre aberto agora para ser sincronizado e acessado em outros computadores e celulares. A senha de criptografia protege suas notas localmente e NUNCA é enviada ao servidor.',
    });

    const defaultVaultName = this.app.vault.getName() || 'Meu Cofre';
    let customVaultName = '';
    let passphrase = '';
    let confirmPassphrase = '';
    let hideNameOnServer = false;

    new Setting(contentEl)
      .setName('Nome do cofre na nuvem')
      .setDesc(`Se deixar em branco, será usado automaticamente "${defaultVaultName}".`)
      .addText((t) => {
        t.inputEl.autocomplete = 'off';
        t.setPlaceholder(defaultVaultName).onChange((v) => {
          customVaultName = v.trim();
        });
      });

    new Setting(contentEl)
      .setName('Ocultar nome do cofre no servidor (privacidade extrema)')
      .setDesc(
        'Se ativado, outros dispositivos verão apenas "Cofre criptografado #N" até você desbloquear com a senha. Desativado por padrão para facilitar identificar seus cofres. Notas e arquivos continuam sempre 100% criptografados.',
      )
      .addToggle((toggle) =>
        toggle.setValue(hideNameOnServer).onChange((v) => {
          hideNameOnServer = v;
        }),
      );

    new Setting(contentEl)
      .setName('Senha de criptografia do cofre (E2EE)')
      .setDesc('Mínimo de 8 caracteres (recomendado 12+). Guarde-a em local seguro.')
      .addText((t) => {
        t.inputEl.type = 'password';
        t.inputEl.autocomplete = 'off';
        t.setPlaceholder('Digite uma senha forte').onChange((v) => {
          passphrase = v;
        });
      });

    new Setting(contentEl).setName('Confirmar senha de criptografia').addText((t) => {
      t.inputEl.type = 'password';
      t.inputEl.autocomplete = 'off';
      t.setPlaceholder('Repita a senha').onChange((v) => {
        confirmPassphrase = v;
      });
    });

    new Setting(contentEl)
      .addButton((b) => b.setButtonText('Voltar').onClick(() => void this.renderList()))
      .addButton((btn) =>
        btn
          .setButtonText('Ativar e criptografar cofre')
          .setCta()
          .onClick(async () => {
            const vaultName = customVaultName || defaultVaultName;
            if (!vaultName || passphrase.length < 8) {
              new Notice('Informe uma senha de criptografia com pelo menos 8 caracteres.');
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
                displayName: hideNameOnServer ? null : vaultName,
                encryptedNameBase64: serializeBytesBase64(encryptedName),
                vaultSaltBase64: serializeBytesBase64(bundle.vaultSalt),
                kdfParams: bundle.kdfParams,
                wrappedVmkBase64: serializeBytesBase64(bundle.wrappedVmk),
                recoveryWrappedVmkBase64: serializeBytesBase64(bundle.recoveryWrappedVmk),
                retentionDays: this.plugin.settings.retentionDaysHint,
              });

              await this.plugin.activateVaultSync(vaultId, keyring, vaultName);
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
    contentEl.createEl('h2', { text: 'Conectar e Desbloquear Cofre (E2EE)' });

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
        t.inputEl.autocomplete = 'off';
        t.setPlaceholder('Digite a senha do cofre ou cole VB-...').onChange((v) => {
          secret = v;
        });
      });

    new Setting(contentEl)
      .addButton((b) => b.setButtonText('Voltar').onClick(() => void this.renderList()))
      .addButton((btn) =>
        btn
          .setButtonText('Conectar e desbloquear')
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
              let decryptedName: string | undefined;
              try {
                decryptedName = await keyring.decryptVaultName(
                  deserializeBytesBase64(vault.encryptedNameBase64),
                );
              } catch {
                decryptedName = vault.displayName ?? undefined;
              }

              if (decryptedName && !vault.displayName) {
                void this.plugin.authService
                  .updateVault(vault.id, { displayName: decryptedName })
                  .catch(() => { });
              }

              await this.plugin.authService.linkCurrentDeviceToVault(vault.id);
              await this.plugin.activateVaultSync(vault.id, keyring, decryptedName);
              new Notice(
                decryptedName
                  ? `Cofre "${decryptedName}" desbloqueado e vinculado!`
                  : 'Cofre desbloqueado e vinculado!',
              );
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
