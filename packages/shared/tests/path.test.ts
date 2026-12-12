import { describe, expect, it } from 'vitest';
import { caseFoldVaultPath, normalizeAndValidateVaultPath } from '../src/path.js';

describe('normalizeAndValidateVaultPath', () => {
  it('normaliza separadores Windows e Unicode NFC corretamente', () => {
    const result = normalizeAndValidateVaultPath('Pasta\\Subpasta\\Anotac\u0327a\u0303o.md');
    expect(result.valid).toBe(true);
    expect(result.normalized).toBe('Pasta/Subpasta/Anotação.md');
  });

  it('rejeita path traversal e caminhos absolutos', () => {
    expect(normalizeAndValidateVaultPath('../segredo.md').valid).toBe(false);
    expect(normalizeAndValidateVaultPath('notas/../../etc/passwd').valid).toBe(false);
    expect(normalizeAndValidateVaultPath('/etc/passwd').valid).toBe(false);
    expect(normalizeAndValidateVaultPath('C:\\Windows\\System32\\cmd.exe').valid).toBe(false);
  });

  it('rejeita nomes reservados e caracteres inválidos do Windows', () => {
    expect(normalizeAndValidateVaultPath('pasta/CON.md').valid).toBe(false);
    expect(normalizeAndValidateVaultPath('nota:invalida.md').valid).toBe(false);
    expect(normalizeAndValidateVaultPath('nota?.md').valid).toBe(false);
    expect(normalizeAndValidateVaultPath('pasta/arquivo. ').valid).toBe(false);
  });

  it('detecta equivalência case-insensitive via caseFoldVaultPath', () => {
    expect(caseFoldVaultPath('Projetos/Nota.md')).toBe(caseFoldVaultPath('projetos/nota.md'));
  });
});
