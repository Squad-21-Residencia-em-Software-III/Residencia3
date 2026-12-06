import { db } from '../config/database';
import { sqlCategoriaCnhAprovada, sqlNumeroCnhEstrutural, VALIDADE_CNH_MAXIMA, VALIDADE_CNH_MINIMA } from '../constants/cnh';
import { DIAS_AVISO_CNH } from '../constants/situacaoCnh';
import { INICIO_PLANEJADO_SQL } from './periodoViagemAdministrativa';

// Mesma precedência de indicarCnh (constants/situacaoCnh.ts): validade fora dos limites é
// incompleta (sem inferir vencimento); depois vencida; depois número/categoria; depois a vencer.
const VALIDADE_NOS_LIMITES = `COALESCE((validade_cnh BETWEEN DATE '${VALIDADE_CNH_MINIMA}' AND DATE '${VALIDADE_CNH_MAXIMA}'), false)`;
const CNH_COM_PENDENCIA = `(NOT COALESCE(${sqlNumeroCnhEstrutural()}, false) OR NOT COALESCE(${sqlCategoriaCnhAprovada()}, false))`;

export type TipoFrota = 'ADMINISTRATIVA' | 'SVO';

export interface FiltrosIndicadores {
  // AAAA-MM-DD, inclusivos; ausentes deixam o lado do período aberto
  inicio?: string;
  fim?: string;
  // SCRUM-400: frotas que o autor enxerga; veículos e motoristas são contados só nelas
  frotas: TipoFrota[];
  // AAAA-MM-DD no horário de Brasília, referência para a CNH vencida
  hoje: string;
}

export interface Indicadores {
  solicitacoes_pendentes: number;
  solicitacoes_aguardando_agendamento: number;
  viagens_em_andamento_administrativa: number;
  viagens_em_andamento_svo: number;
  ordens_svo_aguardando_alocacao: number;
  veiculos_disponiveis: number;
  veiculos_disponiveis_administrativa: number;
  veiculos_disponiveis_svo: number;
  veiculos_em_manutencao: number;
  motoristas_cnh_vencida: number;
  motoristas_cnh_impedida: number;
  motoristas_cnh_a_vencer: number;
  motoristas_cnh_incompleta: number;
}

// Mesmo critério do período: a partir do início do dia inicial até o fim do dia final
const NO_PERIODO = (coluna: string) => `
  (CAST(? AS date) IS NULL OR ${coluna} >= CAST(? AS date))
  AND (CAST(? AS date) IS NULL OR ${coluna} < CAST(? AS date) + 1)
`;

