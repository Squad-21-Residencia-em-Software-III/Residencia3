import type { Request, Response } from 'express';
import { randomBytes } from 'node:crypto';
import {
  COOKIE_CSRF,
  COOKIE_CSRF_HOST,
  COOKIE_REFRESH,
  nomeCookieCsrf,
  opcoesBaseCookieCsrf,
  opcoesBaseCookieRefresh,
  opcoesCookieCsrf,
  opcoesCookieRefresh,
} from '../config/cookieSessao';
import { AppError } from '../errors/AppError';
import { tokenDaRequisicao, usuarioAutenticado } from '../middlewares/autenticar';
import { consultarComAutorizacao, permiteCapacidade, vinculacaoUnidadeSvo } from '../services/autorizacaoService';
import { possuiPermissaoInternaSvo } from '../middlewares/verificarAcessoPortalSvo';
import { authService, type SessaoEmitida } from '../services/authService';
import { alterarSenhaSchema, loginSchema } from '../validators/authSchemas';

const FORMATO_TOKEN_CSRF = /^[a-f0-9]{64}$/;

// O access token vai no corpo; o refresh token só no cookie HttpOnly, nunca no JSON.
// Em /refresh, preserva o token CSRF válido da mesma sessão para evitar corrida entre abas;
// em /login e /senha (substituição de sessão), rotaciona para um novo token aleatório.
function responderSessao(res: Response, sessao: SessaoEmitida, tokenCsrfPreservado?: string): void {
  const tokenCsrf =
    tokenCsrfPreservado && FORMATO_TOKEN_CSRF.test(tokenCsrfPreservado)
      ? tokenCsrfPreservado
      : randomBytes(32).toString('hex');
  res.cookie(COOKIE_REFRESH, sessao.refreshToken, opcoesCookieRefresh(sessao.sessaoExp));
  res.cookie(nomeCookieCsrf(), tokenCsrf, opcoesCookieCsrf(sessao.sessaoExp));
  res.json(sessao.resposta);
}

export const authController = {
  async login(req: Request, res: Response): Promise<void> {
    const credenciais = loginSchema.parse(req.body);
    responderSessao(res, await authService.login(credenciais));
  },

  // O refresh token é lido apenas do cookie; o corpo da requisição é ignorado
  async renovar(req: Request, res: Response): Promise<void> {
    const refreshToken: unknown = req.cookies?.[COOKIE_REFRESH];
    if (typeof refreshToken !== 'string' || !refreshToken) {
      throw new AppError('Token inválido ou expirado', 401);
    }
    const tokenCsrfAtual: unknown = req.cookies?.[nomeCookieCsrf()];
    responderSessao(
      res,
      await authService.renovarSessao(refreshToken),
      typeof tokenCsrfAtual === 'string' ? tokenCsrfAtual : undefined,
    );
  },

  // Remove o cookie deste navegador. Não revoga cópias do token, que valem até expirar
  logout(_req: Request, res: Response): void {
    res.clearCookie(COOKIE_REFRESH, opcoesBaseCookieRefresh());
    res.clearCookie(COOKIE_CSRF, opcoesBaseCookieCsrf());
    res.clearCookie(COOKIE_CSRF_HOST, opcoesBaseCookieCsrf());
    res.status(204).end();
  },

  async me(req: Request, res: Response): Promise<void> {
    const usuario = usuarioAutenticado(req);
    const podeRegistrarSvoInterno = await possuiPermissaoInternaSvo(usuario);
    res.json({
      ...usuario,
      pode_registrar_svo_interno: podeRegistrarSvoInterno,
    });
  },

  async autorizacao(req: Request, res: Response): Promise<void> {
    const resposta = await consultarComAutorizacao(tokenDaRequisicao(req), async (ator, trx) => {
      const candidatas = ator.concessoes.filter((c) => !c.bloqueada && (!c.reservada || ator.administradorOriginal));
      const unidadeAssociada = candidatas.some((c) => c.operacao === 'SVO' && c.alcance === 'UNIDADES') &&
        await vinculacaoUnidadeSvo(ator, trx);
      const capacidades = [];
      const condicionadas = [];
      const operacoesSet = new Set<string>();
      for (const { codigo, modulo, operacao, alcance, reservada } of candidatas) {
        const acao = { codigo, modulo, operacao, alcance, reservada };
        const proprioDireto = alcance === 'PROPRIO' && (
          modulo === 'notificacoes' || codigo === 'motoristas.consultar_proprio' ||
          codigo === 'solicitacoes_adm.criar' || codigo === 'solicitacoes_adm.consultar_proprias' ||
          codigo === 'solicitacoes_adm.consultar_proprias_motorista' || codigo === 'viagens.consultar_proprias'
        );
        if (codigo === 'classes.atribuir' && !ator.administradorOriginal) {
          condicionadas.push({ ...acao, motivo: 'ATRIBUICAO_DELEGADA_INDISPONIVEL' });
        } else if (permiteCapacidade(ator, codigo, {
          operacao,
          unidadeAssociada: operacao === 'SVO' ? unidadeAssociada : (alcance === 'UNIDADES' ? true : undefined),
          titularId: proprioDireto ? ator.id : undefined,
        })) {
          capacidades.push(acao);
          operacoesSet.add(operacao);
        } else if (alcance === 'VINCULADO' || alcance === 'PROPRIO') {
          condicionadas.push({ ...acao, motivo: 'CONTEXTO_DO_RECURSO' });
          operacoesSet.add(operacao);
        } else if (alcance === 'UNIDADES') {
          condicionadas.push({ ...acao, motivo: 'UNIDADE_NAO_ASSOCIADA' });
        }
      }
      return {
        modo: 'COMPATIBILIDADE_LEGADA',
        versao_autorizacao: ator.versaoAutorizacao,
        classe: {
          id: ator.perfilAcessoId,
          nome: ator.nomeClasse,
          codigo_legado: ator.codigoLegado,
          versao_permissoes: ator.versaoPermissoes,
          protegida: ator.administradorOriginal,
        },
        operacoes: [...operacoesSet],
        associado_svo: unidadeAssociada,
        capacidades,
        condicionadas,
      };
    });
    res.set('Cache-Control', 'private, no-store').json(resposta);
  },

  async alterarSenha(req: Request, res: Response): Promise<void> {
    const dados = alterarSenhaSchema.parse(req.body);
    // Sessões anteriores deixam de valer; a atual recebe access token e cookie novos
    responderSessao(res, await authService.alterarPropriaSenha(usuarioAutenticado(req).id, dados));
  },
};
