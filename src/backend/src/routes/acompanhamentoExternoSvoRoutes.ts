import { Router, type Request, type RequestHandler, type Response } from 'express';
import { cancelamentoExternoSvoController } from '../controllers/cancelamentoExternoSvoController';
import {
  acompanhamentoExternoSvoController,
  aplicarCabecalhosSemCachePublicoMiddleware,
} from '../controllers/acompanhamentoExternoSvoController';
import { correcaoExternaSvoController } from '../controllers/correcaoExternaSvoController';
import { exigirRecursoAtivo } from '../middlewares/exigirRecursoAtivo';
import { criarLimitador } from '../middlewares/limitarTentativasLogin';
import { protegerTrabalhoPortalSvo } from '../middlewares/protegerPortalSvo';

const QUINZE_MINUTOS_MS = 15 * 60 * 1000;

// Rate-limit especifico contra enumeracao de protocolos e forca bruta de credenciais (SCRUM-266):
// Roda dentro de protegerTrabalhoPortalSvo para que rejeicoes de cota/concorrencia (429 PORTAL_LIMITE),
// inclusive em rajadas paralelas, nunca entrem no contador de credenciais; adicionalmente conta apenas
// falhas reais de entrada/credencial (400/401/404), ignorando 429, 5xx e 409 (conflito com credencial valida).
export const limitarTentativasAcompanhamentoExterno = criarLimitador({
  janelaMs: QUINZE_MINUTOS_MS,
  limite: 15,
  somenteFalhas: true,
  considerarSucesso: (_req, res) => ![400, 401, 404].includes(res.statusCode),
  mensagem:
    'Muitas tentativas de consulta com credencial inválida. Aguarde alguns minutos antes de tentar novamente.',
});

// Executa o limitador de credenciais dentro da vaga de concorrência do portal sem liberar a vaga
// antecipadamente após timeout/close quando o controlador já está em execução.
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
  protegerTrabalhoPortalSvo(
    'acompanhar',
    executarComLimitador(limitarTentativasAcompanhamentoExterno, cancelamentoExternoSvoController.pedir),
  ),
);

// Middlewares aplicados por endpoint (sem .use global) para manter independencia entre flags
// de portal de cadastro (portalSvo) e consulta publica (acompanhamentoExterno) no prefixo /externas.

// 1. Consulta por POST com protocolo e credencial no body ou no header X-Credencial-Acompanhamento
acompanhamentoExternoSvoRoutes.post(
  '/acompanhamento',
  aplicarCabecalhosSemCachePublicoMiddleware,
  exigirRecursoAtivo('acompanhamentoExterno'),
  protegerTrabalhoPortalSvo(
    'acompanhar',
    executarComLimitador(limitarTentativasAcompanhamentoExterno, acompanhamentoExternoSvoController.consultarPorPost),
  ),
);

// 2. Consulta por GET com protocolo no path e credencial exclusivamente no header X-Credencial-Acompanhamento
acompanhamentoExternoSvoRoutes.get(
  '/acompanhamento/:protocolo',
  aplicarCabecalhosSemCachePublicoMiddleware,
  exigirRecursoAtivo('acompanhamentoExterno'),
  protegerTrabalhoPortalSvo(
    'acompanhar',
    executarComLimitador(
      limitarTentativasAcompanhamentoExterno,
      acompanhamentoExternoSvoController.consultarPorProtocoloNoPath,
    ),
  ),
);

// 3. Recuperacao autenticada de comprovante (protocolo + credencial) apos perda da resposta no POST de criacao
acompanhamentoExternoSvoRoutes.post(
  '/recuperar-comprovante',
  aplicarCabecalhosSemCachePublicoMiddleware,
  exigirRecursoAtivo('portalSvo'),
  protegerTrabalhoPortalSvo(
    'recuperar',
    executarComLimitador(
      limitarTentativasAcompanhamentoExterno,
      acompanhamentoExternoSvoController.recuperarComprovanteTentativa,
    ),
  ),
);

// 4. Correção pública de contato e localização.
acompanhamentoExternoSvoRoutes.post(
  '/correcao',
  aplicarCabecalhosSemCachePublicoMiddleware,
  exigirRecursoAtivo('acompanhamentoExterno'),
  protegerTrabalhoPortalSvo(
    'acompanhar',
    executarComLimitador(limitarTentativasAcompanhamentoExterno, correcaoExternaSvoController.corrigir),
  ),
);
