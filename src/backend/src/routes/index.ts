
import { Router } from 'express';
import { db } from '../config/database';
import { authRoutes } from './authRoutes';
import { usuarioRoutes } from './usuarioRoutes';
import { classesAcessoRoutes } from './classesAcessoRoutes';
import { veiculoRoutes } from './veiculoRoutes';
import { abastecimentoRoutes } from './abastecimentoRoutes';
import { solicitacaoViagemRoutes } from './solicitacaoViagemRoutes';
import { manutencaoRoutes } from './manutencaoRoutes';
import { documentoRoutes } from './documentoRoutes';
import { multaRoutes } from './multaRoutes';
import { viagemRoutes } from './viagemRoutes';
import { motoristaRoutes } from './motoristaRoutes';
import { unidadeRoutes } from './unidadeRoutes';
import { dashboardRoutes } from './dashboardRoutes';
import { solicitacaoSvoRoutes } from './solicitacaoSvoRoutes';
import { solicitacaoSvoExternaRoutes } from './solicitacaoSvoExternaRoutes';
import { auditoriaRoutes } from './auditoriaRoutes';
import { equipeSvoRoutes } from './equipeSvoRoutes';
import { relatorioRoutes } from './relatorioRoutes';
import { diagnosticoRoutes } from './diagnosticoRoutes';
import { evidenciaOdometroRoutes } from './evidenciaOdometroRoutes';
import { notificacaoPushRoutes } from './notificacaoPushRoutes';
import { notificacaoRoutes } from './notificacaoRoutes';
import { mapasRoutes } from './mapasRoutes';
import { portalSvoMapasRoutes } from './portalSvoMapasRoutes';
import { capturaPeriodicaGpsRoutes } from './capturaPeriodicaGpsRoutes';
import { logFalha } from '../middlewares/logRequisicao';

export const routes = Router();

routes.get('/status', async (_req, res) => {
  try {
    const { rows } = await db.raw<{ rows: { now: Date }[] }>('SELECT NOW()');
    res.json({ status: 'API funcionando perfeitamente!', banco_conectado: true, horario_banco: rows[0]?.now });
  } catch {
    logFalha(res, 'STATUS_BANCO');
    res.status(500).json({ status: 'Erro', banco_conectado: false });
  }
});

routes.use('/auth', authRoutes);
routes.use('/usuarios', usuarioRoutes);
routes.use('/classes-acesso', classesAcessoRoutes);
routes.use('/veiculos', veiculoRoutes);
routes.use('/abastecimentos', abastecimentoRoutes);
routes.use('/solicitacoes-viagem', solicitacaoViagemRoutes);
routes.use('/manutencoes', manutencaoRoutes);
routes.use('/documentos', documentoRoutes);
routes.use('/multas', multaRoutes);
routes.use('/viagens', viagemRoutes);
routes.use('/motoristas', motoristaRoutes);
routes.use('/unidades', unidadeRoutes);
routes.use('/dashboard', dashboardRoutes);
// Rota pública do portal (SCRUM-264): precisa vir ANTES da rota interna, que exige login
routes.use('/solicitacoes-svo/externas', solicitacaoSvoExternaRoutes);
routes.use('/solicitacoes-svo', solicitacaoSvoRoutes);
routes.use('/auditorias', auditoriaRoutes);
routes.use('/equipes-svo', equipeSvoRoutes);
routes.use('/relatorios', relatorioRoutes);
routes.use('/diagnostico', diagnosticoRoutes);
routes.use('/portal-svo/mapas', portalSvoMapasRoutes);
routes.use('/mapas', mapasRoutes);
routes.use('/percurso-gps', capturaPeriodicaGpsRoutes);
routes.use('/evidencias-odometro', evidenciaOdometroRoutes);
routes.use('/notificacoes', notificacaoPushRoutes);
routes.use('/notificacoes', notificacaoRoutes);
