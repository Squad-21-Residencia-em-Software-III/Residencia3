import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from 'node:crypto';
import {
  podeCorrigirSolicitacaoExterna,
  podePedirCancelamentoExterno,
} from './regrasCorrecaoExternaSvo';
import type { Knex } from 'knex';
import { db } from '../config/database';
import { env } from '../config/env';
import { PERFIS, type Perfil } from '../constants/perfis';
import { UNIDADES } from '../constants/unidades';
import { AppError } from '../errors/AppError';
import {
  acompanhamentoExternoSvoModel,
  type RegistroAcompanhamentoExternoRow,
} from '../models/acompanhamentoExternoSvoModel';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import { unidadeModel } from '../models/unidadeModel';
import { authService } from './authService';
import {
  LABELS_STATUS_PUBLICO_ACOMPANHAMENTO_SVO,
  chaveIdempotenciaCriacaoSchema,
  codigoRecuperacaoAcessoSchema,
  credencialExternaSvoSchema,
  protocoloExternoSvoSchema,
  provaTentativaCriacaoSchema,
  type EmitirRecuperacaoAcessoInput,
  type StatusPublicoAcompanhamentoSvo,
} from '../validators/acompanhamentoExternoSvoSchemas';

// Janela oficial de consulta publica apos encerramento operacional: 30 dias (SCRUM-250 / SCRUM-266)
export const JANELA_ACOMPANHAMENTO_APOS_ENCERRAMENTO_DIAS = 30;
export const JANELA_ACOMPANHAMENTO_APOS_ENCERRAMENTO_MS =
  JANELA_ACOMPANHAMENTO_APOS_ENCERRAMENTO_DIAS * 24 * 60 * 60 * 1000;

// Janela curta do envelope cifrado para recuperar resposta perdida em falha de rede (15 minutos)
export const JANELA_RECUPERACAO_TENTATIVA_MS = 15 * 60 * 1000;

// Janela curta do código assistido de recuperação de acesso (30 minutos, uso único, máx. 5 tentativas - SCRUM-322)
export const JANELA_CODIGO_RECUPERACAO_MS = 30 * 60 * 1000;
export const MAX_TENTATIVAS_CODIGO_RECUPERACAO = 5;
export const MAX_EMISSOES_RECUPERACAO_POR_HORA = 5;
export const JANELA_LIMITE_EMISSOES_MINUTOS = 60;

export const MENSAGEM_CREDENCIAL_EXTERNA_INVALIDA =
  'Não foi possível consultar a solicitação com os dados informados. Verifique o protocolo e a credencial secreta.';

export const MENSAGEM_RECUPERACAO_ACESSO_INVALIDA =
  'Não foi possível concluir a recuperação com os dados informados. Confira o código de recuperação e o contato cadastrado ou solicite um novo código ao atendimento da FSPH.';

const ALFABETO_PROTOCOLO = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const COMPRIMENTO_SUFIXO_PROTOCOLO = 12;
const BYTES_SEGREDO_CREDENCIAL = 32; // 256 bits de entropia -> 43 caracteres Base64URL

const MENSAGENS_PUBLICAS_PADRAO: Record<StatusPublicoAcompanhamentoSvo, string> = {
  RECEBIDA:
    'Sua solicitação foi recebida pelo portal e aguarda início da análise pelo SVO. O registro não representa confirmação imediata de atendimento.',
  EM_ANALISE:
    'Sua solicitação está em análise na triagem do SVO. Caso necessário, você ainda pode corrigir dados de contato ou localização.',
  CONFIRMADA:
    'Sua solicitação foi confirmada na triagem e aguarda programação operacional de atendimento.',
  EM_ANDAMENTO:
    'O atendimento da sua solicitação está em andamento pela operação do SVO.',
  CONCLUIDA:
    'O atendimento referente a esta solicitação foi concluído.',
  NAO_ACOLHIDA:
    'A solicitação foi analisada e não pôde ser acolhida pelo SVO.',
  CANCELADA:
    'A solicitação foi cancelada.',
};

// Digest falso fixo para comparacao em tempo constante quando o protocolo ou chave nao existe
const DIGEST_FICTICIO_ANTI_ENUMERACAO = createHash('sha256')
  .update('fsph-svo-anti-enumeracao-digest-constante')
  .digest('hex');

export interface DtoAcompanhamentoExternoSvo {
  protocolo: string;
  status: StatusPublicoAcompanhamentoSvo;
  status_label: string;
  mensagem_publica: string;
  registrada_em: string;
  atualizada_em: string;
  encerrada_em: string | null;
  consulta_disponivel_ate: string | null;
  versao_dados: number;
  versao: number;
  pode_corrigir: boolean;
  pode_pedir_cancelamento: boolean;

  pedido_cancelamento: {
    estado: 'PENDENTE' | 'ACEITO' | 'NEGADO';
    solicitado_em: string | null;
    resposta_publica: string | null;
  } | null;
  permite_editar_contato_local: boolean;
  permite_solicitar_cancelamento: boolean;
  cancelamento: {
    solicitado: boolean;
    status: 'PENDENTE' | 'ACEITO' | 'NEGADO' | null;
    solicitado_em: string | null;
    decidido_em: string | null;
    mensagem_decisao: string | null;
  };
}

export interface EmissaoCredencialExternaInput {
  solicitacaoId: number;
  protocolo?: string;
  chaveIdempotencia: string;
  payloadNormalizado: unknown;
  provaTentativa?: string | null;
  habilitarRecuperacao?: boolean;
  agora?: Date;
}

export interface EmissaoCredencialExternaResultado {
  solicitacaoId: number;
  protocolo: string;
  credencial: string;
  emitidaEm: string;
  recuperacaoExpiraEm: string | null;
}

export interface RecuperacaoTentativaInput {
  chaveIdempotencia: string;
  provaTentativa: string;
  payloadNormalizado: unknown;
  agora?: Date;
}

function obterSegredoCredencialPorVersao(versao: number): string | null {
  const config = env.credencialExternaSvo;
  if (versao === config.versaoAtual) {
    return config.segredoAtual;
  }
  return config.segredosAnteriores[versao] ?? null;
}

