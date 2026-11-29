import { request } from './http';
import type {
  DecisaoVinculoInput,
  HistoricoVinculo,
  Multa,
  NovaMultaInput,
  SugestaoMotoristas,
} from '../../types/multa';

export const multasApi = {
  listar: () => request<Multa[]>('GET', '/multas'),

  criar: (dados: NovaMultaInput) => {
    const payload = {
      veiculo_id: Number(dados.veiculo_id),
      motorista_id: dados.motorista_id ? Number(dados.motorista_id) : null,
      data_infracao: dados.data_infracao,
      valor: Number(dados.valor),
      pontos: Math.max(0, Math.round(Number(dados.pontos))),
      status_pagamento: dados.status_pagamento || 'PENDENTE',
      data_vencimento: dados.data_vencimento || null,
      id_infracao: dados.id_infracao?.trim() || null,
      orgao_autuador: dados.orgao_autuador?.trim() || null,
      descricao: dados.descricao?.trim() || null,
      // Só acompanha o motorista: o vínculo informado no registro é decisão auditada.
      ...(dados.motorista_id && dados.vinculo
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
