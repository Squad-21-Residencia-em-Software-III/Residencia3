import { request } from './http';
import type {
  ConferenciaMulta,
  DecisaoVinculoInput,
  FiltrosMultas,
  FonteConferenciaInfo,
  HistoricoVinculo,
  Multa,
  NovaConferenciaInput,
  NovaMultaInput,
  ResultadoRegistroConferencia,
  ResumoMultas,
  SugestaoMotoristas,
} from '../../types/multa';

/** Filtros vazios não são enviados: sem filtros a listagem é a mesma de antes. */
function consultaDosFiltros(filtros: FiltrosMultas = {}): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(filtros).filter(([, valor]) => Boolean(valor)));
}

export const multasApi = {
  listar: (filtros?: FiltrosMultas, signal?: AbortSignal) =>
    request<Multa[]>('GET', '/multas', { query: consultaDosFiltros(filtros), signal }),

  /** Contagens no escopo do perfil; `total_filtrado` indica quando a listagem foi limitada. */
  resumo: (filtros?: FiltrosMultas, signal?: AbortSignal) =>
    request<ResumoMultas>('GET', '/multas/resumo', { query: consultaDosFiltros(filtros), signal }),

  fontesConferencia: (signal?: AbortSignal) => request<FonteConferenciaInfo[]>('GET', '/multas/conferencias/fontes', { signal }),

  conferencias: (id: number, signal?: AbortSignal, cursor?: { antes_em: string; antes_id: string }) => request<ConferenciaMulta[]>('GET', `/multas/${id}/conferencias`, { signal, query: cursor }),

  /** Conferência manual em fonte autorizada; não altera o pagamento interno. */
  registrarConferencia: (id: number, dados: NovaConferenciaInput, signal?: AbortSignal) =>
    request<ResultadoRegistroConferencia>('POST', `/multas/${id}/conferencias`, {
      signal,
      body: {
        chave_idempotencia: dados.chave_idempotencia,
        fonte: dados.fonte,
        resultado: dados.resultado,
        situacao_fonte: dados.situacao_fonte,
        consultado_em: dados.consultado_em,
        referencia: dados.referencia?.trim() || null,
        observacao: dados.observacao?.trim() || null,
        versao_identificacao: dados.versao_identificacao,
      },
    }),

  buscarPorId: (id: number) => request<Multa>('GET', `/multas/${id}`),

  criar: (dados: NovaMultaInput) => {
    const payload = {
      veiculo_id: Number(dados.veiculo_id),
      motorista_id: dados.motorista_id ? Number(dados.motorista_id) : null,
      data_infracao: dados.data_infracao,
      valor: Number(dados.valor),
      pontos: Math.max(0, Math.round(Number(dados.pontos))),
      status_pagamento: dados.status_pagamento || 'PENDENTE',
      data_vencimento: dados.data_vencimento || null,
      id_infracao: dados.id_infracao ?? null,
      orgao_autuador: dados.orgao_autuador ?? null,
      descricao: dados.descricao?.trim() || null,
      ...(dados.vinculo
        ? {
            vinculo: {
              origem_evidencia: dados.vinculo.origem_evidencia,
              evidencia_id: dados.vinculo.evidencia_id ?? null,
              motivo: dados.vinculo.motivo?.trim() || null,
            },
          }
        : {}),
    };
    return request<Multa>('POST', '/multas', { body: payload });
  },

  atualizar: (id: number, dados: Partial<NovaMultaInput>) =>
    request<Multa>('PUT', `/multas/${id}`, { body: dados }),

  excluir: (id: number) =>
    request<void>('DELETE', `/multas/${id}`),

  /** Sugestão somente leitura de motoristas pelo veículo e horário da infração (BL25/RN17). */
  candidatosMotorista: (veiculoId: number, dataInfracao: string, signal?: AbortSignal) =>
    request<SugestaoMotoristas>('GET', '/multas/candidatos-motorista', {
      query: { veiculo_id: veiculoId, data_infracao: dataInfracao },
      signal,
    }),

  /** Grava, corrige ou remove o vínculo após confirmação explícita (com versão e motivo). */
  decidirVinculo: (id: number, dados: DecisaoVinculoInput) =>
    request<Multa>('PUT', `/multas/${id}/vinculo-motorista`, {
      body: {
        motorista_id: dados.motorista_id,
        versao_vinculo: dados.versao_vinculo,
        origem_evidencia: dados.origem_evidencia,
        evidencia_id: dados.evidencia_id ?? null,
        motivo: dados.motivo?.trim() || null,
      },
    }),

  historicoVinculo: (id: number) =>
    request<HistoricoVinculo[]>('GET', `/multas/${id}/historico-vinculo`),
};
