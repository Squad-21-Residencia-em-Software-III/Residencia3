import type { NextFunction, Request, Response } from 'express';
import { AppError } from '../errors/AppError';
import type { Usuario } from '../models/usuarioModel';
import { authService } from '../services/authService';
import { executarComSessaoAutenticada, lerContextoSessao } from '../services/contextoSessao';

export function tokenDaRequisicao(req: Request): string {
  // Formato exato "Bearer <token>"; o token é validado no authService e nunca registrado em log
  const partes = req.headers.authorization?.trim().split(' ') ?? [];
  const [esquema, token] = partes;
  if (partes.length !== 2 || esquema?.toLowerCase() !== 'bearer' || !token) {
    throw new AppError('Token de autenticação não informado', 401);
  }
  return token;
}

export async function autenticar(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const usuario = await authService.usuarioDoToken(tokenDaRequisicao(req));
  req.usuario = usuario;
  executarComSessaoAutenticada(lerContextoSessao(usuario), () => next());
}

export function usuarioAutenticado(req: Request): Usuario {
  if (!req.usuario) {
    throw new AppError('Usuário não autenticado', 401);
  }
  return req.usuario;
}
