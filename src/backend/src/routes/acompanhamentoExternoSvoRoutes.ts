import { Router, type Request, type RequestHandler, type Response } from 'express';
import { ipKeyGenerator } from 'express-rate-limit';
import { cancelamentoExternoSvoController } from '../controllers/cancelamentoExternoSvoController';
import {
  acompanhamentoExternoSvoController,
  aplicarCabecalhosSemCachePublicoMiddleware,
} from '../controllers/acompanhamentoExternoSvoController';
import { correcaoExternaSvoController } from '../controllers/correcaoExternaSvoController';
import { exigirRecursoAtivo } from '../middlewares/exigirRecursoAtivo';
import { criarLimitador } from '../middlewares/limitarTentativasLogin';
import { protegerTrabalhoPortalSvo } from '../middlewares/protegerPortalSvo';
import {
  CABECALHO_CHAVE_IDEMPOTENCIA,
  CABECALHO_CODIGO_RECUPERACAO,
  CABECALHO_CREDENCIAL_EXTERNA,
  CABECALHO_PROVA_TENTATIVA,
  chaveIdempotenciaCriacaoSchema,
  concluirRecuperacaoAcessoSchema,
  consultarAcompanhamentoBodySchema,
  provaTentativaCriacaoSchema,
  recuperarComprovanteTentativaSchema,
} from '../validators/acompanhamentoExternoSvoSchemas';
import {
  cabecalhosAlteracaoExternaSvoSchema,
  correcaoExternaSvoSchema,
  pedidoCancelamentoExternoSvoSchema,
  solicitacaoSvoExternaSchema,
} from '../validators/solicitacaoSvoExternaSchemas';

const QUINZE_MINUTOS_MS = 15 * 60 * 1000;
const LIMITE_FALHAS_CREDENCIAL = 15;
const LIMITE_FALHAS_RECUPERACAO = 10;
const MENSAGEM_BLOQUEIO_CREDENCIAL =
  'Muitas tentativas de consulta com credencial inválida. Aguarde alguns minutos antes de tentar novamente.';
const MENSAGEM_BLOQUEIO_RECUPERACAO =
  'Muitas tentativas de recuperação de acesso inválidas. Aguarde alguns minutos antes de tentar novamente.';

// Rate-limit especifico contra enumeracao de protocolos e forca bruta de credenciais (SCRUM-266):
// Conta apenas falhas reais de entrada/credencial (400/401/404), ignorando 429, 5xx e 409 com credencial valida.
// IPs ja bloqueados sao barrados em memoria ANTES da cota PostgreSQL (zero carga e zero dreno da cota global);
// IPs ainda nao bloqueados passam pela cota antes de incrementar o contador, evitando falso bloqueio em rajadas paralelas.
export const limitarTentativasAcompanhamentoExterno = criarLimitador({
  janelaMs: QUINZE_MINUTOS_MS,
  limite: LIMITE_FALHAS_CREDENCIAL,
  somenteFalhas: true,
  considerarSucesso: (_req, res) => ![400, 401, 404].includes(res.statusCode),
  mensagem: MENSAGEM_BLOQUEIO_CREDENCIAL,
});

// Rate-limit dedicado para resgate público de código de recuperação de acesso (SCRUM-322).
export const limitarTentativasRecuperacaoAcesso = criarLimitador({
  janelaMs: QUINZE_MINUTOS_MS,
  limite: LIMITE_FALHAS_RECUPERACAO,
  somenteFalhas: true,
  considerarSucesso: (_req, res) => ![400, 401, 404].includes(res.statusCode),
  mensagem: MENSAGEM_BLOQUEIO_RECUPERACAO,
});

const bloquearSeRecuperacaoJaExcedida: RequestHandler = async (req, res, next) => {
  const chave = ipKeyGenerator(req.ip ?? req.socket.remoteAddress ?? '');
  const estado = await limitarTentativasRecuperacaoAcesso.getKey(chave);
  if (
    estado &&
    estado.totalHits >= LIMITE_FALHAS_RECUPERACAO &&
    (!estado.resetTime || estado.resetTime.getTime() > Date.now())
  ) {
    const segundos = estado.resetTime
      ? Math.max(1, Math.ceil((estado.resetTime.getTime() - Date.now()) / 1000))
      : 60;
    res.set('Retry-After', String(segundos)).status(429).json({ erro: MENSAGEM_BLOQUEIO_RECUPERACAO });
    return;
  }
  next();
};

