import type { CoordenadaMapa } from '../../types/mapa';
import type { TipoOperacaoViagem } from '../../types/viagem';
import { downloadBlob, request } from './http';
import { salvarBlobNoNavegador } from './relatoriosApi';

// Histórico geográfico de uma viagem ou coleta (SCRUM-294). Formato da resposta: contrato da SCRUM-293
// (`detalheHistoricoSchema`, já com as transformações do servidor). Caminhos propostos em
// docs/scrum-294-historico-geografico.md, a confirmar quando a 293 publicar as rotas.

export type MetodoRoteiro = 'OSRM' | 'HAVERSINE_APROXIMADO' | 'INDISPONIVEL';

export interface RevisaoRoteiro {
  versao: number;
  metodo: MetodoRoteiro;
  distanciaMetros: number | null;
  /** polyline5; só vem com `metodo: 'OSRM'`. */
  geometriaPlanejada: string | null;
}

export type TipoEvidencia = 'CHECKPOINT' | 'PONTO_PERIODICO' | 'LACUNA';
export type MarcoEvidencia = 'SAIDA' | 'PARADA' | 'CHEGADA' | 'ENTREGA' | 'FINAL';

export interface EvidenciaGeografica {
  tipo: TipoEvidencia;
  marco: MarcoEvidencia | null;
  capturadoEm: string | null;
  recebidoEm: string | null;
  /** Sempre nulo em `LACUNA`: lacuna nunca tem posição. */
  coordenadas: CoordenadaMapa | null;
  precisaoMetros: number | null;
}

/** `DESCARTADO`: removido pela retenção. `INDISPONIVEL`: existe, mas não pôde ser lido agora. */
export type EstadoEvidencias = 'DISPONIVEL' | 'SEM_DADOS' | 'INDISPONIVEL' | 'DESCARTADO';

export interface HistoricoGeografico {
  operacao: TipoOperacaoViagem;
  id: number;
  roteiroOriginal: RevisaoRoteiro | null;
  alteracoes: RevisaoRoteiro[];
  versaoUtilizada: number | null;
  estadoEvidencias: EstadoEvidencias;
  /** Uma página (até `limite`), na ordem do servidor. Fora de `DISPONIVEL`, vem vazia. */
  evidencias: EvidenciaGeografica[];
  proximoCursor: string | null;
}

export interface ReferenciaHistorico {
  operacao: TipoOperacaoViagem;
  id: number;
}

export const LIMITE_PAGINA_HISTORICO = 100;

const caminho = ({ operacao, id }: ReferenciaHistorico) =>
  `/viagens/${operacao === 'SVO' ? 'svo' : 'administrativas'}/${id}/historico-geografico`;

export const historicoGeograficoApi = {
  consultar(referencia: ReferenciaHistorico, opcoes: { cursor?: string; signal?: AbortSignal } = {}) {
    return request<HistoricoGeografico>('GET', caminho(referencia), {
      query: { cursor: opcoes.cursor, limite: LIMITE_PAGINA_HISTORICO },
      signal: opcoes.signal,
    });
  },

  /** CSV auditado; só Administrador e gestor da operação (o servidor decide). Não fica em cache. */
  async exportar(referencia: ReferenciaHistorico): Promise<string> {
    const { blob, filename } = await downloadBlob(`${caminho(referencia)}/exportacao`);
    const nome = filename ?? `historico-${referencia.operacao.toLowerCase()}-${referencia.id}.csv`;
    salvarBlobNoNavegador(blob, nome);
    return nome;
  },
};
