/**
 * Páginas abertas a qualquer pessoa (SCRUM-249/250), sem login e sem tentativa de renovar sessão
 * para visitantes genuinamente anônimos.
 * Mantenha esta lista alinhada com as rotas públicas em routes/index.tsx.
 * (`/solicitar-svo` entra aqui desde já; a página do formulário é do SCRUM-265.)
 */
export const ROTAS_PUBLICAS_ANONIMAS = ['/solicitar-svo', '/acompanhar'] as const;

/**
 * Rotas públicas que aplicam orientação diferenciada quando há sessão previamente iniciada
 * neste navegador (SCRUM-272 / Q46 / C05). `/acompanhar` fica de fora para permanecer 100%
 * independente de sessão.
 */
export const ROTAS_PUBLICAS_COM_SESSAO_CONHECIDA = ['/solicitar-svo'] as const;

export function ehRotaPublicaAnonima(pathname: string): boolean {
  return ROTAS_PUBLICAS_ANONIMAS.some(
    (rota) => pathname === rota || pathname.startsWith(`${rota}/`),
  );
}

export function ehRotaPublicaComSessaoConhecida(pathname: string): boolean {
  return ROTAS_PUBLICAS_COM_SESSAO_CONHECIDA.some(
    (rota) => pathname === rota || pathname.startsWith(`${rota}/`),
  );
}
