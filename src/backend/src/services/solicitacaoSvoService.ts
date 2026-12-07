import { db } from '../config/database';
import { type Perfil } from '../constants/perfis';
import { autorizarOperacaoSvo } from './autorizacaoService';
import type { ConexaoRBAC } from '../models/classesAcessoModel';
import { AppError } from '../errors/AppError';
import { acompanhamentoExternoSvoModel } from '../models/acompanhamentoExternoSvoModel';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import {
  solicitacaoSvoModel,
  type OrdemSvo,
  type SolicitacaoSvo,
} from '../models/solicitacaoSvoModel';
import {
  TAMANHO_MAXIMO_MOTIVO_EXCLUSAO_SVO,
  TAMANHO_MAXIMO_MOTIVO_RECUSA_SVO,
  TAMANHO_MINIMO_MOTIVO_EXCLUSAO_SVO,
  textoJustificativaPublicaSvoSchema,
  type CriarSolicitacaoSvoInput,
  type ListarSolicitacoesSvoInput,
} from '../validators/solicitacaoSvoSchemas';
import { notificacaoSvoService } from './notificacaoSvoService';
import type { ListaPaginada } from './usuarioService';

type Autor = { id: number; perfil?: Perfil };

async function indicadoresExternos(ids: number[]) {
  if (!ids.length) return new Map<number, { versao_dados: number; cancelamento_status: string | null; cancelamento_pendente: boolean; correcao_externa_registrada: boolean }>();
  const linhas = await db('solicitacoes_svo_dados_externos as d').whereIn('d.solicitacao_id', ids)
    .select('d.solicitacao_id', 'd.versao_dados', 'd.cancelamento_status',
      db.raw(`EXISTS (SELECT 1 FROM solicitacoes_svo_alteracoes_externas a WHERE a.solicitacao_id = d.solicitacao_id AND a.tipo = 'CORRECAO') AS correcao_externa_registrada`));
  return new Map<number, { versao_dados: number; cancelamento_status: string | null; cancelamento_pendente: boolean; correcao_externa_registrada: boolean }>(linhas.map(l => [l.solicitacao_id, {
    versao_dados: l.versao_dados, cancelamento_status: l.cancelamento_status,
    cancelamento_pendente: l.cancelamento_status === 'PENDENTE', correcao_externa_registrada: l.correcao_externa_registrada,
  }]));
}

// Solicitação com a ordem de coleta ativa, quando houver (BL27)
export type SolicitacaoSvoDetalhada = SolicitacaoSvo & {
  ordem: OrdemSvo | null;
  possui_vinculo_operacional?: boolean;
  analise_iniciada_em: string | null;
  possivel_duplicidade?: boolean;
  credencial_externa_revogada?: boolean;
  versao_dados?: number;
  cancelamento_status?: string | null;
  cancelamento_pendente?: boolean;
  correcao_externa_registrada?: boolean;
  pedido_cancelamento?: Record<string, unknown>;
};

interface ConfirmacaoSvo {
  solicitacao: SolicitacaoSvo;
  ordem: OrdemSvo;
  criada: boolean;
}

interface RecusaSvo {
  solicitacao: SolicitacaoSvo;
}

function garantirAcessoTriagem(autor: Autor, codigo: string, conn: ConexaoRBAC): Promise<unknown> {
  return autorizarOperacaoSvo(conn, autor.id, codigo, 'Você não tem permissão para analisar solicitações SVO');
}

const STATUS_SVO_ELEGIVEIS_EXCLUSAO = new Set(['EM_TRIAGEM', 'RECUSADA', 'CANCELADA']);

