import { ApiError, request } from './http';

/**
 * Consulta pública de solicitação externa (SCRUM-250 / SCRUM-267), contrato da SCRUM-266:
 * `POST /solicitacoes-svo/externas/acompanhamento` com `{ protocolo, credencial }`.
 *
 * O que vale sempre:
 * - a credencial vai no corpo da requisição, nunca na URL;
 * - a chamada é pública (sem token, sem cookies, sem renovar sessão, sem cache);
 * - só os campos públicos conhecidos chegam à tela; qualquer campo extra da API é descartado;
 * - o backend responde 401 igual para protocolo inexistente e credencial incorreta, cruzada,
 *   expirada ou revogada: o cliente nunca tenta adivinhar o motivo.
 */

/** Os sete estados públicos definidos pelo backend (SCRUM-266). */
export const ESTADOS_PUBLICOS = [
  'RECEBIDA',
  'EM_ANALISE',
  'CONFIRMADA',
  'EM_ANDAMENTO',
  'CONCLUIDA',
  'NAO_ACOLHIDA',
  'CANCELADA',
] as const;

export type EstadoPublico = (typeof ESTADOS_PUBLICOS)[number];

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

export interface ConsultaPublica {
  protocolo: string;
  estado: EstadoPublico;
  /** Mensagem pública escrita para o solicitante; vazia quando não há. */
  mensagemPublica: string;
  atualizadoEm: string | null;
  /** Até quando a consulta por esta credencial vale, quando a API informar. */
  expiraEm: string | null;
  acoes?: AcoesPublicas
}

export type TipoSolicitanteExterno = 'PESSOA_FISICA' | 'INSTITUICAO';

export interface PayloadSolicitacaoExterna {
  tipo_solicitante: TipoSolicitanteExterno;
  nome_instituicao?: string;
  nome_solicitante: string;
  telefone_solicitante: string;
  email_solicitante: string;
  cpf_solicitante?: string;
  cnpj_solicitante?: string;
  nome_falecido: string;
  documento_falecido?: string;
  local_ocorrencia: string;
  numero_imovel?: string;
  sem_numero_imovel: boolean;
  complemento_ocorrencia?: string;
  ponto_referencia?: string;
  latitude_ocorrencia?: number;
  longitude_ocorrencia?: number;
  fora_area_cobertura: boolean;
  descricao_ocorrencia: string;
  data_hora_ocorrencia: string;
  informacoes_medicas?: string;
  ciencia_aviso_privacidade: true;
  versao_aviso_privacidade: string;
  website_hp?: string;
}

export interface ComprovanteCriacaoExterna {
  origem: 'criacao';
  protocolo: string;
  credencial: string;
  status: EstadoPublico;
  statusLabel: string;
  registradaEm: string;
}

export interface ComprovanteRecuperacaoExterna {
  origem: 'recuperacao';
  protocolo: string;
  credencial: string;
  emitidaEm: string;
  recuperacaoExpiraEm: string | null;
}

export interface ResultadoRecuperacaoAcessoExterna {
  protocolo: string;
  credencial: string;
  emitidaEm: string;
  versaoCredencial: number;
  sequencia: number;
}

export type ComprovanteSolicitacaoExterna =
  ComprovanteCriacaoExterna | ComprovanteRecuperacaoExterna;

export interface OpcoesCriacaoExterna {
  chaveIdempotencia: string;
  provaTentativa: string;
  signal?: AbortSignal;
}

const CAMINHO_CRIACAO = '/solicitacoes-svo/externas';
const CAMINHO_RECUPERACAO = '/solicitacoes-svo/externas/recuperar-comprovante';
const CAMINHO_CONSULTA = '/solicitacoes-svo/externas/acompanhamento';
const CAMINHO_RECUPERACAO_ACESSO = '/solicitacoes-svo/externas/recuperar-acesso';

const ESTADOS_PEDIDO: EstadoPedidoCancelamento[] = ['PENDENTE', 'ACEITO', 'NEGADO'];
const respostaAcoesInesperada = () => new ApiError('Resposta inesperada do servidor.', 502, [], 'RESPOSTA_PUBLICA_INVALIDA');
const respostaInesperada = () => new ApiError('Resposta inesperada do servidor.', 502);

/** Texto obrigatório: ausente, vazio ou de outro tipo é resposta inesperada. */
function textoObrigatorio(valor: unknown): string {
  if (typeof valor !== 'string' || valor.trim() === '') throw respostaInesperada();
  return valor;
}

