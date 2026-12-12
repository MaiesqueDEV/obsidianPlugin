# Guia de Instalação e Implantação — ObsidianSINC

Este guia cobre:
1. Implantação do servidor no **Dokploy** (com Traefik + HTTPS automático e 100% isolado de containers existentes como CouchDB/LiveSync).
2. Implantação alternativa em **qualquer VPS com Docker Compose puro, Portainer, Coolify ou bare-metal**.
3. Provisionamento da primeira conta ou código de convite.
4. Instalação e configuração do plugin no **Obsidian Desktop (Windows/Linux/macOS)** e **Mobile (Android/iOS)**.
5. Backups, atualização e roteiro de teste real multi-dispositivo.

---

## 1. Implantação do Servidor no Dokploy

> **Isolamento garantido:** O compose na raiz (`docker-compose.yml`) usa rede interna exclusiva (`vaultbridge-internal`) e volumes dedicados (`vaultbridge_pgdata` e `vaultbridge_blobs`). Nenhuma porta do PostgreSQL é exposta na internet e nenhuma instalação existente (ex: CouchDB) é alterada.

### Passo a passo no painel do Dokploy

1. No painel do Dokploy, clique em **Create Service → Compose**.
2. Conecte seu repositório Git (`MaiesqueDEV/obsidianPlugin`, branch `main`). O caminho padrão `./docker-compose.yml` já funciona automaticamente.
3. Em **Environment Variables**, configure as variáveis (baseadas em `infrastructure/dokploy/.env.dokploy.example`):
   ```env
   POSTGRES_USER=vaultbridge
   POSTGRES_PASSWORD=<GERE_UMA_SENHA_FORTE_ALEATORIA>
   POSTGRES_DB=vaultbridge
   JWT_SECRET=<GERE_UM_SEGREDO_ALEATORIO_COM_PELO_MENOS_32_CARACTERES>
   REGISTRATION_MODE=invite_only
   LOG_LEVEL=info
   CORS_ORIGINS=app://obsidian.md,capacitor://localhost
   DEFAULT_USER_QUOTA_BYTES=5368709120
   DEFAULT_RETENTION_DAYS=30
   ```
   > **Dica para gerar segredos fortes:**
   > `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`
