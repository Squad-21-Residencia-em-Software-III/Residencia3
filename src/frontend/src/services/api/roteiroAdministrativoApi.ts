import { ApiError, request } from './http'
import type { CoordenadaMapa } from '../../types/mapa'
import { novaParada, roteiroParaEnvio, type RoteiroEditavel } from '../../utils/roteiroAdministrativo'

/**
 * Roteiro administrativo versionado (SCRUM-282 consumindo a API da SCRUM-281, PR #240).
 * - GET  /solicitacoes-viagem/:id/roteiro          roteiro vigente, com o estado de cada parada
 * - GET  /solicitacoes-viagem/:id/roteiro/versoes  histórico (Administrador e Gestor de Frota)
 * - PUT  /solicitacoes-viagem/:id/roteiro          nova versão, com `versaoRoteiro` esperada e justificativa
 * O servidor decide permissão, conflito de versão e o que não pode mais mudar; a tela só avisa antes.
 */

export type EstadoParadaAdm = 'PENDENTE' | 'REALIZADA' | 'NAO_REALIZADA'
export type MetodoDistanciaAdm = 'OSRM' | 'HAVERSINE_APROXIMADO' | 'INDISPONIVEL'

export interface LocalRoteiroAdm {
  endereco: string
  coordenadas: CoordenadaMapa | null
}

export interface ParadaRoteiroAdm extends LocalRoteiroAdm {
  id: number
  ordem: number
  estado: EstadoParadaAdm
  decididoEm: string | null
  justificativaDecisao: string | null
  origemDecisao?: 'MANUAL' | 'AUTOMATICA' | null
}

export interface RoteiroAdministrativo {
  solicitacaoId: number
  versaoRoteiro: number
  versaoRoteiroAprovada: number | null
  versaoRoteiroInicio: number | null
  viagemId: number | null
  viagemStatus: string | null
  /**
   * Período vigente, como o servidor o considera: o da viagem agendada (depois de uma reprogramação A6,
   * o novo) ou, sem viagem, o pedido na solicitação. A revisão do roteiro devolve exatamente estes valores.
   */
  inicioPrevisto: string | null
  fimPrevisto: string | null
  retornarOrigem: boolean
  origem: LocalRoteiroAdm
  destino: LocalRoteiroAdm
  paradas: ParadaRoteiroAdm[]
  distanciaEstimadaMetros: number | null
  metodoCalculoDistancia: MetodoDistanciaAdm | null
  geometriaRoteiro: string | null
}

export interface VersaoRoteiroAdm {
  versao: number
  justificativa: string
  criadoEm: string | null
  quantidadeParadas: number
  metodoCalculoDistancia: MetodoDistanciaAdm | null
  distanciaEstimadaMetros: number | null
}

/** Códigos 409 da SCRUM-281 com a mensagem que a tela mostra. */
export const MENSAGENS_CONFLITO_ROTEIRO: Record<string, string> = {
  ROTEIRO_DESATUALIZADO: 'O roteiro foi alterado por outra pessoa. Recarregue para ver a versão atual antes de salvar.',
  ROTEIRO_PARADA_DECIDIDA: 'Uma parada já realizada ou não realizada precisa continuar na mesma posição e no mesmo local.',
  ROTEIRO_ORIGEM_CONSOLIDADA: 'A origem não pode mudar depois que a viagem começou ou que alguma parada foi decidida.',
  ROTEIRO_INICIO_CONSOLIDADO: 'O início previsto não pode mudar depois que a viagem começou ou que alguma parada foi decidida.',
  ROTEIRO_PARADA_INDEVIDA: 'Uma das paradas não pertence mais a este roteiro. Recarregue a versão atual.',
  ROTEIRO_PERIODO_REQUER_REPROGRAMACAO:
    'O período da viagem mudou (reprogramação). Recarregue a versão atual. A revisão do roteiro não muda horários: para isso, use a reprogramação da viagem.',
}

