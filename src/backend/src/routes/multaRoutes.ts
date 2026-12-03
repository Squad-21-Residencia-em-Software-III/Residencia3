import { Router } from 'express';
import { PERFIS } from '../constants/perfis';
import { multaController } from '../controllers/multaController';
import { autenticar } from '../middlewares/autenticar';
import { autorizar } from '../middlewares/autorizar';
import { restringirFrotaAdministrativa } from '../middlewares/restringirFrotaAdministrativa';

export const multaRoutes = Router();

multaRoutes.use(autenticar);
multaRoutes.use(autorizar(PERFIS.ADMINISTRADOR, PERFIS.GESTOR_FROTA));

multaRoutes.get('/', multaController.listar);
// Contagens no escopo do perfil (o gestor de frota conta só a frota administrativa).
multaRoutes.get('/resumo', multaController.resumo);
// Inventário das fontes oficiais de conferência (orientação; só as habilitadas aceitam registro).
multaRoutes.get('/conferencias/fontes', multaController.fontesConferencia);
// Sugestão somente leitura (BL25/RN17): barra veículo de outra frota antes de consultar.
multaRoutes.get(
  '/candidatos-motorista',
  restringirFrotaAdministrativa('veiculo-query'),
  multaController.candidatosMotorista
);
multaRoutes.get('/:id', restringirFrotaAdministrativa('multa'), multaController.buscarPorId);
multaRoutes.get(
  '/:id/historico-vinculo',
  restringirFrotaAdministrativa('multa'),
  multaController.historicoVinculo
);
// Conferência manual por órgão: histórico imutável, separado do pagamento interno.
multaRoutes.get(
  '/:id/conferencias',
  restringirFrotaAdministrativa('multa'),
  multaController.listarConferencias
);
multaRoutes.post(
  '/:id/conferencias',
  restringirFrotaAdministrativa('multa'),
  multaController.registrarConferencia
);
// Única via para gravar, corrigir ou remover o vínculo (exige confirmação, versão e motivo).
multaRoutes.put(
  '/:id/vinculo-motorista',
  restringirFrotaAdministrativa('multa'),
  multaController.decidirVinculo
);
multaRoutes.post('/', restringirFrotaAdministrativa('veiculo-body'), multaController.criar);
multaRoutes.put('/:id', restringirFrotaAdministrativa('multa'), multaController.atualizar);
multaRoutes.delete('/:id', restringirFrotaAdministrativa('multa'), multaController.excluir);
