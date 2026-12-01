import { db } from '../config/database';
import { PERFIS_ANALISAM_TODAS } from '../constants/unidades';
import { AppError } from '../errors/AppError';
import {
  auditoriaModel,
  MODULOS_AUDITORIA,
} from '../models/auditoriaModel';
import { roteiroAdministrativoModel } from '../models/roteiroAdministrativoModel';
import {
  solicitacaoViagemModel,
  type SolicitacaoViagem,
  type SolicitacaoViagemDetalhada,
  type SolicitacaoViagemDoSolicitante,
} from '../models/solicitacaoViagemModel';
import { unidadeModel } from '../models/unidadeModel';
import { avisosSolicitacao } from './avisosSolicitacao';
import { roteiroAdministrativoSchema } from './roteiroAdministrativo';
import type {
  estimarRoteiroAdministrativo as EstimarRoteiroAdm,
  montarPlanejamentoAdministrativo as MontarPlanejamentoAdm,
} from './roteiroAdministrativoService';
import type { Usuario } from '../models/usuarioModel';
import type {
  CriarSolicitacaoViagemInput,
  ListarSolicitacoesViagemInput,
} from '../validators/solicitacaoViagemSchemas';
import type { ListaPaginada } from './usuarioService';

type Analista = Pick<Usuario, 'id' | 'perfil'>;

const TAMANHO_MAXIMO_MOTIVO = 200;

function paginar<T>(
  resultado: { dados: T[]; total: number },
  filtros: Pick<ListarSolicitacoesViagemInput, 'pagina' | 'limite'>
): ListaPaginada<T> {
  return {
    dados: resultado.dados,
    paginacao: {
      pagina: filtros.pagina,
      limite: filtros.limite,
      total: resultado.total,
      totalPaginas: Math.ceil(resultado.total / filtros.limite),
    },
  };
}

function normalizarMotivoRecusa(motivo: string): string {
  if (typeof motivo !== 'string') {
    throw new AppError('Informe o motivo da recusa', 400);
  }

  const motivoLimpo = motivo.trim();

  if (motivoLimpo.length === 0) {
    throw new AppError('Informe o motivo da recusa', 400);
  }

  if (motivoLimpo.length > TAMANHO_MAXIMO_MOTIVO) {
    throw new AppError(
      `O motivo deve ter no máximo ${TAMANHO_MAXIMO_MOTIVO} caracteres`,
      400
    );
  }

  return motivoLimpo;
}

