import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../../../../.env'), quiet: true });

export function conferenciaCnhLigada(valor: string | undefined): boolean {
  const escolha = (valor ?? '').trim() || 'true';
  if (escolha !== 'true' && escolha !== 'false') throw new Error('CONFERENCIA_CNH_ATIVA deve ser true ou false');
  return escolha === 'true';
}

/**
 * SCRUM-310: registro e consulta das conferências da CNH (`GET|POST /motoristas/:id/conferencias`).
 * Ativo por padrão com kill switch explícito `false` (docs/scrum-310-conferencia-cnh.md).
 * Quando desligado, as rotas respondem 404 e a lista não traz a conferência.
 */
export const configConferenciaCnh = { ativa: conferenciaCnhLigada(process.env.CONFERENCIA_CNH_ATIVA) };
