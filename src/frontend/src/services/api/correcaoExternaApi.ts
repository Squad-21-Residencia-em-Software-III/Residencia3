import { ApiError, request } from './http'
import { normalizarConsulta, type ConsultaPublica } from './solicitacaoExternaApi'

/**
 * Correção de contato e local e pedido de cancelamento no portal público (SCRUM-269).
 *
 * CONTRATO PROPOSTO para a SCRUM-268 (back ainda não existe). Detalhes em docs/scrum-269-correcao-cancelamento.md.
 * - A consulta de acompanhamento passa a trazer `versao`, `pode_corrigir`, `pode_pedir_cancelamento` e
 *   `pedido_cancelamento`. Sem esses campos, a tela não oferece nenhuma ação.
 * - `POST /solicitacoes-svo/externas/correcao` e `POST /solicitacoes-svo/externas/pedido-cancelamento`:
 *   protocolo e credencial no corpo (nunca na URL), `Idempotency-Key` no cabeçalho, `versao` para detectar
 *   alteração concorrente (409). As duas respondem com a consulta atualizada.
 * - Quem decide se pode corrigir ou cancelar é o servidor; a tela só esconde o que ele disse que não pode.
 */

export type EstadoPedidoCancelamento = 'PENDENTE' | 'ACEITO' | 'NEGADO'

export interface PedidoCancelamento {
  estado: EstadoPedidoCancelamento
  solicitadoEm: string | null
  /** Resposta escrita para o público; nunca o motivo interno. */
  respostaPublica: string | null
}

export interface AcoesPublicas {
  versao: number
  podeCorrigir: boolean
  podePedirCancelamento: boolean
  pedidoCancelamento: PedidoCancelamento | null
}

/** Campos que o público pode corrigir. Vazio ou ausente = não muda. */
export interface CorrecaoExterna {
  telefone_solicitante?: string
  email_solicitante?: string
  local_ocorrencia?: string
  numero_imovel?: string
  sem_numero_imovel?: boolean
  complemento_ocorrencia?: string
  ponto_referencia?: string
}

export type ConsultaComAcoes = ConsultaPublica & { acoes?: AcoesPublicas }

const ESTADOS_PEDIDO: EstadoPedidoCancelamento[] = ['PENDENTE', 'ACEITO', 'NEGADO']
const inesperada = () => new ApiError('Resposta inesperada do servidor.', 502)

const textoOuNulo = (valor: unknown): string | null => {
  if (valor === undefined || valor === null) return null
  if (typeof valor !== 'string') throw inesperada()
  return valor.trim() === '' ? null : valor
}

/** Lê as ações da resposta. Sem nenhum dos campos novos, devolve `undefined` (back antigo). */
export function normalizarAcoes(dados: unknown): AcoesPublicas | undefined {
  if (typeof dados !== 'object' || dados === null) return undefined
  const b = dados as Record<string, unknown>
  if (b.versao === undefined && b.pode_corrigir === undefined && b.pode_pedir_cancelamento === undefined) return undefined
  if (!Number.isInteger(b.versao) || typeof b.pode_corrigir !== 'boolean' || typeof b.pode_pedir_cancelamento !== 'boolean') {
    throw inesperada()
  }
  let pedido: PedidoCancelamento | null = null
  if (b.pedido_cancelamento !== undefined && b.pedido_cancelamento !== null) {
    const p = b.pedido_cancelamento as Record<string, unknown>
    const estado = ESTADOS_PEDIDO.find((e) => e === p.estado)
    if (!estado) throw inesperada()
    pedido = { estado, solicitadoEm: textoOuNulo(p.solicitado_em), respostaPublica: textoOuNulo(p.resposta_publica) }
  }
  return {
    versao: b.versao as number,
    podeCorrigir: b.pode_corrigir,
    podePedirCancelamento: b.pode_pedir_cancelamento,
    pedidoCancelamento: pedido,
  }
}

export function normalizarConsultaComAcoes(dados: unknown): ConsultaComAcoes {
  const consulta = normalizarConsulta(dados)
  const acoes = normalizarAcoes(dados)
  return acoes ? { ...consulta, acoes } : consulta
}

/** Tira espaços das pontas e descarta o que ficou vazio: só vai o que a pessoa quer mudar. */
export function limparCorrecao(campos: CorrecaoExterna): CorrecaoExterna {
  const limpo: CorrecaoExterna = {}
  for (const [chave, valor] of Object.entries(campos) as [keyof CorrecaoExterna, string | boolean | undefined][]) {
    if (typeof valor === 'boolean') {
      if (valor) (limpo as Record<string, unknown>)[chave] = true
    } else if (typeof valor === 'string' && valor.trim()) {
      (limpo as Record<string, unknown>)[chave] = valor.trim()
    }
  }
  return limpo
}

interface Credenciais {
  protocolo: string
  credencial: string
  versao: number
  chaveIdempotencia: string
  signal?: AbortSignal
}

const enviar = async (caminho: string, { protocolo, credencial, versao, chaveIdempotencia, signal }: Credenciais, corpo: object) =>
  normalizarConsultaComAcoes(
    await request<unknown>('POST', caminho, {
      body: { protocolo, credencial, versao, ...corpo },
      headers: { 'Idempotency-Key': chaveIdempotencia },
      publico: true,
      signal,
    }),
  )

export const correcaoExternaApi = {
  /** Mesma consulta da SCRUM-267, lendo também as ações. Usada só com a chave `correcaoExternaSvo`. */
  consultar: async (protocolo: string, credencial: string, signal?: AbortSignal): Promise<ConsultaComAcoes> =>
    normalizarConsultaComAcoes(
      await request<unknown>('POST', '/solicitacoes-svo/externas/acompanhamento', {
        body: { protocolo, credencial },
        publico: true,
        signal,
      }),
    ),
  corrigir: (dados: Credenciais, campos: CorrecaoExterna) =>
    enviar('/solicitacoes-svo/externas/correcao', dados, limparCorrecao(campos)),
  pedirCancelamento: (dados: Credenciais, motivo: string) =>
    enviar('/solicitacoes-svo/externas/pedido-cancelamento', dados, { motivo: motivo.trim() }),
}

/** Códigos de conflito propostos: a situação mudou desde a última consulta. */
export const CODIGOS_CONFLITO = ['VERSAO_DESATUALIZADA', 'CORRECAO_NAO_PERMITIDA', 'CANCELAMENTO_NAO_PERMITIDO']