function normalizarMotivoExclusao(motivo: string): string {
  if (typeof motivo !== 'string') {
    throw new AppError('Informe o motivo da exclusão', 400);
  }
  const limpo = motivo.trim();
  if (limpo.length < TAMANHO_MINIMO_MOTIVO_EXCLUSAO_SVO) {
    throw new AppError(
      `O motivo da exclusão deve ter no mínimo ${TAMANHO_MINIMO_MOTIVO_EXCLUSAO_SVO} caracteres`,
      400,
    );
  }
  if (limpo.length > TAMANHO_MAXIMO_MOTIVO_EXCLUSAO_SVO) {
    throw new AppError(
      `O motivo da exclusão deve ter no máximo ${TAMANHO_MAXIMO_MOTIVO_EXCLUSAO_SVO} caracteres`,
      400,
    );
  }
  if (/[\u0000-\u001f\u007f]/.test(limpo)) {
    throw new AppError('O motivo da exclusão contém caracteres inválidos', 400);
  }
  return limpo;
}

function normalizarMotivoRecusa(motivo: string): string {
  if (typeof motivo !== 'string') {
    throw new AppError('O motivo da recusa é obrigatório', 400);
  }
  const limpo = motivo.trim();
  if (limpo.length === 0) {
    throw new AppError('O motivo da recusa é obrigatório', 400);
  }
  if (limpo.length > TAMANHO_MAXIMO_MOTIVO_RECUSA_SVO) {
    throw new AppError(
      `O motivo da recusa deve ter no máximo ${TAMANHO_MAXIMO_MOTIVO_RECUSA_SVO} caracteres`,
      400,
    );
  }
  return limpo;
}

