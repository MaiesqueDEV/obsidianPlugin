# Política de Segurança — ObsidianSINC

## Compromisso de Segurança

O ObsidianSINC é projetado desde o início com foco em **criptografia ponta a ponta (E2EE)**, isolamento estrito entre usuários e operação segura em ambientes self-hosted.

## Versões Suportadas

| Versão | Suporte de Segurança |
| :--- | :--- |
| `0.1.x` (em desenvolvimento) | Sim |

## Como Reportar uma Vulnerabilidade

**Por favor, NÃO abra uma Issue pública no GitHub para vulnerabilidades de segurança.**

Em vez disso:
1. Utilize o recurso **GitHub Security Advisories** ("Report a vulnerability") na aba *Security* do repositório.
2. Inclua na descrição:
   - Componente afetado (`obsidian-plugin`, `server`, `packages/crypto`, etc.).
   - Passos claros para reproduzir o problema.
   - Impacto estimado e eventual prova de conceito.
   - Sugestão de correção, se houver.

### Prazo de Resposta
- Confirmação de recebimento: até **72 horas**.
- Avaliação inicial e classificação de severidade: até **7 dias**.
- Correção e divulgação coordenada: conforme severidade crítica/alta/média.

## Boas Práticas ao Hospedar o ObsidianSINC

- Execute sempre o servidor atrás de **HTTPS / WSS** (ex: Traefik via Dokploy com TLS automático).
- Nunca exponha a porta do PostgreSQL diretamente na internet.
- Utilize `REGISTRATION_MODE=invite_only` ou `disabled` em servidores privados.
- Gere segredos criptograficamente aleatórios para `JWT_SECRET` e senhas do banco.
- Guarde a **Chave de Recuperação (Recovery Key)** de cada cofre em local seguro offline.
