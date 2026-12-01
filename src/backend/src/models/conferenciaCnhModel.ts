import type { Knex } from 'knex';
import { db } from '../config/database';
import {
  LIMITE_HISTORICO_CONFERENCIAS,
  MODO_CONFERENCIA_CNH,
  type FonteConferenciaCnh,
  type ResultadoConferenciaCnh,
} from '../constants/conferenciaCnh';

export interface ConferenciaCnhGravada {
  id: number;
  motorista_id: number;
  revisao_cnh: number;
  modo: typeof MODO_CONFERENCIA_CNH;
  fonte: FonteConferenciaCnh;
  resultado: ResultadoConferenciaCnh;
  data_conferencia: string;
  registrado_em: string;
  autor_id: number;
  autor_nome: string;
  justificativa: string | null;
}

export interface ConferenciaPorChave extends ConferenciaCnhGravada {
  chave_idempotencia: string;
}

export interface NovaConferenciaCnh {
  motorista_id: number;
  revisao_cnh: number;
  fonte: FonteConferenciaCnh;
  resultado: ResultadoConferenciaCnh;
  data_conferencia: string;
  autor_id: number;
  justificativa: string | null;
  chave_idempotencia: string;
}

/** Conferência que vale como informação atual do motorista, com a revisão atual lida na mesma consulta. */
export interface UltimaConferencia
  extends Pick<ConferenciaCnhGravada, 'id' | 'motorista_id' | 'revisao_cnh' | 'fonte' | 'resultado' | 'data_conferencia'> {
  revisao_atual: number;
}

function colunas(conexao: Knex) {
  return [
    'c.id',
    'c.motorista_id',
    'c.revisao_cnh',
    'c.modo',
    'c.fonte',
    'c.resultado',
    // Data civil observada, sem conversão de fuso; registrado_em é o instante da gravação
    conexao.raw("to_char(c.data_conferencia, 'YYYY-MM-DD') as data_conferencia"),
    conexao.raw(`to_char(c.registrado_em AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as registrado_em`),
    'c.autor_id',
    conexao.raw("coalesce(u.nome, 'Usuário removido') as autor_nome"),
    'c.justificativa',
  ];
}

export const conferenciaCnhModel = {
  listarPorMotorista(motoristaId: number, conexao: Knex = db): Promise<ConferenciaCnhGravada[]> {
    return conexao('conferencias_cnh as c')
      .leftJoin('usuarios as u', 'u.id', 'c.autor_id')
      .select(colunas(conexao))
      .where('c.motorista_id', motoristaId)
      .orderBy('c.id', 'desc')
      .limit(LIMITE_HISTORICO_CONFERENCIAS);
  },

  buscarPorChave(chave: string, conexao: Knex): Promise<ConferenciaPorChave | undefined> {
    return conexao('conferencias_cnh as c')
      .leftJoin('usuarios as u', 'u.id', 'c.autor_id')
      .select([...colunas(conexao), conexao.raw('c.chave_idempotencia::text as chave_idempotencia')])
      .where('c.chave_idempotencia', chave)
      .first();
  },

  async inserir(dados: NovaConferenciaCnh, trx: Knex.Transaction): Promise<number> {
    const [linha] = await trx('conferencias_cnh')
      .insert({ ...dados, modo: MODO_CONFERENCIA_CNH })
      .returning<{ id: number | string }[]>('id');
    return Number(linha.id);
  },

  /** Total do histórico, para informar o recorte de LIMITE_HISTORICO_CONFERENCIAS. */
  async contarPorMotorista(motoristaId: number, conexao: Knex = db): Promise<number> {
    const linha = await conexao('conferencias_cnh').where({ motorista_id: motoristaId }).count<{ n: string }[]>('* as n').first();
    return Number(linha?.n ?? 0);
  },

  /**
   * Conferência que prevalece para cada motorista (SCRUM-310). A ordem de registro não decide sozinha:
   * 1. só conferências da revisão atual da CNH valem para os dados atuais;
   * 2. entre elas, prevalece a observação mais recente (data_conferencia), para que uma observação antiga
   *    registrada depois não oculte uma divergência observada mais tarde;
   * 3. no mesmo dia observado, prevalece o registro mais recente (correção do próprio dia).
   * Sem conferência da revisão atual, devolve a mais recente das anteriores (estado "não aplicável").
   */
  ultimasPorMotoristas(ids: number[], conexao: Knex = db): Promise<UltimaConferencia[]> {
    if (!ids.length) return Promise.resolve([]);
    return conexao('conferencias_cnh as c')
      .join('motoristas as m', 'm.id', 'c.motorista_id')
      .distinctOn('c.motorista_id')
      .select(
        'c.id',
        'c.motorista_id',
        'c.revisao_cnh',
        'c.fonte',
        'c.resultado',
        conexao.raw("to_char(c.data_conferencia, 'YYYY-MM-DD') as data_conferencia"),
        'm.revisao_cnh as revisao_atual',
      )
      .whereIn('c.motorista_id', ids)
      .orderByRaw('c.motorista_id, (c.revisao_cnh = m.revisao_cnh) DESC, c.data_conferencia DESC, c.id DESC');
  },
};
