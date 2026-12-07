import { Router } from 'express';
import { manutencaoController } from '../controllers/manutencaoController';
import { autenticar } from '../middlewares/autenticar';
import { exigirCapacidade } from '../middlewares/exigirCapacidade';

export const manutencaoRoutes = Router();

manutencaoRoutes.use(autenticar);

manutencaoRoutes.post('/', exigirCapacidade('manutencoes.criar'), manutencaoController.criar);
manutencaoRoutes.get('/', manutencaoController.listar);
manutencaoRoutes.get('/veiculo/:veiculoId', manutencaoController.listarPorVeiculo);
manutencaoRoutes.put('/:id', exigirCapacidade('manutencoes.editar'), manutencaoController.atualizar);
manutencaoRoutes.patch('/:id/status', exigirCapacidade('manutencoes.mudar_status'), manutencaoController.atualizarStatus);
manutencaoRoutes.delete('/:id', exigirCapacidade('manutencoes.excluir'), manutencaoController.excluir);
