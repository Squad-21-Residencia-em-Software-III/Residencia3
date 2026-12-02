import { Router, type Request, type RequestHandler } from 'express';
import { solicitacaoSvoExternaController } from '../controllers/solicitacaoSvoExternaController';
import { AppError } from '../errors/AppError';
import { exigirRecursoAtivo } from '../middlewares/exigirRecursoAtivo';
import { protegerTrabalhoPortalSvo, validarHoneypotPortalSvo } from '../middlewares/protegerPortalSvo';
import { verificarAcessoPortalSvo } from '../middlewares/verificarAcessoPortalSvo';
import {
  CABECALHO_CHAVE_IDEMPOTENCIA,
  CABECALHO_PROVA_TENTATIVA,
  cabecalhosCriacaoExternaSchema,
  solicitacaoSvoExternaSchema,
} from '../validators/solicitacaoSvoExternaSchemas';

// Nada trafega na URL: dado pessoal ou credencial em query string vai parar em log, proxy e histórico
const rejeitarQueryString: RequestHandler = (req, _res, next) => {
  if (Object.keys(req.query).length > 0) {
    throw new AppError('Esta rota não aceita parâmetros na URL.', 400, 'PARAMETROS_NA_URL_NAO_PERMITIDOS');
  }
  next();
};

// Checagem barata sem I/O: honeypot preenchido ou entrada estruturalmente inválida cobra apenas a cota por IP,
// nunca os contadores globais compartilhados de cadastro.
function cadastroEntradaInvalida(req: Request): boolean {
  const corpoBruto = req.body;
  if (!corpoBruto || typeof corpoBruto !== 'object' || Array.isArray(corpoBruto)) return true;
  const hp = (corpoBruto as Record<string, unknown>).website_hp;
  if (hp !== undefined && hp !== '') return true;
  const cabecalhos = cabecalhosCriacaoExternaSchema.safeParse({
    [CABECALHO_CHAVE_IDEMPOTENCIA]: req.get(CABECALHO_CHAVE_IDEMPOTENCIA),
    [CABECALHO_PROVA_TENTATIVA]: req.get(CABECALHO_PROVA_TENTATIVA),
  });
  if (!cabecalhos.success) return true;
  const { website_hp: _ignorado, ...corpoSemHp } = corpoBruto as Record<string, unknown>;
  return !solicitacaoSvoExternaSchema.safeParse(corpoSemHp).success;
}

export const solicitacaoSvoExternaRoutes = Router();

// Rota pública do portal (SCRUM-264 / SCRUM-271 / SCRUM-272). Montada em routes/index.ts ANTES de
// /solicitacoes-svo, para não passar pelos guards do roteador interno e sem afrouxá-los. A flag vale
// só para esta rota: as demais rotas de /externas (ex.: acompanhamento da SCRUM-266) têm flag própria.
// O Cache-Control: no-store vem do app (app.ts), para valer também nos erros antecipados.
// Honeypot e entradas inválidas consomem apenas a cota por IP antes do 400, sem drenar o teto global.
solicitacaoSvoExternaRoutes.post(
  '/',
  exigirRecursoAtivo('portalSvo'),
  rejeitarQueryString,
  verificarAcessoPortalSvo,
  protegerTrabalhoPortalSvo(
    'cadastrar',
    async (req, res) => {
      validarHoneypotPortalSvo(req);
      await solicitacaoSvoExternaController.criar(req, res);
    },
    { entradaInvalida: cadastroEntradaInvalida },
  ),
);
