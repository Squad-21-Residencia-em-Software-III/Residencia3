import type { TipoOperacaoViagem } from '../../types/viagem';
import type { PosicaoGpsOperacional } from '../../utils/geolocalizacaoOperacional';
import { ApiError, request } from './http';

export type EtapaMarcoGps = 'SAIDA' | 'CHEGADA' | 'ENTREGA' | 'FINAL' | 'PARADA';

export type AlvoMarcoGps =
  | {
      operacao: 'ADMINISTRATIVA';
      viagemId: number;
      etapa: 'SAIDA' | 'FINAL';
      versao: number | null;
    }
  | {
      operacao: 'ADMINISTRATIVA';
      viagemId: number;
      etapa: 'PARADA';
      paradaId: number;
      versao: number;
    }
  | { operacao: 'SVO'; deslocamentoId: number; etapa: 'SAIDA' | 'FINAL'; versao: number | null }
  | { operacao: 'SVO'; ordemSaidaId: number; etapa: 'SAIDA'; versao: null }
  | {
      operacao: 'SVO';
      deslocamentoId: number;
      etapa: 'CHEGADA' | 'ENTREGA';
      ordemId: number;
      versao: number | null;
    };

export type EvidenciaMarcoGps =
  | { origem: 'GPS'; gps: PosicaoGpsOperacional }
  | { origem: 'DISPENSA'; autorizacaoId: number }
  | { origem: 'DISPENSA'; pedidoId: number }
  | { origem: 'REGISTRO_ADMINISTRATIVO'; motivo: string }
  | { origem: 'EMERGENCIA'; motivo: string };

export interface EntradaMarcoGps {
  chave: string;
  ocorridoEm?: string;
  evidencia?: EvidenciaMarcoGps | null;
  deslocamentoId?: number;
  versao: number | null;
}

export interface PoliticaMarcoGps {
  versao: number | null;
  gpsObrigatorio: boolean;
  deslocamentoId: number | null;
  saidaFisicaRegistrada: boolean;
  ordemReferenciaFinal: number | null;
}

export type StatusDispensaGps = 'PENDENTE' | 'APROVADA' | 'RECUSADA';

export interface PedidoDispensaGps {
  id: number;
  status: StatusDispensaGps;
  motivo: string;
  justificativa: string | null;
  autorizacaoId: number | null;
  excecaoFotoId: number | null;
  revogada: boolean;
  expiraEm: string | null;
  criadoEm: string | null;
}

export interface EmergenciaGpsPendente {
  id: number;
  operacao: TipoOperacaoViagem;
  etapa: EtapaMarcoGps;
  viagemFrotaId: number | null;
  paradaId: number | null;
  versaoRoteiro: number | null;
  deslocamentoSvoId: number | null;
  ordemSvoId: number | null;
  motivo: string;
  autorId: number;
  recebidoEm: string;
}

export type DecisaoRevisaoGps = 'APROVADA' | 'RECUSADA';

const erroResposta = () =>
  new ApiError(
    'Resposta inesperada do servidor ao consultar dados de GPS.',
    502,
    [],
    'RESPOSTA_GPS_INVALIDA',
  );

function numeroInteiroOpcional(valor: unknown): number | null {
  if (valor === null || valor === undefined) return null;
  if (typeof valor !== 'number' || !Number.isSafeInteger(valor) || valor < 1) throw erroResposta();
  return valor;
}

function textoIsoOpcional(valor: unknown): string | null {
  if (valor === null || valor === undefined) return null;
  if (typeof valor !== 'string' || !Number.isFinite(Date.parse(valor))) throw erroResposta();
  return valor;
}

export function normalizarPoliticaMarcoGps(dados: unknown): PoliticaMarcoGps {
  if (typeof dados !== 'object' || dados === null || Array.isArray(dados)) throw erroResposta();
  const d = dados as Record<string, unknown>;
  if (typeof d.gpsObrigatorio !== 'boolean' || typeof d.saidaFisicaRegistrada !== 'boolean') {
    throw erroResposta();
  }
  return {
    versao: numeroInteiroOpcional(d.versao),
    gpsObrigatorio: d.gpsObrigatorio,
    deslocamentoId: numeroInteiroOpcional(d.deslocamentoId),
    saidaFisicaRegistrada: d.saidaFisicaRegistrada,
    ordemReferenciaFinal: numeroInteiroOpcional(d.ordemReferenciaFinal),
  };
}

export function normalizarPedidoDispensaGps(dados: unknown): PedidoDispensaGps {
  if (typeof dados !== 'object' || dados === null || Array.isArray(dados)) throw erroResposta();
  const p = dados as Record<string, unknown>;
  if (
    typeof p.id !== 'number' ||
    !Number.isSafeInteger(p.id) ||
    (p.status !== 'PENDENTE' && p.status !== 'APROVADA' && p.status !== 'RECUSADA')
  ) {
    throw erroResposta();
  }
  return {
    id: p.id,
    status: p.status,
    motivo: typeof p.motivo === 'string' ? p.motivo : '',
    justificativa: typeof p.justificativa === 'string' ? p.justificativa : null,
    autorizacaoId: numeroInteiroOpcional(p.autorizacao_id),
    excecaoFotoId: numeroInteiroOpcional(p.excecao_foto_id),
    revogada: p.revogada_em !== null && p.revogada_em !== undefined,
    expiraEm: textoIsoOpcional(p.expira_em),
    criadoEm: textoIsoOpcional(p.criado_em ?? p.solicitada_em),
  };
}

