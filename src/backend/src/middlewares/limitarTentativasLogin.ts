import type { NextFunction, Request, Response } from 'express';
import { rateLimit, type Options } from 'express-rate-limit';
import { env } from '../config/env';

// Limites de requisição por tipo de operação (docs/limites-e-timeouts.md).
// A contagem é por req.ip: o TRUST_PROXY define o caminho direto, e identificarCliente o ajusta
// no caminho da Vercel, autenticado pelo PROXY_SECRET (docs/seguranca-http.md). O keyGenerator
// padrão é mantido de propósito: é nele que rodam as validações do express-rate-limit, que
// acusam trust proxy permissivo ou X-Forwarded-For inesperado (TRUST_PROXY ausente atrás de um
// proxy) com erros ERR_ERL_* no log.
// A memória é local, por instância.

const QUINZE_MINUTOS = 15 * 60 * 1000;
const UM_MINUTO = 60 * 1000;

interface OpcoesLimitador {
  limite: number | (() => number);
  mensagem: string;
  janelaMs?: number;
  // true: só as respostas com erro contam (login e refresh, onde importa a tentativa recusada)
  somenteFalhas?: boolean;
  // Permite classificar explicitamente quais respostas não devem contar como falha (ex.: 429/503 de infraestrutura).
  considerarSucesso?: (req: Request, res: Response) => boolean;
  pular?: (req: Request) => boolean;
  // Chave própria (ex.: por usuário, depois do autenticar). Sem ela, conta por IP com as validações padrão.
  chave?: (req: Request) => string;
}

export function criarLimitador(limiteOuOpcoes: number | OpcoesLimitador, mensagem?: string) {
  const config: OpcoesLimitador =
    typeof limiteOuOpcoes === 'number'
      ? { limite: limiteOuOpcoes, mensagem: mensagem ?? 'Muitas requisições.', somenteFalhas: true }
      : limiteOuOpcoes;
  const { limite } = config;
  const opcoes: Partial<Options> = {
    windowMs: config.janelaMs ?? QUINZE_MINUTOS,
    // O limite é lido a cada requisição, para refletir a configuração atual
    limit: typeof limite === 'function' ? () => limite() : limite,
    skipSuccessfulRequests: config.somenteFalhas ?? false,
    ...(config.considerarSucesso ? { requestWasSuccessful: config.considerarSucesso } : {}),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    validate: { trustProxy: true, xForwardedForHeader: true },
    message: { erro: config.mensagem },
    ...(config.pular ? { skip: config.pular } : {}),
    ...(config.chave ? { keyGenerator: config.chave } : {}),
  };
  return rateLimit(opcoes);
}

// ---- Autenticação: sempre ativos, contam apenas as tentativas recusadas ----

export const limitarTentativasLogin = criarLimitador(
  10,
  'Muitas tentativas de login. Tente novamente em alguns minutos.'
);

// Renovações recusadas (refresh token inválido) também são limitadas
export const limitarRenovacoesSessao = criarLimitador(
  20,
  'Muitas tentativas de renovação de sessão. Tente novamente em alguns minutos.'
);

// ---- Limites gerais da API, por minuto e por IP ----

const limitesDesligados = () => !env.limitarRequisicoes;
// Login e refresh já têm limites próprios, mais restritivos e voltados a tentativas recusadas
const ROTAS_COM_LIMITE_PROPRIO = new Set(['/auth/login', '/auth/refresh']);

export const limitarLeitura = criarLimitador({
  janelaMs: UM_MINUTO,
  limite: () => env.rateLimitLeituraPorMin,
  mensagem: 'Muitas consultas em pouco tempo. Aguarde alguns instantes e tente novamente.',
  pular: limitesDesligados,
});

export const limitarEscrita = criarLimitador({
  janelaMs: UM_MINUTO,
  limite: () => env.rateLimitEscritaPorMin,
  mensagem: 'Muitas alterações em pouco tempo. Aguarde alguns instantes e tente novamente.',
  pular: (req) => limitesDesligados() || ROTAS_COM_LIMITE_PROPRIO.has(req.path),
});

// Consultas que agregam muitos dados (dashboard, auditoria): limite menor, somado ao de leitura
export const limitarConsultasPesadas = criarLimitador({
  janelaMs: UM_MINUTO,
  limite: () => env.rateLimitPesadasPorMin,
  mensagem: 'Muitas consultas a relatórios em pouco tempo. Aguarde um minuto e tente novamente.',
  pular: limitesDesligados,
});

