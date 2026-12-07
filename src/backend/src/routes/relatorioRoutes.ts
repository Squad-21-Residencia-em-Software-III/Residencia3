import { Router } from 'express';
import { relatorioController } from '../controllers/relatorioController';
import { autenticar } from '../middlewares/autenticar';

export const relatorioRoutes = Router();

relatorioRoutes.use(autenticar);

relatorioRoutes.get('/', relatorioController.listar);
relatorioRoutes.get('/:tipo/exportar', relatorioController.exportar);
