import type {
  ConfirmacaoSvo,
  InicioAnaliseSvo,
  ListaSolicitacoesSvo,
  LocalizacoesSolicitacaoSvo,
  SolicitacaoSvo,
  SolicitacaoSvoDetalhada,
  StatusSolicitacaoSvo,
} from '../../types/solicitacaoSvo';
import { request } from './http';

export interface ComponentesLocalTriagem {
  numero_imovel: string | null;
  sem_numero_imovel: boolean;
  complemento_ocorrencia: string | null;
  ponto_referencia: string | null;
}

// Trava de segurança contra paginação sem fim: acima disso a listagem falha de forma explícita
const MAX_PAGINAS = 50;
const POR_PAGINA = 100;

interface FiltrosSolicitacoesSvo {
  pagina?: number;
  limite?: number;
  status?: StatusSolicitacaoSvo;
}

/** Solicitações SVO. Somente Administrador e Gestor SVO (o backend responde 403 aos demais). */
export const solicitacoesSvoApi = {
  criar: (dados: LocalizacoesSolicitacaoSvo & {
    dados_solicitante: string;
    material_sensivel?: boolean;
  }) => request<SolicitacaoSvo>('POST', '/solicitacoes-svo', { body: dados }),
  /** Uma página das solicitações, da mais recente para a mais antiga. */
  listar: ({ pagina = 1, limite = 20, status }: FiltrosSolicitacoesSvo = {}) =>
    request<ListaSolicitacoesSvo>('GET', '/solicitacoes-svo', {
      query: { pagina, limite, status },
    }),

  /**
   * Todas as solicitações com o status informado, percorrendo as páginas. Se passar do limite de
   * páginas, falha com erro explícito em vez de devolver uma lista incompleta sem avisar.
   */
  listarTodas: async (status: StatusSolicitacaoSvo): Promise<SolicitacaoSvo[]> => {
    const todas: SolicitacaoSvo[] = [];
    for (let pagina = 1; ; pagina++) {
      const resposta = await solicitacoesSvoApi.listar({ pagina, limite: POR_PAGINA, status });
      todas.push(...resposta.dados);
      if (pagina >= resposta.paginacao.totalPaginas) return todas;
      if (pagina >= MAX_PAGINAS) {
        throw new Error(
          `Há mais de ${MAX_PAGINAS * POR_PAGINA} solicitações SVO ${status.toLowerCase()}s; a lista foi interrompida para não ficar incompleta.`,
        );
      }
    }
  },

  /** Dados da solicitação e a ordem de coleta ativa, se houver. */
  buscarPorId: (id: number) => request<SolicitacaoSvoDetalhada>('GET', `/solicitacoes-svo/${id}`),

  /**
   * Confirma a solicitação em triagem; a API gera a ordem de coleta na mesma transação.
   * Repetir a confirmação devolve a ordem já gerada, sem duplicar.
   */
  confirmar: (id: number) => request<ConfirmacaoSvo>('PATCH', `/solicitacoes-svo/${id}/confirmar`),

  /**
   * Marca o início verificável da análise de uma solicitação externa em triagem (SCRUM-266 / 270).
   * Repetir a chamada devolve o marco já gravado. Solicitação interna responde 409.
   */
  iniciarAnalise: (id: number) =>
    request<InicioAnaliseSvo>('PATCH', `/solicitacoes-svo/${id}/iniciar-analise`),

  detalhesExternos: (id: number) => request<ComponentesLocalTriagem & {
    tipo_solicitante: string; nome_instituicao: string | null; data_hora_ocorrencia: string;
    local_ocorrencia: string; local_lat: number | null; local_lng: number | null;
    versao_dados: number; versao_conferida: number | null;
  }>('GET', `/solicitacoes-svo/${id}/detalhes-externos`, { cache: 'no-store' }),
  registrarVerificacao: (id: number, versao: number) => request<{ solicitacao_id: number; registrada: boolean; versao: number }>(
    'POST', `/solicitacoes-svo/${id}/verificacao-autenticidade`, { body: { versao } },
  ),
  corrigirLocal: (id: number, dados: Partial<ComponentesLocalTriagem> & { versao: number; local_ocorrencia: string; coordenadas: { latitude: number; longitude: number } | null }) =>
    request<{ solicitacao_id: number; versao_dados: number }>('PATCH', `/solicitacoes-svo/${id}/local-triagem`, { body: dados }),
  decidirCancelamento: (id: number, dados: { decisao: 'ACEITO' | 'NEGADO'; justificativa_interna: string; mensagem_publica?: string }) =>
    request<{ solicitacao_id: number; cancelamento_status: 'ACEITO' | 'NEGADO'; versao_dados: number }>(
      'PATCH', `/solicitacoes-svo/${id}/pedido-cancelamento/decidir`, { body: dados },
    ),

  /**
   * Recusa a solicitação em triagem com justificativa obrigatória (SCRUM-178). Só é chamado
   * com `RECURSOS_BACKEND.recusaSvo` ligado; a tela recarrega o detalhe depois da resposta.
   */
  recusar: (id: number, motivo_recusa: string, motivo_recusa_publico?: string) =>
    request<unknown>('PATCH', `/solicitacoes-svo/${id}/recusar`, {
      body: { motivo_recusa, ...(motivo_recusa_publico === undefined ? {} : { motivo_recusa_publico }) },
    }),
};
