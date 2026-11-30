import type { Knex } from 'knex';

const TABELA = 'solicitacoes_svo_alteracoes_externas';

export type TipoAlteracaoExternaSvo =
  | 'CORRECAO'
  | 'PEDIDO_CANCELAMENTO';

export interface RegistroAlteracaoExternaSvo {
  solicitacao_id: number;
  chave_digest: string;
  payload_digest: string;
  tipo: TipoAlteracaoExternaSvo;
  versao_anterior: number;
  versao_resultante: number;
  versao_politica: number;
  campos_alterados: string[];
  criado_em: Date | string;
}

export type NovaAlteracaoExternaSvo = Omit<
  RegistroAlteracaoExternaSvo,
  'criado_em'
>;

export const alteracaoExternaSvoModel = {
  async buscarPorChave(
    trx: Knex.Transaction,
    solicitacaoId: number,
    chaveDigest: string,
  ): Promise<RegistroAlteracaoExternaSvo | undefined> {
    return trx<RegistroAlteracaoExternaSvo>(TABELA)
      .where({
        solicitacao_id: solicitacaoId,
        chave_digest: chaveDigest,
      })
      .first();
  },

  async registrar(
    trx: Knex.Transaction,
    registro: NovaAlteracaoExternaSvo,
  ): Promise<void> {
    await trx(TABELA).insert(registro);
  },
};