import type { CoordenadaMapa } from '../../types/mapa';
import type { TipoOperacaoViagem } from '../../types/viagem';
import { ApiError, downloadBlob, request } from './http';
import { salvarBlobNoNavegador } from './relatoriosApi';

// Histórico geográfico de uma viagem ou coleta (SCRUM-294), no contrato da SCRUM-293 (#243,
// `detalheHistoricoSchema`, já com as transformações do servidor):
// - GET /viagens/{administrativas|svo}/:id/historico-geografico?cursor&limite (até 100 por página)
// - GET /viagens/{administrativas|svo}/:id/historico-geografico/exportacao (Administrador e gestor da operação)
// A resposta é conferida aqui: algo fora do contrato vira erro, em vez de um mapa errado.

export type MetodoRoteiro = 'OSRM' | 'HAVERSINE_APROXIMADO' | 'INDISPONIVEL';
export type TipoPontoPlanejado = 'ORIGEM' | 'PARADA' | 'COLETA' | 'ENTREGA' | 'DESTINO';
export type EstadoPontoPlanejado = 'PENDENTE' | 'REALIZADA' | 'NAO_REALIZADA';

export interface PontoPlanejado {
  tipo: TipoPontoPlanejado;
  ordem: number | null;
  endereco: string;
  coordenadas: CoordenadaMapa | null;
  estado: EstadoPontoPlanejado | null;
  realizadaEm: string | null;
  /** `DESCARTADO_RETENCAO`: o local foi removido pela retenção; o endereço fica genérico. */
  localDescartado: boolean;
}

export interface RevisaoRoteiro {
  versao: number;
  metodo: MetodoRoteiro;
  distanciaMetros: number | null;
  /** polyline5; só vem com `metodo: 'OSRM'`. */
  geometriaPlanejada: string | null;
  retornarOrigem: boolean;
  pontos: PontoPlanejado[];
}

export type TipoEvidencia = 'CHECKPOINT' | 'PONTO_PERIODICO' | 'LACUNA';
export type MarcoEvidencia = 'SAIDA' | 'PARADA' | 'CHEGADA' | 'ENTREGA' | 'FINAL';
/** Fora de `GPS`, o marco foi registrado sem posição (dispensa, registro administrativo ou emergência). */
export type OrigemCheckpoint = 'GPS' | 'DISPENSA' | 'REGISTRO_ADMINISTRATIVO' | 'EMERGENCIA';
export type MotivoLacuna = 'GPS_INDISPONIVEL' | 'PWA_SUSPENSO' | 'SEM_PERMISSAO_GPS' | 'SINAL_PERDIDO';

export interface EvidenciaGeografica {
  id: string;
  tipo: TipoEvidencia;
  marco: MarcoEvidencia | null;
  origem: OrigemCheckpoint | null;
  baixaPrecisao: boolean;
  ocorridoEm: string | null;
  capturadoEm: string | null;
  recebidoEm: string | null;
  lacunaInicioEm: string | null;
  lacunaFimEm: string | null;
  lacunaMotivo: MotivoLacuna | null;
  /** Sempre nulo em `LACUNA` e em marco registrado sem GPS. */
  coordenadas: CoordenadaMapa | null;
  precisaoMetros: number | null;
}

export type SegmentoHistorico =
  | { classificacao: 'LIGACAO_VISUAL'; inicioEm: string; fimEm: string; origem: CoordenadaMapa; destino: CoordenadaMapa }
  | { classificacao: 'LACUNA'; motivo: string; inicioEm: string; fimEm: string }
  | { classificacao: 'ESTIMADO'; inicioEm: string; fimEm: string; origem: CoordenadaMapa; destino: CoordenadaMapa };

export type EstadoRetencaoItem = 'DISPONIVEL' | 'NAO_REGISTRADO' | 'DESCARTADO_RETENCAO';

export interface EstadoRetencao {
  checkpoints: EstadoRetencaoItem;
  pontosIntermediarios: EstadoRetencaoItem;
  descartadoEm: string | null;
}

/** `DESCARTADO`: removido pela retenção. `INDISPONIVEL`: existe, mas não pôde ser lido agora. */
export type EstadoEvidencias = 'DISPONIVEL' | 'SEM_DADOS' | 'INDISPONIVEL' | 'DESCARTADO';

export interface HistoricoGeografico {
  deslocamentoId: number | null;
  roteiroOriginal: RevisaoRoteiro | null;
  alteracoes: RevisaoRoteiro[];
  versaoUtilizada: number | null;
  estadoEvidencias: EstadoEvidencias;
  estadoRetencao: EstadoRetencao | null;
  /** Uma página (até `limite`), na ordem do servidor. Fora de `DISPONIVEL`, vem vazia. */
  evidencias: EvidenciaGeografica[];
  segmentos: SegmentoHistorico[];
  proximoCursor: string | null;
}

