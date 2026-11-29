import type { Knex } from 'knex';
import { db } from '../config/database';
import { FUSO_CIVIL, type OrigemEvidenciaDecisao } from '../services/sugestaoMotoristaMulta';

export const LIMITE_MAXIMO_MULTAS = 200;

function normalizarLimite(limite?: number): number {
  if (!limite || !Number.isInteger(limite) || limite <= 0) {
    return LIMITE_MAXIMO_MULTAS;
  }
  return Math.min(limite, LIMITE_MAXIMO_MULTAS);
}

// Espelha a constraint chk_multas_status_pagamento
export const STATUS_PAGAMENTO_MULTA = ['PENDENTE', 'PAGO', 'CANCELADO'] as const;

export type StatusPagamentoMulta = (typeof STATUS_PAGAMENTO_MULTA)[number];

export interface NovaMulta {
  veiculo_id: number;
  motorista_id?: number | null;
  data_infracao: string;
  valor: number;
  descricao?: string | null;
  pontos: number;
  status_pagamento?: StatusPagamentoMulta;
  data_vencimento?: string | null;
  id_infracao?: string | null;
  orgao_autuador?: string | null;
}

export interface Multa extends NovaMulta {
  id: number;
  status_pagamento: StatusPagamentoMulta;
  /** Controle otimista da decisão de vínculo com o motorista (incrementa a cada decisão). */
  versao_vinculo?: number;
}

// Espelha a constraint chk_multas_vinculos_historico_tipo
export const TIPOS_DECISAO_VINCULO = ['VINCULO', 'CORRECAO', 'REMOCAO', 'SEM_VINCULO'] as const;
export type TipoDecisaoVinculo = (typeof TIPOS_DECISAO_VINCULO)[number];

/** Multa lida com bloqueio de linha para decidir o vínculo; `instante_infracao` já é absoluto. */
export interface MultaParaDecisaoVinculo {
  id: number;
  veiculo_id: number;
  motorista_id: number | null;
  versao_vinculo: number;
  instante_infracao: Date;
}

export interface NovoHistoricoVinculo {
  multa_id: number;
  motorista_anterior_id: number | null;
  motorista_novo_id: number | null;
  tipo_decisao: TipoDecisaoVinculo;
  origem_evidencia: OrigemEvidenciaDecisao;
  evidencia_id: number | null;
  motivo: string | null;
  versao_anterior: number;
  versao_nova: number;
  autor_id: number;
}

/** Registro de histórico saneado: nomes e identificadores, sem e-mail ou outros dados pessoais. */
export interface HistoricoVinculo {
  id: number;
  tipo_decisao: TipoDecisaoVinculo;
  origem_evidencia: OrigemEvidenciaDecisao;
  evidencia_id: number | null;
  motivo: string | null;
  versao_anterior: number;
  versao_nova: number;
  decidido_em: Date;
  motorista_anterior_id: number | null;
  motorista_anterior_nome: string | null;
  motorista_novo_id: number | null;
  motorista_novo_nome: string | null;
  autor_id: number;
  autor_nome: string | null;
}

function normalizar(multa: Multa): Multa {
  return {
    ...multa,
    valor: Number(multa.valor),
  };
}

