-- VaultSINC — Migração 0001
-- Adiciona rótulo amigável opcional (display_name) para identificação clara de cofres em novos dispositivos.
-- O conteúdo das notas, anexos e nomes de arquivos continuam 100% criptografados ponta a ponta (E2EE).

ALTER TABLE vaults
  ADD COLUMN IF NOT EXISTS display_name TEXT;
