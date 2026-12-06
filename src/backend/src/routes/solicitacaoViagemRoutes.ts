import { Router } from 'express';
import { solicitacaoViagemController } from '../controllers/solicitacaoViagemController';
import { disponibilidadeController } from '../controllers/disponibilidadeController';
import { roteiroAdministrativoController } from '../controllers/roteiroAdministrativoController';
import { autenticar } from '../middlewares/autenticar';
import { autorizar } from '../middlewares/autorizar';
import { exigirRecursoAtivo } from '../middlewares/exigirRecursoAtivo';
import { PERFIS, PERFIS_SOLICITANTES } from '../constants/perfis';

export const solicitacaoViagemRoutes = Router();

// Exige autenticação para acessar as rotas
solicitacaoViagemRoutes.use(autenticar);

// Perfis autorizados a listar e analisar solicitações de viagem administrativas
// GESTOR_SVO acompanha apenas suas próprias solicitações em /minhas
const ANALISTAS_ADMINISTRATIVOS = [PERFIS.ADMINISTRADOR, PERFIS.GESTOR_FROTA];

// Lista as solicitações administrativas encaminhadas para análise
solicitacaoViagemRoutes.get(
  '/',
  autorizar(...ANALISTAS_ADMINISTRATIVOS),
  solicitacaoViagemController.listar
);

// Lista as solicitações do próprio usuário, com o status da aprovação, motivo de recusa e agendamento
solicitacaoViagemRoutes.get(
  '/minhas',
  solicitacaoViagemController.listarMinhas
);

// Registra uma nova solicitação de viagem
solicitacaoViagemRoutes.post(
  '/',
  autorizar(...PERFIS_SOLICITANTES),
  solicitacaoViagemController.criar
);

// Consulta a disponibilidade para uma solicitação (RF16: Gestor de Frota e Administrador)
solicitacaoViagemRoutes.get(
  '/:id/disponibilidade',
  autorizar(PERFIS.ADMINISTRADOR, PERFIS.GESTOR_FROTA),
  disponibilidadeController.consultar
);

// Aprova ou recusa uma solicitação pendente (somente Administrador ou Gestor de Frota)
solicitacaoViagemRoutes.patch(
  '/:id/aprovar',
  autorizar(...ANALISTAS_ADMINISTRATIVOS),
  solicitacaoViagemController.aprovar
);

solicitacaoViagemRoutes.patch(
  '/:id/recusar',
  autorizar(...ANALISTAS_ADMINISTRATIVOS),
  solicitacaoViagemController.recusar
);

// Exclusão lógica da solicitação elegível sem perda de auditoria (SCRUM-317)
solicitacaoViagemRoutes.delete(
  '/:id',
  autorizar(...PERFIS_SOLICITANTES),
  solicitacaoViagemController.excluir
);

// Roteiro administrativo versionado com múltiplas paradas (SCRUM-281)
solicitacaoViagemRoutes.get(
  '/:id/roteiro',
  exigirRecursoAtivo('multiplasParadas'),
  roteiroAdministrativoController.consultar
);

solicitacaoViagemRoutes.get(
  '/:id/roteiro/versoes',
  exigirRecursoAtivo('multiplasParadas'),
  autorizar(...ANALISTAS_ADMINISTRATIVOS),
  roteiroAdministrativoController.historico
);

solicitacaoViagemRoutes.put(
  '/:id/roteiro',
  exigirRecursoAtivo('multiplasParadas'),
  autorizar(...ANALISTAS_ADMINISTRATIVOS),
  roteiroAdministrativoController.revisar
);