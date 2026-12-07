export const MODOS_TEMA = ['claro', 'escuro', 'sistema'] as const;
export type ModoTema = (typeof MODOS_TEMA)[number];
export type TemaResolvido = 'claro' | 'escuro';

export const TEMA_PADRAO: ModoTema = 'claro';
export const TEMA_FALLBACK_INVALIDO: ModoTema = 'sistema';
export const ATRIBUTO_TEMA_ESCURO = 'dark-graphite-blue';
export const THEME_COLOR_CLARO = '#1554b8';
export const THEME_COLOR_ESCURO = '#1a2230';
export const CONSULTA_TEMA_SISTEMA = '(prefers-color-scheme: dark)';
export const CHAVE_SESSAO_CONHECIDA = 'fsph.auth.sessao-ativa';
export const CHAVE_TEMA_SESSAO = 'fsph.tema.sessao';

const VERSAO = 1;

export function chaveTemaDe(usuarioId: number | null): string {
  return usuarioId === null ? 'fsph.tema.visitante' : `fsph.tema.conta.${usuarioId}`;
}

export function normalizarTema(valor: unknown): ModoTema {
  return MODOS_TEMA.includes(valor as ModoTema) ? (valor as ModoTema) : TEMA_FALLBACK_INVALIDO;
}

export function carregarTema(usuarioId: number | null): ModoTema {
  let texto;
  try {
    texto = localStorage.getItem(chaveTemaDe(usuarioId));
  } catch {
    return TEMA_PADRAO;
  }
  if (texto === null) return TEMA_PADRAO;
  try {
    const registro = JSON.parse(texto);
    return registro?.v === VERSAO ? normalizarTema(registro.modo) : TEMA_FALLBACK_INVALIDO;
  } catch {
    return TEMA_FALLBACK_INVALIDO;
  }
}

export function salvarTema(usuarioId: number | null, modo: ModoTema): boolean {
  try {
    localStorage.setItem(chaveTemaDe(usuarioId), JSON.stringify({ v: VERSAO, modo: normalizarTema(modo) }));
    return true;
  } catch {
    return false;
  }
}

// Acompanhamento é independente de sessão. Solicitação usa a conta confirmada conforme SCRUM-272.
export function temaSempreAnonimo(pathname: string): boolean {
  return /^\/(login|acompanhar)(\/|$)/i.test(pathname);
}

export function ehRotaLogin(pathname: string): boolean {
  return /^\/login(\/|$)/i.test(pathname);
}

export function temPreferenciaTemaSalva(usuarioId: number | null): boolean {
  try {
    return localStorage.getItem(chaveTemaDe(usuarioId)) !== null;
  } catch {
    return false;
  }
}

export function carregarTemaDaRota(usuarioId: number | null, pathname: string): ModoTema {
  // O login abre em sua identidade escura original enquanto o visitante não escolher outro tema.
  if (usuarioId === null && ehRotaLogin(pathname) && !temPreferenciaTemaSalva(null)) {
    return 'escuro';
  }
  return carregarTema(usuarioId);
}

export function contaTemaInicial(): number | null {
  try {
    const geracao = localStorage.getItem(CHAVE_SESSAO_CONHECIDA);
    if (!geracao) return null;
    const registro = JSON.parse(localStorage.getItem(CHAVE_TEMA_SESSAO) ?? 'null');
    if (registro?.v === VERSAO && registro.geracao === geracao && Number.isSafeInteger(registro.conta)) {
      return registro.conta;
    }
  } catch {
    // A autenticação confirmada resolve o dono quando o contexto antecipado não pode ser lido.
  }
  return null;
}

export function salvarContaTemaInicial(conta: number, geracao: string): void {
  try {
    if (localStorage.getItem(CHAVE_SESSAO_CONHECIDA) === geracao) {
      localStorage.setItem(CHAVE_TEMA_SESSAO, JSON.stringify({ v: VERSAO, geracao, conta }));
    }
  } catch {
    // A preferência continua disponível para o provider desta aba.
  }
}

export function limparContaTemaInicial(geracao: string): void {
  try {
    const registro = JSON.parse(localStorage.getItem(CHAVE_TEMA_SESSAO) ?? 'null');
    if (registro?.geracao === geracao) localStorage.removeItem(CHAVE_TEMA_SESSAO);
  } catch {
    // Um registro indisponível ou inválido já é ignorado na inicialização.
  }
}

export function sistemaPrefereEscuro(): boolean {
  return window.matchMedia?.(CONSULTA_TEMA_SISTEMA).matches ?? false;
}

export function resolverTema(modo: ModoTema, escuroSistema = sistemaPrefereEscuro()): TemaResolvido {
  return modo === 'sistema' ? (escuroSistema ? 'escuro' : 'claro') : modo;
}

export function aplicarTemaNoDocumento(
  modo: ModoTema,
  raiz: HTMLElement = document.documentElement,
  escuroSistema = sistemaPrefereEscuro(),
): TemaResolvido {
  const resolvido = resolverTema(modo, escuroSistema);
  if (resolvido === 'escuro') raiz.dataset.theme = ATRIBUTO_TEMA_ESCURO;
  else delete raiz.dataset.theme;
  raiz.style.colorScheme = resolvido === 'escuro' ? 'dark' : 'light';
  raiz.ownerDocument.querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', resolvido === 'escuro' ? THEME_COLOR_ESCURO : THEME_COLOR_CLARO);
  return resolvido;
}