/** Conflitos em que o roteiro (ou o período) do servidor mudou desde que a edição começou. */
export const CONFLITOS_QUE_EXIGEM_RECARGA = new Set([
  'ROTEIRO_DESATUALIZADO',
  'ROTEIRO_PARADA_INDEVIDA',
  'ROTEIRO_PARADA_DECIDIDA',
  'ROTEIRO_ORIGEM_CONSOLIDADA',
  'ROTEIRO_INICIO_CONSOLIDADO',
  'ROTEIRO_PERIODO_REQUER_REPROGRAMACAO',
])

const ESTADOS: EstadoParadaAdm[] = ['PENDENTE', 'REALIZADA', 'NAO_REALIZADA']
const METODOS: MetodoDistanciaAdm[] = ['OSRM', 'HAVERSINE_APROXIMADO', 'INDISPONIVEL']

const inesperada = () => new ApiError('Resposta inesperada do servidor.', 502, [], 'RESPOSTA_ROTEIRO_INVALIDA')
const objeto = (v: unknown): Record<string, unknown> => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw inesperada()
  return v as Record<string, unknown>
}
const inteiro = (v: unknown) => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v)) throw inesperada()
  return v
}
const inteiroOuNulo = (v: unknown) => (v === null || v === undefined ? null : inteiro(v))
const texto = (v: unknown) => {
  if (typeof v !== 'string') throw inesperada()
  return v
}
const textoOuNulo = (v: unknown) => (v === null || v === undefined ? null : texto(v))
const numeroOuNulo = (v: unknown) => {
  if (v === null || v === undefined) return null
  const n = typeof v === 'string' ? Number(v) : v
  if (typeof n !== 'number' || !Number.isFinite(n)) throw inesperada()
  return n
}
const metodo = (v: unknown): MetodoDistanciaAdm | null => {
  if (v === null || v === undefined) return null
  const m = METODOS.find((c) => c === v)
  if (!m) throw inesperada()
  return m
}

function coordenadas(v: unknown): CoordenadaMapa | null {
  if (v === null || v === undefined) return null
  const c = objeto(v)
  const latitude = numeroOuNulo(c.latitude)
  const longitude = numeroOuNulo(c.longitude)
  if (latitude === null || longitude === null || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) throw inesperada()
  return { latitude, longitude }
}

const local = (v: unknown): LocalRoteiroAdm => {
  const l = objeto(v)
  return { endereco: texto(l.endereco), coordenadas: coordenadas(l.coordenadas) }
}

const isoOuNulo = (v: unknown): string | null => {
  if (v === null || v === undefined) return null
  if (typeof v !== 'string' || !Number.isFinite(Date.parse(v))) throw inesperada()
  return v
}

export function normalizarRoteiroAdministrativo(dados: unknown): RoteiroAdministrativo {
  const d = objeto(dados)
  if (!Array.isArray(d.paradas)) throw inesperada()
  const paradas = d.paradas.map((bruta): ParadaRoteiroAdm => {
    const p = objeto(bruta)
    const estado = ESTADOS.find((e) => e === p.estado)
    if (!estado) throw inesperada()
    return {
      ...local(p),
      id: inteiro(p.id),
      ordem: inteiro(p.ordem),
      estado,
      decididoEm: isoOuNulo(p.decididoEm),
      justificativaDecisao: textoOuNulo(p.justificativaDecisao),
      origemDecisao: p.origemDecisao === 'MANUAL' || p.origemDecisao === 'AUTOMATICA' ? p.origemDecisao : null,
    }
  })
  paradas.sort((a, b) => a.ordem - b.ordem)
  return {
    solicitacaoId: inteiro(d.solicitacaoId),
    versaoRoteiro: inteiro(d.versaoRoteiro),
    versaoRoteiroAprovada: inteiroOuNulo(d.versaoRoteiroAprovada),
    versaoRoteiroInicio: inteiroOuNulo(d.versaoRoteiroInicio),
    viagemId: inteiroOuNulo(d.viagemId),
    viagemStatus: textoOuNulo(d.viagemStatus),
    inicioPrevisto: isoOuNulo(d.inicioPrevisto),
    fimPrevisto: isoOuNulo(d.fimPrevisto),
    retornarOrigem: d.retornarOrigem === true,
    origem: local(d.origem),
    destino: local(d.destino),
    paradas,
    distanciaEstimadaMetros: numeroOuNulo(d.distanciaEstimadaMetros),
    metodoCalculoDistancia: metodo(d.metodoCalculoDistancia),
    geometriaRoteiro: textoOuNulo(d.geometriaRoteiro),
  }
}