function normalizarObjetoCanonico(valor: unknown): unknown {
  if (Array.isArray(valor)) {
    return valor.map(normalizarObjetoCanonico);
  }
  if (valor !== null && typeof valor === 'object' && !(valor instanceof Date)) {
    const entradas = Object.entries(valor as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return Object.fromEntries(
      entradas.map(([k, v]) => [k, normalizarObjetoCanonico(v)])
    );
  }
  if (valor instanceof Date) {
    return valor.toISOString();
  }
  return valor;
}

export function calcularDigestPayloadCriacao(payload: unknown): string {
  const canonico = JSON.stringify(normalizarObjetoCanonico(payload ?? {}));
  return createHash('sha256').update(canonico, 'utf8').digest('hex');
}

export function calcularDigestCredencialExterna(
  credencial: string,
  algoritmo: 'SHA-256' | 'HMAC-SHA-256' = 'HMAC-SHA-256',
  versao: number = env.credencialExternaSvo.versaoAtual
): string {
  const limpa = credencial.trim();
  if (algoritmo === 'SHA-256') {
    return createHash('sha256').update(limpa, 'utf8').digest('hex');
  }
  const segredo = obterSegredoCredencialPorVersao(versao);
  if (!segredo) {
    return DIGEST_FICTICIO_ANTI_ENUMERACAO;
  }
  return createHmac('sha256', `${segredo}:svo-credencial-externa-v${versao}`)
    .update(limpa, 'utf8')
    .digest('hex');
}

export function calcularDigestProvaTentativa(
  chaveIdempotencia: string,
  provaTentativa: string,
  versao: number = env.credencialExternaSvo.versaoAtual
): string {
  const segredo = obterSegredoCredencialPorVersao(versao);
  if (!segredo) {
    return DIGEST_FICTICIO_ANTI_ENUMERACAO;
  }
  return createHmac('sha256', `${segredo}:svo-prova-tentativa-v${versao}`)
    .update(`${chaveIdempotencia.trim()}:${provaTentativa.trim()}`, 'utf8')
    .digest('hex');
}

export function compararDigestsTempoConstante(
  digestA: string,
  digestB: string
): boolean {
  const validoA = /^[0-9a-f]{64}$/i.test(digestA);
  const validoB = /^[0-9a-f]{64}$/i.test(digestB);
  const bufA = Buffer.from(
    validoA ? digestA.toLowerCase() : DIGEST_FICTICIO_ANTI_ENUMERACAO,
    'hex'
  );
  const bufB = Buffer.from(
    validoB ? digestB.toLowerCase() : DIGEST_FICTICIO_ANTI_ENUMERACAO,
    'hex'
  );
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB) && validoA && validoB;
}

function derivarChaveEnvelope(
  chaveIdempotencia: string,
  provaTentativa: string,
  payloadDigest: string,
  versao: number
): Buffer | null {
  const segredo = obterSegredoCredencialPorVersao(versao);
  if (!segredo) return null;
  return createHmac('sha256', `${segredo}:svo-envelope-tentativa-v${versao}`)
    .update(`${chaveIdempotencia}:${provaTentativa}:${payloadDigest}`, 'utf8')
    .digest();
}

