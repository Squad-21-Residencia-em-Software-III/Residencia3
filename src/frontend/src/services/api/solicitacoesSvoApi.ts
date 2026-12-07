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

export type TipoDocumentoSolicitante = 'CPF' | 'CNPJ';
export type TitularDocumentoSolicitante =
  | 'SOLICITANTE'
  | 'REPRESENTANTE_INSTITUICAO'
  | 'INSTITUICAO';

export interface DocumentoSolicitanteMascarado {
  tipo: TipoDocumentoSolicitante;
  titular: TitularDocumentoSolicitante;
  valor_mascarado: string;
}

export interface DocumentoSolicitanteRevelado {
  tipo: TipoDocumentoSolicitante;
  titular: TitularDocumentoSolicitante;
  valor: string;
  valor_formatado: string;
}

export interface DetalhesExternosTriagem extends ComponentesLocalTriagem {
  tipo_solicitante: string;
  nome_instituicao: string | null;
  nome_solicitante: string | null;
  telefone_solicitante: string | null;
  email_solicitante: string | null;
  documento_solicitante: DocumentoSolicitanteMascarado | null;
  nome_falecido: string | null;
  documento_falecido_mascarado: string | null;
  possui_documento_falecido: boolean;
  data_hora_ocorrencia: string;
  descricao_ocorrencia: string | null;
  local_ocorrencia: string;
  local_lat: number | null;
  local_lng: number | null;
  latitude_ocorrencia: number | null;
  longitude_ocorrencia: number | null;
  fora_area_cobertura: boolean;
  possui_informacoes_medicas: boolean;
  versao_aviso_privacidade: string | null;
  versao_dados: number;
  versao_conferida: number | null;
}

export type EscopoRevelacaoTriagem = 'DOCUMENTOS' | 'INFORMACOES_MEDICAS';
export type FinalidadeRevelacaoTriagem =
  | 'CONFERENCIA_IDENTIFICACAO'
  | 'VERIFICACAO_DUPLICIDADE'
  | 'TRIAGEM_CLINICA_SVO';

export interface RespostaRevelacaoDocumentos {
  solicitacao_id: number;
  escopo: 'DOCUMENTOS';
  documento_solicitante: DocumentoSolicitanteRevelado | null;
  documento_falecido: string | null;
}

export interface RespostaRevelacaoInformacoesMedicas {
  solicitacao_id: number;
  escopo: 'INFORMACOES_MEDICAS';
  informacoes_medicas: string | null;
}

export type RespostaRevelacaoDadosExternos =
  | RespostaRevelacaoDocumentos
  | RespostaRevelacaoInformacoesMedicas;

export type CanalVerificacaoRecuperacaoSvo =
  | 'TELEFONE_CADASTRADO'
  | 'EMAIL_CADASTRADO'
  | 'PRESENCIAL_DOCUMENTAL';

export interface EmissaoRecuperacaoAcessoInput {
  canal_verificacao: CanalVerificacaoRecuperacaoSvo;
  identidade_verificada: true;
  motivo: string;
}

export interface EmissaoRecuperacaoAcessoResposta {
  solicitacao_id: number;
  protocolo: string;
  codigo_recuperacao: string;
  canal_verificacao: CanalVerificacaoRecuperacaoSvo;
  emitido_em: string;
  expira_em: string;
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
  listar: ({ pagina = 1, limite = 20, status }: FiltrosSolicitacoesSvo = {}, signal?: AbortSignal) =>
    request<ListaSolicitacoesSvo>('GET', '/solicitacoes-svo', {
      query: { pagina, limite, status },
      signal,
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

  detalhesExternos: (id: number) =>
    request<DetalhesExternosTriagem>('GET', `/solicitacoes-svo/${id}/detalhes-externos`, {
      cache: 'no-store',
    }),
  revelarDadosExternos: <T extends RespostaRevelacaoDadosExternos = RespostaRevelacaoDadosExternos>(
    id: number,
    dados: { escopo: EscopoRevelacaoTriagem; finalidade: FinalidadeRevelacaoTriagem },
  ) =>
    request<T>('POST', `/solicitacoes-svo/${id}/detalhes-externos/revelar`, {
      body: dados,
      cache: 'no-store',
    }),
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

  /**
   * Emite código temporário de uso único para recuperação assistida de acesso externo (SCRUM-322).
   * Exige verificação explícita de identidade por canal institucional.
   */
  emitirRecuperacaoAcesso: (id: number, dados: EmissaoRecuperacaoAcessoInput) =>
    request<EmissaoRecuperacaoAcessoResposta>('POST', `/solicitacoes-svo/${id}/recuperacao-acesso/emitir`, {
      body: dados,
      cache: 'no-store',
    }),

  /** Exclusão lógica de solicitação SVO interna elegível sem perda de auditoria (SCRUM-317). */
  excluir: (id: number, motivo: string) =>
    request<{ id: number; excluida: true; excluida_em: string; excluida_por: number }>(
      'DELETE',
      `/solicitacoes-svo/${id}`,
      { body: { motivo } },
    ),
};
