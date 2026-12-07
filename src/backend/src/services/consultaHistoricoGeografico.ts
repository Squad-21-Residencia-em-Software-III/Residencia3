import type { Knex } from 'knex';
import type { z } from 'zod';
import { db } from '../config/database';
import { AppError } from '../errors/AppError';
import { carregarAutorizacao, concessaoDaOperacao, operacaoDaFrota } from './autorizacaoService';
import {
  consultaHistoricoSchema,
  detalheHistoricoSchema,
  type AutorHistorico,
  type ConsultaHistorico,
} from '../validators/historicoGeograficoSchemas';

// A consulta resolve vínculo atual do motorista, escopo por registro/unidade,
// encerramento efetivo e retenção na mesma transação antes de devolver a projeção.
export type LerDetalheAutorizado = (
  trx: Knex.Transaction,
  autor: AutorHistorico,
  consulta: ConsultaHistorico,
) => Promise<z.input<typeof detalheHistoricoSchema> | undefined>;

export async function consultarHistoricoGeografico(
  entrada: unknown,
  autor: AutorHistorico,
  lerDetalheAutorizado: LerDetalheAutorizado,
) {
  const consulta = consultaHistoricoSchema.parse(entrada);
  const operacao = operacaoDaFrota(consulta.operacao);
  const ator = await carregarAutorizacao(autor.id, db).catch(() => null);
  if (!ator || !operacao || !concessaoDaOperacao(ator, 'historico_gps.consultar', operacao)) {
    throw new AppError('Perfil sem permissão para consultar evidências.', 403, 'HISTORICO_CONSULTA_NEGADA');
  }
  return db.transaction(async (trx) => {
    const dados = await lerDetalheAutorizado(trx, autor, consulta);
    if (dados === undefined) throw new AppError('Histórico geográfico não encontrado.', 404);
    const analisado = detalheHistoricoSchema.safeParse(dados);
    if (!analisado.success) {
      throw new AppError(
        'Dados internos do histórico geográfico inconsistentes.',
        500,
        'HISTORICO_DADOS_INCONSISTENTES',
      );
    }
    if (analisado.data.evidencias.length > consulta.limite) {
      throw new AppError('O resultado excedeu a paginação solicitada.', 500);
    }
    return { operacao: consulta.operacao, id: consulta.id, ...analisado.data };
  });
}
