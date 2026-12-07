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

/** Data e hora da infração para exibição (dd/mm/aaaa hh:mm, em Brasília). */
export function formatarDataHoraMulta(iso: string): string {
  try {
    const d = new Date(iso);
    return (
      d.toLocaleDateString('pt-BR', { timeZone: FUSO_MULTAS, day: '2-digit', month: '2-digit', year: 'numeric' }) +
      ' ' +
      d.toLocaleTimeString('pt-BR', { timeZone: FUSO_MULTAS, hour: '2-digit', minute: '2-digit' })
    );
  } catch {
    return iso;
  }
}

/** Dia civil AAAA-MM-DD para exibição (dd/mm/aaaa), sem conversão de fuso. */
export function formatarDataCivilMulta(iso: string): string {
  return iso.slice(0, 10).split('-').reverse().join('/');
}

/** Dia civil de Brasília para instantes persistidos; preserva strings já civis sem fuso. */
export function dataCivilLocalMulta(data: Date | string): string {
  if (typeof data === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data)) return data;
  return dataHoraLocalMulta(data).slice(0, 10);
}
