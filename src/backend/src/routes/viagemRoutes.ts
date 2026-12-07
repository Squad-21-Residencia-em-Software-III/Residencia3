import { Router } from 'express';
import { registrarRotasGps } from './marcoGpsRoutes';
import { PERFIS } from '../constants/perfis';
import { fichaViagemController } from '../controllers/fichaViagemController';
import { historicoGeograficoController } from '../controllers/historicoGeograficoController';
import { roteiroSvoController } from '../controllers/roteiroSvoController';
import { viagemController } from '../controllers/viagemController';
import { autenticar } from '../middlewares/autenticar';
import { autorizar, exigirAssociacaoSvo } from '../middlewares/autorizar';
import { exigirRecursoAtivo } from '../middlewares/exigirRecursoAtivo';

export const viagemRoutes = Router();

viagemRoutes.use(autenticar);
viagemRoutes.get('/coletas-svo/minhas', autorizar(PERFIS.INTEGRANTE_SVO), viagemController.listarMinhasColetasSvo);
// A consulta administrativa é limitada ao titular pelo service e não é operação SVO.
viagemRoutes.get('/minhas', autorizar(PERFIS.GESTOR_SVO), viagemController.listarMinhasAdministrativas);
// O Gestor SVO só opera viagens SVO se estiver associado à unidade SVO
viagemRoutes.use(exigirAssociacaoSvo);

const gestores = autorizar(
  PERFIS.ADMINISTRADOR,
  PERFIS.GESTOR_FROTA,
  PERFIS.GESTOR_SVO
);

const gestoresEMotoristas = autorizar(
  PERFIS.ADMINISTRADOR,
  PERFIS.GESTOR_FROTA,
  PERFIS.GESTOR_SVO,
  PERFIS.MOTORISTA_FROTA,
  PERFIS.MOTORISTA_SVO
);

// Gestores consultam todas as viagens.
// Motoristas consultam somente as próprias viagens,
// conforme o filtro aplicado no service.
viagemRoutes.get('/', gestoresEMotoristas, viagemController.listar);

// Consulta reduzida das viagens administrativas vinculadas às solicitações do JWT.
viagemRoutes.get('/ordens-svo/pendentes', autorizar(PERFIS.ADMINISTRADOR, PERFIS.GESTOR_SVO), viagemController.listarOrdensPendentesSvo);
viagemRoutes.get('/ordens-svo/alertas', autorizar(PERFIS.ADMINISTRADOR, PERFIS.GESTOR_SVO), viagemController.consultarAlertasSvo);
viagemRoutes.get('/ordens-svo/:id/designacoes', autorizar(PERFIS.ADMINISTRADOR, PERFIS.GESTOR_SVO), viagemController.listarDesignacoesSvo);
viagemRoutes.post('/ordens-svo/:id/reprogramar', autorizar(PERFIS.ADMINISTRADOR, PERFIS.GESTOR_SVO), viagemController.reprogramarOrdemSvo);
viagemRoutes.patch(
  '/ordens-svo/:id/chegar-local',
  autorizar(PERFIS.MOTORISTA_SVO),
  viagemController.registrarChegadaLocalSvo
);

viagemRoutes.patch('/administrativas/:id/reprogramar',
  autorizar(PERFIS.ADMINISTRADOR, PERFIS.GESTOR_FROTA), viagemController.reprogramarAdministrativa);

// Histórico geográfico auditado (SCRUM-293): somente após encerramento efetivo, nunca em listas gerais.
const leitoresHistoricoAdm = autorizar(PERFIS.ADMINISTRADOR, PERFIS.GESTOR_FROTA, PERFIS.MOTORISTA_FROTA);
const exportadoresHistoricoAdm = autorizar(PERFIS.ADMINISTRADOR, PERFIS.GESTOR_FROTA);
const leitoresHistoricoSvo = autorizar(PERFIS.ADMINISTRADOR, PERFIS.GESTOR_SVO, PERFIS.MOTORISTA_SVO);
const exportadoresHistoricoSvo = autorizar(PERFIS.ADMINISTRADOR, PERFIS.GESTOR_SVO);
viagemRoutes.get('/administrativas/:id/historico-geografico', leitoresHistoricoAdm, historicoGeograficoController.administrativa.consultar);
viagemRoutes.get('/administrativas/:id/historico-geografico/exportacao', exportadoresHistoricoAdm, historicoGeograficoController.administrativa.exportar);
viagemRoutes.get('/svo/:id/historico-geografico', leitoresHistoricoSvo, historicoGeograficoController.svo.consultar);
viagemRoutes.get('/svo/:id/historico-geografico/exportacao', exportadoresHistoricoSvo, historicoGeograficoController.svo.exportar);

// Ficha da viagem em PDF (SCRUM-398): gestores da operação e o motorista titular (o service confere).
viagemRoutes.get('/administrativas/:id/ficha', gestoresEMotoristas, fichaViagemController.administrativa);
viagemRoutes.get('/svo/:id/ficha', gestoresEMotoristas, fichaViagemController.svo);

const gestoresSvo = autorizar(PERFIS.ADMINISTRADOR, PERFIS.GESTOR_SVO);
const leitoresRoteiroSvo = autorizar(PERFIS.ADMINISTRADOR, PERFIS.GESTOR_SVO, PERFIS.MOTORISTA_SVO, PERFIS.INTEGRANTE_SVO);
const operadoresSvo = autorizar(PERFIS.ADMINISTRADOR, PERFIS.GESTOR_SVO, PERFIS.MOTORISTA_SVO);
const mapasSvoAtivo = exigirRecursoAtivo('mapasSvo');
viagemRoutes.get('/deslocamentos-svo/sede', mapasSvoAtivo, gestoresSvo, roteiroSvoController.sede);
viagemRoutes.get('/ordens-svo/:id/roteiro', leitoresRoteiroSvo, roteiroSvoController.consultarPorOrdem);
viagemRoutes.get('/deslocamentos-svo/:id/roteiro', leitoresRoteiroSvo, roteiroSvoController.consultar);
viagemRoutes.put('/deslocamentos-svo/:id/roteiro', mapasSvoAtivo, gestoresSvo, roteiroSvoController.publicar);
viagemRoutes.get('/deslocamentos-svo/:id/roteiro/versoes', gestoresSvo, roteiroSvoController.historico);
viagemRoutes.get('/deslocamentos-svo/:id/roteiro/correcoes', operadoresSvo, roteiroSvoController.listarCorrecoes);
viagemRoutes.post('/deslocamentos-svo/:id/roteiro/correcoes', mapasSvoAtivo, autorizar(PERFIS.MOTORISTA_SVO), roteiroSvoController.solicitarCorrecao);
viagemRoutes.patch('/deslocamentos-svo/:id/roteiro/correcoes/:pedidoId', mapasSvoAtivo, gestoresSvo, roteiroSvoController.decidirCorrecao);
// Finalização física de deslocamento já iniciado permanece disponível mesmo com a flag desligada
viagemRoutes.patch('/deslocamentos-svo/:id/finalizar', operadoresSvo, roteiroSvoController.finalizar);

registrarRotasGps(viagemRoutes, gestoresEMotoristas, gestores);

viagemRoutes.post('/', gestores, viagemController.criar);

viagemRoutes.patch('/:id/iniciar', gestoresEMotoristas, viagemController.iniciar);

viagemRoutes.patch('/:id/finalizar', gestoresEMotoristas, viagemController.finalizar);

viagemRoutes.patch('/:id/cancelar', gestores, viagemController.cancelar);
