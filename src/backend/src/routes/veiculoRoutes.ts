import { Router } from 'express';
import { PERFIS } from '../constants/perfis';
import { situacaoVeiculoController } from '../controllers/situacaoVeiculoController';
import { veiculoController } from '../controllers/veiculoController';
import { autenticar } from '../middlewares/autenticar';
import { autorizar, exigirAssociacaoSvo } from '../middlewares/autorizar';

export const veiculoRoutes = Router();

veiculoRoutes.get('/svo/disponiveis', veiculoController.listarVeiculosSvoDisponiveis);
veiculoRoutes.get('/svo/ocupacao', veiculoController.listarOcupacaoSvo);

veiculoRoutes.post('/', veiculoController.criar);

veiculoRoutes.use(autenticar);
veiculoRoutes.use(exigirAssociacaoSvo);

veiculoRoutes.get(
  '/',
  autorizar(
    PERFIS.ADMINISTRADOR,
    PERFIS.GESTOR_FROTA,
    PERFIS.GESTOR_SVO,
    PERFIS.MOTORISTA_FROTA,
    PERFIS.MOTORISTA_SVO
  ),
  veiculoController.listar
);

veiculoRoutes.put(
  '/:id',
  autorizar(PERFIS.ADMINISTRADOR, PERFIS.GESTOR_FROTA, PERFIS.GESTOR_SVO),
  veiculoController.atualizar
);

// SCRUM-407: inativar e reativar. A frota de cada gestor é conferida no service, com o veículo travado.
const gestoresDeVeiculos = autorizar(PERFIS.ADMINISTRADOR, PERFIS.GESTOR_FROTA, PERFIS.GESTOR_SVO);
veiculoRoutes.patch('/:id/inativar', gestoresDeVeiculos, situacaoVeiculoController.inativar);
veiculoRoutes.patch('/:id/reativar', gestoresDeVeiculos, situacaoVeiculoController.reativar);