export interface ReferenciaHistorico {
  operacao: TipoOperacaoViagem;
  id: number;
}

export const LIMITE_PAGINA_HISTORICO = 100;

const inesperada = () => new ApiError('Resposta inesperada do servidor.', 502, [], 'RESPOSTA_HISTORICO_INVALIDA');

const obj = (v: unknown): Record<string, unknown> => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw inesperada();
  return v as Record<string, unknown>;
};
const lista = (v: unknown, padrao: unknown[] = []): unknown[] => {
  if (v === undefined) return padrao;
  if (!Array.isArray(v)) throw inesperada();
  return v;
};
function umDe<T extends string>(v: unknown, opcoes: readonly T[]): T {
  const achado = opcoes.find((o) => o === v);
  if (!achado) throw inesperada();
  return achado;
}
const umDeOuNulo = <T extends string>(v: unknown, opcoes: readonly T[]): T | null =>
  v === null || v === undefined ? null : umDe(v, opcoes);
const inteiroOuNulo = (v: unknown): number | null => {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'number' || !Number.isSafeInteger(v)) throw inesperada();
  return v;
};
const numeroOuNulo = (v: unknown): number | null => {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw inesperada();
  return v;
};
const isoOuNulo = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string' || !Number.isFinite(Date.parse(v))) throw inesperada();
  return v;
};
const iso = (v: unknown): string => {
  const valor = isoOuNulo(v);
  if (valor === null) throw inesperada();
  return valor;
};
function coordenadasOuNulo(v: unknown): CoordenadaMapa | null {
  if (v === null || v === undefined) return null;
  const c = obj(v);
  if (typeof c.latitude !== 'number' || typeof c.longitude !== 'number' ||
      Math.abs(c.latitude) > 90 || Math.abs(c.longitude) > 180) throw inesperada();
  return { latitude: c.latitude, longitude: c.longitude };
}
const coordenadas = (v: unknown): CoordenadaMapa => {
  const c = coordenadasOuNulo(v);
  if (!c) throw inesperada();
  return c;
};

const METODOS = ['OSRM', 'HAVERSINE_APROXIMADO', 'INDISPONIVEL'] as const;
const TIPOS_PONTO = ['ORIGEM', 'PARADA', 'COLETA', 'ENTREGA', 'DESTINO'] as const;
const ESTADOS_PONTO = ['PENDENTE', 'REALIZADA', 'NAO_REALIZADA'] as const;
const TIPOS_EVIDENCIA = ['CHECKPOINT', 'PONTO_PERIODICO', 'LACUNA'] as const;
const MARCOS = ['SAIDA', 'PARADA', 'CHEGADA', 'ENTREGA', 'FINAL'] as const;
const ORIGENS = ['GPS', 'DISPENSA', 'REGISTRO_ADMINISTRATIVO', 'EMERGENCIA'] as const;
const MOTIVOS = ['GPS_INDISPONIVEL', 'PWA_SUSPENSO', 'SEM_PERMISSAO_GPS', 'SINAL_PERDIDO'] as const;
const ESTADOS_EVIDENCIAS = ['DISPONIVEL', 'SEM_DADOS', 'INDISPONIVEL', 'DESCARTADO'] as const;
const ESTADOS_RETENCAO = ['DISPONIVEL', 'NAO_REGISTRADO', 'DESCARTADO_RETENCAO'] as const;

function revisao(v: unknown): RevisaoRoteiro {
  const r = obj(v);
  const metodo = umDe(r.metodo, METODOS);
  return {
    versao: inteiroOuNulo(r.versao) ?? (() => { throw inesperada(); })(),
    metodo,
    distanciaMetros: numeroOuNulo(r.distanciaMetros),
    geometriaPlanejada: metodo === 'OSRM' && typeof r.geometriaPlanejada === 'string' ? r.geometriaPlanejada : null,
    retornarOrigem: r.retornarOrigem === true,
    pontos: lista(r.pontos).map((bruto) => {
      const p = obj(bruto);
      if (typeof p.endereco !== 'string') throw inesperada();
      return {
        tipo: umDe(p.tipo, TIPOS_PONTO),
        ordem: inteiroOuNulo(p.ordem),
        endereco: p.endereco,
        coordenadas: coordenadasOuNulo(p.coordenadas),
        estado: umDeOuNulo(p.estado, ESTADOS_PONTO),
        realizadaEm: isoOuNulo(p.realizadaEm),
        localDescartado: p.estadoLocal === 'DESCARTADO_RETENCAO',
      };
    }),
  };
}