export const solicitacaoViagemService = {
  async expirarAprovadas(): Promise<number> {
    const tamanhoLote = 100;
    let total = 0;
    for (let lote = 0; lote < 20; lote++) {
      const processadas = await db.transaction(async (trx) => {
        const vencidas = await solicitacaoViagemModel.buscarAprovadasVencidas(trx, tamanhoLote);
        if (!vencidas.length) return 0;
        const expiradas = await solicitacaoViagemModel.marcarExpiradas(trx, vencidas.map(({ id }) => id));
        for (const { id } of expiradas) {
          await auditoriaModel.registrar({
            usuario_id: null,
            acao: `EXPIROU_SOLICITACAO_VIAGEM id=${id} origem=ROTINA_AUTOMATICA`,
            modulo: MODULOS_AUDITORIA.SOLICITACOES_VIAGEM,
          }, trx);
        }
        await avisosSolicitacao.expiradas(trx, expiradas.map(({ id }) => id));
        return expiradas.length;
      });
      total += processadas;
      if (processadas < tamanhoLote) break;
    }
    return total;
  },

  // Encaminhamento administrativo: apenas Administrador e Gestor de Frota listam solicitações para análise
  async listar(
    analista: Analista,
    filtros: ListarSolicitacoesViagemInput
  ): Promise<ListaPaginada<SolicitacaoViagemDetalhada>> {
    if (!PERFIS_ANALISAM_TODAS.includes(analista.perfil)) {
      throw new AppError(
        'Você não tem permissão para analisar solicitações de viagem administrativas',
        403
      );
    }

    const resultado = await solicitacaoViagemModel.listar(filtros);
    return paginar(resultado, filtros);
  },

  // O solicitante acompanha a aprovação, motivo de recusa e agendamento das próprias solicitações
  async listarMinhas(
    solicitanteId: number,
    filtros: ListarSolicitacoesViagemInput
  ): Promise<ListaPaginada<SolicitacaoViagemDoSolicitante>> {
    return paginar(
      await solicitacaoViagemModel.listarDoSolicitante(solicitanteId, filtros),
      filtros
    );
  },

  async criar(
    dados: CriarSolicitacaoViagemInput,
    solicitanteId: number
  ): Promise<SolicitacaoViagem> {
    const dataSaida = new Date(dados.data_saida_desejada);

    if (dataSaida.getTime() <= Date.now()) {
      throw new AppError(
        'A data de saída deve ser futura',
        400
      );
    }

    if (dados.data_chegada_desejada) {
      const dataChegada = new Date(
        dados.data_chegada_desejada
      );

      if (dataChegada.getTime() <= dataSaida.getTime()) {
        throw new AppError(
          'A data de chegada deve ser posterior à saída',
          400
        );
      }
    }

    let planejamentoInicial: ReturnType<typeof MontarPlanejamentoAdm> | undefined;
    if (dados.roteiro !== undefined) {
      // Carregamento sob demanda: a rotina de expiração importa este módulo sem exigir env.ts (JWT_SECRET).
      const { env } = require('../config/env') as typeof import('../config/env');
      if (!env.recursosOperacionais.flags.multiplasParadas) {
        throw new AppError(
          'O planejamento de múltiplas paradas está desativado neste ambiente.',
          404,
          'RECURSO_DESATIVADO',
        );
      }
      const {
        estimarRoteiroAdministrativo,
        montarPlanejamentoAdministrativo,
      } = require('./roteiroAdministrativoService') as {
        estimarRoteiroAdministrativo: typeof EstimarRoteiroAdm;
        montarPlanejamentoAdministrativo: typeof MontarPlanejamentoAdm;
      };
      const fimRoteiro = dados.data_chegada_desejada ?? new Date(dataSaida.getTime() + 60 * 60 * 1000).toISOString();
      const roteiroValidado = roteiroAdministrativoSchema.parse({
        origem: {
          endereco: dados.origem,
          coordenadas: dados.origem_lat != null && dados.origem_lng != null
            ? { latitude: dados.origem_lat, longitude: dados.origem_lng }
            : null,
        },
        destino: {
          endereco: dados.destino,
          coordenadas: dados.destino_lat != null && dados.destino_lng != null
            ? { latitude: dados.destino_lat, longitude: dados.destino_lng }
            : null,
        },
        paradas: dados.roteiro.paradas,
        retornarOrigem: dados.roteiro.retornarOrigem,
        inicioPrevisto: dados.data_saida_desejada,
        fimPrevisto: fimRoteiro,
      });
      const estimativa = await estimarRoteiroAdministrativo(roteiroValidado);
      planejamentoInicial = montarPlanejamentoAdministrativo(
        roteiroValidado,
        'Planejamento inicial da solicitação',
        solicitanteId,
        estimativa,
        null,
      );
    }

    return db.transaction(async (trx) => {
      if (!(await unidadeModel.buscarPorId(dados.unidade_id, trx))) {
        throw new AppError(
          'Unidade inválida. Escolha SVO, HEMOSE ou LACEN',
          400
        );
      }

      const { material_sensivel, roteiro: _roteiro, ...campos } = dados;
      const solicitacao =
        await solicitacaoViagemModel.cadastrar(
          {
            ...campos,
            ...(planejamentoInicial ? {
              distancia_estimada_metros: planejamentoInicial.distancia_estimada_metros,
              metodo_calculo_distancia: planejamentoInicial.metodo_calculo_distancia,
              geometria_roteiro: planejamentoInicial.geometria_roteiro,
            } : {}),
            ...(material_sensivel ? { material_sensivel: true } : {}),
            solicitante_id: solicitanteId,
          },
          trx
        );

      if (planejamentoInicial) {
        await roteiroAdministrativoModel.salvarVersao(solicitacao.id, 0, planejamentoInicial, trx);
      }

      await auditoriaModel.registrar(
        {
          usuario_id: solicitanteId,
          acao: `CRIOU_SOLICITACAO_VIAGEM id=${solicitacao.id}`,
          modulo: MODULOS_AUDITORIA.SOLICITACOES_VIAGEM,
        },
        trx
      );

      await avisosSolicitacao.criada(trx, solicitacao);
      return solicitacao;
    });
  },

  async aprovar(
    id: number,
    autor: Analista
  ): Promise<SolicitacaoViagem> {
    return analisar(id, 'APROVADA', autor);
  },

  async recusar(
    id: number,
    autor: Analista,
    motivo: string
  ): Promise<SolicitacaoViagem> {
    const motivoValidado = normalizarMotivoRecusa(motivo);
    return analisar(id, 'RECUSADA', autor, motivoValidado);
  },
};

