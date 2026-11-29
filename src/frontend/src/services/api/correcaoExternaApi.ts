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
const inesperada = () => new ApiError('Resposta inesperada do servidor.', 502, [], 'RESPOSTA_PUBLICA_INVALIDA')

const textoOuNulo = (valor: unknown): string | null => {
  if (valor === undefined || valor === null) return null
  if (typeof valor !== 'string') throw inesperada()
  return valor.trim() === '' ? null : valor
}

/** Lê as ações da resposta. Sem nenhum dos campos novos, devolve `undefined` (back antigo). */
export function normalizarAcoes(dados: unknown): AcoesPublicas | undefined {
  if (typeof dados !== 'object' || dados === null) return undefined
  const b = dados as Record<string, unknown>
  if (!['versao', 'pode_corrigir', 'pode_pedir_cancelamento', 'pedido_cancelamento'].some((campo) => campo in b)) return undefined
  if (typeof b.versao !== 'number' || !Number.isSafeInteger(b.versao) || b.versao < 1 ||
      typeof b.pode_corrigir !== 'boolean' || typeof b.pode_pedir_cancelamento !== 'boolean' || !('pedido_cancelamento' in b)) {
    throw inesperada()
  }
  let pedido: PedidoCancelamento | null = null
  if (b.pedido_cancelamento !== null) {
    if (typeof b.pedido_cancelamento !== 'object' || b.pedido_cancelamento === null || Array.isArray(b.pedido_cancelamento)) throw inesperada()
    const p = b.pedido_cancelamento as Record<string, unknown>
    const estado = ESTADOS_PEDIDO.find((e) => e === p.estado)
    if (!estado || !('solicitado_em' in p) || !('resposta_publica' in p)) throw inesperada()
    const solicitadoEm = textoOuNulo(p.solicitado_em)
    if (solicitadoEm && !Number.isFinite(Date.parse(solicitadoEm))) throw inesperada()
    pedido = { estado, solicitadoEm, respostaPublica: textoOuNulo(p.resposta_publica) }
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
  if (!acoes) return consulta
  if ((acoes.podeCorrigir && consulta.estado !== 'EM_ANALISE') ||
      (acoes.podePedirCancelamento && (
        ['CANCELADA', 'CONCLUIDA', 'NAO_ACOLHIDA'].includes(consulta.estado) ||
        acoes.pedidoCancelamento?.estado === 'PENDENTE' || acoes.pedidoCancelamento?.estado === 'ACEITO'
      ))) throw inesperada()
  if (acoes.pedidoCancelamento?.estado === 'ACEITO' && consulta.estado !== 'CANCELADA') throw inesperada()
  if (acoes.pedidoCancelamento?.estado === 'PENDENTE' && consulta.estado === 'CANCELADA') throw inesperada()
  return { ...consulta, acoes }
}

const CAMPOS_TEXTO = {
  telefone_solicitante: { min: 8, max: 30 },
  email_solicitante: { min: 5, max: 255 },
  local_ocorrencia: { min: 3, max: 255 },
  numero_imovel: { min: 1, max: 30 },
  complemento_ocorrencia: { min: 1, max: 120 },
  ponto_referencia: { min: 1, max: 255 },
} satisfies Record<Exclude<keyof CorrecaoExterna, 'sem_numero_imovel'>, { min: number; max: number }>

type CampoTexto = keyof typeof CAMPOS_TEXTO
const CAMPOS_CORRECAO = Object.keys(CAMPOS_TEXTO) as CampoTexto[]

export class CampoCorrecaoInvalido extends Error {
  constructor(public readonly campo: keyof CorrecaoExterna | 'motivo', mensagem: string) {
    super(mensagem)
  }
}

/** Campos em branco representam ausência de alteração no contrato proposto. */
export function limparCorrecao(campos: CorrecaoExterna): CorrecaoExterna {
  const limpo: CorrecaoExterna = {}
  for (const campo of CAMPOS_CORRECAO) {
    if (!Object.hasOwn(campos, campo)) continue
    const bruto = campos[campo]
    if (bruto === undefined) continue
    if (typeof bruto !== 'string') throw new CampoCorrecaoInvalido(campo, 'Confira o valor informado.')
    const valor = bruto.trim()
    if (!valor) continue
    const { min, max } = CAMPOS_TEXTO[campo]
    if (valor.length < min || valor.length > max || /[\u0000-\u001f\u007f]/.test(valor)) {
      throw new CampoCorrecaoInvalido(campo, 'Confira o tamanho e os caracteres do campo.')
    }
    if (campo === 'telefone_solicitante' && (!/^[0-9+() -]+$/.test(valor) || valor.replace(/\D/g, '').length < 8)) {
      throw new CampoCorrecaoInvalido(campo, 'Informe um telefone com pelo menos oito dígitos.')
    }
    if (campo === 'email_solicitante' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(valor)) {
      throw new CampoCorrecaoInvalido(campo, 'Informe um e-mail válido.')
    }
    limpo[campo] = valor
  }
  if (Object.hasOwn(campos, 'sem_numero_imovel') && campos.sem_numero_imovel === true) {
    if (limpo.numero_imovel) throw new CampoCorrecaoInvalido('numero_imovel', 'Marque imóvel sem número ou informe o número.')
    limpo.sem_numero_imovel = true
  } else if (campos.sem_numero_imovel !== undefined && typeof campos.sem_numero_imovel !== 'boolean') {
    throw new CampoCorrecaoInvalido('sem_numero_imovel', 'Confira a opção imóvel sem número.')
  }
  return limpo
}

export function normalizarMotivo(motivo: string): string {
  const valor = typeof motivo === 'string' ? motivo.trim() : ''
  if (valor.length < 3 || valor.length > 500) {
    throw new CampoCorrecaoInvalido('motivo', 'Informe um motivo de 3 a 500 caracteres.')
  }
  return valor
}

export function mesmoProtocolo(a: string, b: string): boolean {
  return a.trim().toUpperCase() === b.trim().toUpperCase()
}

interface Credenciais {
  protocolo: string
  credencial: string
  versao: number
  chaveIdempotencia: string
  signal?: AbortSignal
}

async function enviar(
  tipo: 'correcao' | 'pedido-cancelamento',
  { protocolo, credencial, versao, chaveIdempotencia, signal }: Credenciais,
  corpo: CorrecaoExterna | { motivo: string },
) {
  if (!protocolo.trim() || !credencial || !Number.isSafeInteger(versao) || versao < 1 || !chaveIdempotencia) {
    throw new ApiError('Confira os dados da operação.', 400)
  }
  const consulta = normalizarConsultaComAcoes(await request<unknown>('POST', '/solicitacoes-svo/externas/' + tipo, {
    body: { ...corpo, protocolo, credencial, versao },
    headers: { 'Idempotency-Key': chaveIdempotencia },
    publico: true,
    signal,
  }))
  if (!mesmoProtocolo(protocolo, consulta.protocolo) || !consulta.acoes || consulta.acoes.versao <= versao ||
      (tipo === 'pedido-cancelamento' && !consulta.acoes.pedidoCancelamento)) throw inesperada()
  return consulta
}

export const correcaoExternaApi = {
  /** Mesma consulta da SCRUM-267, incluindo as ações quando presentes. */
  consultar: async (protocolo: string, credencial: string, signal?: AbortSignal): Promise<ConsultaComAcoes> => {
    const consulta = normalizarConsultaComAcoes(await request<unknown>('POST', '/solicitacoes-svo/externas/acompanhamento', {
      body: { protocolo, credencial },
      publico: true,
      signal,
    }))
    if (!mesmoProtocolo(protocolo, consulta.protocolo)) throw inesperada()
    return consulta
  },
  corrigir: async (dados: Credenciais, campos: CorrecaoExterna) => {
    const corpo = limparCorrecao(campos)
    if (Object.keys(corpo).length === 0) throw new ApiError('Informe pelo menos um campo para corrigir.', 400)
    return enviar('correcao', dados, corpo)
  },
  pedirCancelamento: async (dados: Credenciais, motivo: string) =>
    enviar('pedido-cancelamento', dados, { motivo: normalizarMotivo(motivo) }),
}