function evidencia(v: unknown): EvidenciaGeografica {
  const e = obj(v);
  if (typeof e.id !== 'string' || !e.id) throw inesperada();
  const tipo = umDe(e.tipo, TIPOS_EVIDENCIA);
  const lacuna = tipo === 'LACUNA';
  return {
    id: e.id,
    tipo,
    marco: lacuna ? null : umDeOuNulo(e.marco, MARCOS),
    origem: lacuna ? null : umDeOuNulo(e.origem, ORIGENS),
    baixaPrecisao: !lacuna && e.baixaPrecisao === true,
    ocorridoEm: lacuna ? null : isoOuNulo(e.ocorridoEm),
    capturadoEm: isoOuNulo(e.capturadoEm),
    recebidoEm: isoOuNulo(e.recebidoEm),
    lacunaInicioEm: lacuna ? isoOuNulo(e.lacunaInicioEm) : null,
    lacunaFimEm: lacuna ? isoOuNulo(e.lacunaFimEm) : null,
    lacunaMotivo: lacuna ? umDeOuNulo(e.lacunaMotivo, MOTIVOS) : null,
    coordenadas: lacuna ? null : coordenadasOuNulo(e.coordenadas),
    precisaoMetros: lacuna ? null : numeroOuNulo(e.precisaoMetros),
  };
}

function segmento(v: unknown): SegmentoHistorico {
  const s = obj(v);
  const classificacao = umDe(s.classificacao, ['LIGACAO_VISUAL', 'LACUNA', 'ESTIMADO'] as const);
  if (s.provaDePresenca !== false) throw inesperada();
  if (classificacao === 'LACUNA') {
    if (typeof s.motivo !== 'string') throw inesperada();
    return { classificacao, motivo: s.motivo, inicioEm: iso(s.inicioEm), fimEm: iso(s.fimEm) };
  }
  return { classificacao, inicioEm: iso(s.inicioEm), fimEm: iso(s.fimEm), origem: coordenadas(s.origem), destino: coordenadas(s.destino) };
}

export function normalizarHistorico(dados: unknown): HistoricoGeografico {
  const d = obj(dados);
  const estadoEvidencias = umDe(d.estadoEvidencias, ESTADOS_EVIDENCIAS);
  const disponivel = estadoEvidencias === 'DISPONIVEL';
  const retencao = d.estadoRetencao === undefined || d.estadoRetencao === null ? null : obj(d.estadoRetencao);
  const cursor = d.proximoCursor;
  if (cursor !== null && cursor !== undefined && (typeof cursor !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(cursor))) throw inesperada();
  return {
    deslocamentoId: inteiroOuNulo(d.deslocamentoId),
    roteiroOriginal: d.roteiroOriginal === null || d.roteiroOriginal === undefined ? null : revisao(d.roteiroOriginal),
    alteracoes: lista(d.alteracoes).map(revisao),
    versaoUtilizada: inteiroOuNulo(d.versaoUtilizada),
    estadoEvidencias,
    estadoRetencao: retencao && {
      checkpoints: umDe(retencao.checkpoints, ESTADOS_RETENCAO),
      pontosIntermediarios: umDe(retencao.pontosIntermediarios, ESTADOS_RETENCAO),
      descartadoEm: isoOuNulo(retencao.descartadoEm),
    },
    evidencias: disponivel ? lista(d.evidencias).map(evidencia) : [],
    segmentos: disponivel ? lista(d.segmentos).map(segmento) : [],
    proximoCursor: disponivel && typeof cursor === 'string' ? cursor : null,
  };
}

const caminho = ({ operacao, id }: ReferenciaHistorico) =>
  `/viagens/${operacao === 'SVO' ? 'svo' : 'administrativas'}/${id}/historico-geografico`;

export const historicoGeograficoApi = {
  async consultar(referencia: ReferenciaHistorico, opcoes: { cursor?: string; signal?: AbortSignal } = {}) {
    return normalizarHistorico(
      await request<unknown>('GET', caminho(referencia), {
        query: { cursor: opcoes.cursor, limite: LIMITE_PAGINA_HISTORICO },
        signal: opcoes.signal,
        cache: 'no-store',
      }),
    );
  },

  /** CSV auditado; só Administrador e gestor da operação (o servidor decide). Não fica em cache. */
  async exportar(referencia: ReferenciaHistorico): Promise<string> {
    const { blob, filename } = await downloadBlob(`${caminho(referencia)}/exportacao`);
    const nome = filename ?? `historico-${referencia.operacao.toLowerCase()}-${referencia.id}.csv`;
    salvarBlobNoNavegador(blob, nome);
    return nome;
  },
};
