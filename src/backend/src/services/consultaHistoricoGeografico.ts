import type { Knex } from 'knex';
import type { z } from 'zod';
import { db } from '../config/database';
import { PERFIS } from '../constants/perfis';
import { AppError } from '../errors/AppError';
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
  const perfis: readonly AutorHistorico['perfil'][] =
    consulta.operacao === 'ADMINISTRATIVA'
      ? [PERFIS.ADMINISTRADOR, PERFIS.GESTOR_FROTA, PERFIS.MOTORISTA_FROTA]
      : [PERFIS.ADMINISTRADOR, PERFIS.GESTOR_SVO, PERFIS.MOTORISTA_SVO];
  if (!perfis.includes(autor.perfil)) {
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
