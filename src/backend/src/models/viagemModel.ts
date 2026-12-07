import { sqlInstanteIso } from '../utils/dataMulta';

import type { Knex } from 'knex';
import { db } from '../config/database';
import type { TipoOperacao } from '../validators/viagemSchemas';
import { INICIO_PLANEJADO_SQL, FIM_PLANEJADO_SQL } from './periodoViagemAdministrativa';
import {
  FUSO_CIVIL,
  JANELA_ABERTA_MAXIMA_HORAS,
  type JanelaRealizada,
  type OrigemJanela,
  type TipoInstante,
} from '../services/sugestaoMotoristaMulta';

export const LIMITE_MAXIMO_VIAGENS = 200;

function normalizarLimite(limite?: number): number {
  if (!limite || !Number.isInteger(limite) || limite <= 0) {
    return LIMITE_MAXIMO_VIAGENS;
  }
  return Math.min(limite, LIMITE_MAXIMO_VIAGENS);
}

export type StatusViagem =
  | 'AGENDADA'
  | 'EM_ANDAMENTO'
  | 'NO_LOCAL'
  | 'CONCLUIDA'
  | 'CANCELADA';

export interface ViagemDetalhada {
  id: number;
  solicitacao_id: number;
  tipo_operacao: TipoOperacao;
  origem: string | null;
  destino: string | null;
  finalidade: string | null;
  material_sensivel?: boolean | null;
  solicitante_nome: string | null;
  inicio_previsto: Date | null;
  fim_previsto: Date | null;
  inicio_solicitado?: Date | null;
  fim_solicitado?: Date | null;
  versao_programacao?: number | null;
  unidade_id?: number | null;
  pode_reprogramar?: boolean;
  veiculo_id: number;
  veiculo_modelo: string;
  veiculo_placa: string;
  motorista_id: number;
  motorista_nome: string;
  equipe_id: number | null;
  liberada_em: Date | null;
  capacidade_utilizada: number | null;
  km_inicial: number | null;
  km_final: number | null;
  data_hora_efetiva_saida: Date | null;
  data_hora_efetiva_chegada: Date | null;
  status: StatusViagem;
}

// Viagens administrativas e ordens SVO no mesmo formato.
// Os status das ordens SVO são convertidos para os equivalentes de viagem.
export const VIAGENS_UNIFICADAS_SQL = `
  SELECT
    vf.id,
    vf.solicitacao_id,
    'ADMINISTRATIVA' AS tipo_operacao,
    sv.origem,
    sv.destino,
    sv.finalidade,
    (to_jsonb(sv)->>'material_sensivel')::boolean AS material_sensivel,
    us.nome AS solicitante_nome,
    ${INICIO_PLANEJADO_SQL} AS inicio_previsto,
    ${FIM_PLANEJADO_SQL} AS fim_previsto,
    sv.data_saida_desejada AS inicio_solicitado,
    sv.data_chegada_desejada AS fim_solicitado,
    vf.versao_programacao,
    sv.unidade_id,
    vf.veiculo_id,
    v.modelo AS veiculo_modelo,
    v.placa AS veiculo_placa,
    vf.motorista_id,
    um.nome AS motorista_nome,
    NULL::integer AS equipe_id,
    NULL::timestamptz AS liberada_em,
    NULL::integer AS capacidade_utilizada,
    vf.km_inicial,
    vf.km_final,
    vf.data_hora_efetiva_saida,
    vf.data_hora_efetiva_chegada,
    vf.status,
    m.usuario_id AS motorista_usuario_id
  FROM viagens_frota vf
  LEFT JOIN solicitacoes_viagem sv ON sv.id = vf.solicitacao_id
  LEFT JOIN usuarios us ON us.id = sv.solicitante_id
  LEFT JOIN veiculos v ON v.id = vf.veiculo_id
  LEFT JOIN motoristas m ON m.id = vf.motorista_id
  LEFT JOIN usuarios um ON um.id = m.usuario_id

  UNION ALL

  SELECT
    o.id,
    o.solicitacao_id,
    'SVO' AS tipo_operacao,
    NULL AS origem,
    ss.local_ocorrencia AS destino,
    NULL AS finalidade,
    NULL::boolean AS material_sensivel,
    ur.nome AS solicitante_nome,
    o.inicio_previsto,
    o.fim_previsto,
    NULL::timestamptz AS inicio_solicitado,
    NULL::timestamptz AS fim_solicitado,
    NULL::integer AS versao_programacao,
    NULL::integer AS unidade_id,
    o.veiculo_id,
    v.modelo AS veiculo_modelo,
    v.placa AS veiculo_placa,
    o.motorista_id,
    um.nome AS motorista_nome,
    o.equipe_id,
    (to_jsonb(o)->>'liberada_em')::timestamptz AS liberada_em,
    o.capacidade_utilizada,
    o.km_inicial,
    o.km_final,
    o.data_hora_saida AS data_hora_efetiva_saida,
    o.data_hora_conclusao AS data_hora_efetiva_chegada,
    CASE o.status
      WHEN 'ALOCADA' THEN 'AGENDADA'
      WHEN 'EM_DESLOCAMENTO' THEN 'EM_ANDAMENTO'
      ELSE o.status
    END AS status,
    m.usuario_id AS motorista_usuario_id
  FROM ordens_svo o
  LEFT JOIN solicitacoes_svo ss ON ss.id = o.solicitacao_id
  LEFT JOIN usuarios ur ON ur.id = ss.registrante_id
  LEFT JOIN veiculos v ON v.id = o.veiculo_id
  LEFT JOIN motoristas m ON m.id = o.motorista_id
  LEFT JOIN usuarios um ON um.id = m.usuario_id
  WHERE o.status <> 'AGUARDANDO_ALOCACAO'
`;

