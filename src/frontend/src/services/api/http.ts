/**
 * Cliente HTTP único do frontend.
 * - Mantém o access token apenas em memória (RAM), nunca no localStorage/sessionStorage.
 * - Envia cookies HttpOnly (refreshToken) via credentials: 'include'.
 * - Converte erros da API ({ erro, detalhes }) em ApiError.
 * - Em 401 com sessão ativa, tenta renovar a sessão silenciosamente via cookie e repete a
 *   requisição uma única vez; se falhar, limpa a memória e dispara "auth:expirada".
 */

import type { Usuario } from '../../types/usuario';

const CHAVES_LEGADAS_STORAGE = ['fsph.token', 'fsph.refresh'];
const PREFIXO_LEGADO_STORAGE = '@fsph:';
export const EVENTO_SESSAO_EXPIRADA = 'auth:expirada';
export const EVENTO_AUTORIZACAO_ATUALIZADA = 'auth:autorizacao-atualizada';
export const EVENTO_AUTORIZACAO_REVALIDAR = 'auth:revalidar-autorizacao';

const BASE_URL = (import.meta.env.VITE_API_URL as string | undefined) ?? '/api';

let accessToken: string | null = null;
let revisaoSessao = 0;
let autorizacaoSessao: { usuarioId: number; versao?: number } | null = null;

/** Remove tokens ou caches legados que possam ter ficado no navegador de versões anteriores. */
export function limparResiduosArmazenamento(): void {
  const limparStorage = (storage: Storage | undefined) => {
    if (!storage) return;
    try {
      for (const chave of CHAVES_LEGADAS_STORAGE) {
        storage.removeItem(chave);
      }
      const chavesParaRemover: string[] = [];
      for (let i = 0; i < storage.length; i++) {
        const chave = storage.key(i);
        if (chave && chave.startsWith(PREFIXO_LEGADO_STORAGE)) {
          chavesParaRemover.push(chave);
        }
      }
      for (const chave of chavesParaRemover) {
        storage.removeItem(chave);
      }
    } catch {
      // Ignora ambientes onde o acesso ao Web Storage é bloqueado
    }
  };

  if (typeof window !== 'undefined') {
    limparStorage(window.localStorage);
    limparStorage(window.sessionStorage);
  }
}

// Higiene inicial ao carregar a aplicação
limparResiduosArmazenamento();

const sinaisFila = new WeakSet<AbortSignal>();

export function semReenvioAutomatico(signal: AbortSignal): AbortSignal {
  sinaisFila.add(signal);
  return signal;
}

export function reenvioAutomaticoPermitido(signal?: AbortSignal): boolean {
  return !signal || !sinaisFila.has(signal);
}

const ouvintesDaSessao = new Set<() => void>();

export const tokenStorage = {
  get: () => accessToken,
  revisao: () => revisaoSessao,
  aoMudar(ouvinte: () => void) {
    ouvintesDaSessao.add(ouvinte);
    return () => {
      ouvintesDaSessao.delete(ouvinte);
    };
  },
  set: (token: string, usuario?: Usuario, versaoAutorizacao?: number) => {
    revisaoSessao += 1;
    accessToken = token;
    autorizacaoSessao = usuario ? { usuarioId: usuario.id, versao: versaoAutorizacao } : null;
    for (const ouvinte of ouvintesDaSessao) ouvinte();
  },
  clear: () => {
    revisaoSessao += 1;
    accessToken = null;
    autorizacaoSessao = null;
    limparResiduosArmazenamento();
    for (const ouvinte of ouvintesDaSessao) ouvinte();
  },
};

export const TRAVA_COOKIE_AUTH = 'fsph-auth-cookie';
export const TIMEOUT_REFRESH_MS = 10_000;

/**
 * Serializa operações que leem/atualizam os cookies de sessão e CSRF entre abas do navegador
 * (login, logout, restauração no F5 e renovação silenciosa por 401).
 */
export function comTravaDeCookie<T>(acao: () => Promise<T>): Promise<T> {
  if (typeof navigator === 'undefined' || typeof navigator.locks?.request !== 'function') {
    return acao();
  }
  return navigator.locks.request(TRAVA_COOKIE_AUTH, acao);
}

let renovacaoEmAndamento: { revisao: number; resultado: Promise<boolean> } | null = null;

