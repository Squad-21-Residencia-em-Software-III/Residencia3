import type { Knex } from 'knex';
import { env } from '../config/env';
import type { FlagsOperacionais } from '../config/recursosOperacionais';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';

export type PoliticaRetencaoFase3 = 'externa' | 'gps_checkpoints' | 'gps_intermediarios';

export interface ArgumentosRetencaoFase3 {
  politica: PoliticaRetencaoFase3;
  aplicar: boolean;
  limite: number;
  lotes: number;
  motivo: string;
  executorId?: number;
}

export interface ResultadoLoteRetencao {
  politica: PoliticaRetencaoFase3;
  modo: 'simulacao' | 'aplicacao';
  elegiveis: number;
  tratados: number;
  bloqueadosPreservacao: number;
}

const FLAG_POR_POLITICA: Record<PoliticaRetencaoFase3, keyof FlagsOperacionais> = {
  externa: 'retencaoExterna',
  gps_checkpoints: 'retencaoGpsCheckpoints',
  gps_intermediarios: 'retencaoGpsIntermediarios',
};

const MOTIVO_REGEX = /^[A-Z][A-Z0-9_]{4,99}$/;

export function lerArgumentosRetencaoDados(argv: readonly string[]): ArgumentosRetencaoFase3 {
  let politica: PoliticaRetencaoFase3 = 'externa';
  let aplicar = false;
  let limite = 100;
  let lotes = 1;
  let motivo = 'RETENCAO_LEGAL_12_MESES';
  let executorId: number | undefined;

  for (const arg of argv) {
    if (arg === '--aplicar') {
      aplicar = true;
    } else if (arg.startsWith('--politica=')) {
      const val = arg.slice('--politica='.length);
      if (val !== 'externa' && val !== 'gps_checkpoints' && val !== 'gps_intermediarios') {
        throw new Error('Política inválida. Use externa, gps_checkpoints ou gps_intermediarios.');
      }
      politica = val;
    } else if (arg.startsWith('--limite=')) {
      limite = Number(arg.slice('--limite='.length));
      if (!Number.isInteger(limite) || limite < 1 || limite > 500) {
        throw new Error('--limite deve ser um inteiro entre 1 e 500.');
      }
    } else if (arg.startsWith('--lotes=')) {
      lotes = Number(arg.slice('--lotes='.length));
      if (!Number.isInteger(lotes) || lotes < 1 || lotes > 50) {
        throw new Error('--lotes deve ser um inteiro entre 1 e 50.');
      }
    } else if (arg.startsWith('--motivo=')) {
      motivo = arg.slice('--motivo='.length).trim();
      if (!MOTIVO_REGEX.test(motivo)) {
        throw new Error('--motivo deve seguir o padrão categorizado ^[A-Z][A-Z0-9_]{4,99}$.');
      }
    } else if (arg.startsWith('--executor-id=')) {
      executorId = Number(arg.slice('--executor-id='.length));
      if (!Number.isInteger(executorId) || executorId <= 0) {
        throw new Error('--executor-id deve ser um inteiro positivo.');
      }
    } else {
      throw new Error(`Argumento não reconhecido ou não permitido: ${arg}`);
    }
  }

  return { politica, aplicar, limite, lotes, motivo, executorId };
}

function garantirPoliticaAutorizadaParaAplicacao(
  politica: PoliticaRetencaoFase3,
  flags: FlagsOperacionais
): void {
  if (politica === 'gps_intermediarios') {
    throw new Error(
      'Expurgo de pontos intermediários GPS desativado (falha fechada): o prazo de retenção menor que 12 meses permanece pendente de decisão institucional.'
    );
  }
  const flag = FLAG_POR_POLITICA[politica];
  if (!flags[flag]) {
    throw new Error(
      `Retenção "${politica}" bloqueada: ative a flag operacional e as três autorizações obrigatórias (inventário, simulação e autorização formal) antes de usar --aplicar.`
    );
  }
}

