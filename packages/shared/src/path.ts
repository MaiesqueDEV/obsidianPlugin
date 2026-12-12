import { MAX_PATH_LENGTH } from './constants.js';

const WINDOWS_RESERVED_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_REGEX = /[\u0000-\u001F\u007F]/;
const WINDOWS_INVALID_CHARS_REGEX = /[<>:"\\|?*]/;

export interface PathValidationResult {
  valid: boolean;
  normalized?: string;
  reason?: string;
}

/**
 * Normaliza e valida caminhos relativos de cofre de forma multiplataforma
 * (Windows, Linux, macOS, Android, iOS), impedindo path traversal e nomes inválidos.
 */
export function normalizeAndValidateVaultPath(rawPath: string): PathValidationResult {
  if (typeof rawPath !== 'string' || rawPath.length === 0) {
    return { valid: false, reason: 'Caminho vazio.' };
  }

  if (CONTROL_CHARS_REGEX.test(rawPath)) {
    return { valid: false, reason: 'Caminho contém caracteres de controle inválidos.' };
  }

  // Normaliza Unicode para NFC e separadores para '/'
  const nfc = rawPath.normalize('NFC').replace(/\\/g, '/');

  if (nfc.startsWith('/') || /^[a-zA-Z]:/.test(nfc)) {
    return { valid: false, reason: 'Caminhos absolutos não são permitidos.' };
  }

  // Remove barras duplicadas finais ou intermediárias apenas se não forem vazias inválidas
  const trimmed = nfc.replace(/\/+$/, '');
  if (trimmed.length === 0) {
    return { valid: false, reason: 'Caminho vazio após normalização.' };
  }

  if (trimmed.length > MAX_PATH_LENGTH) {
    return { valid: false, reason: `Caminho excede o limite de ${MAX_PATH_LENGTH} caracteres.` };
  }

  const segments = trimmed.split('/');
  for (const segment of segments) {
    if (segment.length === 0) {
      return { valid: false, reason: 'Caminho contém segmento vazio (//).' };
    }
    if (segment === '.' || segment === '..') {
      return { valid: false, reason: 'Segmentos de travessia de diretório (./ ou ../) não são permitidos.' };
    }
    if (WINDOWS_INVALID_CHARS_REGEX.test(segment)) {
      return { valid: false, reason: `Segmento "${segment}" contém caracteres proibidos no Windows.` };
    }
    if (segment.endsWith(' ') || segment.endsWith('.')) {
      return { valid: false, reason: `Segmento "${segment}" não pode terminar com espaço ou ponto.` };
    }

    const baseName = (segment.split('.')[0] ?? '').toUpperCase();
    if (WINDOWS_RESERVED_NAMES.has(baseName)) {
      return { valid: false, reason: `Nome reservado do Windows não permitido: "${segment}".` };
    }
  }

  return { valid: true, normalized: segments.join('/') };
}

/**
 * Retorna chave normalizada para detecção de colisões case-insensitive (Windows/macOS vs Linux/Android).
 */
export function caseFoldVaultPath(normalizedPath: string): string {
  return normalizedPath.normalize('NFC').toLowerCase();
}
