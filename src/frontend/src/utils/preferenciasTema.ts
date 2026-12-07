/**
 * Preferências de tema visual (SCRUM-299 e SCRUM-303).
 * - Portal externo (`/solicitar-svo`, `/acompanhar`) e `/login` abrem sempre no modo claro.
 * - Usuários autenticados têm sua escolha (`claro`, `escuro` ou `sistema`) salva por conta no `localStorage`.
 * Aplicado como `data-theme="dark-graphite-blue"` e `color-scheme` no `<html>`.
 */

export const MODOS_TEMA = ['claro', 'escuro', 'sistema'] as const;
export type ModoTema = (typeof MODOS_TEMA)[number];
export type TemaResolvido = 'claro' | 'escuro';

export const TEMA_PADRAO: ModoTema = 'claro';
export const TEMA_FALLBACK_INVALIDO: ModoTema = 'sistema';
export const ATRIBUTO_TEMA_ESCURO = 'dark-graphite-blue';

export const THEME_COLOR_CLARO = '#1554b8';
export const THEME_COLOR_ESCURO = '#1a2230';

const PREFIXO = 'fsph.tema';
const CHAVE_SESSAO = `${PREFIXO}.sessao`;
const VERSAO = 1;

/** `null`: visitante (sem login). */
export function chaveTemaDe(usuarioId: number | null): string {
  return usuarioId === null ? `${PREFIXO}.visitante` : `${PREFIXO}.conta.${usuarioId}`;
}

/** Aceita só valores conhecidos; dado antigo ou corrompido volta para `sistema`. */
export function normalizarTema(bruto: unknown): ModoTema {
  return MODOS_TEMA.includes(bruto as ModoTema) ? (bruto as ModoTema) : TEMA_FALLBACK_INVALIDO;
}

function ler(chave: string): ModoTema | null {
  try {
    const texto = localStorage.getItem(chave);
    if (texto === null) return null;
    const { v, modo } = JSON.parse(texto) as { v?: number; modo?: unknown };
    return v === VERSAO ? normalizarTema(modo) : TEMA_FALLBACK_INVALIDO;
  } catch {
    // Armazenamento bloqueado ou valor corrompido: fallback seguro
    return null;
  }
}

/** Carrega a preferência salva da conta; visitante e contas novas começam no claro. */
export function carregarTema(usuarioId: number | null): ModoTema {
  if (usuarioId === null) return TEMA_PADRAO;
  return ler(chaveTemaDe(usuarioId)) ?? TEMA_PADRAO;
}

export function salvarTema(usuarioId: number | null, modo: ModoTema): void {
  if (usuarioId === null) return;
  const normalizado = normalizarTema(modo);
  try {
    localStorage.setItem(chaveTemaDe(usuarioId), JSON.stringify({ v: VERSAO, modo: normalizado }));
    localStorage.setItem(CHAVE_SESSAO, JSON.stringify({ v: VERSAO, modo: normalizado }));
  } catch {
    // Sem armazenamento: vale só até recarregar
  }
}

/** Usado em `main.tsx` antes da primeira pintura em rotas internas para evitar flash claro no F5. */
export function carregarTemaSessao(): ModoTema {
  return ler(CHAVE_SESSAO) ?? TEMA_PADRAO;
}

export function salvarTemaSessao(modo: ModoTema): void {
  try {
    localStorage.setItem(CHAVE_SESSAO, JSON.stringify({ v: VERSAO, modo: normalizarTema(modo) }));
  } catch {
    // Sem armazenamento
  }
}

export function limparTemaSessao(): void {
  try {
    localStorage.removeItem(CHAVE_SESSAO);
  } catch {
    // Sem armazenamento
  }
}

export function sistemaPrefereEscuro(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)').matches
    : false;
}

export function resolverTema(modo: ModoTema, escuroSistema: boolean = sistemaPrefereEscuro()): TemaResolvido {
  if (modo === 'escuro') return 'escuro';
  if (modo === 'claro') return 'claro';
  return escuroSistema ? 'escuro' : 'claro';
}

export function aplicarTemaNoDocumento(
  modo: ModoTema,
  raiz: HTMLElement = document.documentElement,
  escuroSistema: boolean = sistemaPrefereEscuro(),
): TemaResolvido {
  const resolvido = resolverTema(modo, escuroSistema);
  if (resolvido === 'escuro') {
    raiz.dataset.theme = ATRIBUTO_TEMA_ESCURO;
    raiz.style.colorScheme = 'dark';
  } else {
    delete raiz.dataset.theme;
    raiz.style.colorScheme = 'light';
  }

  const metaThemeColor = raiz.ownerDocument?.querySelector('meta[name="theme-color"]');
  if (metaThemeColor) {
    metaThemeColor.setAttribute('content', resolvido === 'escuro' ? THEME_COLOR_ESCURO : THEME_COLOR_CLARO);
  }

  return resolvido;
}
