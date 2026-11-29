import { Router } from 'express';
import { PERFIS } from '../constants/perfis';
import { AppError } from '../errors/AppError';
import { tokenDaRequisicao } from '../middlewares/autenticar';
import { autorizar } from '../middlewares/autorizar';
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
capturaPeriodicaGpsRoutes.use(async (req, res, next) => {
  const sessao = await authService.sessaoDeCaptura(tokenDaRequisicao(req));
  req.usuario = sessao.usuario;
  res.locals.sessaoGps = sessao;
  next();
});
capturaPeriodicaGpsRoutes.use(autorizar(PERFIS.MOTORISTA_FROTA, PERFIS.MOTORISTA_SVO));
capturaPeriodicaGpsRoutes.use(criarLimitador({
  limite: 30, janelaMs: 60_000, mensagem: 'Limite de requisições de captura GPS atingido.',
  chave: (req) => 'gps:' + req.usuario!.id,
}));

capturaPeriodicaGpsRoutes.get('/captura', async (req, res) => {
  if (Object.keys(req.query).length) throw new AppError('Consulta de captura GPS inválida.', 400);
  res.json(await consultarCapturaGps(res.locals.sessaoGps));
});
capturaPeriodicaGpsRoutes.post('/lotes', async (req, res) => {
  if (Object.keys(req.query).length || !req.is('application/json')) {
    throw new AppError('O lote GPS requer um corpo JSON.', 400);
  }
  const lote = batchCapturaPeriodicaGpsSchema.parse(req.body);
  const resultado = await ingerirLotePercursoGps(lote, res.locals.sessaoGps);
  res.status(resultado.duplicado ? 200 : 201).json(resultado);
});