export const dashboardModel = {
  async indicadores(filtros: FiltrosIndicadores): Promise<Indicadores> {
    const inicio = filtros.inicio ?? null;
    const fim = filtros.fim ?? null;
    const periodo = [inicio, inicio, fim, fim];

    const resultado = await db.raw<{ rows: Record<keyof Indicadores, string>[] }>(
      `
      SELECT
        s.solicitacoes_pendentes,
        s.solicitacoes_aguardando_agendamento,
        vg.viagens_em_andamento_administrativa,
        vs.viagens_em_andamento_svo,
        os.ordens_svo_aguardando_alocacao,
        v.veiculos_disponiveis,
        v.veiculos_disponiveis_administrativa,
        v.veiculos_disponiveis_svo,
        v.veiculos_em_manutencao,
        m.motoristas_cnh_vencida,
        m.motoristas_cnh_impedida,
        m.motoristas_cnh_a_vencer,
        m.motoristas_cnh_incompleta
      FROM (
        -- SCRUM-318: a aprovada ainda sem viagem fica em APROVADA; ao agendar passa a AGENDADA
        -- (viagemService). É o mesmo critério da lista, que oferece "Agendar" para essas.
        SELECT
          COUNT(*) FILTER (WHERE sv.status = 'PENDENTE_APROVACAO') AS solicitacoes_pendentes,
          COUNT(*) FILTER (WHERE sv.status = 'APROVADA') AS solicitacoes_aguardando_agendamento
        FROM solicitacoes_viagem sv
        WHERE sv.status IN ('PENDENTE_APROVACAO', 'APROVADA')
          AND ${NO_PERIODO('sv.data_saida_desejada')}
      ) s
      CROSS JOIN (
        SELECT COUNT(*) AS viagens_em_andamento_administrativa
        FROM viagens_frota vf
        LEFT JOIN solicitacoes_viagem sv ON sv.id = vf.solicitacao_id
        WHERE vf.status = 'EM_ANDAMENTO'
          AND ${NO_PERIODO(`COALESCE(vf.data_hora_efetiva_saida, ${INICIO_PLANEJADO_SQL})`)}
      ) vg
      CROSS JOIN (
        -- SCRUM-400: ordens a caminho ou no local. Ordens do mesmo deslocamento físico (coleta
        -- compartilhada) contam uma vez; ordem sem deslocamento vinculado conta sozinha.
        SELECT COUNT(DISTINCT COALESCE('d' || dso.deslocamento_svo_id, 'o' || o.id)) AS viagens_em_andamento_svo
        FROM ordens_svo o
        LEFT JOIN deslocamentos_svo_ordens dso ON dso.ordem_svo_id = o.id
        WHERE o.status IN ('EM_DESLOCAMENTO', 'NO_LOCAL')
          AND ${NO_PERIODO('COALESCE(o.data_hora_saida, o.inicio_previsto, o.data_hora_chamado)')}
      ) vs
      CROSS JOIN (
        SELECT COUNT(*) AS ordens_svo_aguardando_alocacao
        FROM ordens_svo o
        WHERE o.status = 'AGUARDANDO_ALOCACAO'
          AND ${NO_PERIODO('COALESCE(o.inicio_previsto, o.data_hora_chamado)')}
      ) os
      CROSS JOIN (
        SELECT
          COUNT(*) FILTER (WHERE status = 'DISPONIVEL') AS veiculos_disponiveis,
          COUNT(*) FILTER (WHERE status = 'DISPONIVEL' AND tipo_frota = 'ADMINISTRATIVA') AS veiculos_disponiveis_administrativa,
          COUNT(*) FILTER (WHERE status = 'DISPONIVEL' AND tipo_frota = 'SVO') AS veiculos_disponiveis_svo,
          COUNT(*) FILTER (WHERE status = 'MANUTENCAO') AS veiculos_em_manutencao
        FROM veiculos
        WHERE tipo_frota = ANY(string_to_array(?, ','))
      ) v
      CROSS JOIN (
        SELECT
          COUNT(*) FILTER (WHERE ${VALIDADE_NOS_LIMITES} AND validade_cnh < CAST(? AS date)) AS motoristas_cnh_vencida,
          COUNT(*) FILTER (WHERE NOT COALESCE(isfinite(validade_cnh) AND validade_cnh >= CAST(? AS date), false)) AS motoristas_cnh_impedida,
          COUNT(*) FILTER (
            WHERE ${VALIDADE_NOS_LIMITES} AND validade_cnh >= CAST(? AS date) AND validade_cnh <= CAST(? AS date) + ${DIAS_AVISO_CNH}
              AND NOT ${CNH_COM_PENDENCIA}
          ) AS motoristas_cnh_a_vencer,
          COUNT(*) FILTER (
            WHERE NOT ${VALIDADE_NOS_LIMITES} OR (validade_cnh >= CAST(? AS date) AND ${CNH_COM_PENDENCIA})
          ) AS motoristas_cnh_incompleta
        FROM motoristas
        -- motorista FROTA dirige a administrativa; SVO, a SVO (mesmo critério da lista de motoristas)
        WHERE tipo_motorista = ANY(string_to_array(?, ','))
      ) m
      `,
      [
        ...periodo,
        ...periodo,
        ...periodo,
        ...periodo,
        filtros.frotas.join(','),
        filtros.hoje, filtros.hoje, filtros.hoje, filtros.hoje, filtros.hoje,
        filtros.frotas.map((f) => (f === 'SVO' ? 'SVO' : 'FROTA')).join(','),
      ]
    );

    // O pg devolve COUNT (bigint) como texto
    const linha = resultado.rows[0];
    return Object.fromEntries(
      Object.entries(linha ?? {}).map(([indicador, valor]) => [indicador, Number(valor ?? 0)])
    ) as unknown as Indicadores;
  },
};
