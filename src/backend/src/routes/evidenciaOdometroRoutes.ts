import type { NextFunction, Request, Response } from 'express';
import { Router } from 'express';
import multer from 'multer';
import { evidenciaOdometroController } from '../controllers/evidenciaOdometroController';
import { AppError } from '../errors/AppError';
import { autenticar } from '../middlewares/autenticar';
import { exigirCapacidade } from '../middlewares/exigirCapacidade';
import { criarLimitadorConcorrencia } from '../middlewares/limitarConcorrencia';
import { criarLimitadorTempo } from '../middlewares/limitarTempoRequisicao';
import { executarComSessaoAutenticada, lerContextoSessao } from '../services/contextoSessao';
import {
  armazenamentoConfigurado,
  MENSAGEM_ARMAZENAMENTO_DESATIVADO,
} from '../services/armazenamentoEvidencias';
import { TAMANHO_MAXIMO_FOTO_BYTES } from '../services/imagemEvidencias';

// Fotos do odômetro (SCRUM-208/209). Contrato: docs/evidencias-odometro.md
export const evidenciaOdometroRoutes = Router();

// Envio de foto pelo celular pode ser lento: tempo próprio, maior que o geral da API
export const TEMPO_ENVIO_FOTO_MS = 60_000;

export function ehEnvioDeFotoOdometro(req: Request): boolean {
  return req.method === 'POST' && /^\/api\/evidencias-odometro\/?$/.test(req.path);
}

const limitarEnvios = criarLimitadorConcorrencia(() => 2);
const limitarLeituras = criarLimitadorConcorrencia(() => 4);

// Arquivo só na memória (nunca no disco temporário); um arquivo e poucos campos curtos
const receberArquivo = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: TAMANHO_MAXIMO_FOTO_BYTES, files: 1, fields: 4, fieldSize: 200, parts: 5 },
}).single('arquivo');

function receberFoto(req: Request, res: Response, next: NextFunction): void {
  const continuarComSessao = (erro?: unknown) => {
    if (erro) return next(erro);
    if (req.usuario) {
      executarComSessaoAutenticada(lerContextoSessao(req.usuario), () => next());
      return;
    }
    next();
  };
  receberArquivo(req, res, (erro: unknown) => {
    if (!erro) return continuarComSessao();
    if (erro instanceof multer.MulterError) {
      return next(
        erro.code === 'LIMIT_FILE_SIZE'
          ? new AppError('A foto deve ter no máximo 10 MB', 413)
          : new AppError('Envio inválido: mande apenas a foto no campo "arquivo" e os campos da viagem', 400)
      );
    }
    next(erro);
  });
}

// Sem armazenamento configurado, recusa antes de receber o arquivo
function exigirArmazenamento(_req: Request, _res: Response, next: NextFunction): void {
  if (!armazenamentoConfigurado()) {
    throw new AppError(MENSAGEM_ARMAZENAMENTO_DESATIVADO, 503);
  }
  next();
}

evidenciaOdometroRoutes.use(autenticar);

evidenciaOdometroRoutes.post(
  '/',
  criarLimitadorTempo(() => TEMPO_ENVIO_FOTO_MS),
  exigirCapacidade('odometro.enviar'),
  exigirArmazenamento,
  limitarEnvios,
  receberFoto,
  evidenciaOdometroController.enviar,
);

// Motoristas consultam só a situação da própria viagem (o modal sabe se a foto já foi registrada)
evidenciaOdometroRoutes.get('/', exigirCapacidade('odometro.consultar'), evidenciaOdometroController.consultar);

evidenciaOdometroRoutes.get('/configuracao', exigirCapacidade('odometro.consultar_configuracao'), evidenciaOdometroController.configuracao);
evidenciaOdometroRoutes.get('/excecoes', exigirCapacidade('odometro.consultar_excecoes'), evidenciaOdometroController.listarExcecoes);
evidenciaOdometroRoutes.post('/excecoes', exigirCapacidade('odometro.solicitar_excecao'), evidenciaOdometroController.solicitarExcecao);
evidenciaOdometroRoutes.patch('/excecoes/:id', exigirCapacidade('odometro.decidir_excecao'), evidenciaOdometroController.decidirExcecao);
evidenciaOdometroRoutes.get('/:id/arquivo', exigirCapacidade('odometro.consultar_arquivo'), limitarLeituras, evidenciaOdometroController.arquivo);
