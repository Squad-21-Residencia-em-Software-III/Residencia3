import { FUSO_RELATORIOS } from '../constants/relatorios';

export const FUSO_MULTAS = FUSO_RELATORIOS;
const formatoCivil = new Intl.DateTimeFormat('en-CA', { timeZone: FUSO_MULTAS });

export function temOffset(valor: string): boolean {
  return /(?:Z|[+-]\d{2}:\d{2})$/.test(valor);
}

export function dataCivilInfracao(valor: string | Date): string {
  if (typeof valor === 'string' && !temOffset(valor)) return valor.slice(0, 10);
  const instante = typeof valor === 'string' ? new Date(valor) : valor;
  return Number.isFinite(instante.getTime()) ? formatoCivil.format(instante) : '';
}
<<<<<<< HEAD

/** O JSON conserva os microssegundos do PostgreSQL quando ultrapassam a precisão de Date. */
export function sqlInstanteIso(expressao: string): string {
  return `regexp_replace(to_char((${expressao}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), '([.][0-9]{3})000Z$', '\\1Z')`;
}
=======
>>>>>>> origin/develop
