import { describe, expect, it } from 'vitest';
import {
  base64ToBytes,
  bytesToBase64,
  bytesToHex,
  bytesToUtf8,
  concatBytes,
  hexToBytes,
  randomBytes,
  sha256Hex,
  utf8ToBytes,
} from '../src/encoding.js';

describe('@vaultbridge/crypto encoding & webcrypto foundation', () => {
  it('converte bytes <-> hex e bytes <-> base64 sem perda', () => {
    const sample = randomBytes(64);
    expect(hexToBytes(bytesToHex(sample))).toEqual(sample);
    expect(base64ToBytes(bytesToBase64(sample))).toEqual(sample);
  });

  it('calcula SHA-256 compatível com vetores oficiais NIST FIPS 180-4 via Web Crypto API', async () => {
    const emptyHash = await sha256Hex(utf8ToBytes(''));
    expect(emptyHash).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');

    const abcHash = await sha256Hex(utf8ToBytes('abc'));
    expect(abcHash).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('concatena e decodifica UTF-8 corretamente', () => {
    const combined = concatBytes(utf8ToBytes('Olá '), utf8ToBytes('VaultBridge 🔐'));
    expect(bytesToUtf8(combined)).toBe('Olá VaultBridge 🔐');
  });
});
