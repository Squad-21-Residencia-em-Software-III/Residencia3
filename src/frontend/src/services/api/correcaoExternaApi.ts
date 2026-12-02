import { ApiError, request } from './http'
import { normalizarConsulta, solicitacaoExternaApi } from './solicitacaoExternaApi'

/**
 * Correção de contato e local e pedido de cancelamento no portal público (SCRUM-269 / contrato SCRUM-268).
 * - A consulta de acompanhamento traz `versao`, `pode_corrigir`, `pode_pedir_cancelamento` e
 *   `pedido_cancelamento`. Sem esses campos, a tela não oferece nenhuma ação.
 * - `POST /solicitacoes-svo/externas/correcao` e `POST /solicitacoes-svo/externas/pedido-cancelamento`:
 *   protocolo e credencial no corpo (nunca na URL), `Idempotency-Key` no cabeçalho, `versao` para detectar
 *   alteração concorrente (409). As duas respondem com a consulta atualizada.
 * - Quem decide se pode corrigir ou cancelar é o servidor; a tela só esconde o que ele disse que não pode.
 */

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

const inesperada = () => new ApiError('Resposta inesperada do servidor.', 502, [], 'RESPOSTA_PUBLICA_INVALIDA')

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
    const valor = bruto.normalize('NFC').replace(/\s+/g, ' ').trim()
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
  const valor = typeof motivo === 'string' ? motivo.normalize('NFC').replace(/\s+/g, ' ').trim() : ''
  if (valor.length < 5 || valor.length > 500 || /[\u0000-\u001f\u007f]/.test(valor)) {
    throw new CampoCorrecaoInvalido('motivo', 'Informe um motivo de 5 a 500 caracteres.')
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
  const consulta = normalizarConsulta(await request<unknown>('POST', '/solicitacoes-svo/externas/' + tipo, {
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
  consultar: async (protocolo: string, credencial: string, signal?: AbortSignal) => {
    const consulta = await solicitacaoExternaApi.consultar(protocolo, credencial, signal, true)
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