4. Em **Domains** do serviço `vaultbridge-server`:
   - Adicione seu domínio próprio (ex: `sync.seudominio.com`).
   - Defina a porta interna do container como **`3000`**.
   - Habilite **HTTPS (Let's Encrypt)**. O Traefik do Dokploy cuidará automaticamente do TLS e do upgrade de WebSocket (`wss://`).
5. Clique em **Deploy**.
   - O container executará automaticamente as migrações SQL (`node dist/database/migrate.js`) antes de iniciar o servidor HTTP/WSS.
6. Valide o funcionamento acessando:
   - `https://sync.seudominio.com/health` → deve responder `{"status":"ok",...}`
   - `https://sync.seudominio.com/health/ready` → deve responder `{"status":"ready","checks":{"database":"ok","storage":"ok"},...}`

---

## 1B. Implantação Alternativa (Sem Dokploy — Docker Compose, Portainer, Coolify ou Bare-Metal)

O servidor **não depende do Dokploy** e funciona em qualquer ambiente com Docker ou Node.js + PostgreSQL:

### Docker Compose genérico (VPS Linux / Portainer / Coolify)
1. Clone o repositório e crie um arquivo `.env` na raiz com base em `.env.example` (definindo `POSTGRES_PASSWORD` e `JWT_SECRET` fortes).
2. Suba com o compose genérico (não usa `dokploy-network` e expõe apenas `127.0.0.1:3000`):
   ```bash
   docker compose -f infrastructure/docker/docker-compose.prod.yml --env-file .env up -d --build
   ```
3. Configure seu proxy reverso com HTTPS/WSS (**Caddy**, **Nginx Proxy Manager**, **Traefik** ou **Cloudflare Tunnel**) encaminhando `https://sync.seudominio.com` → `http://127.0.0.1:3000`.
   - Exemplo minimalista com **Caddy**:
     ```caddyfile
     sync.seudominio.com {
       reverse_proxy 127.0.0.1:3000
     }
     ```

### Sem Docker (Bare-Metal)
Instale **Node.js 22/24 LTS** e **PostgreSQL 16**, configure `.env` e execute:
```bash
corepack pnpm install
corepack pnpm -r build
corepack pnpm --filter @vaultbridge/server db:migrate
corepack pnpm --filter @vaultbridge/server start
```

---

## 2. Criar sua Primeira Conta ou Convite (Modo `invite_only`)

Como o servidor inicia em modo seguro `invite_only`, abra o terminal do container `vaultbridge-server` no painel do Dokploy (ou via `docker exec`) e execute uma das opções:

**Opção A — Gerar código de convite único (para cadastrar diretamente pelo plugin):**
```sh
node /app/dist/cli/admin.js create-invite --expires-hours 24
```

**Opção B — Criar conta administrativa diretamente pelo servidor:**
> Use **aspas simples** (`'...'`) na senha caso ela contenha `$`, para evitar expansão de variáveis pelo shell `sh`.
```sh
node /app/dist/cli/admin.js create-user --email voce@seudominio.com --password 'SuaSenhaForteAqui123!' --admin
```

---

## 3. Instalação do Plugin no Obsidian (Desktop e Android/iOS)

### Opção 1 — Baixar pronto nas GitHub Releases (Mais fácil)
1. Acesse a aba **Releases** do repositório no GitHub (`https://github.com/MaiesqueDEV/obsidianPlugin/releases`).
2. Baixe `obsidiansinc-plugin.zip` (ou os 3 arquivos individuais: `main.js`, `manifest.json` e `styles.css`).
3. Extraia/copie a pasta `vaultbridge` para dentro de `<SeuCofre>/.obsidian/plugins/vaultbridge/`.
4. No Obsidian, vá em **Configurações → Plugins da comunidade** → recarregue e ative **ObsidianSINC**.

### Opção 2 — Instalar automaticamente via BRAT (Desktop e Mobile)
1. Instale o plugin **BRAT** pela loja de plugins da comunidade do Obsidian.
2. Em **BRAT → Add Beta plugin**, informe: `MaiesqueDEV/obsidianPlugin`.
3. O BRAT baixará automaticamente `main.js`, `manifest.json` e `styles.css` da última Release e manterá o plugin atualizado.

### Opção 3 — Compilar localmente a partir do código-fonte
Na raiz do repositório:
```bash
corepack pnpm install
corepack pnpm -r build
```

Os arquivos necessários estarão em `apps/obsidian-plugin/`:
- `main.js`
- `manifest.json`
- `styles.css`

### Instalação manual no Windows / Linux / macOS
1. Dentro da pasta do seu cofre Obsidian, crie a pasta:
   `<SeuCofre>/.obsidian/plugins/vaultbridge/`
2. Copie `main.js`, `manifest.json` e `styles.css` para dentro dela.
3. No Obsidian, vá em **Configurações → Plugins da comunidade**, desative o modo restrito (se necessário), clique em recarregar e ative **ObsidianSINC**.

### Instalação no Android / iOS
1. Copie os mesmos 3 arquivos (`main.js`, `manifest.json`, `styles.css`) para `<SeuCofre>/.obsidian/plugins/vaultbridge/` no dispositivo móvel.
2. Abra o Obsidian Mobile → **Configurações → Plugins da comunidade** → ative **ObsidianSINC**.

---

## 4. Conectando o Primeiro Cofre e Novos Dispositivos

### No primeiro dispositivo (ex: Windows)
1. Abra **Configurações → ObsidianSINC**.
2. Informe a **URL do servidor** (`https://sync.seudominio.com`) e o **Nome deste dispositivo** (ex: `PC-Windows`).
3. Clique em **Entrar / Cadastrar** (use o convite ou conta criada na etapa 2).
4. Clique em **Gerenciar Cofres → Criar novo espaço de sincronização**.
5. Defina sua **Senha de Criptografia do Cofre (E2EE)** — ela nunca sai do dispositivo.
6. **Guarde sua Chave de Recuperação (`VB-...`)** em um gerenciador de senhas ou local offline seguro.
7. Confirme o resumo da Sincronização Inicial.

### Nos demais dispositivos (ex: Celular Android, Notebook)
1. Instale e ative o plugin **ObsidianSINC** e configure a mesma **URL do servidor** e um **Nome de dispositivo** distinto (ex: `Celular-Android`).
2. Faça login com sua conta.
3. Clique em **Gerenciar Cofres → Vincular este cofre** no espaço criado anteriormente.
4. Digite sua **Senha de Criptografia do Cofre** (ou Chave de Recuperação) para desembrulhar a chave localmente.
5. Revise o **Resumo da Sincronização Inicial** (se já existirem notas locais divergentes, escolha a opção recomendada *Manter ambos*) e inicie a sincronização.

---

## 5. Backups e Atualização

### Backup
Utilize o script pronto em `infrastructure/scripts/backup.sh` (ou configure backups agendados do PostgreSQL no painel do Dokploy + backup do volume `vaultbridge_blobs`).
- Lembrete: tanto o banco quanto os blobs estão criptografados ponta a ponta. Sem a sua senha de criptografia ou **Chave de Recuperação**, o backup não pode ser lido.

### Atualização
- **Servidor:** faça push/pull da nova versão no repositório conectado ao Dokploy e clique em **Redeploy** (as migrações SQL rodam automaticamente na inicialização).
- **Plugin:** substitua `main.js`, `manifest.json` e `styles.css` na pasta `.obsidian/plugins/vaultbridge/` e recarregue o Obsidian.

---

## 6. Roteiro de Validação Real Multi-Dispositivo

1. Crie uma nota no Windows e verifique o recebimento automático no Android.
2. Edite a nota no Android e confirme a atualização no Windows.
3. Adicione uma imagem e um PDF (> 2 MB) e verifique integridade nos dois dispositivos.
4. Coloque o Android em modo avião, edite a mesma nota nos dois dispositivos, reconecte o Android e verifique a criação da cópia de conflito sem perda de dados.
5. Exclua uma nota de teste, abra **Lixeira / Recuperar** e restaure-a.
6. Em **Dispositivos**, revogue um dispositivo de teste e verifique o bloqueio imediato.
7. No VPS, inspecione um arquivo `.enc` em `/data/blobs` e confirme que não há texto legível.
