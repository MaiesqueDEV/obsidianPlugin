/**
 * Gera o nome padronizado para cópias de conflito sem perda de dados.
 * Exemplo: "Notas/Projeto.md" -> "Notas/Projeto (Conflito - Celular-Android - 2026-12-12 10-30-15).md"
 */
export function buildConflictCopyPath(
  originalPath: string,
  deviceName: string,
  timestamp: Date,
): string {
  const safeDevice = deviceName
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'Dispositivo';

  const pad = (n: number) => String(n).padStart(2, '0');
  const datePart = `${timestamp.getUTCFullYear()}-${pad(timestamp.getUTCMonth() + 1)}-${pad(timestamp.getUTCDate())} ${pad(timestamp.getUTCHours())}-${pad(timestamp.getUTCMinutes())}-${pad(timestamp.getUTCSeconds())}`;

  const lastSlash = originalPath.lastIndexOf('/');
  const dir = lastSlash >= 0 ? originalPath.slice(0, lastSlash + 1) : '';
  const fileName = lastSlash >= 0 ? originalPath.slice(lastSlash + 1) : originalPath;

  const lastDot = fileName.lastIndexOf('.');
  if (lastDot > 0) {
    const stem = fileName.slice(0, lastDot);
    const ext = fileName.slice(lastDot);
    return `${dir}${stem} (Conflito - ${safeDevice} - ${datePart})${ext}`;
  }

  return `${dir}${fileName} (Conflito - ${safeDevice} - ${datePart})`;
}
