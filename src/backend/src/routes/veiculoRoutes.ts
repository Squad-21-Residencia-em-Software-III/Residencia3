import { Router } from 'express';
import { situacaoVeiculoController } from '../controllers/situacaoVeiculoController';
import { veiculoController } from '../controllers/veiculoController';
import { autenticar } from '../middlewares/autenticar';
import { exigirCapacidade } from '../middlewares/exigirCapacidade';

export const veiculoRoutes = Router();

veiculoRoutes.get('/svo/disponiveis', veiculoController.listarVeiculosSvoDisponiveis);
veiculoRoutes.get('/svo/ocupacao', veiculoController.listarOcupacaoSvo);

veiculoRoutes.post('/', veiculoController.criar);

veiculoRoutes.use(autenticar);

veiculoRoutes.get(
  '/',
  exigirCapacidade('veiculos.consultar'),
  veiculoController.listar,
);

veiculoRoutes.put('/:id', exigirCapacidade('veiculos.editar'), veiculoController.atualizar);

// SCRUM-407: inativar e reativar. A frota é conferida na transação com o veículo travado.
veiculoRoutes.patch('/:id/inativar', exigirCapacidade('veiculos.inativar'), situacaoVeiculoController.inativar);
veiculoRoutes.patch('/:id/reativar', exigirCapacidade('veiculos.reativar'), situacaoVeiculoController.reativar);