export function normalizarListaDispensasGps(dados: unknown): PedidoDispensaGps[] {
  if (!Array.isArray(dados)) throw erroResposta();
  return dados.map(normalizarPedidoDispensaGps);
}

export function normalizarListaEmergenciasGps(dados: unknown): EmergenciaGpsPendente[] {
  if (!Array.isArray(dados)) throw erroResposta();
  return dados.map((item) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) throw erroResposta();
    const e = item as Record<string, unknown>;
    if (
      typeof e.id !== 'number' ||
      (e.operacao !== 'ADMINISTRATIVA' && e.operacao !== 'SVO') ||
      typeof e.etapa !== 'string' ||
      typeof e.motivo !== 'string' ||
      typeof e.autor_id !== 'number' ||
      typeof e.recebido_em !== 'string' ||
      !Number.isFinite(Date.parse(e.recebido_em))
    ) {
      throw erroResposta();
    }
    return {
      id: e.id,
      operacao: e.operacao,
      etapa: e.etapa as EtapaMarcoGps,
      viagemFrotaId: numeroInteiroOpcional(e.viagem_frota_id),
      paradaId: numeroInteiroOpcional(e.parada_id),
      versaoRoteiro: numeroInteiroOpcional(e.versao_roteiro),
      deslocamentoSvoId: numeroInteiroOpcional(e.deslocamento_svo_id),
      ordemSvoId: numeroInteiroOpcional(e.ordem_svo_id),
      motivo: e.motivo,
      autorId: e.autor_id,
      recebidoEm: e.recebido_em,
    };
  });
}

/**
 * Localiza uma dispensa de GPS válida e vigente para o marco.
 * Em saída SVO antes de existir deslocamento, a autorização só é materializada no commit via `pedidoId`.
 */
export function dispensaAtivaDoMarco(
  pedidos: PedidoDispensaGps[],
  permitePedidoSemAutorizacao = false,
  agora = Date.now(),
): PedidoDispensaGps | null {
  return (
    pedidos.find((p) => {
      if (p.status !== 'APROVADA' || p.revogada || !p.expiraEm) return false;
      if (Date.parse(p.expiraEm) <= agora) return false;
      return p.autorizacaoId !== null || permitePedidoSemAutorizacao;
    }) ?? null
  );
}

export const marcoGpsApi = {
  async consultarPolitica(
    tipo: TipoOperacaoViagem,
    id: number,
    signal?: AbortSignal,
  ): Promise<PoliticaMarcoGps> {
    const dados = await request<unknown>('GET', `/viagens/gps/politica/${tipo}/${id}`, {
      signal,
      cache: 'no-store',
    });
    return normalizarPoliticaMarcoGps(dados);
  },

  async solicitarDispensa(
    marco: AlvoMarcoGps,
    motivo: string,
    opcoes?: { excecaoFotoId?: number; signal?: AbortSignal },
  ): Promise<PedidoDispensaGps> {
    const body = {
      marco,
      motivo: motivo.trim(),
      ...(opcoes?.excecaoFotoId ? { excecaoFotoId: opcoes.excecaoFotoId } : {}),
    };
    const dados = await request<unknown>('POST', '/viagens/gps/dispensas', {
      body,
      signal: opcoes?.signal,
    });
    return normalizarPedidoDispensaGps(dados);
  },

  async consultarDispensas(
    marco: AlvoMarcoGps,
    signal?: AbortSignal,
  ): Promise<PedidoDispensaGps[]> {
    const dados = await request<unknown>('POST', '/viagens/gps/dispensas/consultar', {
      body: { marco },
      cache: 'no-store',
      signal,
    });
    return normalizarListaDispensasGps(dados);
  },

  async decidirDispensa(
    id: number,
    decisao: DecisaoRevisaoGps,
    justificativa: string,
    expiraEm?: string,
    signal?: AbortSignal,
  ): Promise<PedidoDispensaGps> {
    const dados = await request<unknown>('PATCH', `/viagens/gps/dispensas/${id}`, {
      body: {
        decisao,
        justificativa: justificativa.trim(),
        ...(decisao === 'APROVADA' && expiraEm ? { expiraEm } : {}),
      },
      signal,
    });
    return normalizarPedidoDispensaGps(dados);
  },

  async revogarDispensa(
    id: number,
    justificativa: string,
    signal?: AbortSignal,
  ): Promise<PedidoDispensaGps> {
    const dados = await request<unknown>('PATCH', `/viagens/gps/dispensas/${id}/revogar`, {
      body: { justificativa: justificativa.trim() },
      signal,
    });
    return normalizarPedidoDispensaGps(dados);
  },

  async listarEmergencias(apos = 0, signal?: AbortSignal): Promise<EmergenciaGpsPendente[]> {
    const dados = await request<unknown>('GET', '/viagens/gps/emergencias', {
      query: { apos },
      cache: 'no-store',
      signal,
    });
    return normalizarListaEmergenciasGps(dados);
  },

  async decidirEmergencia(
    id: number,
    decisao: DecisaoRevisaoGps,
    justificativa: string,
    signal?: AbortSignal,
  ): Promise<{ id: number; decisao_revisao: DecisaoRevisaoGps }> {
    return request<{ id: number; decisao_revisao: DecisaoRevisaoGps }>(
      'PATCH',
      `/viagens/gps/emergencias/${id}`,
      { body: { decisao, justificativa: justificativa.trim() }, signal },
    );
  },
};