// Recusa imediatamente em memoria IPs ja bloqueados por forca bruta, sem tocar no banco nem gastar cota global.
const bloquearSeCredencialJaExcedida: RequestHandler = async (req, res, next) => {
  const chave = ipKeyGenerator(req.ip ?? req.socket.remoteAddress ?? '');
  const estado = await limitarTentativasAcompanhamentoExterno.getKey(chave);
  if (
    estado &&
    estado.totalHits >= LIMITE_FALHAS_CREDENCIAL &&
    (!estado.resetTime || estado.resetTime.getTime() > Date.now())
  ) {
    const segundos = estado.resetTime
      ? Math.max(1, Math.ceil((estado.resetTime.getTime() - Date.now()) / 1000))
      : 60;
    res.set('Retry-After', String(segundos)).status(429).json({ erro: MENSAGEM_BLOQUEIO_CREDENCIAL });
    return;
  }
  next();
};

function lerCabecalhoSimples(req: Request, nome: string): string | undefined {
  const valor = req.headers[nome.toLowerCase()];
  if (Array.isArray(valor)) return valor[0]?.trim();
  return typeof valor === 'string' ? valor.trim() : undefined;
}

function acompanhamentoPostInvalido(req: Request): boolean {
  if (Object.keys(req.query ?? {}).length > 0) return true;
  const parsed = consultarAcompanhamentoBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) return true;
  const header = lerCabecalhoSimples(req, CABECALHO_CREDENCIAL_EXTERNA);
  const credencial = parsed.data.credencial ?? header ?? '';
  if (!credencial) return true;
  if (parsed.data.credencial && header && parsed.data.credencial !== header) return true;
  return false;
}

function acompanhamentoGetInvalido(req: Request): boolean {
  if (Object.keys(req.query ?? {}).length > 0) return true;
  const protocolo = typeof req.params.protocolo === 'string' ? req.params.protocolo.trim() : '';
  const credencial = lerCabecalhoSimples(req, CABECALHO_CREDENCIAL_EXTERNA) ?? '';
  return !protocolo || !credencial;
}

function recuperacaoInvalida(req: Request): boolean {
  if (Object.keys(req.query ?? {}).length > 0) return true;
  const parsed = recuperarComprovanteTentativaSchema.safeParse(req.body ?? {});
  if (!parsed.success) return true;
  const chave = parsed.data.chave_idempotencia ?? lerCabecalhoSimples(req, CABECALHO_CHAVE_IDEMPOTENCIA) ?? '';
  const prova = parsed.data.prova_tentativa ?? lerCabecalhoSimples(req, CABECALHO_PROVA_TENTATIVA) ?? '';
  if (!chaveIdempotenciaCriacaoSchema.safeParse(chave).success) return true;
  if (!provaTentativaCriacaoSchema.safeParse(prova).success) return true;
  return !solicitacaoSvoExternaSchema.safeParse(parsed.data.payload).success;
}

function correcaoInvalida(req: Request): boolean {
  if (Object.keys(req.query ?? {}).length > 0) return true;
  if (!correcaoExternaSvoSchema.safeParse(req.body ?? {}).success) return true;
  return !cabecalhosAlteracaoExternaSvoSchema.safeParse(req.headers).success;
}

function cancelamentoInvalido(req: Request): boolean {
  if (Object.keys(req.query ?? {}).length > 0) return true;
  if (!pedidoCancelamentoExternoSvoSchema.safeParse(req.body ?? {}).success) return true;
  return !cabecalhosAlteracaoExternaSvoSchema.safeParse(req.headers).success;
}

function recuperacaoAcessoInvalida(req: Request): boolean {
  if (Object.keys(req.query ?? {}).length > 0) return true;
  const parsed = concluirRecuperacaoAcessoSchema.safeParse(req.body ?? {});
  if (!parsed.success) return true;
  const header = lerCabecalhoSimples(req, CABECALHO_CODIGO_RECUPERACAO);
  const codigo = parsed.data.codigo_recuperacao ?? header ?? '';
  if (!codigo) return true;
  if (parsed.data.codigo_recuperacao && header && parsed.data.codigo_recuperacao !== header) {
    return true;
  }
  return false;
}

// Executa o limitador de credenciais dentro da vaga de concorrência do portal:
// - Se o limitador bloquear (429) ou o cliente desconectar antes do next(), encerra sem invocar o controller fora da vaga.
// - Quando o controller começa, remove os listeners de finish/close para manter a vaga até o trabalho real terminar.
function executarComLimitador(
  limitador: RequestHandler,
  executar: (req: Request, res: Response) => Promise<void>,
): (req: Request, res: Response) => Promise<void> {
  return (req, res) =>
    new Promise<void>((resolve, reject) => {
      let finalizado = false;
      const concluir = (acao: () => void) => {
        if (finalizado) return;
        finalizado = true;
        res.off('finish', aoEncerrarResposta);
        res.off('close', aoEncerrarResposta);
        acao();
      };
      const aoEncerrarResposta = () => concluir(resolve);
      res.once('finish', aoEncerrarResposta);
      res.once('close', aoEncerrarResposta);

      limitador(req, res, (erro?: unknown) => {
        if (finalizado) return;
        if (erro) {
          concluir(() => reject(erro));
          return;
        }
        res.off('finish', aoEncerrarResposta);
        res.off('close', aoEncerrarResposta);
        executar(req, res).then(
          () => concluir(resolve),
          (err) => concluir(() => reject(err)),
        );
      });
    });
}

