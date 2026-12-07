import { sqlFinalCnh, VALIDADE_CNH_MAXIMA, VALIDADE_CNH_MINIMA } from '../constants/cnh';
import { DIAS_AVISO_CNH } from '../constants/situacaoCnh';
import type { Knex } from 'knex';
import { db } from '../config/database';

export const LIMITE_MAXIMO_DOCUMENTOS = 200;
// RN15: mesma janela do aviso de CNH a vencer (SCRUM-309); novos intervalos dependem de aprovação.
export const DIAS_ALERTA_VENCIMENTO = DIAS_AVISO_CNH;

export type StatusVencimento = 'VENCIDO' | 'PROXIMO_VENCIMENTO' | 'VALIDO' | 'REVISAO_CADASTRAL';
export type TipoFrota = 'ADMINISTRATIVA' | 'SVO';

function normalizarLimite(limite?: number): number {
  if (!limite || !Number.isInteger(limite) || limite <= 0) {
    return LIMITE_MAXIMO_DOCUMENTOS;
  }
  return Math.min(limite, LIMITE_MAXIMO_DOCUMENTOS);
}

export interface DocumentoComVencimento {
  // Chave única entre as origens (ex.: VEICULO-3, MOTORISTA-3)
  id: string;
  documento_id: number;
  tipo_documento: string;
  origem: 'VEICULO' | 'MOTORISTA';
  referencia_id: number;
  identificacao: string;
  // AAAA-MM-DD
  data_vencimento: string | null;
  dias_para_vencimento: number | null;
  status_vencimento: StatusVencimento;
}

export type ContagemPorStatus = Record<StatusVencimento, number>;

export interface ResumoVencimentos {
  total: number;
  por_status: ContagemPorStatus;
  /** Só as CNHs (impedem escalar o motorista quando vencidas). */
  cnh: ContagemPorStatus;
}

export interface ConsultaVencimentos {
  /** Dia civil em Brasília (AAAA-MM-DD). CURRENT_DATE dependia do fuso da sessão do banco. */
  hoje: string;
  /** SCRUM-403: frotas do autor; veículo pela tipo_frota, motorista FROTA/SVO pela frota que dirige. */
  frotas: TipoFrota[];
  /** 'ALERTAS' = tudo menos VALIDO. */
  situacao?: StatusVencimento | 'ALERTAS';
  pagina?: number;
  limite?: number;
}

export interface PaginaVencimentos {
  itens: DocumentoComVencimento[];
  resumo: ResumoVencimentos;
  pagina: number;
  limite: number;
  /** Total de itens que atendem ao filtro (para paginar). */
  total_filtrado: number;
}

const STATUS: StatusVencimento[] = ['VENCIDO', 'PROXIMO_VENCIMENTO', 'VALIDO', 'REVISAO_CADASTRAL'];
const zerado = (): ContagemPorStatus => ({ VENCIDO: 0, PROXIMO_VENCIMENTO: 0, VALIDO: 0, REVISAO_CADASTRAL: 0 });

// Documentos no escopo, já com a situação calculada no banco: o resumo e o filtro usam o mesmo
// critério da lista, sobre o conjunto completo (não só a página).
const DOCUMENTOS_NO_ESCOPO = `
  WITH documentos AS (
    SELECT
      dv.id AS documento_id,
      dv.tipo AS tipo_documento,
      'VEICULO' AS origem,
      dv.veiculo_id AS referencia_id,
      v.placa AS identificacao,
      CASE WHEN isfinite(dv.data_vencimento) THEN dv.data_vencimento END AS data_vencimento
    FROM documentos_veiculo dv
    INNER JOIN veiculos v ON v.id = dv.veiculo_id
    WHERE v.tipo_frota = ANY(string_to_array(?, ','))

    UNION ALL

    SELECT
      m.id AS documento_id,
      'CNH' AS tipo_documento,
      'MOTORISTA' AS origem,
      m.id AS referencia_id,
      -- SCRUM-308: a lista mostra só os 4 dígitos finais da CNH
      '•••••••' || ${sqlFinalCnh('m.numero_cnh')} AS identificacao,
      CASE WHEN m.validade_cnh BETWEEN ?::date AND ?::date THEN m.validade_cnh END AS data_vencimento
    FROM motoristas m
    WHERE m.tipo_motorista = ANY(string_to_array(?, ','))
  ),
  classificados AS (
    SELECT
      d.*,
      d.origem || '-' || d.documento_id AS id,
      (d.data_vencimento - CAST(? AS date))::int AS dias_para_vencimento,
      CASE
        WHEN d.data_vencimento IS NULL THEN 'REVISAO_CADASTRAL'
        WHEN d.data_vencimento < CAST(? AS date) THEN 'VENCIDO'
        WHEN d.data_vencimento <= CAST(? AS date) + ?::int THEN 'PROXIMO_VENCIMENTO'
        ELSE 'VALIDO'
      END AS status_vencimento
    FROM documentos d
  )
`;

