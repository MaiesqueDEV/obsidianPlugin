# Arquitetura do ObsidianSINC

O **ObsidianSINC** é um ecossistema self-hosted para sincronização bidirecional de cofres do Obsidian com criptografia ponta a ponta (E2EE) e modelo zero-knowledge.

## Componentes Principais

1. **Plugin Obsidian (`apps/obsidian-plugin`)**
   - Compatível com Desktop (Windows, Linux, macOS) e Mobile (Android, iOS) — `isDesktopOnly: false`.
   - Empacotado via `esbuild` com `platform: 'browser'`, impedindo importações acidentais de APIs exclusivas do Node.js.
   - Armazena configurações não-sensíveis em `data.json` e mantém estado de sync, fila offline, conflitos e `CryptoKey`s não-exportáveis em `IndexedDB` local.
   - Comunica-se com o servidor via `requestUrl()` (HTTPS REST) e `WebSocket` (WSS com autenticação pós-handshake).

2. **Servidor ObsidianSINC (`apps/server`)**
   - Node.js 24 LTS + Fastify 5 + TypeScript + PostgreSQL 16 (Drizzle ORM) + Blob Storage em volume persistente (com interface `BlobStorageAdapter` extensível para S3).
   - Responsável por autenticação, isolamento multi-usuário, gestão/revogação instantânea de dispositivos, sequenciador monotônico por cofre (`current_seq`), controle de concorrência otimista (`expectedBaseRevision`), sinalização WebSocket e Garbage Collector de uploads abandonados.
   - **Nunca acessa** o conteúdo das notas, anexos ou nomes reais dos arquivos.

3. **Pacotes Compartilhados (`packages/`)**
   - `@vaultbridge/shared`: schemas Zod, normalização multiplataforma de caminhos e códigos de erro.
   - `@vaultbridge/crypto`: engine E2EE isomórfica (Web Crypto API AES-256-GCM + HKDF + HMAC + `@noble/hashes` Argon2id).
   - `@vaultbridge/sync-protocol`: tipos do protocolo, fatiamento de chunks, planejador de sincronização inicial e nomenclatura segura de conflitos.

## Compatibilidade com Ambientes Existentes (CouchDB / LiveSync)

O ObsidianSINC utiliza containers, volumes (`vaultbridge_pgdata`, `vaultbridge_blobs`) e rede interna (`vaultbridge-internal`) totalmente dedicados e isolados. Ele pode coexistir no mesmo VPS/Dokploy que uma instância de CouchDB/Obsidian LiveSync sem alterar qualquer configuração existente.
