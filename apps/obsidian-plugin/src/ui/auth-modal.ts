import { App, Modal, Notice, Setting } from 'obsidian';
import type VaultBridgePlugin from '../main.js';

export class AuthModal extends Modal {
  private readonly plugin: VaultBridgePlugin;
  private mode: 'login' | 'register' = 'login';
  private email = '';
  private password = '';
  private inviteCode = '';

  constructor(app: App, plugin: VaultBridgePlugin) {
    super(app);
    this.plugin = plugin;
  }

  override onOpen(): void {
    this.render();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();

    contentEl.createEl('h2', {
      text: this.mode === 'login' ? 'Conectar conta VaultSINC' : 'Criar conta VaultSINC',
    });

    if (!this.plugin.settings.serverUrl) {
      contentEl.createDiv({
        cls: 'vaultbridge-error-box',
        text: 'Configure primeiro a URL do servidor nas configurações do VaultSINC.',
      });
      return;
    }

    contentEl.createDiv({
      cls: 'vaultbridge-muted',
      text: `Servidor: ${this.plugin.settings.serverUrl}`,
    });

    new Setting(contentEl)
      .setName('Modo')
      .addDropdown((dd) =>
        dd
          .addOption('login', 'Entrar em conta existente')
          .addOption('register', 'Criar nova conta')
          .setValue(this.mode)
          .onChange((val) => {
            this.mode = val as 'login' | 'register';
            this.render();
          }),
      );

    new Setting(contentEl).setName('E-mail').addText((text) => {
      text.inputEl.type = 'email';
      text.inputEl.autocomplete = 'off';
      text
        .setPlaceholder('Digite seu e-mail')
        .setValue(this.email)
        .onChange((v) => {
          this.email = v.trim();
        });
    });

    new Setting(contentEl)
      .setName('Senha da conta')
      .setDesc(
        this.mode === 'register'
          ? 'Mínimo de 10 caracteres. Esta senha autentica no servidor (diferente da senha E2EE do cofre).'
          : 'Senha de autenticação no servidor.',
      )
      .addText((text) => {
        text.inputEl.type = 'password';
        text.inputEl.autocomplete = 'off';
        text
          .setPlaceholder('Digite sua senha')
          .setValue(this.password)
          .onChange((v) => {
            this.password = v;
          });
      });

    if (this.mode === 'register') {
      new Setting(contentEl)
        .setName('Código de convite (se exigido pelo servidor)')
        .setDesc('Necessário quando o servidor está em modo invite_only.')
        .addText((text) => {
          text.inputEl.autocomplete = 'off';
          text
            .setPlaceholder('Cole o código VBI-...')
            .setValue(this.inviteCode)
            .onChange((v) => {
              this.inviteCode = v.trim();
            });
        });
    }

    new Setting(contentEl).addButton((btn) =>
      btn
        .setButtonText(this.mode === 'login' ? 'Entrar' : 'Criar conta')
        .setCta()
        .onClick(async () => {
          if (!this.email || !this.password) {
            new Notice('Informe e-mail e senha.');
            return;
          }
          btn.setDisabled(true);
          try {
            if (this.mode === 'login') {
              await this.plugin.loginAccount(this.email, this.password);
              new Notice('Conta conectada com sucesso!');
            } else {
              await this.plugin.registerAccount(
                this.email,
                this.password,
                this.inviteCode || undefined,
              );
              new Notice('Conta criada e conectada com sucesso!');
            }
            this.close();
          } catch (err) {
            new Notice(err instanceof Error ? err.message : 'Falha na autenticação.');
            btn.setDisabled(false);
          }
        }),
    );
  }
}
