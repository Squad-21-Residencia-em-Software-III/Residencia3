import { Router } from 'express';
import { classesAcessoController } from '../controllers/classesAcessoController';
import { autenticar } from '../middlewares/autenticar';

export const classesAcessoRoutes = Router();

classesAcessoRoutes.use(autenticar);
classesAcessoRoutes.get('/catalogo', classesAcessoController.catalogo);
classesAcessoRoutes.get('/', classesAcessoController.listar);
classesAcessoRoutes.post('/', classesAcessoController.criar);
classesAcessoRoutes.patch('/usuarios/:usuarioId/classe', classesAcessoController.atribuir);
classesAcessoRoutes.get('/:id/impacto', classesAcessoController.impacto);
classesAcessoRoutes.post('/:id/duplicar', classesAcessoController.duplicar);
classesAcessoRoutes.patch('/:id/estado', classesAcessoController.alterarEstado);
classesAcessoRoutes.put('/:id/delegacao', classesAcessoController.definirDelegacao);
classesAcessoRoutes.get('/:id', classesAcessoController.buscar);
classesAcessoRoutes.patch('/:id', classesAcessoController.atualizar);