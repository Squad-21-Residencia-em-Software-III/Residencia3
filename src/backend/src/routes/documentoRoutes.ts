import { Router } from 'express';
import { PERFIS } from '../constants/perfis';
import { documentoController } from '../controllers/documentoController';
import { autenticar } from '../middlewares/autenticar';
import { autorizar } from '../middlewares/autorizar';
import { restringirFrotaAdministrativa } from '../middlewares/restringirFrotaAdministrativa';

export const documentoRoutes = Router();

documentoRoutes.use(autenticar);

documentoRoutes.get(
  '/vencimentos',
  (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  },
  autorizar(PERFIS.ADMINISTRADOR, PERFIS.GESTOR_FROTA),
  documentoController.listarVencimentos
);

// SCRUM-402: documentos do veículo. Mesma matriz dos alertas de vencimento; o Gestor de Frota
// só atua na frota administrativa. Não há exclusão: a renovação troca o vencimento e audita o anterior.
const gestoresDeDocumentos = autorizar(PERFIS.ADMINISTRADOR, PERFIS.GESTOR_FROTA);
const daFrota = restringirFrotaAdministrativa('veiculo-param');
documentoRoutes.get('/veiculos/:veiculoId', gestoresDeDocumentos, daFrota, documentoController.listarDoVeiculo);
documentoRoutes.post('/veiculos/:veiculoId', gestoresDeDocumentos, daFrota, documentoController.criarNoVeiculo);
documentoRoutes.put('/veiculos/:veiculoId/:id', gestoresDeDocumentos, daFrota, documentoController.renovarNoVeiculo);
