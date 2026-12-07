import { Router } from 'express';
import { abastecimentoController } from '../controllers/abastecimentoController';
import { autenticar } from '../middlewares/autenticar';
import { exigirCapacidade } from '../middlewares/exigirCapacidade';

export const abastecimentoRoutes = Router();

abastecimentoRoutes.use(autenticar);

abastecimentoRoutes.post('/', exigirCapacidade('abastecimentos.criar'), abastecimentoController.criar);
abastecimentoRoutes.get('/', abastecimentoController.listar);
abastecimentoRoutes.patch('/:id', exigirCapacidade('abastecimentos.editar'), abastecimentoController.atualizar);
abastecimentoRoutes.delete('/:id', exigirCapacidade('abastecimentos.excluir'), abastecimentoController.excluir);
abastecimentoRoutes.get('/veiculo/:veiculoId', abastecimentoController.listarPorVeiculo);