async function renovarSessao(revisao: number): Promise<boolean> {
  try {
    return await comTravaDeCookie(async () => {
      if (revisao !== revisaoSessao) return false;
      const controle = new AbortController();
      const temporizador = setTimeout(() => controle.abort(), TIMEOUT_REFRESH_MS);
      try {
        const resposta = await fetch(new URL(`${BASE_URL}/auth/refresh`, window.location.origin), {
          method: 'POST',
          headers: { Accept: 'application/json', ...cabecalhoCsrf() },
          credentials: 'include',
          signal: controle.signal,
        });
        if (!resposta.ok) return false;
        const sessao = (await resposta.json().catch(() => null)) as {
          token?: string; usuario?: Usuario; versaoAutorizacao?: number;
        } | null;
        if (!sessao?.token || revisao !== revisaoSessao) return false;
        if (autorizacaoSessao && sessao.usuario?.id !== autorizacaoSessao.usuarioId) return false;
        if (autorizacaoSessao && sessao.usuario && sessao.versaoAutorizacao !== autorizacaoSessao.versao) {
          limparResiduosArmazenamento();
          tokenStorage.set(sessao.token, sessao.usuario, sessao.versaoAutorizacao);
          window.dispatchEvent(new CustomEvent<Usuario>(EVENTO_AUTORIZACAO_ATUALIZADA, { detail: sessao.usuario }));
          return true;
        }
        accessToken = sessao.token;
        return true;
      } finally {
        clearTimeout(temporizador);
      }
    });
  } catch {
    return false;
  }
}

function cabecalhoCsrf(): Record<string, string> {
  if (typeof document === 'undefined') return {};
  const cookies = document.cookie.split(';').map((cookie) => cookie.trim());
  const cookieCsrf =
    cookies.find((cookie) => cookie.startsWith('__Host-csrfToken=')) ??
    cookies.find((cookie) => cookie.startsWith('csrfToken='));
  if (!cookieCsrf) return {};
  const bruto = cookieCsrf.slice(cookieCsrf.indexOf('=') + 1);
  let valor = bruto;
  try {
    valor = decodeURIComponent(bruto);
  } catch {
    valor = bruto;
  }
  return valor ? { 'X-CSRF-Token': valor } : {};
}

function renovarUmaVez(revisao: number): Promise<boolean> {
  if (renovacaoEmAndamento?.revisao === revisao) return renovacaoEmAndamento.resultado;
  const resultado = renovarSessao(revisao).finally(() => {
    if (renovacaoEmAndamento?.resultado === resultado) renovacaoEmAndamento = null;
  });
  renovacaoEmAndamento = { revisao, resultado };
  return resultado;
}

export interface DetalheErro {
  campo: string;
  mensagem: string;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly detalhes: DetalheErro[] = [],
    /** Código de negócio enviado pela API (`codigo`), quando houver. */
    public readonly codigo?: string,
    /** Dados extras do erro (`contexto`), ex.: conflitos de agenda. */
    public readonly contexto?: unknown,
    /** Segundos pedidos pelo servidor (`Retry-After`) antes de tentar de novo, quando houver. */
    public readonly retryAfterSegundos?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  /** Mensagem pronta para exibir ao usuário (inclui o primeiro detalhe de validação). */
  get mensagemCompleta(): string {
    const primeiro = this.detalhes[0];
    return primeiro ? `${primeiro.mensagem}` : this.message;
  }
}

/** Mensagem de qualquer erro capturado, pronta para exibir ao usuário. */
export function mensagemDeErro(erro: unknown): string {
  if (erro instanceof ApiError) return erro.mensagemCompleta;
  return erro instanceof Error ? erro.message : 'Erro inesperado. Tente novamente.';
}

/** `codigo` do ApiError quando a requisição foi cancelada pelo próprio usuário. */
export const CODIGO_CANCELADO = 'REQUISICAO_CANCELADA';
export const CODIGO_SESSAO_RENOVADA = 'SESSAO_RENOVADA_REVALIDAR';
/** `codigo` do ApiError quando a conta autenticada foi desativada no servidor (SCRUM-272). */
export const CODIGO_USUARIO_INATIVO = 'USUARIO_INATIVO';

type Metodo = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

interface Opcoes {
  body?: unknown;
  /** Envio de arquivo (multipart). O navegador define o Content-Type com o boundary. */
  formData?: FormData;
  /** Permite cancelar a requisição (ex.: envio de foto lento). */
  signal?: AbortSignal;
  cache?: RequestCache;
  query?: Record<string, string | number | boolean | undefined>;
  /** Login não deve disparar "sessão expirada" quando a senha está errada. */
  semAutenticacao?: boolean;
  /**
   * Token de uma sessão que está acabando. Não renova nem avisa "sessão expirada", para não atingir
   * quem entrar em seguida.
   */
  token?: string;
  /**
   * Chamada pública (visitante anônimo): não envia token nem cookies, não usa cache e nunca tenta
   * renovar a sessão nem dispara "sessão expirada" (evita loop de login em páginas abertas).
   */
  publico?: boolean;
  /**
   * Chamada pública com sessão opcional (ex.: POST /solicitacoes-svo/externas — SCRUM-272):
   * nunca envia cookies, não usa cache e nunca tenta renovar a sessão via /auth/refresh. Se existir
   * token em memória, envia Authorization para o backend aplicar a regra C05; em 401 com token
   * enviado, limpa a sessão local e dispara "sessão expirada" de forma explícita.
   */
  publicoComSessaoOpcional?: boolean;
  /** Cabeçalhos extras, ex.: chave de idempotência. Nunca coloque segredo em URL. */
  headers?: Record<string, string>;
}

