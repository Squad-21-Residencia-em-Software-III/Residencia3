import cookieParser from 'cookie-parser';
import { Router } from 'express';
import { authController } from '../controllers/authController';
import { autenticar } from '../middlewares/autenticar';
import { limitarRenovacoesSessao, limitarTentativasLogin } from '../middlewares/limitarTentativasLogin';
import { verificarOrigem } from '../middlewares/verificarOrigem';

export const authRoutes = Router();

// Rotas que emitem ou removem o cookie de sessão validam a origem; apenas /refresh lê o cookie
// de sessão, por isso o parser de cookies e a conferência de token CSRF ficam restritos a ela.
authRoutes.post('/login', verificarOrigem, limitarTentativasLogin, authController.login);
// Troca o refresh token do cookie por um novo access token, sem estender o fim da sessão
authRoutes.post('/refresh', cookieParser(), verificarOrigem, limitarRenovacoesSessao, authController.renovar);
// Não exige access token: deve funcionar mesmo com a sessão expirada
authRoutes.post('/logout', verificarOrigem, authController.logout);
authRoutes.get('/me', autenticar, authController.me);
authRoutes.get('/autorizacao', authController.autorizacao);
authRoutes.patch('/senha', verificarOrigem, autenticar, authController.alterarSenha);
