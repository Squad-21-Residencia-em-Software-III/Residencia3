import { Router } from 'express';
import { multaController } from '../controllers/multaController';
import { autenticar } from '../middlewares/autenticar';
import { exigirCapacidade, restringirFrotaPorCapacidade } from '../middlewares/exigirCapacidade';

export const multaRoutes = Router();

multaRoutes.use(autenticar);

multaRoutes.get('/', exigirCapacidade('multas.consultar'), multaController.listar);
multaRoutes.get('/resumo', exigirCapacidade('multas.consultar_resumo'), multaController.resumo);
multaRoutes.get('/conferencias/fontes', exigirCapacidade('multas.consultar_fontes'), multaController.fontesConferencia);
multaRoutes.get(
  '/candidatos-motorista',
  exigirCapacidade('multas.consultar_candidatos'),
  restringirFrotaPorCapacidade('multas.consultar_candidatos', 'veiculo-query'),
  multaController.candidatosMotorista,
);
multaRoutes.get('/:id', exigirCapacidade('multas.consultar'), restringirFrotaPorCapacidade('multas.consultar', 'multa'), multaController.buscarPorId);
multaRoutes.get(
  '/:id/historico-vinculo',
  exigirCapacidade('multas.consultar_vinculo'),
  restringirFrotaPorCapacidade('multas.consultar_vinculo', 'multa'),
  multaController.historicoVinculo,
);
multaRoutes.get(
  '/:id/conferencias',
  exigirCapacidade('multas.consultar_conferencias'),
  restringirFrotaPorCapacidade('multas.consultar_conferencias', 'multa'),
  multaController.listarConferencias,
);
multaRoutes.post(
  '/:id/conferencias',
  exigirCapacidade('multas.registrar_conferencia'),
  restringirFrotaPorCapacidade('multas.registrar_conferencia', 'multa'),
  multaController.registrarConferencia,
);
multaRoutes.put(
  '/:id/vinculo-motorista',
  exigirCapacidade('multas.vincular_motorista'),
  restringirFrotaPorCapacidade('multas.vincular_motorista', 'multa'),
  multaController.decidirVinculo,
);
multaRoutes.post(
  '/',
  exigirCapacidade('multas.criar'),
  restringirFrotaPorCapacidade('multas.criar', 'veiculo-body'),
  multaController.criar,
);
multaRoutes.put('/:id', exigirCapacidade('multas.editar'), restringirFrotaPorCapacidade('multas.editar', 'multa'), multaController.atualizar);
multaRoutes.delete('/:id', exigirCapacidade('multas.excluir'), restringirFrotaPorCapacidade('multas.excluir', 'multa'), multaController.excluir);