function bindingsDoEscopo(consulta: ConsultaVencimentos): (string | number)[] {
  const tiposMotorista = consulta.frotas.map((f) => (f === 'SVO' ? 'SVO' : 'FROTA'));
  return [
    consulta.frotas.join(','),
    VALIDADE_CNH_MINIMA,
    VALIDADE_CNH_MAXIMA,
    tiposMotorista.join(','),
    consulta.hoje,
    consulta.hoje,
    consulta.hoje,
    DIAS_ALERTA_VENCIMENTO,
  ];
}

export const documentoModel = {
  async listarVencimentos(consulta: ConsultaVencimentos, conexao: Knex = db): Promise<PaginaVencimentos> {
    const limite = normalizarLimite(consulta.limite);
    const pagina = consulta.pagina && consulta.pagina > 0 ? Math.floor(consulta.pagina) : 1;
    const situacao = consulta.situacao ?? null;
    const vazio = consulta.frotas.length === 0;

    if (vazio) {
      return { itens: [], resumo: { total: 0, por_status: zerado(), cnh: zerado() }, pagina, limite, total_filtrado: 0 };
    }

    // A data é formatada no SQL porque o pg converte DATE em Date com fuso,
    // o que serializa como ISO e pode deslocar o dia no front
    const itens = await conexao.raw<{ rows: DocumentoComVencimento[] }>(
        `
        ${DOCUMENTOS_NO_ESCOPO}
        SELECT
          id, documento_id, tipo_documento, origem, referencia_id, identificacao,
          to_char(data_vencimento, 'YYYY-MM-DD') AS data_vencimento,
          dias_para_vencimento, status_vencimento
        FROM classificados
        WHERE (CAST(? AS text) IS NULL
          OR (CAST(? AS text) = 'ALERTAS' AND status_vencimento <> 'VALIDO')
          OR status_vencimento = CAST(? AS text))
        -- Ordem estável: alertas primeiro, depois revisão cadastral; desempate pela chave única
        ORDER BY
          CASE
            WHEN status_vencimento IN ('VENCIDO', 'PROXIMO_VENCIMENTO') THEN 0
            WHEN status_vencimento = 'REVISAO_CADASTRAL' THEN 1
            ELSE 2
          END,
          data_vencimento ASC, id ASC
        LIMIT ? OFFSET ?
        `,
        [...bindingsDoEscopo(consulta), situacao, situacao, situacao, limite, (pagina - 1) * limite]
      );
    const contagens = await conexao.raw<{ rows: { tipo_documento: string; status_vencimento: StatusVencimento; total: string }[] }>(
        `
        ${DOCUMENTOS_NO_ESCOPO}
        SELECT tipo_documento, status_vencimento, COUNT(*) AS total
        FROM classificados
        GROUP BY tipo_documento, status_vencimento
        `,
        bindingsDoEscopo(consulta)
      );

    const resumo: ResumoVencimentos = { total: 0, por_status: zerado(), cnh: zerado() };
    for (const linha of contagens.rows) {
      const total = Number(linha.total);
      if (!STATUS.includes(linha.status_vencimento)) continue;
      resumo.total += total;
      resumo.por_status[linha.status_vencimento] += total;
      if (linha.tipo_documento === 'CNH') resumo.cnh[linha.status_vencimento] += total;
    }

    // O total do filtro sai do resumo: não depende de a página pedida ter itens
    const totalFiltrado =
      situacao === null ? resumo.total
        : situacao === 'ALERTAS' ? resumo.total - resumo.por_status.VALIDO
          : resumo.por_status[situacao];
    return {
      itens: itens.rows.map((documento) => ({
        ...documento,
        documento_id: Number(documento.documento_id),
        referencia_id: Number(documento.referencia_id),
        dias_para_vencimento: documento.dias_para_vencimento == null ? null : Number(documento.dias_para_vencimento),
      })),
      resumo,
      pagina,
      limite,
      total_filtrado: totalFiltrado,
    };
  },
};
