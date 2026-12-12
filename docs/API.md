# Documentação da API — ObsidianSINC v1

Base URL: `https://sync.seudominio.com`

Todas as rotas sob `/api/v1/*` exigem cabeçalho `Authorization: Bearer <accessToken>`, exceto `/auth/register`, `/auth/login`, `/auth/refresh` e `/api/v1/ws` (que autentica via primeiro frame JSON).

## Saúde

| Método | Rota | Descrição |
| :--- | :--- | :--- |
| `GET` | `/health` | Liveness check (`200 OK`). |
| `GET` | `/health/ready` | Readiness check de PostgreSQL e Blob Storage (`200` ou `503`). |

## Autenticação

| Método | Rota | Descrição |
| :--- | :--- | :--- |
| `POST` | `/api/v1/auth/register` | Cria conta + dispositivo (respeita `REGISTRATION_MODE` e `inviteCode`). |
| `POST` | `/api/v1/auth/login` | Autentica usuário (Argon2id + proteção força bruta) e emite tokens. |
| `POST` | `/api/v1/auth/refresh` | Rotaciona refresh token com detecção de reutilização (`TOKEN_REUSE_DETECTED`). |
| `POST` | `/api/v1/auth/logout` | Revoga a família da sessão atual. |
| `GET` | `/api/v1/auth/me` | Retorna perfil autenticado e dispositivo atual. |

## Dispositivos

| Método | Rota | Descrição |
| :--- | :--- | :--- |
| `GET` | `/api/v1/devices` | Lista dispositivos da conta autenticada. |
| `PATCH` | `/api/v1/devices/:deviceId` | Renomeia dispositivo próprio. |
| `DELETE` | `/api/v1/devices/:deviceId` | Revoga dispositivo instantaneamente (sessões + WS `4001`). |

## Cofres (Vaults)

| Método | Rota | Descrição |
| :--- | :--- | :--- |
| `GET` | `/api/v1/vaults` | Lista cofres do usuário autenticado com estatísticas. |
| `POST` | `/api/v1/vaults` | Cria cofre E2EE (`encryptedNameBase64`, `vaultSaltBase64`, `kdfParams`, `wrappedVmkBase64`, `recoveryWrappedVmkBase64`). |
| `GET` | `/api/v1/vaults/:vaultId` | Detalhes de chave e dispositivos vinculados ao cofre. |
| `PATCH` | `/api/v1/vaults/:vaultId` | Atualiza nome cifrado e políticas de retenção. |
| `DELETE` | `/api/v1/vaults/:vaultId` | Soft-delete do cofre. |
| `POST` | `/api/v1/vaults/:vaultId/devices` | Vincula dispositivo próprio ao cofre. |
| `DELETE` | `/api/v1/vaults/:vaultId/devices/:deviceId` | Desvincula dispositivo do cofre. |

## Sincronização e Arquivos

| Método | Rota | Descrição |
| :--- | :--- | :--- |
| `GET` | `/api/v1/vaults/:vaultId/manifest` | Manifesto paginado de arquivos ativos + `latestSeq`. |
| `GET` | `/api/v1/vaults/:vaultId/changes?sinceSeq=N&limit=200` | Delta incremental ordenado por `seq`. |
| `GET` | `/api/v1/vaults/:vaultId/trash` | Lista tombstones recuperáveis dentro do prazo de retenção. |
| `GET` | `/api/v1/vaults/:vaultId/files/:fileId/revisions` | Histórico de revisões de um arquivo. |
| `POST` | `/api/v1/vaults/:vaultId/files/:fileId/restore` | Restaura arquivo excluído ou versão anterior. |
| `POST` | `/api/v1/vaults/:vaultId/uploads/init` | Inicia sessão de upload em chunks (valida limite e cota). |
| `GET` | `/api/v1/vaults/:vaultId/uploads/:uploadId` | Consulta chunks já recebidos (retomada). |
| `PUT` | `/api/v1/vaults/:vaultId/uploads/:uploadId/chunks/:index` | Upload binário (`application/octet-stream`) + validação `X-Chunk-Sha256`. |
| `POST` | `/api/v1/vaults/:vaultId/files/:fileId/commit` | Commit atômico com `expectedBaseRevision` (CAS) e `idempotencyKey`. |
| `DELETE` | `/api/v1/vaults/:vaultId/files/:fileId` | Commit atômico de tombstone (exclusão com retenção). |
| `GET` | `/api/v1/vaults/:vaultId/blobs/:blobId` | Download autorizado do bloco criptografado. |

## WebSocket (`WSS /api/v1/ws`)

1. Cliente conecta sem segredos na URL e envia em até 5s: `{"type":"auth","accessToken":"..."}`.
2. Servidor responde `{"type":"authenticated","deviceId":"..."}`.
3. Cliente envia `{"type":"subscribe","vaultId":"..."}`.
4. Servidor envia `{"type":"vault_changed","vaultId":"...","latestSeq":42,"originDeviceId":"..."}` quando outro dispositivo realiza commit.
5. Heartbeat: servidor envia `ping`, cliente responde `pong`.
6. Em revogação: servidor envia `{"type":"revoked","reason":"device_revoked"}` e fecha com código `4001`.
