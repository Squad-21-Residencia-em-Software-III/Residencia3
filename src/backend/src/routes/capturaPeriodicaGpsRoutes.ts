import { Router } from 'express';
import { AppError } from '../errors/AppError';
import { tokenDaRequisicao } from '../middlewares/autenticar';
import { exigirRecursoAtivo } from '../middlewares/exigirRecursoAtivo';
import { criarLimitador } from '../middlewares/limitarTentativasLogin';
import { authService } from '../services/authService';
import { consultarCapturaGps, ingerirLotePercursoGps } from '../services/ingestaoPercursoGps';
import { batchCapturaPeriodicaGpsSchema } from '../validators/capturaPeriodicaGpsSchemas';

export const capturaPeriodicaGpsRoutes = Router();

capturaPeriodicaGpsRoutes.use((_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});
capturaPeriodicaGpsRoutes.use(exigirRecursoAtivo('capturaPeriodica'));
capturaPeriodicaGpsRoutes.use(async (req, _res, next) => {
  const sessao = await authService.sessaoDeCaptura(tokenDaRequisicao(req));
  req.usuario = sessao.usuario;
  next();
});
capturaPeriodicaGpsRoutes.use(criarLimitador({
  limite: 30, janelaMs: 60_000, mensagem: 'Limite de requisições de captura GPS atingido.',
  chave: (req) => 'gps:' + req.usuario!.id,
}));

capturaPeriodicaGpsRoutes.get('/captura', async (req, res) => {
  if (Object.keys(req.query).length) throw new AppError('Consulta de captura GPS inválida.', 400);
  res.json(await consultarCapturaGps(tokenDaRequisicao(req)));
});
capturaPeriodicaGpsRoutes.post('/lotes', async (req, res) => {
  if (Object.keys(req.query).length || !req.is('application/json')) {
    throw new AppError('O lote GPS requer um corpo JSON.', 400);
  }
  const lote = batchCapturaPeriodicaGpsSchema.parse(req.body);
  const resultado = await ingerirLotePercursoGps(lote, tokenDaRequisicao(req));
  res.status(resultado.duplicado ? 200 : 201).json(resultado);
});
