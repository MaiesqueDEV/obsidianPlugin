# Guia de Desenvolvimento — ObsidianSINC

## Pré-requisitos

- **Node.js 22+ ou 24 LTS**
- **pnpm** (via `corepack enable` ou `corepack pnpm`)
- **Docker** (opcional para rodar PostgreSQL local via `infrastructure/docker/docker-compose.dev.yml`)

## Comandos Principais

```bash
# Instalar dependências do monorepo
corepack pnpm install

# Compilar todos os pacotes, servidor e plugin Obsidian (main.js)
corepack pnpm -r build

# Verificação estrita de tipos (TypeScript)
corepack pnpm -r typecheck

# Executar todas as suítes de testes (unitários, E2E e segurança)
corepack pnpm -r test
```

## Ambiente Local do Servidor

1. Copie `.env.example` para `.env` na raiz (nunca comite `.env`).
2. Suba o PostgreSQL de desenvolvimento:
   ```bash
   docker compose -f infrastructure/docker/docker-compose.dev.yml up -d
   ```
3. Aplique as migrações e rode o servidor em modo watch:
   ```bash
   corepack pnpm --filter @vaultbridge/server db:migrate
   corepack pnpm --filter @vaultbridge/server dev
   ```

## Convenções Obrigatórias

- Interface de usuário em **Português Brasileiro (`pt-BR`)** utilizando o dicionário em `apps/obsidian-plugin/src/i18n/`.
- O plugin Obsidian (`apps/obsidian-plugin`) **NUNCA** deve importar módulos nativos do Node.js (`fs`, `crypto`, `path`, `Buffer`); o `esbuild` com `platform: 'browser'` impõe essa regra em tempo de build.
- Toda funcionalidade de segurança ou protocolo deve incluir testes automatizados em `tests/`.