const METODOS_LEITURA = new Set(['GET', 'HEAD']);

export type ClasseOperacaoRateLimit =
  | 'portal_cadastro'
  | 'portal_auxiliar_escrita'
  | 'portal_auxiliar_leitura'
  | 'leitura'
  | 'escrita';

// Classificação explícita de método + rota efetiva do Portal Público SVO (SCRUM-271),
// respeitando o matching real do Express (case-insensitive, barra final simples opcional, HEAD/GET).
// Nenhuma exclusão ampla por prefixo, header ou parâmetro: caminhos não reconhecidos caem no limite geral.
const ROTA_PORTAL_SVO_CADASTRO = /^\/solicitacoes-svo\/externas\/?$/i;
const ROTAS_PORTAL_SVO_AUXILIAR_ESCRITA = [
  /^\/solicitacoes-svo\/externas\/acompanhamento\/?$/i,
  /^\/solicitacoes-svo\/externas\/recuperar-comprovante\/?$/i,
  /^\/solicitacoes-svo\/externas\/correcao\/?$/i,
  /^\/solicitacoes-svo\/externas\/pedido-cancelamento\/?$/i,
];
const ROTAS_PORTAL_SVO_AUXILIAR_LEITURA = [
  /^\/solicitacoes-svo\/externas\/acompanhamento\/[^/]+\/?$/i,
  /^\/portal-svo\/mapas\/buscar\/?$/i,
  /^\/portal-svo\/mapas\/reverso\/?$/i,
];

export function classificarOperacaoRateLimit(
  method: string,
  path: string,
): ClasseOperacaoRateLimit {
  const metodo = method.toUpperCase();
  if (metodo === 'POST') {
    if (ROTA_PORTAL_SVO_CADASTRO.test(path)) return 'portal_cadastro';
    if (ROTAS_PORTAL_SVO_AUXILIAR_ESCRITA.some((padrao) => padrao.test(path))) {
      return 'portal_auxiliar_escrita';
    }
    return 'escrita';
  }
  if (METODOS_LEITURA.has(metodo)) {
    if (ROTAS_PORTAL_SVO_AUXILIAR_LEITURA.some((padrao) => padrao.test(path))) {
      return 'portal_auxiliar_leitura';
    }
    return 'leitura';
  }
  return 'escrita';
}

// Limitadores gerais segregados para as entradas públicas reconhecidas do Portal SVO:
// - Cadastro público tem contador próprio por IP, isolado de rotas auxiliares e de rotas internas.
// - Rotas auxiliares públicas têm contadores próprios de escrita e leitura, protegendo a entrada
//   inclusive com flags desligadas, corpo malformado ou excesso de 429 nas cotas PostgreSQL,
//   sem contaminar nem o orçamento de cadastro nem as operações internas no mesmo NAT.
export const limitarPortalSvoCadastro = criarLimitador({
  janelaMs: UM_MINUTO,
  limite: () => env.rateLimitEscritaPorMin,
  mensagem: 'Muitas solicitações ao portal em pouco tempo. Aguarde alguns instantes e tente novamente.',
  pular: limitesDesligados,
});

export const limitarPortalSvoAuxiliarEscrita = criarLimitador({
  janelaMs: UM_MINUTO,
  limite: () => env.rateLimitEscritaPorMin,
  mensagem: 'Muitas operações auxiliares no portal em pouco tempo. Aguarde alguns instantes e tente novamente.',
  pular: limitesDesligados,
});

export const limitarPortalSvoAuxiliarLeitura = criarLimitador({
  janelaMs: UM_MINUTO,
  limite: () => env.rateLimitLeituraPorMin,
  mensagem: 'Muitas consultas públicas ao portal em pouco tempo. Aguarde alguns instantes e tente novamente.',
  pular: limitesDesligados,
});

// Leitura, escrita e classes públicas do portal SVO têm contadores independentes por IP.
export function limitarPorTipoDeOperacao(req: Request, res: Response, next: NextFunction): void {
  const classe = classificarOperacaoRateLimit(req.method, req.path);
  const limitador =
    classe === 'portal_cadastro'
      ? limitarPortalSvoCadastro
      : classe === 'portal_auxiliar_escrita'
        ? limitarPortalSvoAuxiliarEscrita
        : classe === 'portal_auxiliar_leitura'
          ? limitarPortalSvoAuxiliarLeitura
          : classe === 'leitura'
            ? limitarLeitura
            : limitarEscrita;
  void limitador(req, res, next);
}
