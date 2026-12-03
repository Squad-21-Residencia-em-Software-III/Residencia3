export const FUSO_MULTAS = 'America/Sao_Paulo';

const formatoLocal = new Intl.DateTimeFormat('sv-SE', {
  timeZone: FUSO_MULTAS,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

export function dataHoraLocalMulta(data: Date | string): string {
  if (typeof data === 'string' && !/(?:Z|[+-]\d{2}:\d{2})$/.test(data)) return data.slice(0, 16);
  return formatoLocal.format(new Date(data)).replace(' ', 'T');
}

/** Dia civil de Brasília para instantes persistidos; preserva strings já civis sem fuso. */
export function dataCivilLocalMulta(data: Date | string): string {
  if (typeof data === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data)) return data;
  return dataHoraLocalMulta(data).slice(0, 10);
}
