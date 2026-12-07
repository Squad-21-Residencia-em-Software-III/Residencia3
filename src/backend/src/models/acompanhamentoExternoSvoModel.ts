import type { Knex } from 'knex';
import { db } from '../config/database';
import type { CanalVerificacaoRecuperacaoSvo } from '../validators/acompanhamentoExternoSvoSchemas';
import type { StatusSolicitacaoSvo } from './solicitacaoSvoModel';

export interface CredencialExternaEmitidaRow {
  solicitacao_id: number;
  algoritmo_digest: 'SHA-256' | 'HMAC-SHA-256';
  versao_credencial: number;
  emitida_em: Date | string;
}

export interface CredencialExternaRevogadaRow {
  solicitacao_id: number;
  revogada_em: Date | string | null;
  revogada_motivo: string | null;
  alterada?: boolean;
  atualizado_em: Date | string;
}

export interface NovaCredencialExternaSvo {
  solicitacao_id: number;
  segredo_digest: string;
  algoritmo_digest?: 'SHA-256' | 'HMAC-SHA-256';
  versao_credencial?: number;
  chave_idempotencia_criacao: string;
  payload_criacao_digest: string;
  prova_tentativa_digest?: string | null;
}

export interface NovaRecuperacaoTentativaSvo {
  solicitacao_id: number;
  envelope_cifrado: string;
  versao_chave: number;
  criado_em: Date;
  expira_em: Date;
}

export interface RegistroAcompanhamentoExternoRow {
  solicitacao_id: number;
  canal_origem: 'INTERNA' | 'EXTERNA';
  protocolo: string | null;
  status_solicitacao: StatusSolicitacaoSvo;
  criado_em: Date | string;
  confirmado_em: Date | string | null;
  analise_iniciada_em: Date | string | null;
  motivo_recusa_publico: string | null;
  cancelamento_status: 'PENDENTE' | 'ACEITO' | 'NEGADO' | null;
  cancelamento_solicitado_em: Date | string | null;
  cancelamento_decidido_em: Date | string | null;
  cancelamento_mensagem_publica: string | null;
  versao_dados: number;
  encerrado_operacional_em: Date | string | null;
  consulta_publica_expira_em: Date | string | null;
  atualizado_em_dados: Date | string;
  segredo_digest: string;
  algoritmo_digest: 'SHA-256' | 'HMAC-SHA-256';
  versao_credencial: number;
  emitida_em: Date | string;
  revogada_em: Date | string | null;
  credencial_rotacionada_id?: number | null;
  ordem_status:
    | 'AGUARDANDO_ALOCACAO'
    | 'ALOCADA'
    | 'EM_DESLOCAMENTO'
    | 'NO_LOCAL'
    | 'CONCLUIDA'
    | 'CANCELADA'
    | null;
  ordem_saida_em: Date | string | null;
  ordem_conclusao_em: Date | string | null;
}

export interface TentativaCriacaoExternaRow {
  solicitacao_id: number;
  protocolo: string | null;
  canal_origem: 'INTERNA' | 'EXTERNA';
  status_solicitacao: StatusSolicitacaoSvo;
  segredo_digest: string;
  algoritmo_digest: 'SHA-256' | 'HMAC-SHA-256';
  versao_credencial: number;
  chave_idempotencia_criacao: string;
  payload_criacao_digest: string;
  prova_tentativa_digest: string | null;
  emitida_em: Date | string;
  revogada_em: Date | string | null;
  envelope_cifrado: string | null;
  versao_chave: number | null;
  recuperacao_expira_em: Date | string | null;
  recuperacao_descartada_em: Date | string | null;
  verificada_em: Date;
}

export interface ElegibilidadeRecuperacaoAcessoRow {
  solicitacao_id: number;
  canal_origem: 'INTERNA' | 'EXTERNA';
  protocolo: string | null;
  status_solicitacao: StatusSolicitacaoSvo;
  anonimizado_em: Date | string | null;
  expurgado_em: Date | string | null;
  encerrado_operacional_em: Date | string | null;
  consulta_publica_expira_em: Date | string | null;
  credencial_revogada_administrativamente: boolean;
  verificada_em: Date;
}

export interface RecuperacaoAcessoEmitidaRow {
  id: number;
  solicitacao_id: number;
  canal_verificacao: CanalVerificacaoRecuperacaoSvo;
  emitido_em: Date | string;
  expira_em: Date | string;
}

