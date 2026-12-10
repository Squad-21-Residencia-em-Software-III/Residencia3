import type { CoordenadaMapa } from '../../types/mapa';
import type { TipoOperacaoViagem } from '../../types/viagem';
import { ApiError, downloadBlob, request } from './http';
import { salvarBlobNoNavegador } from './relatoriosApi';
import { decodificarPolyline5 } from '../../utils/geometriaRota';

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
  /** Identidade estável da parada (ADM) ou da ordem (SVO), quando o servidor informa. */
  paradaId: number | null;
  ordemSvoId: number | null;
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
  /** Versão do roteiro em que o marco foi registrado, e a parada ou ordem a que ele pertence. */
  versaoRoteiro: number | null;
  paradaId: number | null;
  ordemSvoId: number | null;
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

export type EstadoReconstrucaoHistorica = 'DESATIVADO' | 'RETENCAO' | 'CONTINUIDADE_INDETERMINADA' | 'SEM_EVIDENCIAS' | 'SEM_CORRESPONDENCIA' | 'PARCIAL' | 'DISPONIVEL';
export interface TrechoRodoviarioHistorico {
  id: string;
  classificacao: 'RECONSTRUIDO' | 'ESTIMADO';
  origemEstimativa: 'AMOSTRAS_DENSAS' | 'EVIDENCIAS_ESPARSAS' | 'LACUNA';
  metodo: 'OSRM_MATCH' | 'OSRM_ROUTE';
  inicioEm: string;
  fimEm: string;
  distanciaMetros: number;
  confianca: number | null;
  geometria: string;
}
export interface ReconstrucaoRodoviariaHistorica {
  estado: EstadoReconstrucaoHistorica;
  trechos: TrechoRodoviarioHistorico[];
}

export type EstadoRetencaoItem = 'DISPONIVEL' | 'NAO_REGISTRADO' | 'DESCARTADO_RETENCAO';

export interface EstadoRetencao {
  checkpoints: EstadoRetencaoItem;
  pontosIntermediarios: EstadoRetencaoItem;
  permiteEstimativaDeLacuna: boolean;
  descartadoEm: string | null;
}

/** `DESCARTADO`: removido pela retenção. `INDISPONIVEL`: existe, mas não pôde ser lido agora. */
export type EstadoEvidencias = 'DISPONIVEL' | 'SEM_DADOS' | 'INDISPONIVEL' | 'DESCARTADO';

export type TipoEtapa = 'PARADA' | 'COLETA' | 'ENTREGA';
/**
 * Como o servidor sabe em qual versão do roteiro a etapa foi executada: pelo marco (CHECKPOINT), pelo
 * retrato da versão (SNAPSHOT), sem como saber (INDETERMINADO) ou sem execução (NAO_APLICAVEL).
 */
export type VinculoExecucao = 'CHECKPOINT' | 'SNAPSHOT' | 'INDETERMINADO' | 'NAO_APLICAVEL';

export interface ExecucaoEtapa {
  tipo: TipoEtapa;
  paradaId: number | null;
  ordemSvoId: number | null;
  estadoOperacional: EstadoPontoPlanejado;
  realizadaEm: string | null;
  /** Só com vínculo comprovado (CHECKPOINT ou SNAPSHOT); nunca deduzida no cliente. */
  versaoExecucao: number | null;
  vinculoExecucao: VinculoExecucao;
  localDescartado: boolean;
}

