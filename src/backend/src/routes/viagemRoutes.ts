import { Router } from 'express';
import { registrarRotasGps } from './marcoGpsRoutes';
import { fichaViagemController } from '../controllers/fichaViagemController';
import { historicoGeograficoController } from '../controllers/historicoGeograficoController';
import { roteiroSvoController } from '../controllers/roteiroSvoController';
import { viagemController } from '../controllers/viagemController';
import { autenticar } from '../middlewares/autenticar';
import { exigirCapacidade, exigirCapacidadeNaOperacao } from '../middlewares/exigirCapacidade';
import { exigirRecursoAtivo } from '../middlewares/exigirRecursoAtivo';

export const viagemRoutes = Router();

viagemRoutes.use(autenticar);
viagemRoutes.get('/coletas-svo/minhas', exigirCapacidade('coletas_svo.consultar_designadas'), viagemController.listarMinhasColetasSvo);
// A consulta administrativa é limitada ao titular pelo service e não é operação SVO.
viagemRoutes.get('/minhas', exigirCapacidade('viagens.consultar_proprias'), viagemController.listarMinhasAdministrativas);

// Gestores consultam as frotas autorizadas; motoristas consultam apenas as próprias viagens.
viagemRoutes.get('/', exigirCapacidade('viagens.consultar'), viagemController.listar);

viagemRoutes.get('/ordens-svo/pendentes', exigirCapacidade('coletas_svo.consultar_pendentes'), viagemController.listarOrdensPendentesSvo);
viagemRoutes.get('/ordens-svo/alertas', exigirCapacidade('coletas_svo.consultar_alertas'), viagemController.consultarAlertasSvo);
viagemRoutes.get('/ordens-svo/:id/designacoes', exigirCapacidade('coletas_svo.consultar_designacoes'), viagemController.listarDesignacoesSvo);
viagemRoutes.post('/ordens-svo/:id/reprogramar', exigirCapacidade('coletas_svo.reprogramar'), viagemController.reprogramarOrdemSvo);
viagemRoutes.patch(
  '/ordens-svo/:id/chegar-local',
  exigirCapacidade('coletas_svo.registrar_chegada'),
  viagemController.registrarChegadaLocalSvo,
);

viagemRoutes.patch(
  '/administrativas/:id/reprogramar',
  exigirCapacidade('viagens.reprogramar_adm'),
  viagemController.reprogramarAdministrativa,
);

// Histórico geográfico auditado (SCRUM-293): somente após encerramento efetivo, nunca em listas gerais.
viagemRoutes.get(
  '/administrativas/:id/historico-geografico',
  exigirCapacidadeNaOperacao('historico_gps.consultar', 'ADM'),
  historicoGeograficoController.administrativa.consultar,
);
viagemRoutes.get(
  '/administrativas/:id/historico-geografico/exportacao',
  exigirCapacidadeNaOperacao('historico_gps.exportar', 'ADM'),
  historicoGeograficoController.administrativa.exportar,
);
viagemRoutes.get(
  '/svo/:id/historico-geografico',
  exigirCapacidadeNaOperacao('historico_gps.consultar', 'SVO'),
  historicoGeograficoController.svo.consultar,
);
viagemRoutes.get(
  '/svo/:id/historico-geografico/exportacao',
  exigirCapacidadeNaOperacao('historico_gps.exportar', 'SVO'),
  historicoGeograficoController.svo.exportar,
);

// Ficha da viagem em PDF (SCRUM-398): capacidade viagens.consultar na operação (titularidade conferida no service).
viagemRoutes.get(
  '/administrativas/:id/ficha',
  exigirCapacidadeNaOperacao('viagens.consultar', 'ADM'),
  fichaViagemController.administrativa,
);
viagemRoutes.get(
  '/svo/:id/ficha',
  exigirCapacidadeNaOperacao('viagens.consultar', 'SVO'),
  fichaViagemController.svo,
);
const mapasSvoAtivo = exigirRecursoAtivo('mapasSvo');
viagemRoutes.get('/deslocamentos-svo/sede', mapasSvoAtivo, exigirCapacidade('coletas_svo.consultar_sede'), roteiroSvoController.sede);
viagemRoutes.get('/ordens-svo/:id/roteiro', exigirCapacidade('coletas_svo.consultar_roteiro'), roteiroSvoController.consultarPorOrdem);
viagemRoutes.get('/deslocamentos-svo/:id/roteiro', exigirCapacidade('coletas_svo.consultar_roteiro'), roteiroSvoController.consultar);
viagemRoutes.put('/deslocamentos-svo/:id/roteiro', mapasSvoAtivo, exigirCapacidade('coletas_svo.publicar_roteiro'), roteiroSvoController.publicar);
viagemRoutes.get('/deslocamentos-svo/:id/roteiro/versoes', exigirCapacidade('coletas_svo.consultar_versoes'), roteiroSvoController.historico);
viagemRoutes.get('/deslocamentos-svo/:id/roteiro/correcoes', exigirCapacidade('coletas_svo.consultar_correcoes'), roteiroSvoController.listarCorrecoes);
viagemRoutes.post('/deslocamentos-svo/:id/roteiro/correcoes', mapasSvoAtivo, exigirCapacidade('coletas_svo.solicitar_correcao'), roteiroSvoController.solicitarCorrecao);
viagemRoutes.patch('/deslocamentos-svo/:id/roteiro/correcoes/:pedidoId', mapasSvoAtivo, exigirCapacidade('coletas_svo.decidir_correcao'), roteiroSvoController.decidirCorrecao);
// Finalização física de deslocamento já iniciado permanece disponível mesmo com a flag desligada
viagemRoutes.patch('/deslocamentos-svo/:id/finalizar', exigirCapacidade('coletas_svo.finalizar_deslocamento'), roteiroSvoController.finalizar);

registrarRotasGps(viagemRoutes);

viagemRoutes.post('/', exigirCapacidade('viagens.agendar'), viagemController.criar);
viagemRoutes.patch('/:id/iniciar', exigirCapacidade('viagens.iniciar'), viagemController.iniciar);
viagemRoutes.patch('/:id/finalizar', exigirCapacidade('viagens.finalizar'), viagemController.finalizar);
viagemRoutes.patch('/:id/cancelar', exigirCapacidade('viagens.cancelar'), viagemController.cancelar);