export interface RecuperacaoAcessoAtivaRow {
  id: number;
  solicitacao_id: number;
  codigo_digest: string;
  versao_chave: number;
  canal_verificacao: CanalVerificacaoRecuperacaoSvo;
  emitido_em: Date | string;
  expira_em: Date | string;
  tentativas_falhas: number;
  usado_em: Date | string | null;
  cancelado_em: Date | string | null;
  protocolo: string | null;
  canal_origem: 'INTERNA' | 'EXTERNA';
  status_solicitacao: StatusSolicitacaoSvo;
  email_solicitante: string | null;
  telefone_solicitante: string | null;
  anonimizado_em: Date | string | null;
  expurgado_em: Date | string | null;
  encerrado_operacional_em: Date | string | null;
  consulta_publica_expira_em: Date | string | null;
  credencial_revogada_administrativamente: boolean;
  verificada_em: Date;
}

export interface CredencialRotacionadaEmitidaRow {
  id: number;
  solicitacao_id: number;
  sequencia: number;
  versao_credencial: number;
  emitida_em: Date | string;
}

const MOTIVO_REVOGACAO_ROTACAO = 'ROTACIONADA_POR_RECUPERACAO';

// Diferencia rotação técnica de recuperação de uma revogação administrativa deliberada
// considerando a credencial mais recente (rotacionada ou raiz).
const SQL_CREDENCIAL_REVOGADA_ADMINISTRATIVAMENTE = `COALESCE(
  (
    SELECT (cr.revogada_em IS NOT NULL AND cr.revogada_motivo IS DISTINCT FROM '${MOTIVO_REVOGACAO_ROTACAO}')
      FROM solicitacoes_svo_credenciais_rotacionadas AS cr
     WHERE cr.solicitacao_id = c.solicitacao_id
     ORDER BY cr.sequencia DESC
     LIMIT 1
  ),
  (c.revogada_em IS NOT NULL AND c.revogada_motivo IS DISTINCT FROM '${MOTIVO_REVOGACAO_ROTACAO}')
)`;

/**
 * Ordem canônica de travamento para operações sobre credenciais externas SVO:
 *   solicitacoes_svo (FOR SHARE)
 *     -> solicitacoes_svo_dados_externos (FOR SHARE)
 *     -> solicitacoes_svo_credenciais_externas (FOR UPDATE, incondicional por solicitacao_id)
 *
 * Alinhada com retencao_fase3, triagemExternaSvoService, correcaoExternaSvoService e
 * cancelamentoExternoSvoService, eliminando inversão de locks (40P01) entre emissão,
 * resgate, revogação (inclusive após rotação) e retenção.
 */
async function travarCadeiaExternaCanonica(
  solicitacaoId: number,
  conexao: Knex
): Promise<boolean> {
  const sol = await conexao('solicitacoes_svo')
    .where({ id: solicitacaoId })
    .forShare()
    .first('id');
  if (!sol) return false;

  await conexao('solicitacoes_svo_dados_externos')
    .where({ solicitacao_id: solicitacaoId })
    .forShare()
    .first('solicitacao_id');

  const cred = await conexao('solicitacoes_svo_credenciais_externas')
    .where({ solicitacao_id: solicitacaoId })
    .forUpdate()
    .first('solicitacao_id');
  return Boolean(cred);
}

const COLUNAS_RETORNO_EMISSAO = [
  'solicitacao_id',
  'algoritmo_digest',
  'versao_credencial',
  'emitida_em',
] as const;

const COLUNAS_RETORNO_REVOGACAO = [
  'solicitacao_id',
  'revogada_em',
  'revogada_motivo',
  'atualizado_em',
] as const;

const COLUNAS_TENTATIVA_RECUPERACAO = [
  'c.solicitacao_id',
  's.protocolo',
  's.canal_origem',
  's.status as status_solicitacao',
  'c.segredo_digest',
  'c.algoritmo_digest',
  'c.versao_credencial',
  'c.chave_idempotencia_criacao',
  'c.payload_criacao_digest',
  'c.prova_tentativa_digest',
  'c.emitida_em',
  'c.revogada_em',
  'r.envelope_cifrado',
  'r.versao_chave',
  'r.expira_em as recuperacao_expira_em',
  'r.descartada_em as recuperacao_descartada_em',
] as const;

