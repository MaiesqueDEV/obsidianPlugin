import { describe, expect, it } from 'vitest';
import {
  bytesToHex,
  createVaultKeyBundle,
  CryptoAuthenticationError,
  formatRecoveryKey,
  generateRecoveryKeyBytes,
  getWebCrypto,
  parseRecoveryKey,
  unwrapVaultMasterKey,
  unwrapVaultMasterKeyWithRecoveryKey,
  utf8ToBytes,
  VaultKeyring,
} from '../src/index.js';

// Parâmetros Argon2id reduzidos apenas para velocidade da suíte de testes unitários
const TEST_KDF_PARAMS = {
  algorithm: 'argon2id' as const,
  memoryKiB: 16384,
  iterations: 2,
  parallelism: 1,
  hashLength: 32 as const,
};

describe('@vaultbridge/crypto — E2EE completo', () => {
  const vaultId = '11111111-1111-4111-8111-111111111111';
  const otherVaultId = '22222222-2222-4222-8222-222222222222';
  const fileId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  it('formata e decodifica Recovery Key de 256 bits sem perda', () => {
    const raw = generateRecoveryKeyBytes();
    const formatted = formatRecoveryKey(raw);
    expect(formatted.startsWith('VB-')).toBe(true);
    expect(parseRecoveryKey(formatted)).toEqual(raw);
  });

  it('cria bundle VMK, desembrulha com senha ou Recovery Key e rejeita senha errada', async () => {
    const bundle = await createVaultKeyBundle(vaultId, 'Minha-Senha-Super-Segura-2026!', TEST_KDF_PARAMS);
    const originalVmkCopy = new Uint8Array(bundle.vmkRaw);

    const unwrappedByPassword = await unwrapVaultMasterKey(
      vaultId,
      bundle.wrappedVmk,
      bundle.vaultSalt,
      bundle.kdfParams,
      'Minha-Senha-Super-Segura-2026!',
    );
    expect(unwrappedByPassword).toEqual(originalVmkCopy);

    const unwrappedByRecovery = await unwrapVaultMasterKeyWithRecoveryKey(
      vaultId,
      bundle.recoveryWrappedVmk,
      bundle.vaultSalt,
      bundle.recoveryKeyFormatted,
    );
    expect(unwrappedByRecovery).toEqual(originalVmkCopy);

    await expect(
      unwrapVaultMasterKey(
        vaultId,
        bundle.wrappedVmk,
        bundle.vaultSalt,
        bundle.kdfParams,
        'Senha-Incorreta',
      ),
    ).rejects.toThrow(CryptoAuthenticationError);

    // AAD vinculada ao vaultId impede transplante de wrappedVmk para outro cofre
    await expect(
      unwrapVaultMasterKey(
        otherVaultId,
        bundle.wrappedVmk,
        bundle.vaultSalt,
        bundle.kdfParams,
        'Minha-Senha-Super-Segura-2026!',
      ),
    ).rejects.toThrow(CryptoAuthenticationError);
  });

  it('zera o buffer rawVmk e mantém CryptoKeys não-exportáveis (extractable: false)', async () => {
    const bundle = await createVaultKeyBundle(vaultId, 'Senha-Teste-Keyring!', TEST_KDF_PARAMS);
    const keyring = await VaultKeyring.fromRawVmk(vaultId, bundle.vmkRaw);

    // Buffer original deve ter sido zerado
    expect(bundle.vmkRaw.every((b) => b === 0)).toBe(true);

    // Nenhuma subchave deve poder ser exportada
    const stored = keyring.toStoredKeys();
    expect(stored.contentBaseKey.extractable).toBe(false);
    expect(stored.metadataBaseKey.extractable).toBe(false);
    expect(stored.pathHmacKey.extractable).toBe(false);
    await expect(getWebCrypto().subtle.exportKey('raw', stored.pathHmacKey)).rejects.toThrow();
  });

  it('cifra e decifra chunks, metadados e nome do cofre, rejeitando qualquer adulteração (ciphertext ou AAD)', async () => {
    const bundle = await createVaultKeyBundle(vaultId, 'Senha-E2EE-Chunks!', TEST_KDF_PARAMS);
    const keyring = await VaultKeyring.fromRawVmk(vaultId, bundle.vmkRaw);

    const plaintext = utf8ToBytes('# Nota Privada\nConteúdo confidencial do usuário 🔐');
    const chunkCtx = { vaultId, fileId, chunkIndex: 0, totalChunks: 2 };
    const encryptedChunk = await keyring.encryptChunk(plaintext, chunkCtx);

    // Ciphertext não pode conter o texto original
    const encryptedAscii = new TextDecoder('latin1').decode(encryptedChunk);
    expect(encryptedAscii).not.toContain('Nota Privada');
    expect(encryptedAscii).not.toContain('confidencial');

    // Decifragem legítima funciona
    const decrypted = await keyring.decryptChunk(encryptedChunk, chunkCtx);
    expect(decrypted).toEqual(plaintext);

    // Adulteração de 1 bit no ciphertext falha a autenticação GCM
    const tamperedChunk = new Uint8Array(encryptedChunk);
    tamperedChunk[tamperedChunk.length - 1] = (tamperedChunk[tamperedChunk.length - 1] ?? 0) ^ 0x01;
    await expect(keyring.decryptChunk(tamperedChunk, chunkCtx)).rejects.toThrow(
      CryptoAuthenticationError,
    );

    // Ataques de reordenação ou transplante via AAD devem falhar
    await expect(
      keyring.decryptChunk(encryptedChunk, { ...chunkCtx, chunkIndex: 1 }),
    ).rejects.toThrow(CryptoAuthenticationError);
    await expect(
      keyring.decryptChunk(encryptedChunk, { ...chunkCtx, totalChunks: 3 }),
    ).rejects.toThrow(CryptoAuthenticationError);
    await expect(
      keyring.decryptChunk(encryptedChunk, {
        ...chunkCtx,
        fileId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      }),
    ).rejects.toThrow(CryptoAuthenticationError);

    // Metadados cifrados com AAD vinculada à revisão
    const meta = { path: 'Diario/Segredo.md', originalSize: 123, plaintextHash: 'abc' };
    const encMeta = await keyring.encryptMetadata(meta, { vaultId, fileId, revision: 1 });
    expect(await keyring.decryptMetadata(encMeta, { vaultId, fileId, revision: 1 })).toEqual(meta);
    await expect(
      keyring.decryptMetadata(encMeta, { vaultId, fileId, revision: 2 }),
    ).rejects.toThrow(CryptoAuthenticationError);

    // Nome do cofre cifrado
    const encVaultName = await keyring.encryptVaultName('Cofre Pessoal');
    expect(await keyring.decryptVaultName(encVaultName)).toBe('Cofre Pessoal');
  });

  it('calcula pathHmac determinístico (case-insensitive NFC) e isolado por cofre', async () => {
    const b1 = await createVaultKeyBundle(vaultId, 'Senha-1', TEST_KDF_PARAMS);
    const b2 = await createVaultKeyBundle(otherVaultId, 'Senha-1', TEST_KDF_PARAMS);
    const k1 = await VaultKeyring.fromRawVmk(vaultId, b1.vmkRaw);
    const k2 = await VaultKeyring.fromRawVmk(otherVaultId, b2.vmkRaw);

    const h1 = bytesToHex(await k1.computePathHmac('Projetos/Nota.md'));
    const h1Lower = bytesToHex(await k1.computePathHmac('projetos/nota.md'));
    const h2 = bytesToHex(await k2.computePathHmac('Projetos/Nota.md'));

    expect(h1).toBe(h1Lower);
    expect(h1).not.toBe(h2);
  });
});
