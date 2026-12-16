# Changelog

Todas as mudanças notáveis do projeto **VaultBridge** serão documentadas neste arquivo.

## [0.2.6] - 2026-12-16

### Corrigido
- **Exclusão de pastas criadas no celular (Android → Windows):** `ObsidianVaultFsAdapter.deleteFolderIfEmpty` agora usa `vault.delete(folder, true)` / `rmdir(path, true)` (após confirmar que não há arquivos reais do usuário nem subpastas, ignorando arquivos ocultos de SO como `desktop.ini`, `Thumbs.db` e `.DS_Store`) e fallback `vault.trash(folder, false)` para contornar bloqueios de diretório no Windows.
- **Compatibilidade HTTP mobile na exclusão:** adicionada rota equivalente `POST /api/v1/vaults/:vaultId/files/:fileId/delete` no servidor com fallback automático no plugin caso o stack HTTP mobile/proxy descarte o corpo em requisições `DELETE`.
- **Concorrência na fila de sincronização:** `SyncEngine` agora re-executa automaticamente quando um novo evento chega durante um ciclo em voo (`resyncRequested`), preserva novas operações enfileiradas enquanto um envio anterior ainda está em andamento (verificação por `idempotencyKey`) e limpa operações pendentes de pastas temporárias (`Sem título`) ao renomear rapidamente.

## [0.2.5] - 2026-12-16

### Corrigido
- **Exclusão remota de pastas no Windows:** `ObsidianVaultFsAdapter` agora utiliza as APIs oficiais de alto nível do Obsidian (`vault.createFolder`, `vault.delete`, `vault.rename`) com retry breve para locks momentâneos do Windows, evitando erros de filesystem que travavam o sync e deixavam a pasta no PC.
- **Proteção contra `EISDIR`:** verificação de `stat` antes de ler conteúdo binário no `SyncEngine`, impedindo leitura acidental de diretórios.
- **Status `Offline` vs `Erro`:** erros locais não são mais mascarados como `Offline`; o erro real é exibido no Painel Lateral e no tooltip da barra de status.

## [0.2.4] - 2026-12-16

### Adicionado
- **Sincronização completa de pastas (`TFolder`):** pastas vazias criadas no PC ou celular agora sincronizam automaticamente com criptografia ponta a ponta (sem exigir arquivos dentro), renomeações de pastas são propagadas e exclusões de pastas + arquivos removem também as pastas vazias no outro dispositivo (preservando com segurança qualquer pasta que ainda contenha arquivos locais não sincronizados).

## [0.2.3] - 2026-12-16

### Adicionado
- **Botão "Excluir da nuvem"** na tela **Gerenciar Cofres** (com confirmação explícita, apagando o cofre do servidor sem tocar nas notas locais do dispositivo).
- **Botão "Excluir do histórico"** em dispositivos revogados (`DELETE /api/v1/devices/:deviceId?permanent=true`) para limpar permanentemente dispositivos antigos que você não quer mais ver nem no histórico.

## [0.2.2] - 2026-12-15

### Melhorado
- **Linguagem muito mais intuitiva na tela de Cofres:** substituído o termo técnico "espaço de sincronização" por ações claras (**Ativar sincronização para este cofre**, **Cofres já sincronizados na sua conta**, **Conectar a este cofre** e **Parar de sincronizar este cofre**).
- **Inputs e placeholders corrigidos:** removidos valores pré-preenchidos que obrigavam o usuário a apagar o texto antes de digitar (em *Nome deste dispositivo* e *Nome do cofre na nuvem*), adicionados placeholders reais + `autocomplete="off"` nos campos de e-mail, senha e convite, e seleção automática ao focar nos campos numéricos.

## [0.2.1] - 2026-12-15

### Melhorado
- **Exibição do nome real dos cofres em novos dispositivos:** adicionada migração SQL `0001_vault_display_name.sql` e campo opcional `displayName` nos espaços de sincronização, permitindo ver o nome de cada cofre (e sua data de criação) antes de vincular em novos celulares/PCs — mantendo notas, anexos e nomes de arquivos 100% criptografados ponta a ponta (com opção para ocultar o nome do cofre no servidor caso desejado).
- Cofres criados anteriormente têm o nome sincronizado automaticamente assim que forem desbloqueados uma vez.

## [0.2.0] - 2026-12-15

### Adicionado
- **Sincronização seletiva opcional de `.obsidian/`:** novas chavinhas independentes nas configurações para compartilhar **Temas e aparência**, **Snippets CSS**, **Atalhos e preferências do editor** e **Plugins da comunidade** entre cofres/dispositivos (mantendo `.obsidian/workspace*.json` e o próprio `VaultSINC` sempre bloqueados por segurança).
- **Histórico recolhível de dispositivos revogados:** dispositivos revogados somem imediatamente da lista ativa e ficam em uma seção recolhível separada para auditoria opcional.

