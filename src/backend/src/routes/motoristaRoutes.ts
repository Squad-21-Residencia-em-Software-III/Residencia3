import { Router, type NextFunction, type Request, type Response } from 'express';
import { configConferenciaCnh } from '../config/conferenciaCnh';
import { configMotoristas } from '../config/motoristas';
import { motoristaController } from '../controllers/motoristaController';
import { AppError } from '../errors/AppError';
import { autenticar } from '../middlewares/autenticar';
import { exigirCapacidade } from '../middlewares/exigirCapacidade';

export const motoristaRoutes = Router();

// SCRUM-308: a escrita só existe depois da confirmação institucional (MOTORISTAS_ESCRITA_ATIVA).
// Fica depois da autorização para que classes sem permissão recebam 403 com a flag em qualquer estado.
function exigirEscritaMotoristas(_req: Request, _res: Response, next: NextFunction): void {
  if (!configMotoristas.escritaAtiva) throw new AppError('Recurso não encontrado', 404);
  next();
}

// SCRUM-310: conferências só depois do aceite da FSPH (CONFERENCIA_CNH_ATIVA), na mesma posição da cadeia.
function exigirConferenciaCnh(_req: Request, _res: Response, next: NextFunction): void {
  if (!configConferenciaCnh.ativa) throw new AppError('Recurso não encontrado', 404);
  next();
}

motoristaRoutes.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
motoristaRoutes.use(autenticar);

motoristaRoutes.get('/me', exigirCapacidade('motoristas.consultar_proprio'), motoristaController.me);

motoristaRoutes.get('/', exigirCapacidade('motoristas.consultar'), motoristaController.listar);

motoristaRoutes.get(
  '/usuarios-elegiveis',
  exigirCapacidade('motoristas.consultar_elegiveis'),
  exigirEscritaMotoristas,
  motoristaController.listarUsuariosElegiveis,
);
motoristaRoutes.get('/:id', exigirCapacidade('motoristas.consultar_cnh'), exigirEscritaMotoristas, motoristaController.buscar);
motoristaRoutes.post('/', exigirCapacidade('motoristas.criar'), exigirEscritaMotoristas, motoristaController.criar);
motoristaRoutes.patch('/:id', exigirCapacidade('motoristas.editar'), exigirEscritaMotoristas, motoristaController.atualizar);

motoristaRoutes.get(
  '/:id/conferencias',
  exigirCapacidade('motoristas.consultar_conferencias'),
  exigirConferenciaCnh,
  motoristaController.listarConferencias,
);
motoristaRoutes.post(
  '/:id/conferencias',
  exigirCapacidade('motoristas.registrar_conferencia'),
  exigirConferenciaCnh,
  motoristaController.registrarConferencia,
);