export function cifrarEnvelopeRecuperacao(params: {
  credencial: string;
  protocolo: string;
  chaveIdempotencia: string;
  provaTentativa: string;
  payloadDigest: string;
  versaoChave?: number;
}): string {
  const versao = params.versaoChave ?? env.credencialExternaSvo.versaoAtual;
  const chave = derivarChaveEnvelope(
    params.chaveIdempotencia,
    params.provaTentativa,
    params.payloadDigest,
    versao
  );
  if (!chave) {
    throw new AppError(
      'Configuração de chave indisponível para emitir envelope de recuperação',
      500
    );
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', chave, iv);
  cipher.setAAD(Buffer.from(`${params.protocolo}:v${versao}`, 'utf8'));
  const textoClaro = JSON.stringify({
    protocolo: params.protocolo,
    credencial: params.credencial,
  });
  const cifrado = Buffer.concat([
    cipher.update(textoClaro, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return [
    `v${versao}`,
    iv.toString('base64url'),
    tag.toString('base64url'),
    cifrado.toString('base64url'),
  ].join('.');
}

export function decifrarEnvelopeRecuperacao(params: {
  envelope: string;
  protocolo: string;
  chaveIdempotencia: string;
  provaTentativa: string;
  payloadDigest: string;
  versaoChave: number;
}): { protocolo: string; credencial: string } | null {
  const partes = params.envelope.split('.');
  if (partes.length !== 4 || partes[0] !== `v${params.versaoChave}`) return null;
  try {
    const iv = Buffer.from(partes[1]!, 'base64url');
    const tag = Buffer.from(partes[2]!, 'base64url');
    const cifrado = Buffer.from(partes[3]!, 'base64url');
    if (iv.length !== 12 || tag.length !== 16 || cifrado.length === 0) {
      return null;
    }
    const chave = derivarChaveEnvelope(
      params.chaveIdempotencia,
      params.provaTentativa,
      params.payloadDigest,
      params.versaoChave
    );
    if (!chave) return null;
    const decipher = createDecipheriv('aes-256-gcm', chave, iv);
    decipher.setAAD(Buffer.from(`${params.protocolo}:v${params.versaoChave}`, 'utf8'));
    decipher.setAuthTag(tag);
    const decifrado = Buffer.concat([
      decipher.update(cifrado),
      decipher.final(),
    ]).toString('utf8');
    const obj = JSON.parse(decifrado) as {
      protocolo?: string;
      credencial?: string;
    };
    if (
      typeof obj.protocolo !== 'string' ||
      typeof obj.credencial !== 'string' ||
      obj.protocolo !== params.protocolo
    ) {
      return null;
    }
    return { protocolo: obj.protocolo, credencial: obj.credencial };
  } catch {
    return null;
  }
}

export function gerarProtocoloExternoSvo(agora = new Date()): string {
  const ano = String(agora.getUTCFullYear()).padStart(4, '0');
  const mes = String(agora.getUTCMonth() + 1).padStart(2, '0');
  const dia = String(agora.getUTCDate()).padStart(2, '0');
  let sufixo = '';
  for (let i = 0; i < COMPRIMENTO_SUFIXO_PROTOCOLO; i += 1) {
    sufixo += ALFABETO_PROTOCOLO[randomInt(ALFABETO_PROTOCOLO.length)];
  }
  return `SVO-${ano}${mes}${dia}-${sufixo}`;
}

export function gerarSegredoCredencialExterna(): string {
  return randomBytes(BYTES_SEGREDO_CREDENCIAL).toString('base64url');
}

export function gerarCodigoRecuperacaoAcesso(): string {
  const grupos: string[] = [];
  for (let g = 0; g < 5; g += 1) {
    let bloco = '';
    for (let i = 0; i < 4; i += 1) {
      bloco += ALFABETO_PROTOCOLO[randomInt(ALFABETO_PROTOCOLO.length)];
    }
    grupos.push(bloco);
  }
  return grupos.join('-');
}

export function calcularDigestCodigoRecuperacao(
  codigo: string,
  versao: number = env.credencialExternaSvo.versaoAtual
): string {
  const limpo = codigo.trim().toUpperCase();
  const segredo = obterSegredoCredencialPorVersao(versao);
  if (!segredo) {
    return DIGEST_FICTICIO_ANTI_ENUMERACAO;
  }
  return createHmac('sha256', `${segredo}:svo-recuperacao-codigo-v${versao}`)
    .update(limpo, 'utf8')
    .digest('hex');
}

function calcularDigestsCandidatosCodigoRecuperacao(codigo: string): string[] {
  const config = env.credencialExternaSvo;
  const versoes = new Set<number>([
    config.versaoAtual,
    ...Object.keys(config.segredosAnteriores)
      .map((v) => Number(v))
      .filter((v) => Number.isInteger(v) && v >= 1),
  ]);
  return [...versoes].map((versao) => calcularDigestCodigoRecuperacao(codigo, versao));
}

function hashValorNormalizado(valor: string): string {
  return createHash('sha256').update(valor, 'utf8').digest('hex');
}

function contatoConfereComCadastro(
  contatoInformado: string,
  emailCadastrado: string | null | undefined,
  telefoneCadastrado: string | null | undefined
): boolean {
  const limpo = contatoInformado.trim();
  const emailInformado = limpo.toLowerCase();
  const emailSalvo = (emailCadastrado ?? '').trim().toLowerCase();
  const emailIgual = compararDigestsTempoConstante(
    hashValorNormalizado(`email:${emailInformado}`),
    emailSalvo ? hashValorNormalizado(`email:${emailSalvo}`) : DIGEST_FICTICIO_ANTI_ENUMERACAO
  );
  const formatoEmail = emailInformado.includes('@') && !/\s/.test(emailInformado);

  const telefoneFormato = !limpo.includes('@') && /^[0-9+() .-]+$/.test(limpo);
  const digitosInformados = limpo.replace(/\D/g, '');
  const digitosSalvos = (telefoneCadastrado ?? '').replace(/\D/g, '');
  const telefoneIgual = compararDigestsTempoConstante(
    hashValorNormalizado(`tel:${digitosInformados}`),
    digitosSalvos.length >= 8
      ? hashValorNormalizado(`tel:${digitosSalvos}`)
      : DIGEST_FICTICIO_ANTI_ENUMERACAO
  );

  const bateEmail = formatoEmail && emailSalvo.length >= 5 && emailIgual;
  const bateTelefone =
    telefoneFormato &&
    digitosInformados.length >= 8 &&
    digitosInformados.length <= 15 &&
    digitosSalvos.length >= 8 &&
    telefoneIgual;

  return bateEmail || bateTelefone;
}

function erroRecuperacaoAcessoInvalida(): AppError {
  return new AppError(
    MENSAGEM_RECUPERACAO_ACESSO_INVALIDA,
    401,
    'RECUPERACAO_ACESSO_INVALIDA'
  );
}

function dentroDaJanelaPublica(
  status: RegistroAcompanhamentoExternoRow['status_solicitacao'],
  encerradoOperacionalEm: Date | string | null,
  consultaPublicaExpiraEm: Date | string | null,
  referencia: Date
): boolean {
  const terminal = ['CONCLUIDA', 'RECUSADA', 'CANCELADA'].includes(status);
  const encerrado = paraDataValida(encerradoOperacionalEm);
  const limite = paraDataValida(consultaPublicaExpiraEm);
  if (terminal && (!encerrado || !limite)) {
    return false;
  }
  if (limite && referencia.getTime() >= limite.getTime()) {
    return false;
  }
  return true;
}

export function mapearStatusPublicoAcompanhamentoSvo(
  registro: Pick<
    RegistroAcompanhamentoExternoRow,
    | 'status_solicitacao'
    | 'ordem_status'
    | 'analise_iniciada_em'
    | 'motivo_recusa_publico'
    | 'cancelamento_status'
    | 'cancelamento_mensagem_publica'
  >
): {
  status: StatusPublicoAcompanhamentoSvo;
  status_label: string;
  mensagem_publica: string;
} {
  let status: StatusPublicoAcompanhamentoSvo;

  switch (registro.status_solicitacao) {
    case 'EM_TRIAGEM':
      // Recebida: ainda nao houve inicio verificavel de analise pela triagem.
      // Em analise: somente quando analise_iniciada_em foi registrada pelo atendimento.
      status = registro.analise_iniciada_em ? 'EM_ANALISE' : 'RECEBIDA';
      break;
    case 'CONFIRMADA':
    case 'EM_ANDAMENTO':
      // Programacao/alocacao de recursos nao inicia efetivamente o atendimento externo.
      // Apenas saida efetiva / deslocamento ou chegada ao local caracteriza EM_ANDAMENTO.
      status =
        registro.ordem_status &&
        ['EM_DESLOCAMENTO', 'NO_LOCAL'].includes(registro.ordem_status)
          ? 'EM_ANDAMENTO'
          : 'CONFIRMADA';
      break;
    case 'CONCLUIDA':
      status = 'CONCLUIDA';
      break;
    case 'RECUSADA':
      status = 'NAO_ACOLHIDA';
      break;
    case 'CANCELADA':
      status = 'CANCELADA';
      break;
    default:
      status = 'RECEBIDA';
  }

  let mensagemPublica = MENSAGENS_PUBLICAS_PADRAO[status];

  if (status === 'NAO_ACOLHIDA') {
    const motivoPublico = registro.motivo_recusa_publico?.trim();
    if (motivoPublico) {
      mensagemPublica = `A solicitação foi analisada e não pôde ser acolhida pelo SVO. Orientação: ${motivoPublico}`;
    }
  } else if (status === 'CANCELADA') {
    const msgCancelamento = registro.cancelamento_mensagem_publica?.trim();
    if (msgCancelamento) {
      mensagemPublica = `A solicitação foi cancelada. Observação: ${msgCancelamento}`;
    }
  } else if (registro.cancelamento_status === 'PENDENTE') {
    mensagemPublica = `${mensagemPublica} Há um pedido de cancelamento registrado aguardando decisão do gestor do SVO.`;
  } else if (registro.cancelamento_status === 'NEGADO') {
    const msgNegada = registro.cancelamento_mensagem_publica?.trim();
    mensagemPublica = msgNegada
      ? `${mensagemPublica} O pedido de cancelamento anterior não foi aprovado: ${msgNegada}`
      : `${mensagemPublica} O pedido de cancelamento anterior não pôde ser aprovado conforme análise operacional.`;
  }

  return {
    status,
    status_label: LABELS_STATUS_PUBLICO_ACOMPANHAMENTO_SVO[status],
    mensagem_publica: mensagemPublica,
  };
}

function paraDataValida(data: Date | string | null | undefined): Date | null {
  if (!data) return null;
  const d = data instanceof Date ? data : new Date(data);
  return Number.isFinite(d.getTime()) ? d : null;
}

function paraIso(data: Date | string | null | undefined): string | null {
  return paraDataValida(data)?.toISOString() ?? null;
}

function resolverUltimaAtualizacaoPublica(
  registro: RegistroAcompanhamentoExternoRow
): Date {
  const candidatas = [
    registro.criado_em,
    registro.analise_iniciada_em,
    registro.confirmado_em,
    registro.ordem_saida_em,
    registro.ordem_conclusao_em,
    registro.cancelamento_solicitado_em,
    registro.cancelamento_decidido_em,
    registro.encerrado_operacional_em,
    registro.atualizado_em_dados,
  ]
    .map(paraDataValida)
    .filter((d): d is Date => d !== null);

  if (candidatas.length === 0) {
    return new Date(0);
  }
  const maiorMs = Math.max(...candidatas.map((d) => d.getTime()));
  return new Date(maiorMs);
}

function resolverMomentoEncerramento(
  registro: RegistroAcompanhamentoExternoRow
): Date | null {
  return paraDataValida(registro.encerrado_operacional_em);
}

function resolverLimiteConsultaPublica(
  registro: RegistroAcompanhamentoExternoRow
): Date | null {
  return paraDataValida(registro.consulta_publica_expira_em);
}

function erroCredencialInvalida(): AppError {
  return new AppError(
    MENSAGEM_CREDENCIAL_EXTERNA_INVALIDA,
    401,
    'CREDENCIAL_EXTERNA_INVALIDA'
  );
}

function codigoErroBanco(erro: unknown): string | undefined {
  if (erro && typeof erro === 'object' && 'code' in erro) {
    const code = (erro as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

export const acompanhamentoExternoSvoService = {
  /**
   * Emite atomicamente a credencial secreta de acompanhamento externo dentro da mesma
   * transacao da criacao da solicitacao externa (SCRUM-264 / SCRUM-266).
   * - Exige solicitacao existente com canal_origem = 'EXTERNA' (bloqueada FOR UPDATE).
   * - Confere consistencia estrita com o protocolo ja persistido.
   * - Armazena envelope AES-256-GCM em solicitacoes_svo_recuperacoes_tentativa quando provaTentativa for fornecida.
   */
  async emitirCredencialNaTransacao(
    trx: Knex.Transaction,
    input: EmissaoCredencialExternaInput
  ): Promise<EmissaoCredencialExternaResultado> {
    if (!trx.isTransaction) {
      throw new Error(
        'emitirCredencialNaTransacao exige a transação da solicitação externa SVO'
      );
    }

    const agora = input.agora ?? new Date();
    const chaveValidada = chaveIdempotenciaCriacaoSchema.safeParse(
      input.chaveIdempotencia ?? ''
    );
    if (!chaveValidada.success || input.payloadNormalizado === undefined) {
      throw new AppError(
        'A chave de idempotência válida e o payload normalizado da solicitação são obrigatórios',
        400
      );
    }
    const chaveIdempotencia = chaveValidada.data;

    const provaBruta = input.provaTentativa?.trim() || null;
    if (input.habilitarRecuperacao && !provaBruta) {
      throw new AppError(
        'A recuperação autenticada da tentativa exige prova de posse de alta entropia',
        400
      );
    }
    let provaTentativa: string | null = null;
    if (provaBruta !== null) {
      const provaValidada = provaTentativaCriacaoSchema.safeParse(provaBruta);
      if (!provaValidada.success) {
        throw new AppError(
          'A prova de posse da tentativa não atende ao formato mínimo de entropia',
          400
        );
      }
      provaTentativa = provaValidada.data;
    }

    const solicitacao = await trx('solicitacoes_svo')
      .where({ id: input.solicitacaoId })
      .forUpdate()
      .first<{
        id: number;
        canal_origem: 'INTERNA' | 'EXTERNA';
        protocolo: string | null;
      }>('id', 'canal_origem', 'protocolo');

    if (!solicitacao) {
      throw new AppError('Solicitação SVO não encontrada para emissão de credencial', 404);
    }
    if (solicitacao.canal_origem !== 'EXTERNA') {
      throw new AppError(
        'Somente solicitações externas SVO podem receber credencial pública',
        409,
        'CANAL_INCOMPATIVEL'
      );
    }

    let protocoloInformado: string | undefined;
    if (input.protocolo !== undefined) {
      const protocoloValidado = protocoloExternoSvoSchema.safeParse(input.protocolo);
      if (!protocoloValidado.success) {
        throw new AppError('Protocolo externo inválido para emissão de credencial', 400);
      }
      protocoloInformado = protocoloValidado.data;
    }

    let protocolo: string;
    if (solicitacao.protocolo) {
      if (protocoloInformado && solicitacao.protocolo !== protocoloInformado) {
        throw new AppError(
          'O protocolo informado diverge do protocolo registrado para esta solicitação externa',
          409,
          'PROTOCOLO_DIVERGENTE'
        );
      }
      protocolo = solicitacao.protocolo;
    } else {
      protocolo = protocoloInformado ?? gerarProtocoloExternoSvo(agora);
      await trx('solicitacoes_svo')
        .where({ id: input.solicitacaoId })
        .update({ protocolo });
    }

    const versaoAtual = env.credencialExternaSvo.versaoAtual;
    if (!obterSegredoCredencialPorVersao(versaoAtual)) {
      throw new AppError(
        'Configuração de chave indisponível para emitir credencial externa',
        500
      );
    }
    const payloadDigest = calcularDigestPayloadCriacao(input.payloadNormalizado);
    const provaDigest = provaTentativa
      ? calcularDigestProvaTentativa(chaveIdempotencia, provaTentativa, versaoAtual)
      : null;

    const credencial = gerarSegredoCredencialExterna();
    const segredoDigest = calcularDigestCredencialExterna(
      credencial,
      'HMAC-SHA-256',
      versaoAtual
    );

    let emitidaEm: Date;
    try {
      const emitida = await acompanhamentoExternoSvoModel.inserirCredencial(
        {
          solicitacao_id: input.solicitacaoId,
          segredo_digest: segredoDigest,
          algoritmo_digest: 'HMAC-SHA-256',
          versao_credencial: versaoAtual,
          chave_idempotencia_criacao: chaveIdempotencia,
          payload_criacao_digest: payloadDigest,
          prova_tentativa_digest: provaDigest,
        },
        trx
      );
      emitidaEm = new Date(emitida.emitida_em);
    } catch (erro) {
      if (codigoErroBanco(erro) === '23505') {
        throw new AppError(
          'Chave de idempotência ou credencial já registrada para outra solicitação',
          409,
          'CONFLITO_IDEMPOTENCIA'
        );
      }
      throw erro;
    }

    let recuperacaoExpiraEm: Date | null = null;
    if (provaTentativa) {
      recuperacaoExpiraEm = new Date(
        emitidaEm.getTime() + JANELA_RECUPERACAO_TENTATIVA_MS
      );
      const envelopeCifrado = cifrarEnvelopeRecuperacao({
        credencial,
        protocolo,
        chaveIdempotencia,
        provaTentativa,
        payloadDigest,
        versaoChave: versaoAtual,
      });

      await acompanhamentoExternoSvoModel.inserirRecuperacaoTentativa(
        {
          solicitacao_id: input.solicitacaoId,
          envelope_cifrado: envelopeCifrado,
          versao_chave: versaoAtual,
          criado_em: emitidaEm,
          expira_em: recuperacaoExpiraEm,
        },
        trx
      );
    }

    return {
      solicitacaoId: input.solicitacaoId,
      protocolo,
      credencial,
      emitidaEm: emitidaEm.toISOString(),
      recuperacaoExpiraEm: recuperacaoExpiraEm
        ? recuperacaoExpiraEm.toISOString()
        : null,
    };
  },

  /**
   * Recupera o protocolo e a credencial secreta de uma tentativa de criacao cuja resposta
   * HTTP foi interrompida apos o commit (SCRUM-264 / SCRUM-266).
   * - Exige chave_idempotencia + prova_tentativa de alta entropia + payload normalizado.
   * - Se a chave foi reutilizada com payload divergente -> 409 CONFLITO_IDEMPOTENCIA.
   * - Se a prova nao confere, a credencial foi revogada ou a janela expirou -> 401 uniforme.
   */
  async recuperarComprovanteTentativa(
    input: RecuperacaoTentativaInput,
    conexao: Knex = db
  ): Promise<EmissaoCredencialExternaResultado> {
    if (!conexao.isTransaction) {
      return conexao.transaction((trx) => this.recuperarComprovanteTentativa(input, trx));
    }
    const chaveValidada = chaveIdempotenciaCriacaoSchema.safeParse(
      input.chaveIdempotencia
    );
    const provaValidada = provaTentativaCriacaoSchema.safeParse(
      input.provaTentativa
    );

    if (input.payloadNormalizado === undefined) {
      throw new AppError(
        'O payload normalizado é obrigatório para recuperação autenticada da tentativa',
        400
      );
    }

    if (!chaveValidada.success || !provaValidada.success) {
      compararDigestsTempoConstante(
        DIGEST_FICTICIO_ANTI_ENUMERACAO,
        DIGEST_FICTICIO_ANTI_ENUMERACAO
      );
      throw erroCredencialInvalida();
    }

    const chave = chaveValidada.data;
    const prova = provaValidada.data;

    const tentativa =
      await acompanhamentoExternoSvoModel.buscarTentativaPorChaveIdempotencia(
        chave,
        conexao
      );

    const versao = tentativa?.versao_credencial ?? env.credencialExternaSvo.versaoAtual;
    const provaDigestCalculado = calcularDigestProvaTentativa(chave, prova, versao);

    if (!tentativa || !tentativa.protocolo || tentativa.canal_origem !== 'EXTERNA') {
      compararDigestsTempoConstante(
        provaDigestCalculado,
        DIGEST_FICTICIO_ANTI_ENUMERACAO
      );
      throw erroCredencialInvalida();
    }

    const provaConfere =
      tentativa.prova_tentativa_digest !== null &&
      compararDigestsTempoConstante(
        provaDigestCalculado,
        tentativa.prova_tentativa_digest
      );

    if (
      !provaConfere ||
      !obterSegredoCredencialPorVersao(versao) ||
      tentativa.revogada_em !== null ||
      tentativa.recuperacao_descartada_em !== null ||
      !tentativa.envelope_cifrado ||
      !tentativa.recuperacao_expira_em
    ) {
      throw erroCredencialInvalida();
    }

    const expiraEm = paraDataValida(tentativa.recuperacao_expira_em);
    const agora = input.agora ?? tentativa.verificada_em;
    if (!expiraEm || !paraDataValida(agora) || new Date(agora).getTime() >= expiraEm.getTime()) {
      throw erroCredencialInvalida();
    }

    const versaoChaveEnvelope = tentativa.versao_chave ?? tentativa.versao_credencial;
    const decifrado = decifrarEnvelopeRecuperacao({
      envelope: tentativa.envelope_cifrado,
      protocolo: tentativa.protocolo,
      chaveIdempotencia: chave,
      provaTentativa: prova,
      payloadDigest: tentativa.payload_criacao_digest,
      versaoChave: versaoChaveEnvelope,
    });

    if (!decifrado) {
      throw erroCredencialInvalida();
    }

    const digestCalculado = calcularDigestCredencialExterna(
      decifrado.credencial,
      tentativa.algoritmo_digest,
      tentativa.versao_credencial
    );
    if (!compararDigestsTempoConstante(digestCalculado, tentativa.segredo_digest)) {
      throw erroCredencialInvalida();
    }

    const payloadDigestAtual = calcularDigestPayloadCriacao(
      input.payloadNormalizado
    );
    if (
      !compararDigestsTempoConstante(
        payloadDigestAtual,
        tentativa.payload_criacao_digest
      )
    ) {
      throw new AppError(
        'Esta chave de tentativa já foi utilizada com dados diferentes.',
        409,
        'CONFLITO_IDEMPOTENCIA'
      );
    }

    return {
      solicitacaoId: tentativa.solicitacao_id,
      protocolo: decifrado.protocolo,
      credencial: decifrado.credencial,
      emitidaEm: new Date(tentativa.emitida_em).toISOString(),
      recuperacaoExpiraEm: expiraEm.toISOString(),
    };
  },

  /**
   * Valida o par (protocolo, credencial secreta) em tempo constante e confirma atomicamente
   * no banco que nao houve revogacao ou expiracao concorrente antes de registrar o acesso.
   */
  async autenticarEObterRegistro(
    protocoloBruto: string,
    credencialBruta: string,
    opcoes?: { agora?: Date; conexao?: Knex; registrarAcesso?: boolean }
  ): Promise<{
    registro: RegistroAcompanhamentoExternoRow;
    encerradoEm: Date | null;
    consultaDisponivelAte: Date | null;
  }> {
    const agora = opcoes?.agora;
    const conexao = opcoes?.conexao ?? db;

    const validacaoProtocolo = protocoloExternoSvoSchema.safeParse(protocoloBruto);
    const validacaoCredencial = credencialExternaSvoSchema.safeParse(credencialBruta);

    if (!validacaoProtocolo.success || !validacaoCredencial.success) {
      const digestDummy = calcularDigestCredencialExterna(
        credencialBruta || 'credencial-invalida',
        'HMAC-SHA-256'
      );
      compararDigestsTempoConstante(digestDummy, DIGEST_FICTICIO_ANTI_ENUMERACAO);
      throw erroCredencialInvalida();
    }

    const protocolo = validacaoProtocolo.data;
    const credencial = validacaoCredencial.data;

    const registro = await acompanhamentoExternoSvoModel.buscarPorProtocolo(
      protocolo,
      conexao
    );

    const algoritmo = registro?.algoritmo_digest ?? 'HMAC-SHA-256';
    const versao = registro?.versao_credencial ?? env.credencialExternaSvo.versaoAtual;
    const digestInformado = calcularDigestCredencialExterna(
      credencial,
      algoritmo,
      versao
    );
    const digestEsperado =
      registro?.segredo_digest ?? DIGEST_FICTICIO_ANTI_ENUMERACAO;

    const credencialConfere = compararDigestsTempoConstante(
      digestInformado,
      digestEsperado
    );

    if (!registro || !credencialConfere || registro.revogada_em !== null ||
        (algoritmo !== 'SHA-256' && !obterSegredoCredencialPorVersao(versao))) {
      throw erroCredencialInvalida();
    }

    const encerradoEm = resolverMomentoEncerramento(registro);
    const consultaDisponivelAte = resolverLimiteConsultaPublica(registro);

    const terminal = ['CONCLUIDA', 'RECUSADA', 'CANCELADA'].includes(registro.status_solicitacao);
    if ((terminal && (!encerradoEm || !consultaDisponivelAte)) ||
        (agora && consultaDisponivelAte && agora >= consultaDisponivelAte)) {
      throw erroCredencialInvalida();
    }

    if (opcoes?.registrarAcesso === false && !conexao.isTransaction) {
      throw new Error('A autorização sem registro de acesso exige a transação da operação');
    }
    if (opcoes?.registrarAcesso === false) {
      const autorizada =
        registro.credencial_rotacionada_id != null
          ? await acompanhamentoExternoSvoModel.bloquearCredencialAtiva(
              registro.solicitacao_id,
              agora,
              conexao,
              registro.credencial_rotacionada_id
            )
          : await acompanhamentoExternoSvoModel.bloquearCredencialAtiva(
              registro.solicitacao_id,
              agora,
              conexao
            );
      if (!autorizada) throw erroCredencialInvalida();
    } else {
      const acessoAutorizado =
        registro.credencial_rotacionada_id != null
          ? await acompanhamentoExternoSvoModel.registrarAcessoValidoSeAutorizado(
              registro.solicitacao_id,
              agora,
              conexao,
              registro.credencial_rotacionada_id
            )
          : await acompanhamentoExternoSvoModel.registrarAcessoValidoSeAutorizado(
              registro.solicitacao_id,
              agora,
              conexao
            );
      if (!acessoAutorizado) {
        throw erroCredencialInvalida();
      }
    }

    return { registro, encerradoEm, consultaDisponivelAte };
  },

  /**
   * Consulta o andamento publico da solicitacao externa usando allowlist estrita (DTO minimo).
   * Nunca retorna equipe, motorista, veiculo, placa, GPS, justificativa interna ou PII desnecessaria.
   */
  async consultarAcompanhamentoPublico(
    protocoloBruto: string,
    credencialBruta: string,
    opcoes?: { agora?: Date; conexao?: Knex }
  ): Promise<DtoAcompanhamentoExternoSvo> {
    const { registro, encerradoEm, consultaDisponivelAte } =
      await this.autenticarEObterRegistro(protocoloBruto, credencialBruta, opcoes);

    const mapeado = mapearStatusPublicoAcompanhamentoSvo(registro);
    const podeCorrigir =
      podeCorrigirSolicitacaoExterna(registro);
    const podePedirCancelamento = podePedirCancelamentoExterno(registro);

    return {
      protocolo: registro.protocolo!,
      status: mapeado.status,
      status_label: mapeado.status_label,
      mensagem_publica: mapeado.mensagem_publica,
      registrada_em: paraIso(registro.criado_em)!,
      atualizada_em: resolverUltimaAtualizacaoPublica(registro).toISOString(),
      encerrada_em: paraIso(encerradoEm),
      consulta_disponivel_ate: paraIso(consultaDisponivelAte),
      versao_dados: registro.versao_dados,
      versao: registro.versao_dados,

      permite_editar_contato_local: podeCorrigir,
      pode_corrigir: podeCorrigir,

      pode_pedir_cancelamento: podePedirCancelamento,

      pedido_cancelamento: registro.cancelamento_status
        ? {
            estado: registro.cancelamento_status,
            solicitado_em: paraIso(
              registro.cancelamento_solicitado_em,
            ),
            resposta_publica:
              registro.cancelamento_mensagem_publica?.trim() || null,
          }
        : null,
      permite_solicitar_cancelamento: podePedirCancelamento,
      cancelamento: {
        solicitado: registro.cancelamento_status !== null,
        status: registro.cancelamento_status,
        solicitado_em: paraIso(registro.cancelamento_solicitado_em),
        decidido_em: paraIso(registro.cancelamento_decidido_em),
        mensagem_decisao: registro.cancelamento_mensagem_publica?.trim() || null,
      },
    };
  },

  /**
   * Revalida dentro da mesma transação (ordem canônica usuarios FOR SHARE -> gestores_unidades FOR SHARE)
   * que a conta, o perfil, a sessão e a associação à unidade SVO seguem vigentes até o commit.
   */
  async revalidarAutoridadeAtendenteSvo(
    trx: Knex.Transaction,
    autor: { id: number; perfil: Perfil; tokenOperacional?: string }
  ): Promise<void> {
    if (autor.tokenOperacional) {
      await trx('usuarios').where({ id: autor.id }).forShare().first('id');
      const atual = await authService.usuarioDoToken(autor.tokenOperacional, trx);
      if (
        atual.id !== autor.id ||
        (atual.perfil !== PERFIS.ADMINISTRADOR && atual.perfil !== PERFIS.GESTOR_SVO)
      ) {
        throw new AppError(
          'Você não tem permissão para executar esta operação externa SVO',
          403
        );
      }
      if (
        atual.perfil === PERFIS.GESTOR_SVO &&
        !(await unidadeModel.estaAssociadoPorNome(UNIDADES.SVO, atual.id, trx, true))
      ) {
        throw new AppError('Você não está associado à unidade SVO', 403);
      }
      return;
    }

    if (
      autor.perfil !== PERFIS.ADMINISTRADOR &&
      autor.perfil !== PERFIS.GESTOR_SVO
    ) {
      throw new AppError(
        'Você não tem permissão para executar esta operação externa SVO',
        403
      );
    }
    if (
      autor.perfil === PERFIS.GESTOR_SVO &&
      !(await unidadeModel.estaAssociadoPorNome(UNIDADES.SVO, autor.id, trx, true))
    ) {
      throw new AppError('Você não está associado à unidade SVO', 403);
    }
  },

  /**
   * Revoga explicitamente a credencial externa de uma solicitacao SVO (uso interno por GESTOR_SVO ou ADMINISTRADOR).
   */
  async revogarCredencial(
    solicitacaoId: number,
    motivo: string,
    autor: { id: number; perfil: Perfil; tokenOperacional?: string }
  ): Promise<{ solicitacao_id: number; revogada_em: string }> {
    if (
      autor.perfil !== PERFIS.ADMINISTRADOR &&
      autor.perfil !== PERFIS.GESTOR_SVO
    ) {
      throw new AppError(
        'Você não tem permissão para revogar credenciais externas SVO',
        403
      );
    }

    return db.transaction(async (trx) => {
      await this.revalidarAutoridadeAtendenteSvo(trx, autor);

      const revogada = await acompanhamentoExternoSvoModel.revogarCredencial(
        solicitacaoId,
        motivo.trim(),
        undefined,
        trx
      );
      if (!revogada) {
        throw new AppError(
          'Credencial externa não encontrada para esta solicitação SVO',
          404
        );
      }

      if (revogada.alterada) await auditoriaModel.registrar(
        {
          usuario_id: autor.id,
          acao: `REVOGOU_CREDENCIAL_EXTERNA_SVO solicitacao_id=${solicitacaoId}`,
          modulo: MODULOS_AUDITORIA.SOLICITACOES_SVO,
        },
        trx
      );

      return {
        solicitacao_id: solicitacaoId,
        revogada_em: new Date(revogada.revogada_em!).toISOString(),
      };
    });
  },

  /**
   * Emite código de recuperação de uso único (30 min, máx. 5 tentativas) após verificação
   * presencial/institucional de identidade por atendente autorizado (SCRUM-322).
   * Não recupera segredo antigo em texto puro e nunca grava código ou PII em auditoria/logs.
   */
  async emitirCodigoRecuperacaoAssistida(
    solicitacaoId: number,
    input: EmitirRecuperacaoAcessoInput,
    autor: { id: number; perfil: Perfil; tokenOperacional?: string },
    opcoes?: { agora?: Date }
  ): Promise<{
    solicitacao_id: number;
    protocolo: string;
    codigo_recuperacao: string;
    canal_verificacao: EmitirRecuperacaoAcessoInput['canal_verificacao'];
    emitido_em: string;
    expira_em: string;
  }> {
    if (
      autor.perfil !== PERFIS.ADMINISTRADOR &&
      autor.perfil !== PERFIS.GESTOR_SVO
    ) {
      throw new AppError(
        'Você não tem permissão para emitir códigos de recuperação externa SVO',
        403
      );
    }

    return db.transaction(async (trx) => {
      await this.revalidarAutoridadeAtendenteSvo(trx, autor);

      const elegibilidade =
        await acompanhamentoExternoSvoModel.buscarDadosElegibilidadeRecuperacao(
          solicitacaoId,
          trx
        );
      if (!elegibilidade || elegibilidade.canal_origem !== 'EXTERNA' || !elegibilidade.protocolo) {
        throw new AppError('Solicitação externa SVO não encontrada', 404);
      }

      if (elegibilidade.anonimizado_em !== null || elegibilidade.expurgado_em !== null) {
        throw new AppError(
          'Solicitação externa indisponível após o ciclo de retenção de dados.',
          404,
          'SOLICITACAO_RETIDA'
        );
      }

      if (elegibilidade.credencial_revogada_administrativamente) {
        throw new AppError(
          'O acesso externo desta solicitação foi revogado administrativamente e não pode ser restabelecido pela recuperação ordinária.',
          409,
          'CREDENCIAL_EXTERNA_REVOGADA'
        );
      }

      const referencia = opcoes?.agora ?? paraDataValida(elegibilidade.verificada_em) ?? new Date();
      if (
        !dentroDaJanelaPublica(
          elegibilidade.status_solicitacao,
          elegibilidade.encerrado_operacional_em,
          elegibilidade.consulta_publica_expira_em,
          referencia
        )
      ) {
        throw new AppError(
          'O prazo de acompanhamento público desta solicitação já foi encerrado.',
          409,
          'PRAZO_ACOMPANHAMENTO_ENCERRADO'
        );
      }

      const emissoesRecentes =
        await acompanhamentoExternoSvoModel.contarEmissoesRecentesRecuperacao(
          solicitacaoId,
          JANELA_LIMITE_EMISSOES_MINUTOS,
          referencia,
          trx
        );
      if (emissoesRecentes >= MAX_EMISSOES_RECUPERACAO_POR_HORA) {
        throw new AppError(
          'Limite de emissões de código de recuperação atingido para esta solicitação. Aguarde antes de emitir novamente.',
          429,
          'LIMITE_EMISSOES_RECUPERACAO_ATINGIDO'
        );
      }

      const versaoChave = env.credencialExternaSvo.versaoAtual;
      if (!obterSegredoCredencialPorVersao(versaoChave)) {
        throw new AppError(
          'Configuração de chave indisponível para emitir código de recuperação',
          500
        );
      }

      await acompanhamentoExternoSvoModel.cancelarRecuperacoesAtivas(
        solicitacaoId,
        'SUBSTITUIDO_POR_NOVA_EMISSAO',
        opcoes?.agora,
        trx
      );

      const codigoRecuperacao = gerarCodigoRecuperacaoAcesso();
      const codigoDigest = calcularDigestCodigoRecuperacao(codigoRecuperacao, versaoChave);
      const emitidoEm = referencia;
      const expiraEm = new Date(emitidoEm.getTime() + JANELA_CODIGO_RECUPERACAO_MS);

      const emitida = await acompanhamentoExternoSvoModel.inserirRecuperacaoAcesso(
        {
          solicitacao_id: solicitacaoId,
          codigo_digest: codigoDigest,
          versao_chave: versaoChave,
          canal_verificacao: input.canal_verificacao,
          motivo: input.motivo.trim(),
          emitido_por: autor.id,
          emitido_em: emitidoEm,
          expira_em: expiraEm,
        },
        trx
      );

      await auditoriaModel.registrar(
        {
          usuario_id: autor.id,
          acao: `EMITIU_CODIGO_RECUPERACAO_SVO_EXTERNO solicitacao_id=${solicitacaoId} canal=${input.canal_verificacao}`,
          modulo: MODULOS_AUDITORIA.SOLICITACOES_SVO,
        },
        trx
      );

      return {
        solicitacao_id: solicitacaoId,
        protocolo: elegibilidade.protocolo,
        codigo_recuperacao: codigoRecuperacao,
        canal_verificacao: emitida.canal_verificacao,
        emitido_em: new Date(emitida.emitido_em).toISOString(),
        expira_em: new Date(emitida.expira_em).toISOString(),
      };
    });
  },

  /**
   * Conclui a recuperação pública de acesso (SCRUM-322):
   * - Exige código de uso único válido + confirmação do contato cadastrado (e-mail ou telefone).
   * - Protege contra enumeração, expiração, reuso, excesso de tentativas e concorrência.
   * - Emite nova credencial secreta (256 bits) e revoga a credencial anterior na mesma transação.
   * - Retorna protocolo + nova credencial uma única vez; nunca grava segredo nem contato em auditoria/logs.
   */
  async concluirRecuperacaoAcesso(
    codigoBruto: string,
    contatoConfirmacao: string,
    opcoes?: { agora?: Date }
  ): Promise<{
    protocolo: string;
    credencial: string;
    emitida_em: string;
    versao_credencial: number;
    sequencia: number;
  }> {
    const validacaoCodigo = codigoRecuperacaoAcessoSchema.safeParse(codigoBruto);
    const contatoLimpo = typeof contatoConfirmacao === 'string' ? contatoConfirmacao.trim() : '';
    const contatoValido =
      contatoLimpo.length >= 5 &&
      contatoLimpo.length <= 255 &&
      !/[\u0000-\u001f\u007f]/.test(contatoLimpo);

    if (!validacaoCodigo.success || !contatoValido) {
      const digestDummy = calcularDigestCodigoRecuperacao(codigoBruto || 'codigo-invalido');
      compararDigestsTempoConstante(digestDummy, DIGEST_FICTICIO_ANTI_ENUMERACAO);
      contatoConfereComCadastro(contatoLimpo, null, null);
      throw erroRecuperacaoAcessoInvalida();
    }

    const codigo = validacaoCodigo.data;
    const digestsCandidatos = calcularDigestsCandidatosCodigoRecuperacao(codigo);

    const resultado = await db.transaction(async (trx) => {
      const recuperacao =
        await acompanhamentoExternoSvoModel.buscarRecuperacaoPorDigestsParaAtualizar(
          digestsCandidatos,
          trx
        );

      const digestEsperado = recuperacao?.codigo_digest ?? DIGEST_FICTICIO_ANTI_ENUMERACAO;
      const versaoChaveCodigo = recuperacao?.versao_chave ?? env.credencialExternaSvo.versaoAtual;
      const digestParaVersao = calcularDigestCodigoRecuperacao(
        codigo,
        versaoChaveCodigo
      );
      const chaveCodigoDisponivel = Boolean(obterSegredoCredencialPorVersao(versaoChaveCodigo));
      const codigoConfere =
        chaveCodigoDisponivel &&
        compararDigestsTempoConstante(digestParaVersao, digestEsperado);
      const contatoConfere = contatoConfereComCadastro(
        contatoLimpo,
        recuperacao?.email_solicitante,
        recuperacao?.telefone_solicitante
      );

      if (!recuperacao || !codigoConfere) {
        return { concluida: false as const };
      }

      const referencia = opcoes?.agora ?? paraDataValida(recuperacao.verificada_em) ?? new Date();
      const expiraEm = paraDataValida(recuperacao.expira_em);
      const ativa =
        recuperacao.usado_em === null &&
        recuperacao.cancelado_em === null &&
        recuperacao.tentativas_falhas < MAX_TENTATIVAS_CODIGO_RECUPERACAO &&
        expiraEm !== null &&
        referencia.getTime() < expiraEm.getTime();

      const elegivel =
        recuperacao.canal_origem === 'EXTERNA' &&
        Boolean(recuperacao.protocolo) &&
        recuperacao.anonimizado_em === null &&
        recuperacao.expurgado_em === null &&
        !recuperacao.credencial_revogada_administrativamente &&
        dentroDaJanelaPublica(
          recuperacao.status_solicitacao,
          recuperacao.encerrado_operacional_em,
          recuperacao.consulta_publica_expira_em,
          referencia
        );

      if (!ativa || !elegivel) {
        return { concluida: false as const };
      }

      if (!contatoConfere) {
        await acompanhamentoExternoSvoModel.registrarTentativaFalhaRecuperacao(
          recuperacao.id,
          MAX_TENTATIVAS_CODIGO_RECUPERACAO,
          opcoes?.agora,
          trx
        );
        return { concluida: false as const };
      }

      const novaCredencial = gerarSegredoCredencialExterna();
      const versaoCredencial = env.credencialExternaSvo.versaoAtual;
      if (!obterSegredoCredencialPorVersao(versaoCredencial)) {
        throw new AppError(
          'Configuração de chave indisponível para concluir rotação da credencial externa',
          500
        );
      }
      const segredoDigest = calcularDigestCredencialExterna(
        novaCredencial,
        'HMAC-SHA-256',
        versaoCredencial
      );

      const rotacionada =
        await acompanhamentoExternoSvoModel.concluirRecuperacaoERotacionarCredencial(
          {
            recuperacaoId: recuperacao.id,
            solicitacaoId: recuperacao.solicitacao_id,
            segredoDigest,
            algoritmoDigest: 'HMAC-SHA-256',
            versaoCredencial,
            limiteTentativas: MAX_TENTATIVAS_CODIGO_RECUPERACAO,
            agora: opcoes?.agora,
          },
          trx
        );

      if (!rotacionada) {
        return { concluida: false as const };
      }

      await auditoriaModel.registrar(
        {
          usuario_id: null,
          acao: `CONCLUIU_RECUPERACAO_ACESSO_SVO_EXTERNO solicitacao_id=${recuperacao.solicitacao_id} sequencia=${rotacionada.sequencia}`,
          modulo: MODULOS_AUDITORIA.SOLICITACOES_SVO,
        },
        trx
      );

      return {
        concluida: true as const,
        protocolo: recuperacao.protocolo!,
        credencial: novaCredencial,
        emitida_em: new Date(rotacionada.emitida_em).toISOString(),
        versao_credencial: rotacionada.versao_credencial,
        sequencia: rotacionada.sequencia,
      };
    });

    if (!resultado.concluida) {
      throw erroRecuperacaoAcessoInvalida();
    }

    return {
      protocolo: resultado.protocolo,
      credencial: resultado.credencial,
      emitida_em: resultado.emitida_em,
      versao_credencial: resultado.versao_credencial,
      sequencia: resultado.sequencia,
    };
  },
};