### Melhorado
- **Privacidade visual e clareza na interface:** removidos UUIDs/IDs técnicos das telas de Configurações e Gerenciamento de Cofres, exibindo o nome amigável do cofre e rótulo limpo (`Cofre criptografado #N`) para espaços ainda não desbloqueados no aparelho.
- **Desbloqueio automático aprimorado:** o cofre vinculado agora é desbloqueado automaticamente via `IndexedDB` também ao abrir offline ou logo após refazer login, evitando o status `(Bloqueado)` desnecessário.

## [0.1.3] - 2026-12-12

### Alterado
- ID e nome oficial do plugin definidos como **`vaultsinc` / `VaultSINC`** para evitar colisão de identificador com plugin de terceiro já existente no diretório oficial da comunidade Obsidian (`obsidianmd/obsidian-releases`).

## [0.1.2] - 2026-12-12

### Adicionado
- Preparação completa para publicação na loja oficial de Plugins da Comunidade do Obsidian (`obsidianmd/obsidian-releases`): `manifest.json` e `versions.json` sincronizados na raiz do repositório, verificação automática de paridade no workflow de release, seção de divulgação de uso de rede no `README.md` e suporte bilíngue (`pt-BR` e `en`) na interface do plugin.

### Alterado
- Nome oficial consolidado como **VaultBridge** em conformidade com as diretrizes de nomenclatura do diretório oficial de plugins do Obsidian.
- Removido cabeçalho `h2` redundante no topo de `VaultBridgeSettingTab` conforme recomendações de UI da revisão oficial.

## [0.1.1] - 2026-12-12

### Alterado
- Plugin renomeado na interface e releases para **ObsidianSINC** (mantendo o `id` interno `vaultbridge` e as constantes criptográficas `VB01` para 100% de retrocompatibilidade sem perda de sessões ou dados já sincronizados).

### Adicionado
- `docker-compose.yml` na raiz pronto para deploy direto no Dokploy com label `traefik.docker.network=dokploy-network`.
- `infrastructure/docker/docker-compose.prod.yml` genérico para implantação em qualquer VPS com Docker Compose, Portainer, Coolify, Caddy, Nginx ou Cloudflare Tunnel.
- Workflow automatizado de **GitHub Releases** (`.github/workflows/release.yml`) compatível com instalação/atualização via **BRAT**.
- Rota raiz `GET /` no servidor retornando status de saúde JSON.

## [0.1.0] - 2026-12-12

### Adicionado
- **Arquitetura e Monorepo:** estrutura `pnpm` com `@vaultbridge/shared`, `@vaultbridge/crypto`, `@vaultbridge/sync-protocol`, `apps/server` e `apps/obsidian-plugin`.
- **Criptografia Ponta a Ponta (E2EE):** Argon2id (`@noble/hashes`), VMK + Recovery Key (`VB-...`), derivação HKDF por domínio e por chunk, AES-256-GCM no envelope `VB01` com AAD anti-tampering, `pathHmac` para proteção de nomes de arquivos e `CryptoKey`s não-exportáveis em IndexedDB.
- **Autenticação e Dispositivos:** Argon2id no servidor, Access Token JWT de curta duração, Refresh Token com rotação + Token Reuse Detection, revogação instantânea de dispositivos, modos de cadastro (`open`, `invite_only`, `disabled`), lockout contra força bruta e CLI admin (`create-user` / `create-invite`).
- **Motor de Sincronização Bidirecional:** manifesto paginado, delta sync por cursor monotônico (`seq`), upload/download em chunks de 2 MiB com integridade SHA-256 e retomada, commit atômico CAS + idempotência, WebSocket com autenticação pós-handshake, fila offline persistente, detecção e resolução segura de conflitos (sem sobrescrita silenciosa), tombstones com retenção configurável, lixeira remota com restauração e Garbage Collector de storage.
- **Interface em Português Brasileiro (`pt-BR`):** configurações completas, painel lateral de sincronização com métricas em tempo real, modais de autenticação, cofres (com exibição de Recovery Key), dispositivos (com revogação), sincronização inicial, conflitos e lixeira.
- **Infraestrutura e Produção:** Dockerfile multi-stage não-root com auto-migração, Docker Compose isolado para Dokploy/Traefik, scripts de backup/restauração, GitHub Actions (CI + Security Audit), Dependabot e documentação completa.