export const viagemModel = {
  async listarOrdensPendentesSvo(pagina: number, limite: number) {
    const base = () => db('ordens_svo as o')
      .innerJoin('solicitacoes_svo as s', 's.id', 'o.solicitacao_id')
      .where('o.status', 'AGUARDANDO_ALOCACAO')
      .where('s.status', 'CONFIRMADA');
    const [dados, contagem] = await Promise.all([
      base().select('o.id as ordem_id', 'o.solicitacao_id', 's.local_ocorrencia',
        's.local_lat', 's.local_lng', 's.destino', 's.destino_lat', 's.destino_lng',
        's.material_sensivel', 's.confirmado_em', 'o.status',
        'o.veiculo_id', 'o.motorista_id', 'o.equipe_id')
        .orderBy('s.confirmado_em', 'asc', 'last').orderBy('o.id', 'asc')
        .limit(limite).offset((pagina - 1) * limite),
      base().count<{ total: string }[]>({ total: 'o.id' }).first(),
    ]);
    const total = Number(contagem?.total ?? 0);
    return { dados, paginacao: { pagina, limite, total, totalPaginas: Math.ceil(total / limite) } };
  },
  /** Consulta reduzida, vinculada ao solicitante autenticado antes da paginação. */
  async listarAdministrativasDoSolicitante(usuarioId: number, pagina: number, limite: number) {
    const base = () => db('viagens_frota as vf')
      .innerJoin('solicitacoes_viagem as sv', 'sv.id', 'vf.solicitacao_id')
      .where('sv.solicitante_id', usuarioId);
    const [dados, contagem] = await Promise.all([
      base()
        .select('vf.id', 'vf.solicitacao_id', 'sv.origem', 'sv.destino', 'sv.finalidade',
          'vf.status', 'vf.data_hora_efetiva_saida', 'vf.data_hora_efetiva_chegada')
        .select(db.raw("'ADMINISTRATIVA' as tipo_operacao"))
        .select(db.raw("(to_jsonb(sv)->>'material_sensivel')::boolean as material_sensivel"))
        .select(db.raw(`${INICIO_PLANEJADO_SQL} as inicio_previsto, ${FIM_PLANEJADO_SQL} as fim_previsto`))
        .select('sv.data_saida_desejada as inicio_solicitado', 'sv.data_chegada_desejada as fim_solicitado')
        .orderBy('inicio_previsto', 'desc', 'last')
        .orderBy('vf.id', 'desc')
        .limit(limite).offset((pagina - 1) * limite),
      base().count<{ total: string }[]>({ total: 'vf.id' }).first(),
    ]);
    const total = Number(contagem?.total ?? 0);
    return { dados, paginacao: { pagina, limite, total, totalPaginas: Math.ceil(total / limite) } };
  },
  async listar(
    tipos: TipoOperacao[],
    usuarioMotoristaId?: number,
    limite = LIMITE_MAXIMO_VIAGENS
  ): Promise<ViagemDetalhada[]> {
    const consulta = db
      .select(
        'id',
        'solicitacao_id',
        'tipo_operacao',
        'origem',
        'destino',
        'finalidade',
        'material_sensivel',
        'solicitante_nome',
        'inicio_previsto',
        'fim_previsto',
        'inicio_solicitado',
        'fim_solicitado',
        'versao_programacao',
        'unidade_id',
        'veiculo_id',
        'veiculo_modelo',
        'veiculo_placa',
        'motorista_id',
        'motorista_nome',
        'equipe_id',
        'liberada_em',
        'capacidade_utilizada',
        'km_inicial',
        'km_final',
        'data_hora_efetiva_saida',
        'data_hora_efetiva_chegada',
        'status'
      )
      .from(db.raw(`(${VIAGENS_UNIFICADAS_SQL}) AS viagens`))
      .whereIn('tipo_operacao', tipos);

    // Motoristas visualizam somente as próprias viagens.
    // Gestores continuam visualizando as viagens permitidas
    // para seus respectivos perfis.
    if (usuarioMotoristaId !== undefined) {
      consulta.where(
        'motorista_usuario_id',
        usuarioMotoristaId
      );
    }

    return consulta
      .orderByRaw('inicio_previsto DESC NULLS LAST, id DESC')
      .limit(normalizarLimite(limite));
  },

  async buscarPorId(
    tipo: TipoOperacao,
    id: number,
    conexao: Knex = db
  ): Promise<ViagemDetalhada | undefined> {
    return conexao
      .select(
        'id',
        'solicitacao_id',
        'tipo_operacao',
        'origem',
        'destino',
        'finalidade',
        'material_sensivel',
        'solicitante_nome',
        'inicio_previsto',
        'fim_previsto',
        'inicio_solicitado',
        'fim_solicitado',
        'versao_programacao',
        'unidade_id',
        'veiculo_id',
        'veiculo_modelo',
        'veiculo_placa',
        'motorista_id',
        'motorista_nome',
        'equipe_id',
        'liberada_em',
        'capacidade_utilizada',
        'km_inicial',
        'km_final',
        'data_hora_efetiva_saida',
        'data_hora_efetiva_chegada',
        'status'
      )
      .from(
        conexao.raw(
          `(${VIAGENS_UNIFICADAS_SQL}) AS viagens`
        )
      )
      .where({
        tipo_operacao: tipo,
        id,
      })
      .first();
  },

  async buscarComplementoFichaSvo(
    ordemId: number,
    veiculoId: number | null,
    equipeId: number | null,
    conexao: Knex = db
  ): Promise<{
    equipeNome: string | null;
    integrantesNomes: string[];
    capacidadeMaximaCorpos: number | null;
    lotacaoCabine: number | null;
    deslocamentoId: number | null;
  }> {
    const [equipe, integrantes, veiculo, deslocamento] = await Promise.all([
      equipeId
        ? conexao('equipes_svo').where({ id: equipeId }).first<{ nome_equipe: string }>('nome_equipe')
        : Promise.resolve(undefined),
      conexao('ordens_svo_integrantes as osi')
        .innerJoin('usuarios as u', 'u.id', 'osi.usuario_id')
        .where('osi.ordem_id', ordemId)
        .whereNull('osi.revogado_em')
        .orderBy('u.nome', 'asc')
        .select<{ nome: string }[]>('u.nome'),
      veiculoId
        ? conexao('veiculos')
            .where({ id: veiculoId })
            .first<{ capacidade_maxima: number | null; lotacao_cabine: number | null }>(
              'capacidade_maxima',
              'lotacao_cabine'
            )
        : Promise.resolve(undefined),
      conexao('deslocamentos_svo_ordens')
        .where({ ordem_svo_id: ordemId })
        .first<{ deslocamento_svo_id: number }>('deslocamento_svo_id'),
    ]);

    return {
      equipeNome: equipe?.nome_equipe ?? null,
      integrantesNomes: integrantes.map((item) => item.nome).filter(Boolean),
      capacidadeMaximaCorpos: veiculo?.capacidade_maxima ?? null,
      lotacaoCabine: veiculo?.lotacao_cabine ?? null,
      deslocamentoId: deslocamento?.deslocamento_svo_id ?? null,
    };
  },

  /**
   * Converte o horário informado em instante absoluto. Sem fuso, o texto é horário civil de
   * America/Sao_Paulo. A multa armazena o instante como timestamptz.
   */
  async normalizarInstante(texto: string, tipo: TipoInstante, conexao: Knex = db): Promise<string> {
    const expressao = tipo === 'CIVIL' ? `?::timestamp AT TIME ZONE '${FUSO_CIVIL}'` : '?::timestamptz';
    const resultado = await conexao.raw(`SELECT ${sqlInstanteIso(expressao)} AS instante`, [texto.trim()]);
    return resultado.rows[0].instante as string;
  },

  /**
   * BL25/RN17 - Deslocamentos EFETIVAMENTE realizados do veículo que cobrem o instante.
   * Só dados mínimos para a decisão (motorista, janela e registro de origem): sem solicitante,
   * destino, quilometragem ou qualquer dado de solicitação SVO. O modo define a origem:
   * ADMINISTRATIVA usa `viagens_frota`; SVO usa `ordens_svo`. Exige motorista da frota e saída efetiva. Sem chegada, só vale dentro de JANELA_ABERTA_MAXIMA_HORAS.
   */
  async buscarJanelasRealizadas(
    veiculoId: number,
    instante: string,
    modo: 'ADMINISTRATIVA' | 'SVO',
    conexao: Knex = db,
    evidencia?: { motoristaId: number; registroId: number; multaId: number; origem: OrigemJanela }
  ): Promise<JanelaRealizada[]> {
    const instanteSql = evidencia ? '(SELECT data_infracao FROM multas WHERE id = ?)' : 'CAST(? AS timestamptz)';
    const referencia = evidencia?.multaId ?? instante;
    const fontes = modo === 'ADMINISTRATIVA'
      ? [{ tabela: 'viagens_frota', origem: 'VIAGEM_ADMINISTRATIVA', inicio: 'data_hora_efetiva_saida', fim: 'data_hora_efetiva_chegada' }]
      : [
          { tabela: 'deslocamentos_svo', origem: 'DESLOCAMENTO_SVO', inicio: 'data_hora_saida', fim: 'data_hora_conclusao' },
          { tabela: 'ordens_svo', origem: 'ORDEM_SVO', inicio: 'data_hora_saida', fim: 'data_hora_conclusao' },
        ];
    const janelas: JanelaRealizada[] = [];
    for (const { tabela, origem, inicio, fim } of fontes) {
      if (evidencia && evidencia.origem !== origem) continue;
      const resultado = await conexao.raw(`
        SELECT ?::text AS origem, d.id AS registro_id, d.motorista_id,
               um.nome AS motorista_nome, d.status, d.${inicio} AS inicio, d.${fim} AS fim,
               ${sqlInstanteIso(`d.${inicio}`)} AS inicio_exato, ${sqlInstanteIso(`d.${fim}`)} AS fim_exato,
               (d.${inicio} = ${instanteSql} OR COALESCE(d.${fim} = ${instanteSql}, false)) AS no_limite_registrado
          FROM ${tabela} d
          JOIN motoristas m ON m.id = d.motorista_id
          LEFT JOIN usuarios um ON um.id = m.usuario_id
         WHERE d.veiculo_id = ? AND m.tipo_motorista = ?
           AND d.${inicio} <= ${instanteSql}
           AND (d.${fim} >= ${instanteSql}
                OR (d.${fim} IS NULL AND d.${inicio} >= ${instanteSql} - (? * interval '1 hour')))
           ${tabela === 'ordens_svo' ? `AND NOT EXISTS (
             SELECT 1 FROM deslocamentos_svo_ordens WHERE ordem_svo_id = d.id
           )` : ''}
         ${evidencia ? 'AND d.motorista_id = ? AND d.id = ? FOR SHARE OF d'
           : `ORDER BY d.${inicio}, d.id LIMIT 51`}
      `, [
        origem,
        referencia,
        referencia,
        veiculoId,
        modo === 'ADMINISTRATIVA' ? 'FROTA' : 'SVO',
        referencia,
        referencia,
        referencia,
        JANELA_ABERTA_MAXIMA_HORAS,
        ...(evidencia ? [evidencia.motoristaId, evidencia.registroId] : []),
      ]);
      janelas.push(...resultado.rows);
    }
    return janelas;
  },

  /**
   * Registros do veículo que cobrem o instante apenas no PLANEJAMENTO (sem saída efetiva).
   * Servem só para sinalizar insuficiência: nunca viram candidato nem expõem dados.
   */
  async contarSomentePlanejadas(
    veiculoId: number,
    instante: string,
    modo: 'ADMINISTRATIVA' | 'SVO',
    conexao: Knex = db
  ): Promise<number> {
    const sql =
      modo === 'ADMINISTRATIVA'
        ? `
      SELECT COUNT(*)::int AS total
        FROM viagens_frota vf
        LEFT JOIN solicitacoes_viagem sv ON sv.id = vf.solicitacao_id
       WHERE vf.veiculo_id = ?
         AND vf.status <> 'CANCELADA'
         AND vf.data_hora_efetiva_saida IS NULL
         AND ${INICIO_PLANEJADO_SQL} <= CAST(? AS timestamptz)
         AND ${FIM_PLANEJADO_SQL} >= CAST(? AS timestamptz)`
        : `
      SELECT COUNT(*)::int AS total
        FROM ordens_svo o
       WHERE o.veiculo_id = ?
         AND o.status NOT IN ('CANCELADA', 'AGUARDANDO_ALOCACAO')
         AND o.data_hora_saida IS NULL
         AND o.inicio_previsto <= CAST(? AS timestamptz)
         AND o.fim_previsto >= CAST(? AS timestamptz)`;

    const resultado = await conexao.raw(sql, [veiculoId, instante, instante]);
    return Number(resultado.rows[0]?.total ?? 0);
  },
};
