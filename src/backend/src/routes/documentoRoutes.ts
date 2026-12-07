import { Router } from 'express';
import { documentoController } from '../controllers/documentoController';
import { autenticar } from '../middlewares/autenticar';
import { exigirCapacidade, restringirFrotaPorCapacidade } from '../middlewares/exigirCapacidade';

export const documentoRoutes = Router();

documentoRoutes.get('/vencimentos', documentoController.listarVencimentos);

documentoRoutes.use(autenticar);

// SCRUM-402 / SCRUM-418: documentos do veículo com competência por frota validada na borda e sob lock no service.
documentoRoutes.get(
  '/veiculos/:veiculoId',
  exigirCapacidade('documentos.consultar_veiculo'),
  restringirFrotaPorCapacidade('documentos.consultar_veiculo', 'veiculo-param'),
  documentoController.listarDoVeiculo,
);
documentoRoutes.post(
  '/veiculos/:veiculoId',
  exigirCapacidade('documentos.criar_veiculo'),
  restringirFrotaPorCapacidade('documentos.criar_veiculo', 'veiculo-param'),
  documentoController.criarNoVeiculo,
);
documentoRoutes.put(
  '/veiculos/:veiculoId/:id',
  exigirCapacidade('documentos.renovar_veiculo'),
  restringirFrotaPorCapacidade('documentos.renovar_veiculo', 'veiculo-param'),
  documentoController.renovarNoVeiculo,
);
