import type { Knex } from 'knex';
import { db } from '../config/database';

export type OperacaoGps = 'ADMINISTRATIVA' | 'SVO';
export type EtapaGps = 'SAIDA' | 'PARADA' | 'CHEGADA' | 'ENTREGA' | 'FINAL';
export type OrigemCheckpointGps = 'GPS' | 'DISPENSA' | 'REGISTRO_ADMINISTRATIVO' | 'EMERGENCIA';

export interface CheckpointGpsRow {
  id: number;
  operacao: OperacaoGps;
  viagem_frota_id: number | null;
  deslocamento_svo_id: number | null;
  ordem_svo_id: number | null;
  solicitacao_id: number | null;
  parada_id: number | null;
  versao_roteiro: number | null;
  versao_roteiro_svo: number | null;
  etapa: EtapaGps;
  origem: OrigemCheckpointGps;
  latitude: number | null;
  longitude: number | null;
  precisao_metros: number | null;
  baixa_precisao: boolean;
  motivo: string | null;
  autorizacao_excecao_id: number | null;
  revisao_pendente: boolean;
  revisado_em: Date | string | null;
  revisado_por: number | null;
  justificativa_revisao: string | null;
  autor_id: number;
  capturado_em: Date | string | null;
  ocorrido_em: Date | string | null;
  recebido_em: Date | string;
}

const COLUNAS_CHECKPOINT = [
  'id', 'operacao', 'viagem_frota_id', 'deslocamento_svo_id', 'ordem_svo_id',
  'solicitacao_id', 'parada_id', 'versao_roteiro', 'versao_roteiro_svo', 'etapa', 'origem', 'latitude', 'longitude',
  'precisao_metros', 'baixa_precisao', 'motivo', 'autorizacao_excecao_id',
  'revisao_pendente', 'revisado_em', 'revisado_por', 'justificativa_revisao',
  'autor_id', 'capturado_em', 'ocorrido_em', 'recebido_em',
] as const;

export const checkpointGpsModel = {
  async inserir(dados: Omit<CheckpointGpsRow, 'id' | 'solicitacao_id' | 'recebido_em' |
    'revisado_em' | 'revisado_por' | 'justificativa_revisao' | 'baixa_precisao'>, trx: Knex.Transaction): Promise<number> {
    const [linha] = await trx<CheckpointGpsRow>('checkpoints_gps').insert(dados).returning('id');
    return linha!.id;
  },
  async listarPorViagemFrota(
    viagemFrotaId: number,
    conexao: Knex = db
  ): Promise<CheckpointGpsRow[]> {
    return conexao<CheckpointGpsRow>('checkpoints_gps')
      .select(...COLUNAS_CHECKPOINT)
      .where({ operacao: 'ADMINISTRATIVA', viagem_frota_id: viagemFrotaId })
      .orderBy('recebido_em', 'asc').orderBy('id', 'asc');
  },

  async listarPorDeslocamentoSvo(
    deslocamentoSvoId: number,
    conexao: Knex = db
  ): Promise<CheckpointGpsRow[]> {
    return conexao<CheckpointGpsRow>('checkpoints_gps')
      .select(...COLUNAS_CHECKPOINT)
      .where({ operacao: 'SVO', deslocamento_svo_id: deslocamentoSvoId })
      .orderBy('recebido_em', 'asc').orderBy('id', 'asc');
  },
};