/** O histórico vem como as linhas gravadas (snake_case) da SCRUM-280. */
export function normalizarVersoesRoteiro(dados: unknown): VersaoRoteiroAdm[] {
  if (!Array.isArray(dados)) throw inesperada()
  return dados
    .map((bruta) => {
      const v = objeto(bruta)
      return {
        versao: inteiro(v.versao),
        justificativa: texto(v.justificativa),
        criadoEm: isoOuNulo(v.criado_em),
        quantidadeParadas: Array.isArray(v.snapshot_paradas) ? v.snapshot_paradas.length : 0,
        metodoCalculoDistancia: metodo(v.metodo_calculo_distancia),
        distanciaEstimadaMetros: numeroOuNulo(v.distancia_estimada_metros),
      }
    })
    .sort((a, b) => b.versao - a.versao)
}

/** A viagem começou ou alguma parada foi decidida: a origem e o início ficam registrados. */
export const origemConsolidada = (roteiro: RoteiroAdministrativo): boolean =>
  roteiro.viagemStatus === 'EM_ANDAMENTO' || roteiro.paradas.some((p) => p.estado !== 'PENDENTE')

/** Ids das paradas já decididas: não mudam de lugar nem de local (Q17). */
export const paradasDecididasDe = (roteiro: RoteiroAdministrativo): ReadonlySet<number> =>
  new Set(roteiro.paradas.filter((p) => p.estado !== 'PENDENTE').map((p) => p.id))

/** Roteiro vigente no formato do editor, com a chave de tela estável por parada salva. */
export function editavelDoRoteiro(roteiro: RoteiroAdministrativo): RoteiroEditavel {
  return {
    origem: { ...roteiro.origem },
    destino: { ...roteiro.destino },
    paradas: roteiro.paradas.map((p) => ({ ...novaParada(), chave: `parada-salva-${p.id}`, id: p.id, endereco: p.endereco, coordenadas: p.coordenadas })),
    retornarOrigem: roteiro.retornarOrigem,
  }
}

export interface RevisaoRoteiroEntrada {
  versaoRoteiro: number
  justificativa: string
  roteiro: RoteiroEditavel
  inicioPrevisto: string
  fimPrevisto: string
}

export const roteiroAdministrativoApi = {
  consultar: async (solicitacaoId: number, signal?: AbortSignal) =>
    normalizarRoteiroAdministrativo(
      await request<unknown>('GET', `/solicitacoes-viagem/${solicitacaoId}/roteiro`, { signal, cache: 'no-store' }),
    ),
  versoes: async (solicitacaoId: number, signal?: AbortSignal) =>
    normalizarVersoesRoteiro(
      await request<unknown>('GET', `/solicitacoes-viagem/${solicitacaoId}/roteiro/versoes`, { signal, cache: 'no-store' }),
    ),
  revisar: async (solicitacaoId: number, entrada: RevisaoRoteiroEntrada) =>
    normalizarRoteiroAdministrativo(
      await request<unknown>('PUT', `/solicitacoes-viagem/${solicitacaoId}/roteiro`, {
        body: {
          versaoRoteiro: entrada.versaoRoteiro,
          justificativa: entrada.justificativa.trim(),
          roteiro: roteiroParaEnvio(entrada.roteiro, entrada.inicioPrevisto, entrada.fimPrevisto),
        },
      }),
    ),
}