/** Texto opcional: ausente ou nulo vira `null`; de outro tipo é resposta inesperada. */
function textoOpcional(valor: unknown, erro = respostaInesperada): string | null {
  if (valor === undefined || valor === null) return null;
  if (typeof valor !== 'string') throw erro();
  return valor.trim() === '' ? null : valor;
}

/** Data opcional em texto: ausente ou nula vira `null`; texto que não é data válida é resposta inesperada. */
function dataOpcional(valor: unknown, erro = respostaInesperada): string | null {
  const texto = textoOpcional(valor, erro);
  if (texto === null) return null;
  if (Number.isNaN(new Date(texto).getTime())) throw erro();
  return texto;
}

/** Lê as ações da resposta. Sem nenhum dos campos novos, devolve `undefined` (back antigo). */
function normalizarAcoes(b: Record<string, unknown>): AcoesPublicas | undefined {
  if (!['versao', 'pode_corrigir', 'pode_pedir_cancelamento', 'pedido_cancelamento'].some((campo) => campo in b)) return undefined
  if (typeof b.versao !== 'number' || !Number.isSafeInteger(b.versao) || b.versao < 1 ||
      typeof b.pode_corrigir !== 'boolean' || typeof b.pode_pedir_cancelamento !== 'boolean' || !('pedido_cancelamento' in b)) {
    throw respostaAcoesInesperada()
  }
  let pedido: PedidoCancelamento | null = null
  if (b.pedido_cancelamento !== null) {
    if (typeof b.pedido_cancelamento !== 'object' || b.pedido_cancelamento === null || Array.isArray(b.pedido_cancelamento)) throw respostaAcoesInesperada()
    const p = b.pedido_cancelamento as Record<string, unknown>
    const estado = ESTADOS_PEDIDO.find((e) => e === p.estado)
    if (!estado || !('solicitado_em' in p) || !('resposta_publica' in p)) throw respostaAcoesInesperada()
    pedido = {
      estado,
      solicitadoEm: dataOpcional(p.solicitado_em, respostaAcoesInesperada),
      respostaPublica: textoOpcional(p.resposta_publica, respostaAcoesInesperada),
    }
  }
  return {
    versao: b.versao,
    podeCorrigir: b.pode_corrigir,
    podePedirCancelamento: b.pode_pedir_cancelamento,
    pedidoCancelamento: pedido,
  }
}

/**
 * Valida a resposta do backend (nomes em snake_case) e converte para os nomes usados na tela,
 * devolvendo só os campos públicos. Resposta fora do contrato vira erro de servidor (502).
 */
export function normalizarConsulta(dados: unknown): ConsultaPublica {
  if (typeof dados !== 'object' || dados === null || Array.isArray(dados))
    throw respostaInesperada();
  const bruto = dados as Record<string, unknown>;
  const estado = ESTADOS_PUBLICOS.find((candidato) => candidato === bruto.status);
  if (!estado) throw respostaInesperada();
  const acoes = normalizarAcoes(bruto)
  if (acoes) {
    if ((acoes.podeCorrigir && estado !== 'EM_ANALISE') ||
        (acoes.podePedirCancelamento && (
          ['CANCELADA', 'CONCLUIDA', 'NAO_ACOLHIDA'].includes(estado) ||
          acoes.pedidoCancelamento?.estado === 'PENDENTE' || acoes.pedidoCancelamento?.estado === 'ACEITO'
        ))) throw respostaAcoesInesperada()
    if (acoes.pedidoCancelamento?.estado === 'ACEITO' && estado !== 'CANCELADA') throw respostaAcoesInesperada()
    // Um pedido PENDENTE pode conviver com chamado encerrado: a equipe pode cancelar, concluir ou recusar
    // a solicitação por outro caminho antes de decidir o pedido (SCRUM-268).
  }
  return {
    ...(acoes && { acoes }),
    protocolo: textoObrigatorio(bruto.protocolo),
    estado,
    mensagemPublica: textoOpcional(bruto.mensagem_publica) ?? '',
    atualizadoEm: dataOpcional(bruto.atualizada_em),
    expiraEm: dataOpcional(bruto.consulta_disponivel_ate),
  };
}

export function normalizarComprovanteCriacao(dados: unknown): ComprovanteCriacaoExterna {
  if (typeof dados !== 'object' || dados === null || Array.isArray(dados))
    throw respostaInesperada();
  const bruto = dados as Record<string, unknown>;
  const status = ESTADOS_PUBLICOS.find((candidato) => candidato === bruto.status);
  if (!status) throw respostaInesperada();
  const registradaEm = dataOpcional(bruto.registrada_em);
  if (!registradaEm) throw respostaInesperada();
  return {
    origem: 'criacao',
    protocolo: textoObrigatorio(bruto.protocolo),
    credencial: textoObrigatorio(bruto.credencial),
    status,
    statusLabel: textoObrigatorio(bruto.status_label),
    registradaEm,
  };
}

