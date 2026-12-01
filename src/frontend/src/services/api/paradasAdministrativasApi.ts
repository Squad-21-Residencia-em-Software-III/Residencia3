import { ApiError, request } from './http';

/**
 * Decisão do motorista sobre a próxima parada de uma viagem administrativa (SCRUM-286, API da SCRUM-285 #242).
 * POST /viagens/administrativas/:id/paradas/:paradaId/decidir
 * - REALIZADA: vai com a evidência de GPS no contrato da SCRUM-288; o servidor valida e grava o checkpoint.
 * - NAO_REALIZADA: exige o motivo.
 * A mesma `chaveIdempotencia` em cada nova tentativa da mesma decisão evita gravar duas vezes.
 */

export interface PosicaoGps {
  latitude: number;
  longitude: number;
  precisaoMetros: number;
  capturadoEm: string;
}

export type DecisaoParada =
  | { decisao: 'REALIZADA'; gps: PosicaoGps }
  | { decisao: 'NAO_REALIZADA'; motivo: string };

export interface ResultadoDecisaoParada {
  paradaId: number;
  estado: 'REALIZADA' | 'NAO_REALIZADA';
  origemDecisao: 'MANUAL' | 'AUTOMATICA';
  decididoEm: string | null;
  checkpointId: number | null;
}

/** Códigos da 285/288 com a explicação para o motorista. */
export const MENSAGENS_DECISAO_PARADA: Record<string, string> = {
  PARADA_ESTADO_DESATUALIZADO: 'O roteiro mudou ou esta parada já não é a próxima. A lista foi atualizada.',
  PARADA_REENVIO_CONFLITO: 'Esta parada já tem outra decisão registrada. A lista foi atualizada.',
  PARADA_MOTORISTA_INDEVIDO: 'Só o motorista designado para esta viagem pode registrar as paradas.',
  GPS_HORARIO_INVALIDO: 'O horário da localização não confere. Tente registrar de novo.',
  GPS_FORA_DO_PERIODO: 'A localização é de fora do período da viagem. Tente registrar de novo.',
  GPS_CAPTURA_REUTILIZADA: 'Esta localização já foi usada em outro registro. Tente de novo.',
  GPS_MARCO_CONFLITO: 'Esta parada já tem um registro de localização. A lista foi atualizada.',
  GPS_REENVIO_CONFLITO: 'Esta parada já tem outra decisão registrada. A lista foi atualizada.',
  RECURSO_DESATIVADO: 'O controle de paradas está desligado neste ambiente.',
};

const inesperada = () => new ApiError('Resposta inesperada do servidor.', 502, [], 'RESPOSTA_PARADA_INVALIDA');

export function normalizarResultadoDecisao(dados: unknown): ResultadoDecisaoParada {
  if (typeof dados !== 'object' || dados === null) throw inesperada();
  const d = dados as Record<string, unknown>;
  if (typeof d.paradaId !== 'number' || (d.estado !== 'REALIZADA' && d.estado !== 'NAO_REALIZADA')) throw inesperada();
  const decididoEm = d.decididoEm === null || d.decididoEm === undefined ? null : String(d.decididoEm);
  return {
    paradaId: d.paradaId,
    estado: d.estado,
    origemDecisao: d.origemDecisao === 'AUTOMATICA' ? 'AUTOMATICA' : 'MANUAL',
    decididoEm,
    checkpointId: typeof d.checkpointId === 'number' ? d.checkpointId : null,
  };
}

export const paradasAdministrativasApi = {
  async decidir(
    viagemId: number,
    paradaId: number,
    entrada: { versaoRoteiro: number; chaveIdempotencia: string } & DecisaoParada,
  ): Promise<ResultadoDecisaoParada> {
    const base = { versaoRoteiro: entrada.versaoRoteiro, chaveIdempotencia: entrada.chaveIdempotencia };
    const body = entrada.decisao === 'REALIZADA'
      ? { ...base, decisao: 'REALIZADA', evidencia: { origem: 'GPS', gps: entrada.gps } }
      : { ...base, decisao: 'NAO_REALIZADA', motivo: entrada.motivo.trim() };
    return normalizarResultadoDecisao(
      await request<unknown>('POST', `/viagens/administrativas/${viagemId}/paradas/${paradaId}/decidir`, {
        body,
        cache: 'no-store',
      }),
    );
  },
};

export type FalhaGps = 'SEM_SUPORTE' | 'SEM_PERMISSAO' | 'INDISPONIVEL' | 'TEMPO_ESGOTADO';

export const MENSAGENS_FALHA_GPS: Record<FalhaGps, string> = {
  SEM_SUPORTE: 'Este aparelho não informa a localização. Avise o gestor da frota.',
  SEM_PERMISSAO: 'A localização está bloqueada para o FSPH. Libere a permissão nas configurações do aparelho e tente de novo.',
  INDISPONIVEL: 'Não foi possível obter a localização agora. Tente de novo em local mais aberto.',
  TEMPO_ESGOTADO: 'A localização demorou demais. Tente de novo.',
};

/** Uma leitura nova (sem cache) e precisa da posição, para a evidência da parada. */
export function capturarPosicaoAtual(
  geo: Geolocation | undefined = typeof navigator === 'undefined' ? undefined : navigator.geolocation,
): Promise<PosicaoGps> {
  return new Promise((resolver, rejeitar) => {
    if (!geo) {
      rejeitar(Object.assign(new Error(MENSAGENS_FALHA_GPS.SEM_SUPORTE), { falha: 'SEM_SUPORTE' as FalhaGps }));
      return;
    }
    geo.getCurrentPosition(
      (posicao) =>
        resolver({
          latitude: posicao.coords.latitude,
          longitude: posicao.coords.longitude,
          precisaoMetros: Math.max(0, posicao.coords.accuracy),
          capturadoEm: new Date(posicao.timestamp || Date.now()).toISOString(),
        }),
      (erro) => {
        const falha: FalhaGps = erro.code === 1 ? 'SEM_PERMISSAO' : erro.code === 3 ? 'TEMPO_ESGOTADO' : 'INDISPONIVEL';
        rejeitar(Object.assign(new Error(MENSAGENS_FALHA_GPS[falha]), { falha }));
      },
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 0 },
    );
  });
}