function lerRetryAfter(resposta: Response): number | undefined {
  const bruto = resposta.headers?.get?.('Retry-After');
  if (!bruto) return undefined;
  const segundos = /^\d+$/.test(bruto) ? Number(bruto) : (Date.parse(bruto) - Date.now()) / 1000;
  return Number.isFinite(segundos) ? Math.max(0, Math.ceil(segundos)) : undefined;
}

export async function request<T>(metodo: Metodo, caminho: string, opcoes: Opcoes = {}): Promise<T> {
  return executar<T>(metodo, caminho, opcoes, true);
}

export interface ResultadoDownload {
  blob: Blob;
  filename: string | null;
}

function extrairNomeArquivo(contentDisposition: string | null): string | null {
  if (!contentDisposition) return null;
  const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(contentDisposition);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim());
    } catch {
      return utf8Match[1].trim();
    }
  }
  const simpleMatch = /filename="?([^";]+)"?/i.exec(contentDisposition);
  return simpleMatch?.[1]?.trim() ?? null;
}

export async function downloadBlob(
  caminho: string,
  query?: Record<string, string | number | boolean | undefined>,
  /** `signal` cancela o download (ex.: tela fechada); cancelado, vira ApiError com CODIGO_CANCELADO. */
  opcoes: { signal?: AbortSignal } = {},
): Promise<ResultadoDownload> {
  return executarDownload(caminho, query, true, opcoes.signal);
}

async function executarDownload(
  caminho: string,
  query: Record<string, string | number | boolean | undefined> | undefined,
  podeRenovar: boolean,
  signal?: AbortSignal,
): Promise<ResultadoDownload> {
  const cancelado = () => new ApiError('O envio foi cancelado.', 0, [], CODIGO_CANCELADO);
  const url = new URL(`${BASE_URL}${caminho}`, window.location.origin);
  for (const [chave, valor] of Object.entries(query ?? {})) {
    if (valor !== undefined && valor !== '') url.searchParams.set(chave, String(valor));
  }

  const headers: Record<string, string> = {};
  const revisao = revisaoSessao;
  const token = tokenStorage.get();
  if (token) headers.Authorization = `Bearer ${token}`;

  let resposta: Response;
  try {
    resposta = await fetch(url, {
      method: 'GET',
      headers,
      credentials: 'include',
      signal,
    });
  } catch {
    if (signal?.aborted) throw cancelado();
    throw new ApiError('Não foi possível conectar ao servidor. Verifique sua conexão.', 0);
  }

  if (token && revisao !== revisaoSessao) throw cancelado();
  if (!resposta.ok) {
    const dados = await resposta.json().catch(() => null);
    if (token && revisao !== revisaoSessao) throw cancelado();
    if (resposta.status === 401 && revisao === revisaoSessao) {
      const renovou = podeRenovar && !signal?.aborted && (await renovarUmaVez(revisao));
      if (signal?.aborted || (token && revisao !== revisaoSessao)) throw cancelado();
      if (renovou) {
        return executarDownload(caminho, query, false, signal);
      }
      if (revisao === revisaoSessao) {
        tokenStorage.clear();
        window.dispatchEvent(new Event(EVENTO_SESSAO_EXPIRADA));
      }
    }
    const semCorpo = dados === null && resposta.status >= 500;
    throw new ApiError(
      dados?.erro ??
        (semCorpo
          ? 'Servidor indisponível. Tente novamente em instantes.'
          : 'Erro inesperado. Tente novamente.'),
      resposta.status,
      dados?.detalhes ?? [],
      typeof dados?.codigo === 'string' ? dados.codigo : undefined,
      dados?.contexto,
    );
  }

  let blob: Blob;
  try {
    blob = await resposta.blob();
  } catch {
    if (signal?.aborted) throw cancelado();
    throw new ApiError('Não foi possível conectar ao servidor. Verifique sua conexão.', 0);
  }
  if (signal?.aborted || (token && revisao !== revisaoSessao)) throw cancelado();
  return {
    blob,
    filename: extrairNomeArquivo(resposta.headers.get('Content-Disposition')),
  };
}

