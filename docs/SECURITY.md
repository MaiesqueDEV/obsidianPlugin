# Segurança e Modelo Criptográfico — ObsidianSINC

## 1. Criptografia Ponta a Ponta (E2EE Zero-Knowledge)

- **Separação de Segredos:**
  - **Senha da Conta (`AccountPassword`):** usada apenas para autenticar no servidor (armazenada com Argon2id `m=64MiB, t=3, p=1` no backend).
  - **Senha de Criptografia do Cofre (`VaultPassphrase`):** nunca enviada ao servidor. Deriva a `KEK` localmente via Argon2id (`@noble/hashes/argon2`).
  - **Chave de Recuperação (`RecoveryKey`):** 256 bits gerados por CSPRNG (`VB-XXXX-...`), exibida uma única vez na criação do cofre para recuperação offline.
- **Hierarquia de Chaves:**
  - Cada cofre possui uma **Vault Master Key (`VMK`)** aleatória de 256 bits embrulhada com `KEK` (`wrappedVmk`) e `RecoveryKEK` (`recoveryWrappedVmk`) via AES-256-GCM com AAD vinculada ao `vaultId`.
  - A partir da `VMK`, derivam-se subchaves não-exportáveis (`extractable: false`) via HKDF-SHA256: `contentBaseKey`, `metadataBaseKey` e `pathHmacKey`. O buffer bruto da `VMK` é zerado da RAM (`zeroize`) imediatamente.
- **Proteção de Conteúdo e Metadados:**
  - Cada bloco (até 2 MiB) recebe um `objectSalt` aleatório de 32 bytes e `iv` de 12 bytes, derivando sua própria chave AES-256-GCM via HKDF (eliminando risco de colisão de nonce).
  - Envelope binário `VB01`: `[Magic 4B][Alg 1B][Salt 32B][IV 12B][Ciphertext + Tag 16B]`.
  - **AAD anti-tampering:** vincula `(vaultId, fileId, chunkIndex, totalChunks)` em chunks e `(vaultId, fileId, revision)` em metadados, impedindo reordenação ou transplante de blocos/arquivos por um servidor comprometido.
  - **Nomes de arquivos ocultos:** o servidor vê apenas `fileId` (UUID) e `pathHmac = HMAC-SHA256(pathHmacKey, caseFold(NFC(path)))`.

## 2. Autenticação, Sessões e Dispositivos

- **Access Token JWT:** duração curta (15 min), armazenado somente em memória RAM no plugin.
- **Refresh Token:** opaco de 256 bits (apenas hash SHA-256 salvo no PostgreSQL), cifrado localmente no dispositivo com chave não-exportável em IndexedDB.
- **Rotação + Detecção de Reutilização:** reutilizar um refresh token já substituído revoga imediatamente toda a família de tokens e registra evento de auditoria (`token_reuse_detected`).
- **Revogação Instantânea:** revogar um dispositivo perdido invalida seus refresh tokens, bloqueia seu `deviceId` imediatamente no `RevocationStore` (antes mesmo da expiração do JWT), fecha seu WebSocket com código `4001` e aciona limpeza automática das chaves locais no plugin ao receber `DEVICE_REVOKED`.
- **Proteção contra Força Bruta:** rate limiting global e específico nas rotas de autenticação + lockout exponencial após 5 falhas consecutivas.

## 3. Isolamento Multi-Usuário e Hardening de API

- Todas as consultas de cofres, dispositivos, arquivos, uploads e blobs filtram obrigatoriamente por `owner_user_id = req.auth.userId`.
- O servidor jamais usa caminhos informados pelo cliente no sistema de arquivos (blobs salvos como `<vaultId>/<aa>/<bb>/<blobId>.enc` com validação regex e `path.relative`).
- Headers HTTP de segurança (`@fastify/helmet`), CORS restrito, validação estrita com Zod e `redact` configurado no logger Pino para impedir vazamento de tokens, senhas ou chaves nos logs.