export function normalizarComprovanteRecuperacao(dados: unknown): ComprovanteRecuperacaoExterna {
  if (typeof dados !== 'object' || dados === null || Array.isArray(dados))
    throw respostaInesperada();
  const bruto = dados as Record<string, unknown>;
  const emitidaEm = dataOpcional(bruto.emitida_em);
  if (!emitidaEm) throw respostaInesperada();
  return {
    origem: 'recuperacao',
    protocolo: textoObrigatorio(bruto.protocolo),
    credencial: textoObrigatorio(bruto.credencial),
    emitidaEm,
    recuperacaoExpiraEm: dataOpcional(bruto.recuperacao_expira_em),
  };
}

export function normalizarRecuperacaoAcesso(dados: unknown): ResultadoRecuperacaoAcessoExterna {
  if (typeof dados !== 'object' || dados === null || Array.isArray(dados)) {
    throw respostaInesperada();
  }
  const bruto = dados as Record<string, unknown>;
  const emitidaEm = dataOpcional(bruto.emitida_em);
  const versao = bruto.versao_credencial;
  const sequencia = bruto.sequencia;
  if (
    !emitidaEm ||
    typeof versao !== 'number' ||
    !Number.isSafeInteger(versao) ||
    versao < 1 ||
    typeof sequencia !== 'number' ||
    !Number.isSafeInteger(sequencia) ||
    sequencia < 2
  ) {
    throw respostaInesperada();
  }
  return {
    protocolo: textoObrigatorio(bruto.protocolo),
    credencial: textoObrigatorio(bruto.credencial),
    emitidaEm,
    versaoCredencial: versao,
    sequencia,
  };
}

export const solicitacaoExternaApi = {
  criar: async (
    payload: PayloadSolicitacaoExterna,
    opcoes: OpcoesCriacaoExterna,
  ): Promise<ComprovanteCriacaoExterna> => {
    const dados = await request<unknown>('POST', CAMINHO_CRIACAO, {
      body: payload,
      publicoComSessaoOpcional: true,
      signal: opcoes.signal,
      headers: {
        'Idempotency-Key': opcoes.chaveIdempotencia,
        'X-Prova-Tentativa': opcoes.provaTentativa,
      },
    });
    return normalizarComprovanteCriacao(dados);
  },

  recuperarComprovante: async (
    payload: PayloadSolicitacaoExterna,
    opcoes: OpcoesCriacaoExterna,
  ): Promise<ComprovanteRecuperacaoExterna> => {
    const { website_hp: _ignorado, ...payloadSemHoneypot } = payload;
    const dados = await request<unknown>('POST', CAMINHO_RECUPERACAO, {
      body: { payload: payloadSemHoneypot },
      publicoComSessaoOpcional: true,
      signal: opcoes.signal,
      headers: {
        'Idempotency-Key': opcoes.chaveIdempotencia,
        'X-Prova-Tentativa': opcoes.provaTentativa,
      },
    });
    return normalizarComprovanteRecuperacao(dados);
  },

  consultar: async (
    protocolo: string,
    credencial: string,
    signal?: AbortSignal,
  ): Promise<ConsultaPublica> => {
    // Mock só em desenvolvimento e só com `VITE_SOLICITACAO_EXTERNA_MOCK=true`. A condição fica escrita aqui,
    // sem função no meio, para o build de produção descartar este trecho e não incluir o mock no pacote.
    if (import.meta.env.DEV && import.meta.env.VITE_SOLICITACAO_EXTERNA_MOCK === 'true') {
      const { consultarMock } = await import('./solicitacaoExternaMock');
      return consultarMock(protocolo, credencial, signal);
    }
    const dados = await request<unknown>('POST', CAMINHO_CONSULTA, {
      body: { protocolo, credencial },
      publico: true,
      signal,
    });
    return normalizarConsulta(dados)
  },

  recuperarAcesso: async (
    codigoRecuperacao: string,
    contatoConfirmacao: string,
    signal?: AbortSignal,
  ): Promise<ResultadoRecuperacaoAcessoExterna> => {
    const dados = await request<unknown>('POST', CAMINHO_RECUPERACAO_ACESSO, {
      body: {
        codigo_recuperacao: codigoRecuperacao.trim(),
        contato_confirmacao: contatoConfirmacao.trim(),
      },
      publico: true,
      signal,
    });
    return normalizarRecuperacaoAcesso(dados);
  },
};
