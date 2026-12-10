export const CHAVE_CLIQUE_PUSH = 'fsph.push.aviso';
export const TIPO_MSG_SKIP_WAITING = 'SKIP_WAITING';
export const TIPO_MSG_PUSH_FOREGROUND = 'PUSH_EM_PRIMEIRO_PLANO';
export const TIPO_MSG_NAVEGAR_NOTIFICACAO = 'NAVEGAR_NOTIFICACAO';

export const ICONE_NOTIFICACAO_PADRAO = '/assets/pwa-192x192.png';
export const BADGE_NOTIFICACAO_PADRAO = '/assets/pwa-badge-72x72.png';

export type DisponibilidadePush = 'ativo' | 'desativado' | 'desconhecido';

export interface ResultadoConsultaDisponibilidadePush {
  status: DisponibilidadePush;
  tentarNovamenteEmMs?: number;
}

export interface OpcoesRetentativaDisponibilidadePush {
  limiteTotalMs?: number;
  timeoutTentativaMs?: number;
  esperaPadraoMs?: number;
  agora?: () => number;
  aguardar?: (ms: number) => Promise<void>;
}

const MAX_TENTATIVAS_DISPONIBILIDADE = 2;
const LIMITE_TOTAL_DISPONIBILIDADE_MS = 25_000;
const TIMEOUT_TENTATIVA_DISPONIBILIDADE_MS = 12_000;
const ESPERA_DISPONIBILIDADE_MS = 500;