export const acompanhamentoExternoSvoModel = {
  async inserirCredencial(
    dados: NovaCredencialExternaSvo,
    trx: Knex.Transaction
  ): Promise<CredencialExternaEmitidaRow> {
    const [credencial] = await trx<CredencialExternaEmitidaRow>(
      'solicitacoes_svo_credenciais_externas'
    )
      .insert(dados)
      .returning([...COLUNAS_RETORNO_EMISSAO]);
    return credencial!;
  },

  async inserirRecuperacaoTentativa(
    dados: NovaRecuperacaoTentativaSvo,
    trx: Knex.Transaction
  ): Promise<void> {
    await trx('solicitacoes_svo_recuperacoes_tentativa').insert(dados);
  },

  async buscarPorProtocolo(
    protocolo: string,
    conexao: Knex = db
  ): Promise<RegistroAcompanhamentoExternoRow | undefined> {
    return conexao('solicitacoes_svo as s')
      .innerJoin(
        'solicitacoes_svo_dados_externos as d',
        'd.solicitacao_id',
        's.id'
      )
      .innerJoin(
        'solicitacoes_svo_credenciais_externas as c',
        'c.solicitacao_id',
        's.id'
      )
      .joinRaw(
        `LEFT JOIN LATERAL (
          SELECT cr.id, cr.segredo_digest, cr.algoritmo_digest, cr.versao_credencial,
                 cr.emitida_em, cr.revogada_em
          FROM solicitacoes_svo_credenciais_rotacionadas cr
          WHERE cr.solicitacao_id = s.id
          ORDER BY cr.sequencia DESC
          LIMIT 1
        ) AS cred_rot ON TRUE`
      )
      .joinRaw(
        `LEFT JOIN LATERAL (
          SELECT o.status, o.data_hora_saida, o.data_hora_conclusao
          FROM ordens_svo o
          WHERE o.solicitacao_id = s.id
          ORDER BY o.id DESC
          LIMIT 1
        ) AS ordem ON TRUE`
      )
      .where({
        's.canal_origem': 'EXTERNA',
        's.protocolo': protocolo,
      })
      .whereNull('s.excluida_em')
      .whereNull('d.anonimizado_em')
      .whereNull('d.expurgado_em')
      .first<RegistroAcompanhamentoExternoRow>(
        's.id as solicitacao_id',
        's.canal_origem',
        's.protocolo',
        's.status as status_solicitacao',
        's.criado_em',
        's.confirmado_em',
        'd.analise_iniciada_em',
        'd.motivo_recusa_publico',
        'd.cancelamento_status',
        'd.cancelamento_solicitado_em',
        'd.cancelamento_decidido_em',
        'd.cancelamento_mensagem_publica',
        'd.versao_dados',
        'd.encerrado_operacional_em',
        'd.consulta_publica_expira_em',
        'd.atualizado_em as atualizado_em_dados',
        conexao.raw('COALESCE(cred_rot.segredo_digest, c.segredo_digest) AS segredo_digest'),
        conexao.raw('COALESCE(cred_rot.algoritmo_digest, c.algoritmo_digest) AS algoritmo_digest'),
        conexao.raw('COALESCE(cred_rot.versao_credencial, c.versao_credencial) AS versao_credencial'),
        conexao.raw('COALESCE(cred_rot.emitida_em, c.emitida_em) AS emitida_em'),
        conexao.raw('CASE WHEN cred_rot.id IS NOT NULL THEN cred_rot.revogada_em ELSE c.revogada_em END AS revogada_em'),
        'cred_rot.id as credencial_rotacionada_id',
        'ordem.status as ordem_status',
        'ordem.data_hora_saida as ordem_saida_em',
        'ordem.data_hora_conclusao as ordem_conclusao_em',
      );
  },

  async buscarTentativaPorChaveIdempotencia(
    chaveIdempotencia: string,
    conexao: Knex = db
  ): Promise<TentativaCriacaoExternaRow | undefined> {
    // Revogação bloqueia a mesma credencial. Leia o envelope após obter o lock
    // para que a projeção use um snapshot posterior a uma revogação concorrente.
    await conexao('solicitacoes_svo_credenciais_externas')
      .where({ chave_idempotencia_criacao: chaveIdempotencia })
      .whereNull('revogada_em')
      .forUpdate()
      .first('solicitacao_id');
    return conexao('solicitacoes_svo_credenciais_externas as c')
      .innerJoin('solicitacoes_svo as s', 's.id', 'c.solicitacao_id')
      .leftJoin(
        'solicitacoes_svo_recuperacoes_tentativa as r',
        'r.solicitacao_id',
        'c.solicitacao_id'
      )
      .where({
        's.canal_origem': 'EXTERNA',
        'c.chave_idempotencia_criacao': chaveIdempotencia,
      })
      .first<TentativaCriacaoExternaRow>(
        ...COLUNAS_TENTATIVA_RECUPERACAO,
        conexao.raw('clock_timestamp() AS verificada_em')
      );
  },

  /**
   * Atualiza ultimo_acesso_em de forma atomica condicionada a credencial nao revogada
   * e dentro da janela de consulta publica, bloqueando corridas entre leitura e revogacao/expiracao.
   */
  async registrarAcessoValidoSeAutorizado(
    solicitacaoId: number,
    agora: Date | undefined,
    conexao: Knex = db,
    credencialRotacionadaId?: number | null
  ): Promise<boolean> {
    if (credencialRotacionadaId != null) {
      const resultado = await conexao.raw<{ rows: Array<{ solicitacao_id: number }> }>(
        `UPDATE solicitacoes_svo_credenciais_rotacionadas AS cr
            SET ultimo_acesso_em = GREATEST(cr.ultimo_acesso_em, cr.emitida_em, COALESCE(?::timestamptz, clock_timestamp())),
                atualizado_em = GREATEST(cr.atualizado_em, COALESCE(?::timestamptz, clock_timestamp()))
           FROM solicitacoes_svo_dados_externos AS d
           JOIN solicitacoes_svo AS s ON s.id = d.solicitacao_id
          WHERE cr.id = ?
            AND cr.solicitacao_id = ?
            AND d.solicitacao_id = cr.solicitacao_id
            AND s.excluida_em IS NULL
            AND d.anonimizado_em IS NULL
            AND d.expurgado_em IS NULL
            AND cr.revogada_em IS NULL
            AND (
              (s.status NOT IN ('CONCLUIDA', 'RECUSADA', 'CANCELADA') AND d.consulta_publica_expira_em IS NULL)
              OR d.consulta_publica_expira_em > COALESCE(?::timestamptz, clock_timestamp())
            )
         RETURNING cr.solicitacao_id`,
        [agora ?? null, agora ?? null, credencialRotacionadaId, solicitacaoId, agora ?? null]
      );
      return (resultado.rows?.length ?? 0) > 0;
    }

    const resultado = await conexao.raw<{ rows: Array<{ solicitacao_id: number }> }>(
      `UPDATE solicitacoes_svo_credenciais_externas AS c
          SET ultimo_acesso_em = GREATEST(c.ultimo_acesso_em, c.emitida_em, COALESCE(?::timestamptz, clock_timestamp())),
              atualizado_em = GREATEST(c.atualizado_em, COALESCE(?::timestamptz, clock_timestamp()))
         FROM solicitacoes_svo_dados_externos AS d
         JOIN solicitacoes_svo AS s ON s.id = d.solicitacao_id
        WHERE c.solicitacao_id = ?
          AND d.solicitacao_id = c.solicitacao_id
          AND s.excluida_em IS NULL
          AND d.anonimizado_em IS NULL
          AND d.expurgado_em IS NULL
          AND c.revogada_em IS NULL
          AND (
            (s.status NOT IN ('CONCLUIDA', 'RECUSADA', 'CANCELADA') AND d.consulta_publica_expira_em IS NULL)
            OR d.consulta_publica_expira_em > COALESCE(?::timestamptz, clock_timestamp())
          )
       RETURNING c.solicitacao_id`,
      [agora ?? null, agora ?? null, solicitacaoId, agora ?? null]
    );
    return (resultado.rows?.length ?? 0) > 0;
  },

  async bloquearCredencialAtiva(
    solicitacaoId: number,
    agora: Date | undefined,
    conexao: Knex,
    credencialRotacionadaId?: number | null
  ): Promise<boolean> {
    // Mantém a ordem canônica credenciais_externas (FOR UPDATE) -> credenciais_rotacionadas (FOR UPDATE)
    const credencialRaiz = await conexao('solicitacoes_svo_credenciais_externas')
      .where({ solicitacao_id: solicitacaoId })
      .forUpdate()
      .first<{ solicitacao_id: number; revogada_em: Date | string | null }>('solicitacao_id', 'revogada_em');
    if (!credencialRaiz) return false;

    if (credencialRotacionadaId != null) {
      const rotacionada = await conexao('solicitacoes_svo_credenciais_rotacionadas')
        .where({ id: credencialRotacionadaId, solicitacao_id: solicitacaoId })
        .whereNull('revogada_em')
        .forUpdate()
        .first('solicitacao_id');
      if (!rotacionada) return false;
    } else if (credencialRaiz.revogada_em !== null) {
      return false;
    }

    const registro = await conexao('solicitacoes_svo_dados_externos as d')
      .join('solicitacoes_svo as s', 's.id', 'd.solicitacao_id')
      .where('d.solicitacao_id', solicitacaoId)
      .whereNull('s.excluida_em')
      .whereNull('d.anonimizado_em')
      .whereNull('d.expurgado_em')
      .whereRaw(`(
        (s.status NOT IN ('CONCLUIDA', 'RECUSADA', 'CANCELADA') AND d.consulta_publica_expira_em IS NULL)
        OR d.consulta_publica_expira_em > COALESCE(?::timestamptz, clock_timestamp())
      )`, [agora ?? null])
      .first('s.id');
    return Boolean(registro);
  },

  async descartarRecuperacoesExpiradas(limite: number, conexao: Knex): Promise<number> {
    if (!Number.isInteger(limite) || limite < 1 || limite > 1000) {
      throw new RangeError('O lote de descarte deve conter de 1 a 1000 registros');
    }
    const tabela = 'solicitacoes_svo_recuperacoes_tentativa';
    return conexao(tabela)
      .whereIn('solicitacao_id', conexao(tabela)
        .select('solicitacao_id')
        .whereNull('descartada_em')
        .where('expira_em', '<=', conexao.raw('clock_timestamp()'))
        .orderBy('expira_em')
        .limit(limite)
        .forUpdate()
        .skipLocked())
      .update({ descartada_em: conexao.raw('clock_timestamp()') });
  },

  async buscarInicioAnalise(solicitacaoId: number, conexao: Knex = db): Promise<string | null> {
    const registro = await conexao('solicitacoes_svo_dados_externos')
      .where({ solicitacao_id: solicitacaoId })
      .first<{ analise_iniciada_em: Date | string | null }>('analise_iniciada_em');
    return registro?.analise_iniciada_em
      ? new Date(registro.analise_iniciada_em).toISOString()
      : null;
  },

  async registrarInicioAnalise(
    solicitacaoId: number,
    autorId: number,
    agora: Date,
    conexao: Knex = db
  ): Promise<boolean> {
    const linhas = await conexao('solicitacoes_svo_dados_externos')
      .where({ solicitacao_id: solicitacaoId })
      .whereNull('analise_iniciada_em')
      .update({
        analise_iniciada_em: agora,
        analise_iniciada_por: autorId,
        atualizado_em: conexao.raw('GREATEST(atualizado_em, ?)', [agora]),
      });
    return linhas > 0;
  },

  async registrarEncerramentoOperacional(
    solicitacaoId: number,
    encerradoEm: Date,
    conexao: Knex = db
  ): Promise<void> {
    await conexao('solicitacoes_svo_dados_externos')
      .where({ solicitacao_id: solicitacaoId })
      .whereNull('encerrado_operacional_em')
      .update({
        encerrado_operacional_em: encerradoEm,
        atualizado_em: conexao.raw('GREATEST(atualizado_em, ?)', [encerradoEm]),
      });
  },

  async revogarCredencial(
    solicitacaoId: number,
    motivo: string,
    agora: Date | undefined,
    conexao: Knex = db
  ): Promise<CredencialExternaRevogadaRow | undefined> {
    // Serializa na ordem canônica mesmo quando a credencial raiz já foi revogada por rotação anterior
    if (conexao.isTransaction) {
      const existe = await travarCadeiaExternaCanonica(solicitacaoId, conexao);
      if (!existe) return undefined;
    }

    // Cancela códigos de recuperação pendentes antes da revogação das credenciais (ordem 5 -> 6)
    await conexao('solicitacoes_svo_recuperacoes_acesso')
      .where({ solicitacao_id: solicitacaoId })
      .whereNull('usado_em')
      .whereNull('cancelado_em')
      .update({
        cancelado_em: conexao.raw('GREATEST(emitido_em, COALESCE(?::timestamptz, clock_timestamp()))', [agora ?? null]),
        cancelado_motivo: 'CREDENCIAL_REVOGADA',
      });

    const [atualizada] = await conexao<CredencialExternaRevogadaRow>(
      'solicitacoes_svo_credenciais_externas'
    )
      .where({ solicitacao_id: solicitacaoId })
      .whereNull('revogada_em')
      .update({
        revogada_em: conexao.raw('GREATEST(emitida_em, COALESCE(?::timestamptz, clock_timestamp()))', [agora ?? null]),
        revogada_motivo: motivo,
        atualizado_em: conexao.raw('GREATEST(atualizado_em, emitida_em, COALESCE(?::timestamptz, clock_timestamp()))', [agora ?? null]),
      })
      .returning([...COLUNAS_RETORNO_REVOGACAO]);

    const [rotacionadaRevogada] = await conexao<CredencialExternaRevogadaRow>(
      'solicitacoes_svo_credenciais_rotacionadas'
    )
      .where({ solicitacao_id: solicitacaoId })
      .whereNull('revogada_em')
      .update({
        revogada_em: conexao.raw('GREATEST(emitida_em, COALESCE(?::timestamptz, clock_timestamp()))', [agora ?? null]),
        revogada_motivo: motivo,
        atualizado_em: conexao.raw('GREATEST(atualizado_em, emitida_em, COALESCE(?::timestamptz, clock_timestamp()))', [agora ?? null]),
      })
      .returning([...COLUNAS_RETORNO_REVOGACAO]);

    await conexao('solicitacoes_svo_recuperacoes_tentativa')
      .where({ solicitacao_id: solicitacaoId })
      .whereNull('descartada_em')
      .update({ descartada_em: conexao.raw('GREATEST(criado_em, COALESCE(?::timestamptz, clock_timestamp()))', [agora ?? null]) });

    if (rotacionadaRevogada) return { ...rotacionadaRevogada, alterada: true };
    if (atualizada) return { ...atualizada, alterada: true };

    const ultimaRotacionada = await conexao<CredencialExternaRevogadaRow>(
      'solicitacoes_svo_credenciais_rotacionadas'
    )
      .where({ solicitacao_id: solicitacaoId })
      .orderBy('sequencia', 'desc')
      .first(...COLUNAS_RETORNO_REVOGACAO);
    if (ultimaRotacionada) return ultimaRotacionada;

    return conexao<CredencialExternaRevogadaRow>('solicitacoes_svo_credenciais_externas')
      .where({ solicitacao_id: solicitacaoId })
      .first(...COLUNAS_RETORNO_REVOGACAO);
  },

  async credencialRevogadaAdministrativamente(
    solicitacaoId: number,
    conexao: Knex = db
  ): Promise<boolean> {
    const linha = await conexao('solicitacoes_svo_credenciais_externas as c')
      .where({ 'c.solicitacao_id': solicitacaoId })
      .first<{ revogada: boolean }>(
        conexao.raw(`${SQL_CREDENCIAL_REVOGADA_ADMINISTRATIVAMENTE} AS revogada`)
      );
    return Boolean(linha?.revogada);
  },

  async buscarDadosElegibilidadeRecuperacao(
    solicitacaoId: number,
    trx: Knex.Transaction
  ): Promise<ElegibilidadeRecuperacaoAcessoRow | undefined> {
    const existe = await travarCadeiaExternaCanonica(solicitacaoId, trx);
    if (!existe) return undefined;

    return trx('solicitacoes_svo as s')
      .innerJoin('solicitacoes_svo_dados_externos as d', 'd.solicitacao_id', 's.id')
      .innerJoin('solicitacoes_svo_credenciais_externas as c', 'c.solicitacao_id', 's.id')
      .where({ 's.id': solicitacaoId, 's.canal_origem': 'EXTERNA' })
      .whereNull('s.excluida_em')
      .first<ElegibilidadeRecuperacaoAcessoRow>(
        's.id as solicitacao_id',
        's.canal_origem',
        's.protocolo',
        's.status as status_solicitacao',
        'd.anonimizado_em',
        'd.expurgado_em',
        'd.encerrado_operacional_em',
        'd.consulta_publica_expira_em',
        trx.raw(`${SQL_CREDENCIAL_REVOGADA_ADMINISTRATIVAMENTE} AS credencial_revogada_administrativamente`),
        trx.raw('clock_timestamp() AS verificada_em')
      );
  },

  async contarEmissoesRecentesRecuperacao(
    solicitacaoId: number,
    janelaMinutos: number,
    referencia: Date,
    trx: Knex.Transaction
  ): Promise<number> {
    const limiteInicio = new Date(referencia.getTime() - janelaMinutos * 60 * 1000);
    const linha = await trx('solicitacoes_svo_recuperacoes_acesso')
      .where({ solicitacao_id: solicitacaoId })
      .where('emitido_em', '>=', limiteInicio)
      .count<{ total: string | number }>('* as total')
      .first();
    return Number(linha?.total ?? 0);
  },

  async cancelarRecuperacoesAtivas(
    solicitacaoId: number,
    motivo: string,
    agora: Date | undefined,
    trx: Knex.Transaction
  ): Promise<number> {
    return trx('solicitacoes_svo_recuperacoes_acesso')
      .where({ solicitacao_id: solicitacaoId })
      .whereNull('usado_em')
      .whereNull('cancelado_em')
      .update({
        cancelado_em: trx.raw('GREATEST(emitido_em, COALESCE(?::timestamptz, clock_timestamp()))', [agora ?? null]),
        cancelado_motivo: motivo,
      });
  },

  async inserirRecuperacaoAcesso(
    dados: {
      solicitacao_id: number;
      codigo_digest: string;
      versao_chave: number;
      canal_verificacao: CanalVerificacaoRecuperacaoSvo;
      motivo: string;
      emitido_por: number;
      emitido_em: Date;
      expira_em: Date;
    },
    trx: Knex.Transaction
  ): Promise<RecuperacaoAcessoEmitidaRow> {
    const [linha] = await trx<RecuperacaoAcessoEmitidaRow>('solicitacoes_svo_recuperacoes_acesso')
      .insert(dados)
      .returning(['id', 'solicitacao_id', 'canal_verificacao', 'emitido_em', 'expira_em']);
    return linha!;
  },

  async buscarRecuperacaoPorDigestsParaAtualizar(
    digests: string[],
    trx: Knex.Transaction
  ): Promise<RecuperacaoAcessoAtivaRow | undefined> {
    // 1. Leitura inicial SEM lock apenas para descobrir a solicitação alvo (nunca autoriza a operação).
    const descoberta = await trx('solicitacoes_svo_recuperacoes_acesso')
      .whereIn('codigo_digest', digests)
      .first<{ id: number; solicitacao_id: number }>('id', 'solicitacao_id');
    if (!descoberta) return undefined;

    // 2. Adquire locks na ordem canônica: solicitacoes_svo -> dados_externos -> credenciais_externas -> recuperacoes_acesso.
    // Elimina inversão de locks entre emissão, resgate, revogação e retenção Fase 3.
    const cadeiaAtiva = await travarCadeiaExternaCanonica(descoberta.solicitacao_id, trx);
    if (!cadeiaAtiva) return undefined;

    const bloqueada = await trx('solicitacoes_svo_recuperacoes_acesso')
      .where({ id: descoberta.id, solicitacao_id: descoberta.solicitacao_id })
      .whereIn('codigo_digest', digests)
      .forUpdate()
      .first<{ id: number }>('id');
    if (!bloqueada) return undefined;

    // 3. Releitura definitiva sob todos os locks (estado vigente de solicitação, contato, janela e revogação).
    return trx('solicitacoes_svo_recuperacoes_acesso as r')
      .innerJoin('solicitacoes_svo as s', 's.id', 'r.solicitacao_id')
      .innerJoin('solicitacoes_svo_dados_externos as d', 'd.solicitacao_id', 'r.solicitacao_id')
      .innerJoin('solicitacoes_svo_credenciais_externas as c', 'c.solicitacao_id', 'r.solicitacao_id')
      .where({ 'r.id': bloqueada.id, 'r.solicitacao_id': descoberta.solicitacao_id })
      .whereNull('s.excluida_em')
      .first<RecuperacaoAcessoAtivaRow>(
        'r.id',
        'r.solicitacao_id',
        'r.codigo_digest',
        'r.versao_chave',
        'r.canal_verificacao',
        'r.emitido_em',
        'r.expira_em',
        'r.tentativas_falhas',
        'r.usado_em',
        'r.cancelado_em',
        's.protocolo',
        's.canal_origem',
        's.status as status_solicitacao',
        'd.email_solicitante',
        'd.telefone_solicitante',
        'd.anonimizado_em',
        'd.expurgado_em',
        'd.encerrado_operacional_em',
        'd.consulta_publica_expira_em',
        trx.raw(`${SQL_CREDENCIAL_REVOGADA_ADMINISTRATIVAMENTE} AS credencial_revogada_administrativamente`),
        trx.raw('clock_timestamp() AS verificada_em')
      );
  },

  async registrarTentativaFalhaRecuperacao(
    recuperacaoId: number,
    limiteTentativas: number,
    agora: Date | undefined,
    trx: Knex.Transaction
  ): Promise<void> {
    await trx.raw(
      `UPDATE solicitacoes_svo_recuperacoes_acesso
          SET tentativas_falhas = LEAST(?, tentativas_falhas + 1),
              cancelado_em = CASE
                WHEN tentativas_falhas + 1 >= ?
                THEN GREATEST(emitido_em, COALESCE(?::timestamptz, clock_timestamp()))
                ELSE cancelado_em
              END,
              cancelado_motivo = CASE
                WHEN tentativas_falhas + 1 >= ?
                THEN 'LIMITE_TENTATIVAS_EXCEDIDO'
                ELSE cancelado_motivo
              END
        WHERE id = ?
          AND usado_em IS NULL
          AND cancelado_em IS NULL`,
      [limiteTentativas, limiteTentativas, agora ?? null, limiteTentativas, recuperacaoId]
    );
  },

  async concluirRecuperacaoERotacionarCredencial(
    params: {
      recuperacaoId: number;
      solicitacaoId: number;
      segredoDigest: string;
      algoritmoDigest: 'SHA-256' | 'HMAC-SHA-256';
      versaoCredencial: number;
      limiteTentativas: number;
      agora?: Date;
    },
    trx: Knex.Transaction
  ): Promise<CredencialRotacionadaEmitidaRow | null> {
    const momento = params.agora ?? null;
    const marcadas = await trx.raw<{ rows: Array<{ id: number }> }>(
      `UPDATE solicitacoes_svo_recuperacoes_acesso
          SET usado_em = GREATEST(emitido_em, COALESCE(?::timestamptz, clock_timestamp()))
        WHERE id = ?
          AND solicitacao_id = ?
          AND usado_em IS NULL
          AND cancelado_em IS NULL
          AND tentativas_falhas < ?
          AND expira_em > COALESCE(?::timestamptz, clock_timestamp())
       RETURNING id`,
      [momento, params.recuperacaoId, params.solicitacaoId, params.limiteTentativas, momento]
    );
    if (!marcadas.rows?.length) {
      return null;
    }

    await trx('solicitacoes_svo_credenciais_externas')
      .where({ solicitacao_id: params.solicitacaoId })
      .whereNull('revogada_em')
      .update({
        revogada_em: trx.raw('GREATEST(emitida_em, COALESCE(?::timestamptz, clock_timestamp()))', [momento]),
        revogada_motivo: 'ROTACIONADA_POR_RECUPERACAO',
        atualizado_em: trx.raw('GREATEST(atualizado_em, emitida_em, COALESCE(?::timestamptz, clock_timestamp()))', [momento]),
      });

    await trx('solicitacoes_svo_credenciais_rotacionadas')
      .where({ solicitacao_id: params.solicitacaoId })
      .whereNull('revogada_em')
      .update({
        revogada_em: trx.raw('GREATEST(emitida_em, COALESCE(?::timestamptz, clock_timestamp()))', [momento]),
        revogada_motivo: 'ROTACIONADA_POR_RECUPERACAO',
        atualizado_em: trx.raw('GREATEST(atualizado_em, emitida_em, COALESCE(?::timestamptz, clock_timestamp()))', [momento]),
      });

    await trx('solicitacoes_svo_recuperacoes_tentativa')
      .where({ solicitacao_id: params.solicitacaoId })
      .whereNull('descartada_em')
      .update({
        descartada_em: trx.raw('GREATEST(criado_em, COALESCE(?::timestamptz, clock_timestamp()))', [momento]),
      });

    const seqRow = await trx('solicitacoes_svo_credenciais_rotacionadas')
      .where({ solicitacao_id: params.solicitacaoId })
      .max<{ maxima: number | string | null }>('sequencia as maxima')
      .first();
    const proximaSequencia = Math.max(2, Number(seqRow?.maxima ?? 1) + 1);

    const [rotacionada] = (await trx('solicitacoes_svo_credenciais_rotacionadas')
      .insert({
        solicitacao_id: params.solicitacaoId,
        recuperacao_id: params.recuperacaoId,
        sequencia: proximaSequencia,
        segredo_digest: params.segredoDigest,
        algoritmo_digest: params.algoritmoDigest,
        versao_credencial: params.versaoCredencial,
        emitida_em: trx.raw('COALESCE(?::timestamptz, clock_timestamp())', [momento]),
        atualizado_em: trx.raw('COALESCE(?::timestamptz, clock_timestamp())', [momento]),
      })
      .returning(['id', 'solicitacao_id', 'sequencia', 'versao_credencial', 'emitida_em'])) as CredencialRotacionadaEmitidaRow[];

    return rotacionada ?? null;
  },
};
