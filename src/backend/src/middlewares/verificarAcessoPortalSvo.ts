import type { NextFunction, Request, Response } from 'express';
import { db } from '../config/database';
import { AppError } from '../errors/AppError';
import { authService } from '../services/authService';
import { autorizarOperacaoSvo } from '../services/autorizacaoService';
import { tokenDaRequisicao } from './autenticar';

export const CODIGO_USAR_FLUXO_INTERNO_SVO = 'USAR_FLUXO_INTERNO_SVO';
export const DESTINO_FLUXO_INTERNO_SVO = '/solicitacoes?aba=svo';

/**
 * Fonte única de verdade para capacidade efetiva de registro interno SVO (SCRUM-272 / SCRUM-418):
 * verifica no avaliador central a concessão `solicitacoes_svo.criar` na operação SVO
 * (incluindo associação vigente à unidade SVO quando o alcance é UNIDADES).
 */
export async function possuiPermissaoInternaSvo(usuario: { id: number }): Promise<boolean> {
  try {
    await autorizarOperacaoSvo(db, usuario.id, 'solicitacoes_svo.criar');
    return true;
  } catch (err) {
    if (err instanceof AppError && err.statusCode === 403) return false;
    throw err;
  }
}

/**
 * Política de acesso da criação externa no Portal Público SVO (SCRUM-272 / Q46 / C05):
 * - Visitante sem header Authorization: segue como cidadão anônimo (`EXTERNA`, `registrante_id = null`).
 * - Header Authorization presente e inválido/expirado/revogado ou usuário inativo: falha explícita (401/403).
 * - Usuário autenticado com permissão efetiva de solicitar SVO internamente (ADMINISTRADOR ou GESTOR_SVO
 *   com associação ativa à unidade SVO): orienta o fluxo interno com 403 (`USAR_FLUXO_INTERNO_SVO`).
 * - Demais perfis autenticados (MOTORISTA_*, INTEGRANTE_SVO, SOLICITANTE, GESTOR_FROTA ou GESTOR_SVO
 *   sem associação SVO): seguem como cidadão externo (`EXTERNA`, `registrante_id = null`) sem ampliar RBAC.
 * - Não lê cookies: não depende de sessão por cookie nem introduz vetor CSRF.
 */
export async function verificarAcessoPortalSvo(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  if (req.headers.authorization === undefined) {
    next();
    return;
  }

  const token = tokenDaRequisicao(req);
  const usuario = await authService.usuarioDoToken(token);

  if (await possuiPermissaoInternaSvo(usuario)) {
    throw new AppError(
      'Seu perfil possui acesso ao registro interno de solicitações SVO. Utilize o fluxo interno do sistema.',
      403,
      CODIGO_USAR_FLUXO_INTERNO_SVO,
      { destino_interno: DESTINO_FLUXO_INTERNO_SVO },
    );
  }

  // Garante isolamento: o fluxo externo nunca vincula registrante interno nem amplia permissões.
  req.usuario = undefined;
  next();
}