export const multaModel = {
  async cadastrar(dados: NovaMulta, trx?: Knex.Transaction): Promise<Multa> {
    const conexao = trx || db;

    const [multa] = await conexao('multas')
      .insert(dados)
      .returning('*');

    return normalizar(multa);
  },

  async buscarPorId(id: number): Promise<Multa | undefined> {
    const multa = await db('multas').where({ id }).first();

    return multa ? normalizar(multa) : undefined;
  },

  async atualizar(
    id: number,
    dados: Partial<NovaMulta>,
    trx?: Knex.Transaction
  ): Promise<Multa | undefined> {
    const conexao = trx || db;
    const [atualizada] = await conexao('multas')
      .where({ id })
      .update(dados)
      .returning('*');

    return atualizada ? normalizar(atualizada) : undefined;
  },

  async excluir(id: number, trx?: Knex.Transaction): Promise<boolean> {
    const conexao = trx || db;
    const rows = await conexao('multas').where({ id }).delete();
    return rows > 0;
  },

  async listar(limite = LIMITE_MAXIMO_MULTAS, apenasAdministrativa = false): Promise<Multa[]> {
    const multas: Multa[] = await db('multas')
      .select('*')
      .modify((q) => {
        if (apenasAdministrativa) q.whereIn('veiculo_id', db('veiculos').select('id').where('tipo_frota', 'ADMINISTRATIVA'));
      })
      .orderBy('data_infracao', 'desc')
      .orderBy('id', 'desc')
      .limit(normalizarLimite(limite));

    return multas.map(normalizar);
  },

  /**
   * Lê a multa com bloqueio de linha (FOR UPDATE) para decidir o vínculo. O horário da infração
   * (`timestamp` sem fuso, horário civil) é convertido para instante absoluto em America/Sao_Paulo.
   */
  async buscarParaDecisaoVinculo(
    id: number,
    trx: Knex.Transaction
  ): Promise<MultaParaDecisaoVinculo | undefined> {
    const resultado = await trx.raw(
      `SELECT id, veiculo_id, motorista_id, versao_vinculo,
              (data_infracao AT TIME ZONE '${FUSO_CIVIL}') AS instante_infracao
         FROM multas
        WHERE id = ?
          FOR UPDATE`,
      [id]
    );
    return resultado.rows[0] as MultaParaDecisaoVinculo | undefined;
  },

  /**
   * Grava o vínculo só se a versão ainda for a que o gestor viu. Sem linha afetada, outra decisão
   * foi gravada antes (corrida) e o chamador deve recusar com 409, sem sobrescrever.
   */
  async aplicarVinculo(
    id: number,
    motoristaId: number | null,
    versaoEsperada: number,
    trx: Knex.Transaction
  ): Promise<Multa | undefined> {
    const [atualizada] = await trx('multas')
      .where({ id, versao_vinculo: versaoEsperada })
      .update({ motorista_id: motoristaId, versao_vinculo: trx.raw('versao_vinculo + 1') })
      .returning('*');

    return atualizada ? normalizar(atualizada) : undefined;
  },

  async registrarHistoricoVinculo(dados: NovoHistoricoVinculo, trx: Knex.Transaction): Promise<void> {
    await trx('multas_vinculos_historico').insert(dados);
  },

  async listarHistoricoVinculo(multaId: number): Promise<HistoricoVinculo[]> {
    return db('multas_vinculos_historico as h')
      .innerJoin('usuarios as autor', 'autor.id', 'h.autor_id')
      .leftJoin('motoristas as ma', 'ma.id', 'h.motorista_anterior_id')
      .leftJoin('usuarios as ua', 'ua.id', 'ma.usuario_id')
      .leftJoin('motoristas as mn', 'mn.id', 'h.motorista_novo_id')
      .leftJoin('usuarios as un', 'un.id', 'mn.usuario_id')
      .where('h.multa_id', multaId)
      .select(
        'h.id',
        'h.tipo_decisao',
        'h.origem_evidencia',
        'h.evidencia_id',
        'h.motivo',
        'h.versao_anterior',
        'h.versao_nova',
        'h.decidido_em',
        'h.motorista_anterior_id',
        'ua.nome as motorista_anterior_nome',
        'h.motorista_novo_id',
        'un.nome as motorista_novo_nome',
        'h.autor_id',
        'autor.nome as autor_nome'
      )
      .orderBy('h.decidido_em', 'desc')
      .orderBy('h.id', 'desc')
      .limit(LIMITE_MAXIMO_MULTAS);
  },

  async possuiHistoricoVinculo(multaId: number, conexao: Knex = db): Promise<boolean> {
    const linha = await conexao('multas_vinculos_historico').where({ multa_id: multaId }).first('id');
    return Boolean(linha);
  },
};
