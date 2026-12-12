# Protocolo de Sincronização — ObsidianSINC

## Princípios de Design

- **Causalidade independente de relógio:** não confia em `mtime` para ordenação global. Cada cofre possui um cursor monotônico `vault_seq` (`BIGINT`) incrementado em transação PostgreSQL (`SELECT ... FOR UPDATE`), combinado com `revision` inteira por arquivo.
- **Transferência incremental em blocos:** arquivos são fatiados em chunks de `2 MiB`, cifrados individualmente (E2EE) e enviados com verificação `X-Chunk-Sha256`. Renomeações reutilizam o manifesto de chunks sem reenviar o conteúdo binário.
- **Concorrência otimista (CAS) + Idempotência:** todo commit exige `expectedBaseRevision` e `idempotencyKey` (UUID). Retries de rede não duplicam revisões; edições concorrentes recebem `409 Conflict` e disparam Pull + resolução segura.

## Ciclo Pull → Push

1. **Pull:** cliente consulta `GET /changes?sinceSeq=<cursor>`, decifra metadados (validando GCM + AAD), valida o caminho contra path traversal e compara com o estado local (`sync_state` no IndexedDB).
2. **Detecção e Resolução de Conflitos (Zero Perda de Dados):**
   - *Mesmo hash em texto claro:* convergência silenciosa (falso conflito).
   - *Edição local × Edição remota:*
     - **Modo Seguro Automático (padrão):** salva a versão local em `<Nome> (Conflito - <Dispositivo> - AAAA-MM-DD HH-mm-ss).<ext>`, aplica a versão remota no caminho original e registra o conflito no Painel.
     - **Modo Resolução Manual:** preserva o arquivo local e mantém a revisão remota pendente no Gerenciador de Conflitos até escolha explícita do usuário.
   - *Edição local × Exclusão remota:* preserva o arquivo local e abre conflito para o usuário decidir entre restaurar ou excluir.
   - *Exclusão local × Edição remota:* cancela a exclusão local pendente e baixa a versão mais nova.
3. **Push:** processa a fila persistente `op_queue` (sobrevive a fechamento do Obsidian e modo offline). Exclusões não são propagadas enquanto houver conflito aberto no mesmo `fileId`.

## Sincronização Inicial

Ao vincular um dispositivo a um cofre já existente, o cliente compara o snapshot completo local com o manifesto remoto e classifica em `onlyLocal`, `onlyRemote`, `identical` (vinculados sem tráfego) e `divergent`. O usuário escolhe explicitamente a ação para os arquivos divergentes antes da execução.

## Exclusões, Tombstones e Recuperação

Exclusões geram revisões com `is_deleted = true` e `retention_until` configurável (padrão 30 dias). Os blocos das revisões anteriores ficam preservados durante a janela de retenção, permitindo restauração via Lixeira Remota no plugin.
