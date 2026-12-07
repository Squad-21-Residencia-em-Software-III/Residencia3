import { Router } from 'express';
import { dashboardController } from '../controllers/dashboardController';
import { autenticar } from '../middlewares/autenticar';
import { exigirCapacidade } from '../middlewares/exigirCapacidade';

export const dashboardRoutes = Router();

// RF17 / SCRUM-400 / SCRUM-418: cada operação (ADM/SVO) depende da concessão efetiva
// dashboard.indicadores e da associação SVO quando o alcance SVO é UNIDADES.
dashboardRoutes.use(autenticar, exigirCapacidade('dashboard.indicadores'));

dashboardRoutes.get('/', dashboardController.consultar);
