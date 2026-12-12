# Contribuindo com o ObsidianSINC

Agradecemos seu interesse em contribuir com o **ObsidianSINC**!

## Como Contribuir

1. Faça um fork do repositório e crie uma branch descritiva (`feat/...`, `fix/...`, `docs/...`).
2. Instale as dependências com `corepack pnpm install`.
3. Implemente suas alterações respeitando a separação do monorepo e a compatibilidade **Desktop + Mobile** do plugin Obsidian.
4. Garanta que todos os checks passem antes de abrir o Pull Request:
   ```bash
   corepack pnpm -r build
   corepack pnpm -r typecheck
   corepack pnpm -r test
   ```
5. Descreva claramente o contexto, impacto de segurança (se houver) e evidências de teste no Pull Request.

## Segurança

Nunca abra Pull Requests ou Issues públicas contendo detalhes de vulnerabilidades exploráveis. Consulte [SECURITY.md](./SECURITY.md) para divulgação responsável.
