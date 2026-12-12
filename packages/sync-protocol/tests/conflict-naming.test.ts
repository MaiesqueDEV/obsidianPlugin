import { describe, expect, it } from 'vitest';
import { buildConflictCopyPath } from '../src/conflict-naming.js';

describe('buildConflictCopyPath', () => {
  it('gera nome seguro preservando diretório e extensão', () => {
    const result = buildConflictCopyPath(
      'Projetos/Arquitetura.md',
      'Celular Android',
      new Date('2026-12-12T10:30:15.000Z'),
    );
    expect(result).toBe('Projetos/Arquitetura (Conflito - Celular-Android - 2026-12-12 10-30-15).md');
  });

  it('funciona para arquivos sem extensão na raiz', () => {
    const result = buildConflictCopyPath(
      'README',
      'PC/Win:1',
      new Date('2026-12-12T08:05:09.000Z'),
    );
    expect(result).toBe('README (Conflito - PC-Win-1 - 2026-12-12 08-05-09)');
  });
});