// Apenas Administrador e Gestor de Frota têm competência para aprovar ou recusar viagens administrativas
function garantirCompetenciaAdministrativa(autor: Analista): void {
  if (PERFIS_ANALISAM_TODAS.includes(autor.perfil)) {
    return;
  }

  throw new AppError(
    'Você não tem permissão para analisar solicitações de viagem administrativas',
    403
  );
}

// Aprova ou recusa uma solicitação pendente com bloqueio transacional para evitar concorrência inconsistente
async function analisar(
  id: number,
  novoStatus: 'APROVADA' | 'RECUSADA',
  autor: Analista,
  motivo?: string
): Promise<SolicitacaoViagem> {
  const autorId = autor.id;
  garantirCompetenciaAdministrativa(autor);

  const motivoRecusa =
    novoStatus === 'RECUSADA' ? normalizarMotivoRecusa(motivo ?? '') : null;

  return db.transaction(async (trx) => {
    const solicitacao =
      await solicitacaoViagemModel.buscarParaAtualizar(id, trx);

    if (!solicitacao) {
      throw new AppError(
        'Solicitação de viagem não encontrada',
        404
      );
    }

    // Segregação de funções: quem pediu a viagem não decide sobre ela
    if (solicitacao.solicitante_id === autor.id) {
      throw new AppError('Você não pode analisar uma solicitação criada por você', 403);
    }

    if (solicitacao.status !== 'PENDENTE_APROVACAO') {
      throw new AppError(
        'Apenas solicitações pendentes podem ser aprovadas ou recusadas',
        400
      );
    }

    const saidaJaPassou =
      new Date(solicitacao.data_saida_desejada).getTime() <= Date.now();

    if (novoStatus === 'APROVADA' && saidaJaPassou) {
      throw new AppError(
        'Não é possível aprovar: a data de saída já passou',
        400
      );
    }

    const atualizada =
      await solicitacaoViagemModel.atualizarStatus(id, novoStatus, trx, motivoRecusa);

    // O motivo da recusa fica registrado na coluna motivo_recusa e na auditoria com autor e data
    const acao = novoStatus === 'APROVADA'
      ? `APROVOU_SOLICITACAO_VIAGEM id=${id}`
      : `RECUSOU_SOLICITACAO_VIAGEM id=${id} motivo="${motivoRecusa}"`;

    await auditoriaModel.registrar(
      {
        usuario_id: autorId,
        acao,
        modulo: MODULOS_AUDITORIA.SOLICITACOES_VIAGEM,
      },
      trx
    );

    await avisosSolicitacao.decidida(trx, atualizada, autorId);
    return atualizada;
  });
}