export interface HistoricoGeografico {
  deslocamentoId: number | null;
  roteiroOriginal: RevisaoRoteiro | null;
  alteracoes: RevisaoRoteiro[];
  versaoUtilizada: number | null;
  /** Estado de cada parada (ADM) ou coleta/entrega (SVO), como o servidor registrou. */
  execucaoEtapas: ExecucaoEtapa[];
  estadoEvidencias: EstadoEvidencias;
  estadoRetencao: EstadoRetencao | null;
  /** Uma página (até `limite`), na ordem do servidor. Fora de `DISPONIVEL`, vem vazia. */
  evidencias: EvidenciaGeografica[];
  segmentos: SegmentoHistorico[];
  reconstrucaoRodoviaria: ReconstrucaoRodoviariaHistorica;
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
const idOuNulo = (v: unknown): number | null => {
  const n = inteiroOuNulo(v);
  if (n !== null && n <= 0) throw inesperada();
  return n;
};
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
const ESTADOS_RECONSTRUCAO = ['DESATIVADO', 'RETENCAO', 'CONTINUIDADE_INDETERMINADA', 'SEM_EVIDENCIAS', 'SEM_CORRESPONDENCIA', 'PARCIAL', 'DISPONIVEL'] as const;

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
        paradaId: idOuNulo(p.paradaId),
        ordemSvoId: idOuNulo(p.ordemSvoId),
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
    versaoRoteiro: lacuna ? null : idOuNulo(e.versaoRoteiro),
    paradaId: lacuna ? null : idOuNulo(e.paradaId),
    ordemSvoId: lacuna ? null : idOuNulo(e.ordemSvoId),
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

const TIPOS_ETAPA = ['PARADA', 'COLETA', 'ENTREGA'] as const;
const VINCULOS = ['CHECKPOINT', 'SNAPSHOT', 'INDETERMINADO', 'NAO_APLICAVEL'] as const;

function execucaoEtapa(v: unknown): ExecucaoEtapa {
  const e = obj(v);
  const vinculoExecucao = umDe(e.vinculoExecucao, VINCULOS);
  const versaoExecucao = idOuNulo(e.versaoExecucao);
  // Versão sem vínculo comprovado não é usada: a tela diria em que versão a etapa foi feita sem prova
  const comprovada = vinculoExecucao === 'CHECKPOINT' || vinculoExecucao === 'SNAPSHOT';
  return {
    tipo: umDe(e.tipo, TIPOS_ETAPA),
    paradaId: idOuNulo(e.paradaId),
    ordemSvoId: idOuNulo(e.ordemSvoId),
    estadoOperacional: umDe(e.estadoOperacional, ESTADOS_PONTO),
    realizadaEm: isoOuNulo(e.realizadaEm),
    versaoExecucao: comprovada ? versaoExecucao : null,
    vinculoExecucao,
    localDescartado: e.estadoLocal === 'DESCARTADO_RETENCAO',
  };
}

function reconstruirRodoviaria(v: unknown): ReconstrucaoRodoviariaHistorica {
  const r = obj(v);
  return {
    estado: umDe(r.estado, ESTADOS_RECONSTRUCAO),
    trechos: lista(r.trechos).map((bruto) => {
      const t = obj(bruto);
      if (typeof t.id !== 'string' || !t.id || typeof t.geometria !== 'string' || t.geometria.length < 4 ||
          t.geometria.length > 256 * 1024 || typeof t.distanciaMetros !== 'number' ||
          !Number.isSafeInteger(t.distanciaMetros) || t.distanciaMetros < 0 ||
          (t.confianca !== null && (typeof t.confianca !== 'number' || !Number.isFinite(t.confianca) || t.confianca < 0 || t.confianca > 1))) {
        throw inesperada();
      }
      const geometria = decodificarPolyline5(t.geometria);
      if (geometria.invalida || geometria.pontos.length < 2) throw inesperada();
      return {
        id: t.id,
        classificacao: umDe(t.classificacao, ['RECONSTRUIDO', 'ESTIMADO'] as const),
        origemEstimativa: umDe(t.origemEstimativa, ['AMOSTRAS_DENSAS', 'EVIDENCIAS_ESPARSAS', 'LACUNA'] as const),
        metodo: umDe(t.metodo, ['OSRM_MATCH', 'OSRM_ROUTE'] as const),
        inicioEm: iso(t.inicioEm),
        fimEm: iso(t.fimEm),
        distanciaMetros: t.distanciaMetros,
        confianca: t.confianca as number | null,
        geometria: t.geometria,
      };
    }),
  };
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
    execucaoEtapas: lista(d.execucaoEtapas).map(execucaoEtapa),
    estadoEvidencias,
    estadoRetencao: retencao && {
      checkpoints: umDe(retencao.checkpoints, ESTADOS_RETENCAO),
      pontosIntermediarios: umDe(retencao.pontosIntermediarios, ESTADOS_RETENCAO),
      permiteEstimativaDeLacuna: retencao.permiteEstimativaDeLacuna === true,
      descartadoEm: isoOuNulo(retencao.descartadoEm),
    },
    evidencias: disponivel ? lista(d.evidencias).map(evidencia) : [],
    segmentos: disponivel ? lista(d.segmentos).map(segmento) : [],
    reconstrucaoRodoviaria: disponivel
      ? (d.reconstrucaoRodoviaria === undefined ? { estado: 'DESATIVADO', trechos: [] } : reconstruirRodoviaria(d.reconstrucaoRodoviaria))
      : { estado: 'SEM_EVIDENCIAS', trechos: [] },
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

  /**
   * CSV auditado; só Administrador e gestor da operação (o servidor decide). Não fica em cache.
   * Só baixa: quem chama confere se o contexto (tela, conta, sessão) ainda vale antes de salvar.
   */
  async exportar(referencia: ReferenciaHistorico, opcoes: { signal?: AbortSignal } = {}): Promise<ExportacaoHistorico> {
    const { blob, filename } = await downloadBlob(`${caminho(referencia)}/exportacao`, undefined, { signal: opcoes.signal });
    return { blob, nome: filename ?? `historico-${referencia.operacao.toLowerCase()}-${referencia.id}.csv` };
  },
};

export interface ExportacaoHistorico {
  blob: Blob;
  nome: string;
}

export function salvarExportacaoHistorico({ blob, nome }: ExportacaoHistorico) {
  salvarBlobNoNavegador(blob, nome);
}