export const acompanhamentoExternoSvoRoutes = Router();

acompanhamentoExternoSvoRoutes.post(
  '/pedido-cancelamento',
  aplicarCabecalhosSemCachePublicoMiddleware,
  exigirRecursoAtivo('acompanhamentoExterno'),
  bloquearSeCredencialJaExcedida,
  protegerTrabalhoPortalSvo(
    'acompanhar',
    executarComLimitador(limitarTentativasAcompanhamentoExterno, cancelamentoExternoSvoController.pedir),
    { entradaInvalida: cancelamentoInvalido },
  ),
);

// Middlewares aplicados por endpoint (sem .use global) para manter independencia entre flags
// de portal de cadastro (portalSvo) e consulta publica (acompanhamentoExterno) no prefixo /externas.

// 1. Consulta por POST com protocolo e credencial no body ou no header X-Credencial-Acompanhamento
acompanhamentoExternoSvoRoutes.post(
  '/acompanhamento',
  aplicarCabecalhosSemCachePublicoMiddleware,
  exigirRecursoAtivo('acompanhamentoExterno'),
  bloquearSeCredencialJaExcedida,
  protegerTrabalhoPortalSvo(
    'acompanhar',
    executarComLimitador(limitarTentativasAcompanhamentoExterno, acompanhamentoExternoSvoController.consultarPorPost),
    { entradaInvalida: acompanhamentoPostInvalido },
  ),
);

// 2. Consulta por GET com protocolo no path e credencial exclusivamente no header X-Credencial-Acompanhamento
acompanhamentoExternoSvoRoutes.get(
  '/acompanhamento/:protocolo',
  aplicarCabecalhosSemCachePublicoMiddleware,
  exigirRecursoAtivo('acompanhamentoExterno'),
  bloquearSeCredencialJaExcedida,
  protegerTrabalhoPortalSvo(
    'acompanhar',
    executarComLimitador(
      limitarTentativasAcompanhamentoExterno,
      acompanhamentoExternoSvoController.consultarPorProtocoloNoPath,
    ),
    { entradaInvalida: acompanhamentoGetInvalido },
  ),
);

// 3. Recuperacao autenticada de comprovante (protocolo + credencial) apos perda da resposta no POST de criacao
acompanhamentoExternoSvoRoutes.post(
  '/recuperar-comprovante',
  aplicarCabecalhosSemCachePublicoMiddleware,
  exigirRecursoAtivo('portalSvo'),
  bloquearSeCredencialJaExcedida,
  protegerTrabalhoPortalSvo(
    'recuperar',
    executarComLimitador(
      limitarTentativasAcompanhamentoExterno,
      acompanhamentoExternoSvoController.recuperarComprovanteTentativa,
    ),
    { entradaInvalida: recuperacaoInvalida },
  ),
);

// 4. Correção pública de contato e localização.
acompanhamentoExternoSvoRoutes.post(
  '/correcao',
  aplicarCabecalhosSemCachePublicoMiddleware,
  exigirRecursoAtivo('acompanhamentoExterno'),
  bloquearSeCredencialJaExcedida,
  protegerTrabalhoPortalSvo(
    'acompanhar',
    executarComLimitador(limitarTentativasAcompanhamentoExterno, correcaoExternaSvoController.corrigir),
    { entradaInvalida: correcaoInvalida },
  ),
);

// 5. Recuperação assistida de acesso (código de uso único + confirmação do contato cadastrado - SCRUM-322).
acompanhamentoExternoSvoRoutes.post(
  '/recuperar-acesso',
  aplicarCabecalhosSemCachePublicoMiddleware,
  exigirRecursoAtivo('acompanhamentoExterno'),
  bloquearSeRecuperacaoJaExcedida,
  protegerTrabalhoPortalSvo(
    'recuperar',
    executarComLimitador(
      limitarTentativasRecuperacaoAcesso,
      acompanhamentoExternoSvoController.concluirRecuperacaoAcesso,
    ),
    { entradaInvalida: recuperacaoAcessoInvalida },
  ),
);