async function executarLoteExterna(
  db: Knex,
  opcoes: ArgumentosRetencaoFase3
): Promise<ResultadoLoteRetencao> {
  if (opcoes.aplicar && !opcoes.executorId) {
    throw new Error('A aplicação da retenção externa exige --executor-id válido para auditoria e expurgado_por.');
  }

  return db.transaction(async (trx) => {
    const [{ total: bloqueados }] = await trx('solicitacoes_svo_dados_externos')
      .where('preservacao_legal', true)
      .whereNull('expurgado_em')
      .whereNull('anonimizado_em')
      .count<{ total: string }[]>({ total: '*' });

    const elegiveis = await trx('solicitacoes_svo_dados_externos as d')
      .join('solicitacoes_svo as s', 's.id', 'd.solicitacao_id')
      .select<{ solicitacao_id: number }[]>('d.solicitacao_id')
      .where('s.canal_origem', 'EXTERNA')
      .whereIn('s.status', ['CONCLUIDA', 'RECUSADA', 'CANCELADA'])
      .where('d.preservacao_legal', false)
      .whereNull('d.anonimizado_em')
      .whereNull('d.expurgado_em')
      .whereNotNull('d.encerrado_operacional_em')
      .whereNotNull('d.retencao_ate')
      .whereRaw('d.retencao_ate <= CURRENT_TIMESTAMP')
      .orderBy('d.retencao_ate', 'asc')
      .limit(opcoes.limite)
      .forUpdate('d')
      .skipLocked();

    const ids = elegiveis.map((r) => r.solicitacao_id);
    if (!opcoes.aplicar || ids.length === 0) {
      return {
        politica: 'externa',
        modo: opcoes.aplicar ? 'aplicacao' : 'simulacao',
        elegiveis: ids.length,
        tratados: 0,
        bloqueadosPreservacao: Number(bloqueados ?? 0),
      };
    }

    const temRecuperacoes = await trx.schema.hasTable('solicitacoes_svo_recuperacoes_tentativa');
    if (temRecuperacoes) {
      await trx('solicitacoes_svo_recuperacoes_tentativa').whereIn('solicitacao_id', ids).del();
    }
    await trx('solicitacoes_svo_credenciais_externas').whereIn('solicitacao_id', ids).del();

    const atualizacaoSvo: Record<string, unknown> = {
      local_ocorrencia: 'Endereço removido',
      dados_solicitante: 'Solicitação externa',
      observacoes: null,
      motivo_recusa: null,
    };
    if (await trx.schema.hasColumn('solicitacoes_svo', 'local_lat')) {
      atualizacaoSvo.local_lat = null;
      atualizacaoSvo.local_lng = null;
      atualizacaoSvo.destino = null;
      atualizacaoSvo.destino_lat = null;
      atualizacaoSvo.destino_lng = null;
    }
    await trx('solicitacoes_svo').whereIn('id', ids).update(atualizacaoSvo);

    await trx('solicitacoes_svo_dados_externos').whereIn('solicitacao_id', ids).update({
      nome_solicitante: null,
      telefone_solicitante: null,
      email_solicitante: null,
      cpf_solicitante: null,
      nome_instituicao: null,
      nome_falecido: null,
      documento_falecido: null,
      numero_imovel: null,
      complemento_ocorrencia: null,
      ponto_referencia: null,
      latitude_ocorrencia: null,
      longitude_ocorrencia: null,
      descricao_ocorrencia: null,
      informacoes_medicas: null,
      data_hora_ocorrencia: null,
      motivo_recusa_publico: null,
      analise_iniciada_em: null,
      analise_iniciada_por: null,
      cancelamento_status: null,
      cancelamento_solicitado_em: null,
      cancelamento_motivo: null,
      cancelamento_decidido_em: null,
      cancelamento_decidido_por: null,
      cancelamento_justificativa_decisao: null,
      cancelamento_mensagem_publica: null,
      expurgado_em: trx.fn.now(),
      expurgado_por: opcoes.executorId!,
      expurgo_motivo: opcoes.motivo,
      atualizado_em: trx.fn.now(),
    });

    await auditoriaModel.registrar(
      {
        usuario_id: opcoes.executorId!,
        acao: `RETENCAO_EXTERNA_SVO tratados=${ids.length} motivo=${opcoes.motivo}`,
        modulo: MODULOS_AUDITORIA.SOLICITACOES_SVO,
      },
      trx
    );

    return {
      politica: 'externa',
      modo: 'aplicacao',
      elegiveis: ids.length,
      tratados: ids.length,
      bloqueadosPreservacao: Number(bloqueados ?? 0),
    };
  });
}

