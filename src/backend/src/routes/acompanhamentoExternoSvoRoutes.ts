import { Router } from 'express';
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
// Conta apenas falhas reais de entrada/credencial (400/401/404). Respostas 429 (cota do portal),
// 5xx (infraestrutura/timeout) e 409 (conflito com credencial valida) nao penalizam NAT hospitalar.
export const limitarTentativasAcompanhamentoExterno = criarLimitador({
  janelaMs: QUINZE_MINUTOS_MS,
  limite: 15,
  somenteFalhas: true,
  considerarSucesso: (_req, res) => ![400, 401, 404].includes(res.statusCode),
  mensagem:
    'Muitas tentativas de consulta com credencial inválida. Aguarde alguns minutos antes de tentar novamente.',
});

export const acompanhamentoExternoSvoRoutes = Router();

acompanhamentoExternoSvoRoutes.post(
  '/pedido-cancelamento',
  aplicarCabecalhosSemCachePublicoMiddleware,
  exigirRecursoAtivo('acompanhamentoExterno'),
  limitarTentativasAcompanhamentoExterno,
  protegerTrabalhoPortalSvo('acompanhar', cancelamentoExternoSvoController.pedir),
);

// Middlewares aplicados por endpoint (sem .use global) para manter independencia entre flags
// de portal de cadastro (portalSvo) e consulta publica (acompanhamentoExterno) no prefixo /externas.

// 1. Consulta por POST com protocolo e credencial no body ou no header X-Credencial-Acompanhamento
acompanhamentoExternoSvoRoutes.post(
  '/acompanhamento',
  aplicarCabecalhosSemCachePublicoMiddleware,
  exigirRecursoAtivo('acompanhamentoExterno'),
  limitarTentativasAcompanhamentoExterno,
  protegerTrabalhoPortalSvo('acompanhar', acompanhamentoExternoSvoController.consultarPorPost),
);

// 2. Consulta por GET com protocolo no path e credencial exclusivamente no header X-Credencial-Acompanhamento
acompanhamentoExternoSvoRoutes.get(
  '/acompanhamento/:protocolo',
  aplicarCabecalhosSemCachePublicoMiddleware,
  exigirRecursoAtivo('acompanhamentoExterno'),
  limitarTentativasAcompanhamentoExterno,
  protegerTrabalhoPortalSvo('acompanhar', acompanhamentoExternoSvoController.consultarPorProtocoloNoPath),
);

// 3. Recuperacao autenticada de comprovante (protocolo + credencial) apos perda da resposta no POST de criacao
acompanhamentoExternoSvoRoutes.post(
  '/recuperar-comprovante',
  aplicarCabecalhosSemCachePublicoMiddleware,
  exigirRecursoAtivo('portalSvo'),
  limitarTentativasAcompanhamentoExterno,
  protegerTrabalhoPortalSvo('recuperar', acompanhamentoExternoSvoController.recuperarComprovanteTentativa),
);

// 4. Correção pública de contato e localização.
acompanhamentoExternoSvoRoutes.post(
  '/correcao',
  aplicarCabecalhosSemCachePublicoMiddleware,
  exigirRecursoAtivo('acompanhamentoExterno'),
  limitarTentativasAcompanhamentoExterno,
  protegerTrabalhoPortalSvo('acompanhar', correcaoExternaSvoController.corrigir),
);
