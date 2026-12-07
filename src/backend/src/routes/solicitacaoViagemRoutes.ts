import { Router } from 'express';
import { solicitacaoViagemController } from '../controllers/solicitacaoViagemController';
import { disponibilidadeController } from '../controllers/disponibilidadeController';
import { roteiroAdministrativoController } from '../controllers/roteiroAdministrativoController';
import { autenticar } from '../middlewares/autenticar';
import { exigirCapacidade } from '../middlewares/exigirCapacidade';
import { exigirRecursoAtivo } from '../middlewares/exigirRecursoAtivo';

export const solicitacaoViagemRoutes = Router();

// Exige autenticação; cada rota exige a capacidade efetiva da classe (SCRUM-418).
solicitacaoViagemRoutes.use(autenticar);

// Lista as solicitações administrativas encaminhadas para análise
solicitacaoViagemRoutes.get('/', exigirCapacidade('solicitacoes_adm.consultar'), solicitacaoViagemController.listar);

// Solicitações do próprio usuário, com status, motivo de recusa e agendamento
solicitacaoViagemRoutes.get('/minhas', exigirCapacidade('solicitacoes_adm.consultar_proprias'), solicitacaoViagemController.listarMinhas);

// Registra uma nova solicitação de viagem
solicitacaoViagemRoutes.post('/', exigirCapacidade('solicitacoes_adm.criar'), solicitacaoViagemController.criar);

// Consulta a disponibilidade para uma solicitação (RF16)
solicitacaoViagemRoutes.get(
  '/:id/disponibilidade',
  exigirCapacidade('solicitacoes_adm.disponibilidade'),
  disponibilidadeController.consultar,
);

// Aprova ou recusa uma solicitação pendente
solicitacaoViagemRoutes.patch('/:id/aprovar', exigirCapacidade('solicitacoes_adm.aprovar'), solicitacaoViagemController.aprovar);
solicitacaoViagemRoutes.patch('/:id/recusar', exigirCapacidade('solicitacoes_adm.recusar'), solicitacaoViagemController.recusar);

// Exclusão lógica da solicitação elegível sem perda de auditoria (SCRUM-317)
solicitacaoViagemRoutes.delete('/:id', exigirCapacidade('solicitacoes_adm.excluir'), solicitacaoViagemController.excluir);

// Roteiro administrativo versionado com múltiplas paradas (SCRUM-281)
solicitacaoViagemRoutes.get(
  '/:id/roteiro',
  exigirRecursoAtivo('multiplasParadas'),
  exigirCapacidade('solicitacoes_adm.consultar_roteiro'),
  roteiroAdministrativoController.consultar,
);

solicitacaoViagemRoutes.get(
  '/:id/roteiro/versoes',
  exigirRecursoAtivo('multiplasParadas'),
  exigirCapacidade('solicitacoes_adm.consultar_versoes'),
  roteiroAdministrativoController.historico,
);

solicitacaoViagemRoutes.put(
  '/:id/roteiro',
  exigirRecursoAtivo('multiplasParadas'),
  exigirCapacidade('solicitacoes_adm.editar_roteiro'),
  roteiroAdministrativoController.revisar,
);
