# Changelog

Todas as mudanças notáveis do projeto **VaultBridge** serão documentadas neste arquivo.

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
