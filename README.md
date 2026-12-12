# VaultBridge

**Sincronização própria, bidirecional e com criptografia ponta a ponta (E2EE) para Obsidian — Desktop e Mobile.**

O **VaultBridge** é um ecossistema open source e self-hosted composto por um **Plugin Obsidian multiplataforma** (Windows, Linux, macOS, Android e iOS) e um **Servidor Node.js/PostgreSQL** pronto para **Dokploy**, **Docker Compose**, **Coolify**, **Portainer** ou qualquer VPS Linux, projetado desde o primeiro dia para que o servidor **nunca consiga ler suas notas, anexos ou nomes de arquivos**.

---

## Principais Recursos

- **Criptografia Ponta a Ponta (E2EE Zero-Knowledge):**
  - Derivação de chave local com **Argon2id** (`@noble/hashes`) + **AES-256-GCM** e **HKDF-SHA256** acelerados por hardware via Web Crypto API.
  - Subchave única por bloco de arquivo + **AAD anti-tampering** (impede reordenação ou transplante de blocos/arquivos).
  - Nomes e caminhos de arquivos protegidos por criptografia + `pathHmac` irreversível.
  - **Chave de Recuperação (`VB-...`)** gerada localmente para recuperação offline.
  - Chaves armazenadas localmente como `CryptoKey` não-exportável (`extractable: false`) em `IndexedDB` — **nenhuma credencial é salva em `data.json`**.
- **Sincronização Incremental Bidirecional:**
  - Baseada em cursor monotônico (`seq`) no servidor e revisão por arquivo (`CAS`) — independente de relógios locais.
  - Upload e download em blocos de `2 MiB` com retomada e verificação de integridade SHA-256 (suporta imagens, PDFs e anexos grandes).
  - Renomeações reutilizam blocos existentes sem reenviar conteúdo binário.
  - **Sinalização em tempo real via WebSocket (WSS)** com autenticação pós-handshake (sem tokens na URL).
- **Resiliência Offline e Zero Perda de Dados:**
  - Fila persistente offline em `IndexedDB` e reconciliação periódica automática.
  - **Sincronização Inicial segura** com resumo detalhado e escolha explícita para arquivos divergentes.
  - **Detecção de conflitos** preservando ambas as versões (cópia de conflito com dispositivo/data ou resolução manual).
  - **Tombstones e Lixeira Remota** com retenção configurável e restauração de arquivos excluídos.
- **Gestão de Dispositivos e Isolamento Multi-Usuário:**
  - Revogação instantânea de dispositivos perdidos (invalida JWT, refresh tokens e encerra WebSocket imediatamente sem reconfigurar os demais aparelhos).
  - Tokens de acesso de curta duração + rotação de refresh tokens com **detecção de reutilização**.
  - Modos de cadastro `invite_only` (padrão), `open` ou `disabled` + CLI administrativo.
- **Interface em Português Brasileiro (`pt-BR`) e Inglês (`en`)**, preparada para novos idiomas.
- **Pronto para Dokploy:** deploy isolado atrás do Traefik + HTTPS, sem expor porta do PostgreSQL e sem interferir em containers existentes (ex: CouchDB/LiveSync).

---

## Arquitetura do Monorepo

```text
vaultbridge/
├── apps/
│   ├── obsidian-plugin/   # Plugin Obsidian (Desktop + Mobile, isDesktopOnly: false)
│   └── server/            # API REST + WebSocket (Fastify 5, Drizzle, PostgreSQL 16)
├── packages/
│   ├── shared/            # Schemas Zod, normalização multiplataforma de caminhos, erros
│   ├── crypto/            # Engine E2EE isomórfica (Web Crypto + @noble/hashes Argon2id)
│   └── sync-protocol/     # Manifestos, chunking, planejador de sync inicial e conflitos
├── infrastructure/
│   ├── dokploy/           # docker-compose.yml pronto para Dokploy/Traefik
│   ├── docker/            # docker-compose.dev.yml para desenvolvimento local
│   └── scripts/           # Scripts de backup e restauração
└── docs/                  # Documentação técnica completa
```

---

## Documentação

- [Guia de Instalação e Implantação no Dokploy](./docs/INSTALLATION.md)
- [Arquitetura do Sistema](./docs/ARCHITECTURE.md)
- [Modelo de Segurança e Criptografia E2EE](./docs/SECURITY.md)
- [Referência da API REST e WebSocket](./docs/API.md)
- [Especificação do Protocolo de Sincronização](./docs/SYNC-PROTOCOL.md)
- [Guia de Desenvolvimento](./docs/DEVELOPMENT.md)
- [Política de Segurança](./SECURITY.md)
- [Como Contribuir](./CONTRIBUTING.md)
- [Changelog](./CHANGELOG.md)

---

## Início Rápido (Desenvolvimento)

```bash
corepack pnpm install
corepack pnpm -r build
corepack pnpm -r typecheck
corepack pnpm -r test
```

Para implantar em produção no seu VPS com Dokploy e instalar o plugin no Windows/Android, siga o passo a passo completo em [docs/INSTALLATION.md](./docs/INSTALLATION.md).

---

## Uso de Rede e Privacidade (Network Use Disclosure)

- **Apenas servidor próprio (self-hosted):** o plugin VaultBridge **não se conecta a nenhum servidor externo, serviço pago ou endpoint de telemetria**. Todas as requisições HTTPS e conexões WebSocket (`WSS`) são feitas exclusivamente para a URL do servidor VaultBridge configurada manualmente pelo próprio usuário.
- **Zero-Knowledge (E2EE):** todo conteúdo de notas, anexos binários e nomes/caminhos de arquivos é criptografado localmente antes do envio. A senha de criptografia do cofre e a chave de recuperação nunca saem do dispositivo do usuário.
- **Armazenamento local seguro:** o arquivo `data.json` do plugin armazena apenas preferências não-sensíveis; tokens e chaves criptográficas não-exportáveis (`extractable: false`) permanecem isolados no `IndexedDB` local do dispositivo.

---

## Licença

Distribuído sob a licença [MIT](./LICENSE).
