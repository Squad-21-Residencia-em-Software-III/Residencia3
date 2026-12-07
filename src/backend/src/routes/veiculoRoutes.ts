import { Router } from 'express';
import { PERFIS } from '../constants/perfis';
import { situacaoVeiculoController } from '../controllers/situacaoVeiculoController';
import { veiculoController } from '../controllers/veiculoController';
import { autenticar } from '../middlewares/autenticar';
import { autorizar, exigirAssociacaoSvo } from '../middlewares/autorizar';

export const veiculoRoutes = Router();

veiculoRoutes.use(autenticar);
// O Gestor SVO só consulta a frota se estiver associado à unidade SVO
veiculoRoutes.use(exigirAssociacaoSvo);

veiculoRoutes.get(
  '/svo/disponiveis',
  autorizar(PERFIS.ADMINISTRADOR, PERFIS.GESTOR_SVO),
  veiculoController.listarVeiculosSvoDisponiveis
);

veiculoRoutes.get(
  '/svo/ocupacao',
  autorizar(PERFIS.ADMINISTRADOR, PERFIS.GESTOR_SVO),
  veiculoController.listarOcupacaoSvo
);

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

veiculoRoutes.post(
  '/',
  autorizar(PERFIS.ADMINISTRADOR, PERFIS.GESTOR_FROTA, PERFIS.GESTOR_SVO),
  veiculoController.criar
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