async function executar<T>(
  metodo: Metodo,
  caminho: string,
  opcoes: Opcoes,
  podeRenovar: boolean,
): Promise<T> {
  const url = new URL(`${BASE_URL}${caminho}`, window.location.origin);
  for (const [chave, valor] of Object.entries(opcoes.query ?? {})) {
    if (valor !== undefined && valor !== '') url.searchParams.set(chave, String(valor));
  }

  const headers: Record<string, string> = { Accept: 'application/json' };
  const revisao = revisaoSessao;
  if (opcoes.body !== undefined) headers['Content-Type'] = 'application/json';
  const publico = opcoes.publico === true;
  const publicoComSessaoOpcional = opcoes.publicoComSessaoOpcional === true && !publico;
  const modoPublico = publico || publicoComSessaoOpcional;
  const token = opcoes.token ?? tokenStorage.get();
  const enviouBearer = Boolean(token && !opcoes.semAutenticacao && !publico);
  if (enviouBearer) headers.Authorization = `Bearer ${token}`;
  if (!modoPublico && metodo !== 'GET' && caminho.startsWith('/auth/')) {
    Object.assign(headers, cabecalhoCsrf());
  }
  for (const [nome, valor] of Object.entries(opcoes.headers ?? {})) {
    const chaveNormalizada = nome.toLowerCase().trim();
    if (
      modoPublico &&
      ['authorization', 'proxy-authorization', 'cookie'].includes(chaveNormalizada)
    )
      continue;
    headers[nome] = valor;
  }

  let resposta: Response;
  try {
    resposta = await fetch(url, {
      method: metodo,
      headers,
      credentials: modoPublico ? 'omit' : 'include',
      cache: modoPublico ? 'no-store' : opcoes.cache,
      body:
        opcoes.formData ?? (opcoes.body !== undefined ? JSON.stringify(opcoes.body) : undefined),
      signal: opcoes.signal,
    });
  } catch {
    if (opcoes.signal?.aborted)
      throw new ApiError('O envio foi cancelado.', 0, [], CODIGO_CANCELADO);
    throw new ApiError('Não foi possível conectar ao servidor. Verifique sua conexão.', 0);
  }

  const dados = resposta.status === 204 ? undefined : await resposta.json().catch(() => null);
  if (enviouBearer && revisao !== revisaoSessao) {
    const codigo = resposta.ok ? CODIGO_CANCELADO :
      dados?.codigo === CODIGO_USUARIO_INATIVO ? CODIGO_USUARIO_INATIVO : undefined;
    throw new ApiError('A sessão mudou durante a requisição.', resposta.ok ? 0 : resposta.status, [], codigo);
  }
  if (resposta.status === 204) return undefined as T;

  if (!resposta.ok) {
    const codigoErro = typeof dados?.codigo === 'string' ? dados.codigo : undefined;
    const contaDesativada = resposta.status === 403 && codigoErro === CODIGO_USUARIO_INATIVO;
    if (
      publicoComSessaoOpcional &&
      enviouBearer &&
      opcoes.token === undefined &&
      revisao === revisaoSessao &&
      (resposta.status === 401 || contaDesativada)
    ) {
      tokenStorage.clear();
      window.dispatchEvent(new Event(EVENTO_SESSAO_EXPIRADA));
    } else if (
      !opcoes.semAutenticacao &&
      !modoPublico &&
      opcoes.token === undefined &&
      revisao === revisaoSessao
    ) {
      if (contaDesativada) {
        tokenStorage.clear();
        window.dispatchEvent(new Event(EVENTO_SESSAO_EXPIRADA));
      } else if (resposta.status === 403 && caminho !== '/auth/autorizacao') {
        // D51: negativa 403 em rota protegida (ex.: remoção de associação SVO) aciona revalidação imediata.
        window.dispatchEvent(new Event(EVENTO_AUTORIZACAO_REVALIDAR));
      } else if (resposta.status === 401) {
        const renovou = podeRenovar && !opcoes.signal?.aborted && (await renovarUmaVez(revisao));
        if (renovou) {
          if (revisao !== revisaoSessao || !reenvioAutomaticoPermitido(opcoes.signal)) {
            throw new ApiError(
              revisao !== revisaoSessao
                ? 'A autorização foi atualizada. Tente a ação novamente.'
                : 'Sessão renovada. A fila vai revalidar a operação antes de enviar.',
              0,
              [],
              CODIGO_SESSAO_RENOVADA,
            );
          }
          return executar<T>(metodo, caminho, opcoes, false);
        }
        if (revisao === revisaoSessao) {
          tokenStorage.clear();
          window.dispatchEvent(new Event(EVENTO_SESSAO_EXPIRADA));
        }
      }
    }
    const semCorpo = dados === null && resposta.status >= 500;
    throw new ApiError(
      dados?.erro ??
        (semCorpo
          ? 'Servidor indisponível. Tente novamente em instantes.'
          : 'Erro inesperado. Tente novamente.'),
      resposta.status,
      dados?.detalhes ?? [],
      codigoErro,
      dados?.contexto,
      lerRetryAfter(resposta),
    );
  }

  return dados as T;
}