async function executarLoteCheckpointsGps(
  db: Knex,
  opcoes: ArgumentosRetencaoFase3
): Promise<ResultadoLoteRetencao> {
  if (opcoes.aplicar && !opcoes.executorId) {
    throw new Error('A aplicação da retenção de checkpoints GPS exige --executor-id válido para auditoria.');
  }

  return db.transaction(async (trx) => {
    const existe = await trx.schema.hasTable('checkpoints_gps');
    if (!existe) {
      return {
        politica: 'gps_checkpoints',
        modo: opcoes.aplicar ? 'aplicacao' : 'simulacao',
        elegiveis: 0,
        tratados: 0,
        bloqueadosPreservacao: 0,
      };
    }

    // 12 meses calendários após encerramento físico efetivo (ADM: data_hora_efetiva_chegada em CONCLUIDA;
    // SVO: deslocamentos_svo.encerrado_em, nunca entrega individual). Mantém revisao_pendente = false.
    const { rows: elegiveis } = await trx.raw<{ rows: Array<{ id: number }> }>(
      `SELECT c.id
         FROM checkpoints_gps c
         LEFT JOIN viagens_frota vf ON vf.id = c.viagem_frota_id
         LEFT JOIN deslocamentos_svo ds ON ds.id = c.deslocamento_svo_id
        WHERE c.revisao_pendente = false
          AND (
            (c.operacao = 'ADMINISTRATIVA'
              AND vf.status = 'CONCLUIDA'
              AND vf.data_hora_efetiva_chegada IS NOT NULL
              AND ((vf.data_hora_efetiva_chegada AT TIME ZONE 'UTC' + interval '12 months') AT TIME ZONE 'UTC') <= CURRENT_TIMESTAMP)
            OR
            (c.operacao = 'SVO'
              AND ds.encerrado_em IS NOT NULL
              AND ((ds.encerrado_em AT TIME ZONE 'UTC' + interval '12 months') AT TIME ZONE 'UTC') <= CURRENT_TIMESTAMP)
          )
        ORDER BY c.id ASC
        LIMIT ?
        FOR UPDATE OF c SKIP LOCKED`,
      [opcoes.limite]
    );

    const ids = elegiveis.map((r) => r.id);
    if (!opcoes.aplicar || ids.length === 0) {
      return {
        politica: 'gps_checkpoints',
        modo: opcoes.aplicar ? 'aplicacao' : 'simulacao',
        elegiveis: ids.length,
        tratados: 0,
        bloqueadosPreservacao: 0,
      };
    }

    const removidos = await trx('checkpoints_gps').whereIn('id', ids).del();
    await auditoriaModel.registrar(
      {
        usuario_id: opcoes.executorId!,
        acao: `RETENCAO_GPS_CHECKPOINTS tratados=${removidos} motivo=${opcoes.motivo}`,
        modulo: MODULOS_AUDITORIA.VIAGENS,
      },
      trx
    );

    return {
      politica: 'gps_checkpoints',
      modo: 'aplicacao',
      elegiveis: ids.length,
      tratados: removidos,
      bloqueadosPreservacao: 0,
    };
  });
}

async function simularLoteIntermediariosGps(
  db: Knex
): Promise<ResultadoLoteRetencao> {
  const existe = await db.schema.hasTable('pontos_percurso_gps');
  if (!existe) {
    return {
      politica: 'gps_intermediarios',
      modo: 'simulacao',
      elegiveis: 0,
      tratados: 0,
      bloqueadosPreservacao: 0,
    };
  }
  const [{ total }] = await db('pontos_percurso_gps').count<{ total: string }[]>({ total: '*' });
  return {
    politica: 'gps_intermediarios',
    modo: 'simulacao',
    elegiveis: Number(total ?? 0),
    tratados: 0,
    bloqueadosPreservacao: 0,
  };
}

export async function executarRetencaoDadosFase3(
  db: Knex,
  opcoes: ArgumentosRetencaoFase3,
  flags: FlagsOperacionais = env.recursosOperacionais.flags
): Promise<{ lotes: ResultadoLoteRetencao[] }> {
  if (opcoes.aplicar) {
    garantirPoliticaAutorizadaParaAplicacao(opcoes.politica, flags);
  }

  const resultados: ResultadoLoteRetencao[] = [];
  for (let i = 0; i < opcoes.lotes; i += 1) {
    let resultado: ResultadoLoteRetencao;
    if (opcoes.politica === 'externa') {
      resultado = await executarLoteExterna(db, opcoes);
    } else if (opcoes.politica === 'gps_checkpoints') {
      resultado = await executarLoteCheckpointsGps(db, opcoes);
    } else {
      resultado = await simularLoteIntermediariosGps(db);
    }
    resultados.push(resultado);
    if (resultado.elegiveis < opcoes.limite || opcoes.politica === 'gps_intermediarios') break;
  }
  return { lotes: resultados };
}
