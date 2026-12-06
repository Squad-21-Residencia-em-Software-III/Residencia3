import { Router } from 'express';
import { PERFIS } from '../constants/perfis';
import { dashboardController } from '../controllers/dashboardController';
import { autenticar } from '../middlewares/autenticar';
import { autorizar } from '../middlewares/autorizar';

export const dashboardRoutes = Router();

// RF17: Administrador (as duas frotas) e Gestor de Frota (administrativa). SCRUM-400: o Gestor SVO
// também tem a Central no Início (inicio.painelGerencial); recebe só os indicadores da operação SVO.
dashboardRoutes.use(autenticar, autorizar(PERFIS.ADMINISTRADOR, PERFIS.GESTOR_FROTA, PERFIS.GESTOR_SVO));

dashboardRoutes.get('/', dashboardController.consultar);