/** Campos extras da criação (SCRUM-281): coordenadas de origem e destino e as paradas intermediárias. */
export function camposRoteiroNovaSolicitacao(roteiro: RoteiroEditavel) {
  const { origem, destino } = roteiroParaEnvio(roteiro, '', '')
  return {
    origem: origem.endereco,
    destino: destino.endereco,
    ...(origem.coordenadas ? { origem_lat: origem.coordenadas.latitude, origem_lng: origem.coordenadas.longitude } : {}),
    ...(destino.coordenadas ? { destino_lat: destino.coordenadas.latitude, destino_lng: destino.coordenadas.longitude } : {}),
    roteiro: {
      paradas: roteiro.paradas.map((p) => ({ endereco: p.endereco.trim(), coordenadas: p.coordenadas })),
      retornarOrigem: roteiro.retornarOrigem,
    },
  }
}

/**
 * Fim do dia, em Brasília, do instante dado: a mesma regra do servidor (`periodoDaSolicitacao`) para
 * período sem fim explícito.
 */
export function fimDoDiaEmBrasilia(iso: string): string {
  const partes = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(iso))
  const valor = (tipo: string) => Number(partes.find((p) => p.type === tipo)?.value)
  const meiaNoiteUtc = Date.UTC(valor('year'), valor('month') - 1, valor('day') + 1)
  // Brasília está em UTC-3 desde 2019 (sem horário de verão)
  return new Date(meiaNoiteUtc + 3 * 60 * 60 * 1000).toISOString()
}

/**
 * Período que a revisão do roteiro devolve ao servidor: o vigente, sem mudança. Sem fim explícito, vale o
 * fim do dia da saída, como no servidor. Sem início conhecido, a revisão não é possível (null).
 */
export function periodoParaRevisao(roteiro: RoteiroAdministrativo): { inicioPrevisto: string; fimPrevisto: string } | null {
  if (!roteiro.inicioPrevisto) return null
  return { inicioPrevisto: roteiro.inicioPrevisto, fimPrevisto: roteiro.fimPrevisto ?? fimDoDiaEmBrasilia(roteiro.inicioPrevisto) }
}

const descreverLocal = (l: LocalRoteiroAdm) => l.endereco.trim() || '(sem endereço)'
const mesmoLocal = (a: LocalRoteiroAdm, b: LocalRoteiroAdm) =>
  a.endereco.trim().toLowerCase() === b.endereco.trim().toLowerCase() &&
  a.coordenadas?.latitude === b.coordenadas?.latitude && a.coordenadas?.longitude === b.coordenadas?.longitude

/** Formato comum para comparar roteiros (do servidor ou do editor). */
export interface RoteiroComparavel {
  origem: LocalRoteiroAdm
  destino: LocalRoteiroAdm
  paradas: (LocalRoteiroAdm & { id?: number })[]
  retornarOrigem: boolean
}

/** Diferenças de locais, ordem e retorno entre duas versões, em frases curtas. */
export function diferencasRoteiro(antes: RoteiroComparavel, depois: RoteiroComparavel): string[] {
  const linhas: string[] = []
  if (!mesmoLocal(antes.origem, depois.origem)) linhas.push(`Origem: ${descreverLocal(antes.origem)} → ${descreverLocal(depois.origem)}`)
  const max = Math.max(antes.paradas.length, depois.paradas.length)
  for (let i = 0; i < max; i += 1) {
    const a = antes.paradas[i]
    const b = depois.paradas[i]
    if (a && !b) linhas.push(`Parada ${i + 1} removida: ${descreverLocal(a)}`)
    else if (!a && b) linhas.push(`Parada ${i + 1} incluída: ${descreverLocal(b)}`)
    else if (a && b && !mesmoLocal(a, b)) linhas.push(`Parada ${i + 1}: ${descreverLocal(a)} → ${descreverLocal(b)}`)
  }
  if (!mesmoLocal(antes.destino, depois.destino)) linhas.push(`Destino: ${descreverLocal(antes.destino)} → ${descreverLocal(depois.destino)}`)
  if (antes.retornarOrigem !== depois.retornarOrigem) {
    linhas.push(depois.retornarOrigem ? 'Passou a retornar à origem no fim' : 'Deixou de retornar à origem no fim')
  }
  return linhas
}
