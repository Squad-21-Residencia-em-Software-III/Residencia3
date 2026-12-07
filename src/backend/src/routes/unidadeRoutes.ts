import { Router } from 'express';
import { unidadeController } from '../controllers/unidadeController';
import { autenticar } from '../middlewares/autenticar';

export const unidadeRoutes = Router();

unidadeRoutes.use(autenticar);

unidadeRoutes.get('/', unidadeController.listar);
unidadeRoutes.get('/:id/localizacao', unidadeController.buscarLocalizacao);
unidadeRoutes.patch('/:id/localizacao', unidadeController.atualizarLocalizacao);
unidadeRoutes.get(
  '/:id/localizacao/auditorias/:auditoriaId',
  unidadeController.buscarAuditoriaLocalizacao
);

unidadeRoutes.get('/gestores', unidadeController.listarComGestores);
unidadeRoutes.post('/:id/gestores', unidadeController.associarGestor);
unidadeRoutes.delete('/:id/gestores/:gestorId', unidadeController.removerGestor);