/** Uma tentativa adicional limitada; desconhecido nunca autoriza apresentar notificações. */
export async function consultarDisponibilidadeComRetentativa(
  consultar: (timeoutMs: number) => Promise<ResultadoConsultaDisponibilidadePush>,
  opcoes: OpcoesRetentativaDisponibilidadePush = {},
): Promise<DisponibilidadePush> {
  const limiteTotalMs = opcoes.limiteTotalMs ?? LIMITE_TOTAL_DISPONIBILIDADE_MS;
  const timeoutTentativaMs = opcoes.timeoutTentativaMs ?? TIMEOUT_TENTATIVA_DISPONIBILIDADE_MS;
  const agora = opcoes.agora ?? Date.now;
  const aguardar = opcoes.aguardar ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const inicio = agora();
  let esperarMs = opcoes.esperaPadraoMs ?? ESPERA_DISPONIBILIDADE_MS;

  for (let tentativa = 0; tentativa < MAX_TENTATIVAS_DISPONIBILIDADE; tentativa += 1) {
    if (tentativa > 0) {
      const restante = limiteTotalMs - (agora() - inicio);
      if (restante <= 0 || esperarMs >= restante) break;
      await aguardar(esperarMs);
    }
    const restante = limiteTotalMs - (agora() - inicio);
    if (restante <= 0) break;
    const timeoutMs = Math.min(timeoutTentativaMs, restante);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const prazo = new Promise<ResultadoConsultaDisponibilidadePush>((resolve) => {
      timer = setTimeout(() => resolve({ status: 'desconhecido' }), timeoutMs);
    });
    let resultado: ResultadoConsultaDisponibilidadePush;
    try {
      resultado = await Promise.race([consultar(timeoutMs), prazo]);
    } catch {
      resultado = { status: 'desconhecido' };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
    if (resultado.status !== 'desconhecido') return resultado.status;
    esperarMs = resultado.tentarNovamenteEmMs ?? opcoes.esperaPadraoMs ?? ESPERA_DISPONIBILIDADE_MS;
  }
  return 'desconhecido';
}

/** Orquestra a decisão usada pelo evento Push: indisponibilidade nunca chama os callbacks de apresentação. */
export async function processarPushComDisponibilidade(
  consultar: (timeoutMs: number) => Promise<ResultadoConsultaDisponibilidadePush>,
  quandoAtivo: () => Promise<void>,
  quandoDesativado: () => Promise<void>,
  opcoes?: OpcoesRetentativaDisponibilidadePush,
): Promise<DisponibilidadePush> {
  const status = await consultarDisponibilidadeComRetentativa(consultar, opcoes);
  if (status === 'ativo') await quandoAtivo();
  else if (status === 'desativado') await quandoDesativado();
  return status;
}

export function atrasoRetryAfter(valor: string | null, agora = Date.now()): number | undefined {
  if (!valor) return undefined;
  const segundos = Number(valor);
  if (Number.isFinite(segundos) && segundos >= 0) return segundos * 1000;
  const data = Date.parse(valor);
  return Number.isFinite(data) ? Math.max(0, data - agora) : undefined;
}

/** Só uma resposta válida e explícita pode autorizar ou desativar a apresentação no Service Worker. */
export function interpretarDisponibilidadePush(
  permitidoNoBuild: boolean,
  resposta?: { ok: boolean; corpo?: unknown },
): DisponibilidadePush {
  if (!permitidoNoBuild) return 'desativado';
  if (!resposta?.ok || !resposta.corpo || typeof resposta.corpo !== 'object' || Array.isArray(resposta.corpo)) {
    return 'desconhecido';
  }
  const ativo = (resposta.corpo as { ativo?: unknown }).ativo;
  return ativo === true ? 'ativo' : ativo === false ? 'desativado' : 'desconhecido';
}

const TITULO_PADRAO = 'Frota FSPH';
const CORPO_PADRAO = 'Você recebeu uma nova notificação.';

export function idNotificacao(val: unknown): val is number {
  return typeof val === 'number' && Number.isSafeInteger(val) && val > 0 && val <= 2147483647;
}

export function vinculoValido(valor: unknown): valor is string {
  return typeof valor === 'string' && /^[A-Za-z0-9_-]{43}$/.test(valor);
}

export interface ReferenciaPush {
  notificacao_id: number;
  vinculo: string;
}

export interface PayloadPushNormalizado {
  notificacao_id: number | null;
  vinculo: string | null;
  titulo: string;
  corpo: string;
  tag?: string;
}

export interface ClienteJanelaSw {
  url: string;
  focused?: boolean;
  visibilityState?: string;
  focus: () => Promise<unknown>;
  postMessage: (mensagem: unknown, opcoes?: StructuredSerializeOptions) => void;
}

export interface OpcoesNotificacaoSw {
  body: string;
  icon: string;
  badge: string;
  tag?: string;
  data: ReferenciaPush | null;
}

export interface AmbientePushSw {
  origem: string;
  listarJanelas: () => Promise<readonly ClienteJanelaSw[]>;
  exibirNotificacao: (titulo: string, opcoes: OpcoesNotificacaoSw) => Promise<void>;
  definirBadgeGenerico?: () => Promise<void>;
  confirmarToast?: (janela: ClienteJanelaSw, mensagem: unknown) => Promise<boolean>;
}

export interface AmbienteCliqueSw {
  origem: string;
  fecharNotificacao: () => void;
  listarJanelas: () => Promise<readonly ClienteJanelaSw[]>;
  abrirJanela: (url: string) => Promise<unknown>;
}

const CAMPOS_PUSH = new Set(['notificacao_id', 'vinculo', 'titulo', 'corpo', 'url', 'tag']);
const TAG_PUSH = /^[A-Za-z0-9_-]{1,64}$/;
const ORIGEM_FICTICIA = 'https://frota.fsph.local';

function urlInterna(url: unknown): boolean {
  if (typeof url !== 'string' || url.length > 256 || !url.startsWith('/') ||
    url.includes('//') || /[\s\\\u0000-\u001f\u007f]|%(?:00|0a|0d|2f|5c)/i.test(url)) return false;
  return new URL(url, ORIGEM_FICTICIA).origin === ORIGEM_FICTICIA;
}

function textoValido(valor: unknown, limite: number): valor is string {
  return typeof valor === 'string' && valor.trim().length > 0 &&
    [...valor].length <= limite && !/[\u0000-\u001f\u007f]/.test(valor);
}

/** Conteúdo inválido recebe o mesmo texto genérico. URLs do Push jamais são usadas para navegar. */
export function extrairPayloadPush(textoBruto: string | null | undefined): PayloadPushNormalizado {
  const fallback = { notificacao_id: null, vinculo: null, titulo: TITULO_PADRAO, corpo: CORPO_PADRAO };
  if (!textoBruto || textoBruto.length > 2048) return fallback;
  try {
    const dados = JSON.parse(textoBruto) as Record<string, unknown>;
    if (!dados || typeof dados !== 'object' || Array.isArray(dados) || !vinculoValido(dados.vinculo)) return fallback;
    const { notificacao_id, vinculo, titulo, corpo, tag } = dados;
    if (!Object.keys(dados).every((campo) => CAMPOS_PUSH.has(campo)) ||
        !idNotificacao(notificacao_id) || !textoValido(titulo, 45) || !textoValido(corpo, 110) ||
        !urlInterna(dados.url) || (tag !== undefined && (typeof tag !== 'string' || !TAG_PUSH.test(tag)))) {
      return { ...fallback, vinculo };
    }
    return { notificacao_id, vinculo, titulo, corpo, ...(tag ? { tag } : {}) };
  } catch {
    return fallback;
  }
}

export function lerReferenciaPush(dados: unknown): ReferenciaPush | null {
  if (!dados || typeof dados !== 'object') return null;
  const { notificacao_id, vinculo } = dados as Partial<ReferenciaPush>;
  return idNotificacao(notificacao_id) && vinculoValido(vinculo) ? { notificacao_id, vinculo } : null;
}

function mesmaOrigem(url: string, origem: string): boolean {
  try {
    return new URL(url).origin === origem;
  } catch {
    return false;
  }
}

export function clienteEmPrimeiroPlano(client: ClienteJanelaSw, origem: string): boolean {
  return mesmaOrigem(client.url, origem) && !new URL(client.url).pathname.startsWith('/login') &&
    client.visibilityState === 'visible' && client.focused === true;
}

export async function tratarEventoPush(payload: PayloadPushNormalizado, ambiente: AmbientePushSw): Promise<void> {
  const referencia = lerReferenciaPush(payload);
  const janelas = referencia ? await ambiente.listarJanelas() : [];
  const janelaFocada = janelas.find((janela) => clienteEmPrimeiroPlano(janela, ambiente.origem));
  if (janelaFocada && referencia) {
    const mensagem = { tipo: TIPO_MSG_PUSH_FOREGROUND, ...referencia };
    if (!ambiente.confirmarToast) {
      janelaFocada.postMessage(mensagem);
      return;
    }
    if (await ambiente.confirmarToast(janelaFocada, mensagem)) return;
  }

  await ambiente.exibirNotificacao(payload.titulo, {
    body: payload.corpo,
    icon: ICONE_NOTIFICACAO_PADRAO,
    badge: BADGE_NOTIFICACAO_PADRAO,
    ...(payload.tag ? { tag: payload.tag } : {}),
    data: referencia,
  });
  if (referencia) await ambiente.definirBadgeGenerico?.().catch(() => undefined);
}

export async function tratarCliqueNotificacao(
  referencia: ReferenciaPush | null, ambiente: AmbienteCliqueSw,
): Promise<void> {
  ambiente.fecharNotificacao();
  const janelas = (await ambiente.listarJanelas()).filter((janela) => mesmaOrigem(janela.url, ambiente.origem));
  const alvo = janelas.find((janela) => janela.focused) ??
    janelas.find((janela) => janela.visibilityState === 'visible') ?? janelas[0];
  if (alvo) {
    await alvo.focus().catch(() => undefined);
    if (referencia) alvo.postMessage({ tipo: TIPO_MSG_NAVEGAR_NOTIFICACAO, ...referencia });
    return;
  }
  await ambiente.abrirJanela(referencia ? '/?aviso=' + referencia.notificacao_id : '/');
}

export function tratarMensagemSw(data: unknown, skipWaiting: () => void): boolean {
  if (!data || typeof data !== 'object' || Object.keys(data).length !== 1 ||
    !('type' in data) || data.type !== TIPO_MSG_SKIP_WAITING) return false;
  skipWaiting();
  return true;
}

