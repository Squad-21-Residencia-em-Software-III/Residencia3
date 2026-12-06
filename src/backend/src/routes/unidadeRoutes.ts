import { Router } from 'express';
import { PERFIS } from '../constants/perfis';
import { unidadeController } from '../controllers/unidadeController';
import { autenticar } from '../middlewares/autenticar';
import { autorizar } from '../middlewares/autorizar';

export const unidadeRoutes = Router();

unidadeRoutes.use(autenticar);

unidadeRoutes.get('/', unidadeController.listar);
unidadeRoutes.get('/:id/localizacao', unidadeController.buscarLocalizacao);
unidadeRoutes.patch('/:id/localizacao', autorizar(PERFIS.ADMINISTRADOR), unidadeController.atualizarLocalizacao);
unidadeRoutes.get(
  '/:id/localizacao/auditorias/:auditoriaId',
  unidadeController.buscarAuditoriaLocalizacao
);

// A consulta e a associação de gestores às unidades são feitas apenas pelo administrador.
unidadeRoutes.get('/gestores', unidadeController.listarComGestores);
unidadeRoutes.post('/:id/gestores', autorizar(PERFIS.ADMINISTRADOR), unidadeController.associarGestor);
unidadeRoutes.delete('/:id/gestores/:gestorId', autorizar(PERFIS.ADMINISTRADOR), unidadeController.removerGestor);