export const solicitacaoSvoService = {
  // Toda solicitação nasce em triagem, registrada pelo usuário autenticado
  async registrar(dados: CriarSolicitacaoSvoInput, registranteId: number): Promise<SolicitacaoSvo> {
    return db.transaction(async (trx) => {
      const solicitacao = await solicitacaoSvoModel.cadastrar(
        {
          registrante_id: registranteId,
          dados_solicitante: dados.dados_solicitante,
          local_ocorrencia: dados.local_ocorrencia,
          local_lat: dados.local_lat,
          local_lng: dados.local_lng,
          destino: dados.destino,
          destino_lat: dados.destino_lat,
          destino_lng: dados.destino_lng,
          material_sensivel: dados.material_sensivel,
          status: 'EM_TRIAGEM',
        },
        trx,
      );

      await auditoriaModel.registrar(
        {
          usuario_id: registranteId,
          acao: `CRIOU_SOLICITACAO_SVO id=${solicitacao.id}`,
          modulo: MODULOS_AUDITORIA.SOLICITACOES_SVO,
        },
        trx,
      );

      await notificacaoSvoService.publicarAlertasRegistroSolicitacao(solicitacao, registranteId, trx);

      return solicitacao;
    });
  },

  async listar(filtros: ListarSolicitacoesSvoInput): Promise<ListaPaginada<SolicitacaoSvo>> {
    const { dados, total } = await solicitacaoSvoModel.listar(filtros);
    const indicadores = await indicadoresExternos(dados.filter(s => s.canal_origem === 'EXTERNA').map(s => s.id));
    return {
      dados: dados.map(s => ({ ...s, ...indicadores.get(s.id) })),
      paginacao: {
        pagina: filtros.pagina,
        limite: filtros.limite,
        total,
        totalPaginas: Math.ceil(total / filtros.limite),
      },
    };
  },

  async buscarPorId(id: number): Promise<SolicitacaoSvoDetalhada> {
    const solicitacao = await solicitacaoSvoModel.buscarPorId(id);
    if (!solicitacao) {
      throw new AppError('Solicitação SVO não encontrada', 404);
    }
    const [ordem, possuiVinculo, analiseIniciadaEm, possivelDuplicidade, credencialExternaRevogada] = await Promise.all([
      solicitacaoSvoModel.buscarOrdemAtiva(id),
      solicitacaoSvoModel.possuiOrdemVinculada(id),
      solicitacao.canal_origem === 'EXTERNA'
        ? acompanhamentoExternoSvoModel.buscarInicioAnalise(id)
        : Promise.resolve(null),
      solicitacao.canal_origem === 'EXTERNA'
        ? solicitacaoSvoModel.temPossivelDuplicidadeExterna(id)
        : Promise.resolve(undefined),
      solicitacao.canal_origem === 'EXTERNA'
        ? acompanhamentoExternoSvoModel.credencialRevogadaAdministrativamente(id)
        : Promise.resolve(undefined),
    ]);
    const indicadores = solicitacao.canal_origem === 'EXTERNA' ? (await indicadoresExternos([id])).get(id) : undefined;
    const pedido = indicadores?.cancelamento_status ? await db('solicitacoes_svo_dados_externos').where({ solicitacao_id: id })
      .first('cancelamento_status', 'cancelamento_motivo', 'cancelamento_solicitado_em', 'cancelamento_decidido_em', 'cancelamento_decidido_por', 'cancelamento_justificativa_decisao', 'cancelamento_mensagem_publica') : undefined;
    return {
      ...solicitacao,
      ordem: ordem ?? null,
      possui_vinculo_operacional: Boolean(possuiVinculo || ordem),
      analise_iniciada_em: analiseIniciadaEm,
      ...(possivelDuplicidade === undefined ? {} : { possivel_duplicidade: possivelDuplicidade }),
      ...(credencialExternaRevogada === undefined ? {} : { credencial_externa_revogada: credencialExternaRevogada }),
      ...indicadores,
      ...(pedido ? { pedido_cancelamento: pedido } : {}),
    };
  },

  // Marca início verificável da análise na triagem para solicitações externas (RECEBIDA -> EM_ANALISE)
  async iniciarAnalise(
    id: number,
    autor: Autor
  ): Promise<{ solicitacao: SolicitacaoSvo; analise_iniciada_em: string }> {
    return db.transaction(async (trx) => {
      await garantirAcessoTriagem(autor, 'solicitacoes_svo.iniciar_analise', trx);
      const solicitacao = await solicitacaoSvoModel.buscarParaAtualizar(id, trx);
      if (!solicitacao || solicitacao.excluida_em) {
        throw new AppError('Solicitação SVO não encontrada', 404);
      }
      if (solicitacao.canal_origem !== 'EXTERNA') {
        throw new AppError(
          'Somente solicitações externas possuem etapa pública de início de análise',
          409
        );
      }
      if (solicitacao.status !== 'EM_TRIAGEM') {
        throw new AppError('Somente solicitações em triagem podem iniciar análise', 409);
      }

      const agora = new Date();
      const iniciadaAgora = await acompanhamentoExternoSvoModel.registrarInicioAnalise(
        id,
        autor.id,
        agora,
        trx
      );
      if (iniciadaAgora) {
        await auditoriaModel.registrar(
          {
            usuario_id: autor.id,
            acao: `INICIOU_ANALISE_SOLICITACAO_EXTERNA_SVO id=${id}`,
            modulo: MODULOS_AUDITORIA.SOLICITACOES_SVO,
          },
          trx
        );
      }

      const analiseIniciadaEm = await acompanhamentoExternoSvoModel.buscarInicioAnalise(id, trx);
      if (!analiseIniciadaEm) {
        throw new AppError('O servidor não registrou o início da análise desta solicitação', 409);
      }
      return { solicitacao, analise_iniciada_em: analiseIniciadaEm };
    });
  },

  // Confirma a solicitação em triagem e gera a ordem de coleta na mesma transação (RF20/RF21/RN09).
  // Repetir a confirmação devolve a ordem já existente, sem duplicar.
  async confirmar(id: number, autor: Autor): Promise<ConfirmacaoSvo> {
    await garantirAcessoTriagem(autor, 'solicitacoes_svo.confirmar', db);
    return db.transaction(async (trx) => {
      await garantirAcessoTriagem(autor, 'solicitacoes_svo.confirmar', trx);
      // Serializa confirmações da mesma solicitação, inclusive entre processos
      const solicitacao = await solicitacaoSvoModel.buscarParaAtualizar(id, trx);
      if (!solicitacao || solicitacao.excluida_em) {
        throw new AppError('Solicitação SVO não encontrada', 404);
      }
      if (!['EM_TRIAGEM', 'CONFIRMADA', 'EM_ANDAMENTO'].includes(solicitacao.status)) {
        throw new AppError('Somente solicitações em triagem podem ser confirmadas', 409);
      }
      const existente = await solicitacaoSvoModel.buscarOrdemAtiva(id, trx);
      if (solicitacao.status !== 'EM_TRIAGEM') {
        const estadosPermitidos =
          solicitacao.status === 'CONFIRMADA' ? ['AGUARDANDO_ALOCACAO'] : ['ALOCADA', 'EM_DESLOCAMENTO', 'NO_LOCAL'];
        if (!existente || !estadosPermitidos.includes(existente.status)) {
          throw new AppError('O estado da ordem não corresponde ao da solicitação SVO', 409);
        }
        return { solicitacao, ordem: existente, criada: false };
      }
      if (existente) {
        throw new AppError('A solicitação em triagem já possui uma ordem ativa', 409);
      }

      const confirmada = await solicitacaoSvoModel.confirmar(id, autor.id, trx);
      const ordem = await solicitacaoSvoModel.gerarOrdem(id, trx);
      await auditoriaModel.registrar(
        {
          usuario_id: autor.id,
          acao: `CONFIRMOU_SOLICITACAO_SVO id=${id} GEROU_ORDEM_COLETA id=${ordem.id}`,
          modulo: MODULOS_AUDITORIA.SOLICITACOES_SVO,
        },
        trx,
      );
      return { solicitacao: confirmada, ordem, criada: true };
    });
  },

  // Recusa a solicitação em triagem exigindo justificativa, sem gerar nem cancelar ordens
  async recusar(id: number, motivoRecusa: string, autor: Autor, motivoPublico?: string): Promise<RecusaSvo> {
    await garantirAcessoTriagem(autor, 'solicitacoes_svo.recusar', db);
    const motivoSanitizado = normalizarMotivoRecusa(motivoRecusa);

    return db.transaction(async (trx) => {
      await garantirAcessoTriagem(autor, 'solicitacoes_svo.recusar', trx);
      const solicitacao = await solicitacaoSvoModel.buscarParaAtualizar(id, trx);
      if (!solicitacao || solicitacao.excluida_em) {
        throw new AppError('Solicitação SVO não encontrada', 404);
      }
      if (solicitacao.status === 'RECUSADA') {
        throw new AppError('Solicitação SVO já foi recusada', 409);
      }
      if (solicitacao.status !== 'EM_TRIAGEM') {
        throw new AppError('Somente solicitações em triagem podem ser recusadas', 409);
      }

      const ordemExistente = await solicitacaoSvoModel.buscarOrdemAtiva(id, trx);
      if (ordemExistente) {
        throw new AppError('A solicitação em triagem já possui uma ordem ativa', 409);
      }

      // Q37: o canal persistido, sob bloqueio, determina o contrato da recusa.
      const externa = solicitacao.canal_origem === 'EXTERNA';
      if (!externa && motivoPublico !== undefined) {
        throw new AppError('Justificativa pública é exclusiva de solicitações externas', 400);
      }
      let publico: string | undefined;
      if (externa) {
        const validado = textoJustificativaPublicaSvoSchema.safeParse(motivoPublico);
        if (!validado.success) {
          throw new AppError('Informe uma justificativa pública válida para a recusa externa', 400);
        }
        const comparar = (valor: string) => valor.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR');
        if (comparar(validado.data) === comparar(motivoSanitizado)) {
          throw new AppError('Redija a justificativa pública separadamente da interna', 400);
        }
        publico = validado.data;
      }
      const recusada = await solicitacaoSvoModel.recusar(id, motivoSanitizado, trx);
      if (externa) {
        const alteradas = await trx('solicitacoes_svo_dados_externos').where({ solicitacao_id: id })
          .where('versao_dados', '<', 2147483647).update({ motivo_recusa_publico: publico,
            versao_dados: trx.raw('versao_dados + 1'), atualizado_em: trx.raw('GREATEST(atualizado_em, clock_timestamp())') });
        if (alteradas !== 1) throw new AppError('Não foi possível registrar a justificativa pública', 409);
        const agora = new Date();
        await acompanhamentoExternoSvoModel.registrarEncerramentoOperacional(
          id,
          agora,
          trx
        );
      }
      const resumoMotivo =
        motivoSanitizado.length > 180 ? `${motivoSanitizado.slice(0, 177)}...` : motivoSanitizado;

      await auditoriaModel.registrar(
        {
          usuario_id: autor.id,
          acao: recusada.canal_origem === 'EXTERNA'
            ? `RECUSOU_SOLICITACAO_SVO id=${id}`
            : `RECUSOU_SOLICITACAO_SVO id=${id} motivo="${resumoMotivo}"`,
          modulo: MODULOS_AUDITORIA.SOLICITACOES_SVO,
        },
        trx,
      );

      return { solicitacao: recusada };
    });
  },

  /**
   * Exclusão lógica de solicitação SVO interna elegível (SCRUM-317).
   * - Solicitações externas (portal público) nunca podem ser excluídas por atalho (possuem acompanhamento e retenção Fase 3).
   * - Bloqueia qualquer solicitação com ordem de coleta vinculada ou em estado operacional ativo/confirmado.
   */
  async excluir(
    id: number,
    motivo: string,
    autor: Autor,
  ): Promise<{ id: number; excluida: true; excluida_em: Date | string; excluida_por: number }> {
    const motivoLimpo = normalizarMotivoExclusao(motivo);

    return db.transaction(async (trx) => {
      await garantirAcessoTriagem(autor, 'solicitacoes_svo.excluir', trx);
      const solicitacao = await solicitacaoSvoModel.buscarParaAtualizar(id, trx);
      if (!solicitacao) {
        throw new AppError('Solicitação SVO não encontrada', 404);
      }
      if (solicitacao.excluida_em) {
        throw new AppError('Esta solicitação SVO já foi excluída', 409, 'SOLICITACAO_JA_EXCLUIDA');
      }
      if (solicitacao.canal_origem === 'EXTERNA') {
        throw new AppError(
          'Solicitações externas do portal SVO não podem ser excluídas; utilize recusa ou cancelamento conforme o fluxo de retenção',
          409,
          'EXCLUSAO_EXTERNA_PROIBIDA',
        );
      }
      if (!STATUS_SVO_ELEGIVEIS_EXCLUSAO.has(solicitacao.status)) {
        throw new AppError(
          'Apenas solicitações SVO internas em triagem, recusadas ou canceladas podem ser excluídas',
          409,
          'STATUS_NAO_PERMITIDO_EXCLUSAO',
        );
      }
      if (await solicitacaoSvoModel.possuiOrdemVinculada(id, trx)) {
        throw new AppError(
          'Não é possível excluir uma solicitação SVO que possui ordem de coleta vinculada',
          409,
          'SOLICITACAO_COM_ORDEM_VINCULADA',
        );
      }

      const atualizada = await solicitacaoSvoModel.marcarExcluida(id, autor.id, motivoLimpo, trx);
      if (!atualizada) {
        throw new AppError('Esta solicitação SVO já foi excluída', 409, 'SOLICITACAO_JA_EXCLUIDA');
      }

      const resumoMotivo = motivoLimpo.length > 140 ? `${motivoLimpo.slice(0, 137)}...` : motivoLimpo;
      await auditoriaModel.registrar(
        {
          usuario_id: autor.id,
          acao: `EXCLUIU_LOGICAMENTE_SOLICITACAO_SVO id=${id} status=${solicitacao.status} motivo="${resumoMotivo}"`,
          modulo: MODULOS_AUDITORIA.SOLICITACOES_SVO,
        },
        trx,
      );

      return {
        id: atualizada.id,
        excluida: true,
        excluida_em: atualizada.excluida_em,
        excluida_por: atualizada.excluida_por,
      };
    });
  },
};