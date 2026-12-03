import { ApiError, request } from './http';

/**
 * Decisão do motorista sobre a próxima parada de uma viagem administrativa (SCRUM-286, API da SCRUM-285 #242).
 * POST /viagens/administrativas/:id/paradas/:paradaId/decidir
 * - REALIZADA: vai com a evidência no contrato da SCRUM-288 (GPS, ou dispensa aprovada pelo gestor); o
 *   servidor valida e grava o checkpoint.
 * - NAO_REALIZADA: exige o motivo.
 * A mesma `chaveIdempotencia` em cada nova tentativa da mesma decisão evita gravar duas vezes.
 * Dispensa de GPS (SCRUM-288/289): POST /gps/dispensas pede; POST /gps/dispensas/consultar lista os pedidos.
 * A confirmação automática por permanência (SCRUM-291) não é usada aqui: fica desligada até ser liberada.
 */

export interface PosicaoGps {
  latitude: number;
  longitude: number;
  precisaoMetros: number;
  capturadoEm: string;
}

export type EvidenciaRealizada =
  | { origem: 'GPS'; gps: PosicaoGps }
  | { origem: 'DISPENSA'; autorizacaoId: number };

export type DecisaoParada =
  | { decisao: 'REALIZADA'; evidencia: EvidenciaRealizada }
  | { decisao: 'NAO_REALIZADA'; motivo: string };

export interface ResultadoDecisaoParada {
  paradaId: number;
  estado: 'REALIZADA' | 'NAO_REALIZADA';
  origemDecisao: 'MANUAL' | 'AUTOMATICA';
  decididoEm: string;
  checkpointId: number | null;
}

/** Códigos da 285/288 com a explicação para o motorista. Quem mostra diz se a lista foi atualizada. */
export const MENSAGENS_DECISAO_PARADA: Record<string, string> = {
  PARADA_ESTADO_DESATUALIZADO: 'O roteiro mudou ou esta parada já não é a próxima.',
  PARADA_REENVIO_CONFLITO: 'Esta parada já tem outra decisão registrada.',
  PARADA_MOTORISTA_INDEVIDO: 'Só o motorista designado para esta viagem pode registrar as paradas.',
  GPS_HORARIO_INVALIDO: 'O horário da localização não confere. Tente registrar de novo.',
  GPS_FORA_DO_PERIODO: 'A localização é de fora do período da viagem. Tente registrar de novo.',
  GPS_CAPTURA_REUTILIZADA: 'Esta localização já foi usada em outro registro. Tente de novo.',
  GPS_MARCO_CONFLITO: 'Esta parada já tem um registro de localização.',
  GPS_REENVIO_CONFLITO: 'Esta parada já tem outra decisão registrada.',
  RECURSO_DESATIVADO: 'O controle de paradas está desligado neste ambiente.',
};

const inesperada = () => new ApiError('Resposta inesperada do servidor.', 502, [], 'RESPOSTA_PARADA_INVALIDA');

/**
 * Confere o recibo contra o pedido: mesma parada, estado igual à decisão enviada, origem do contrato,
 * horário válido e checkpoint coerente (REALIZADA tem marco; NAO_REALIZADA não tem). Fora disso, o
 * resultado é incerto (erro 502): a tela não anuncia confirmação e mantém a tentativa.
 */
export function normalizarResultadoDecisao(
  dados: unknown,
  esperado: { paradaId: number; decisao: DecisaoParada['decisao'] },
): ResultadoDecisaoParada {
  if (typeof dados !== 'object' || dados === null || Array.isArray(dados)) throw inesperada();
  const d = dados as Record<string, unknown>;
  if (d.paradaId !== esperado.paradaId || d.estado !== esperado.decisao) throw inesperada();
  if (d.origemDecisao !== 'MANUAL' && d.origemDecisao !== 'AUTOMATICA') throw inesperada();
  if (typeof d.decididoEm !== 'string' || !Number.isFinite(Date.parse(d.decididoEm))) throw inesperada();
  const checkpointValido = typeof d.checkpointId === 'number' && Number.isSafeInteger(d.checkpointId) && d.checkpointId > 0;
  if (esperado.decisao === 'REALIZADA' ? !checkpointValido : d.checkpointId !== null && d.checkpointId !== undefined) {
    throw inesperada();
  }
  return {
    paradaId: esperado.paradaId,
    estado: esperado.decisao,
    origemDecisao: d.origemDecisao,
    decididoEm: d.decididoEm,
    checkpointId: checkpointValido ? (d.checkpointId as number) : null,
  };
}

export type StatusDispensa = 'PENDENTE' | 'APROVADA' | 'RECUSADA';

export interface PedidoDispensaGps {
  id: number;
  status: StatusDispensa;
  autorizacaoId: number | null;
  revogada: boolean;
  /** Validade dada pelo gestor; vencida, a dispensa não vale mais. */
  expiraEm: string | null;
}

function normalizarDispensas(dados: unknown): PedidoDispensaGps[] {
  if (!Array.isArray(dados)) throw inesperada();
  return dados.map((bruto) => {
    if (typeof bruto !== 'object' || bruto === null) throw inesperada();
    const p = bruto as Record<string, unknown>;
    if (typeof p.id !== 'number' || (p.status !== 'PENDENTE' && p.status !== 'APROVADA' && p.status !== 'RECUSADA')) throw inesperada();
    return {
      id: p.id,
      status: p.status,
      autorizacaoId: typeof p.autorizacao_id === 'number' ? p.autorizacao_id : null,
      revogada: p.revogada_em !== null && p.revogada_em !== undefined,
      expiraEm: typeof p.expira_em === 'string' && Number.isFinite(Date.parse(p.expira_em)) ? p.expira_em : null,
    };
  });
}

/** A dispensa que vale agora: aprovada, com autorização, não revogada e dentro da validade (o servidor confere de novo). */
export const dispensaValida = (pedidos: PedidoDispensaGps[], agora = Date.now()) =>
  pedidos.find((p) => p.status === 'APROVADA' && p.autorizacaoId !== null && !p.revogada &&
    p.expiraEm !== null && Date.parse(p.expiraEm) > agora) ?? null;

const marcoDaParada = (viagemId: number, paradaId: number, versao: number) =>
  ({ operacao: 'ADMINISTRATIVA', viagemId, etapa: 'PARADA', paradaId, versao }) as const;

export const paradasAdministrativasApi = {
  async consultarProximidade(viagemId: number, paradaId: number, versaoRoteiro: number, signal?: AbortSignal) {
    const bruto = await request<unknown>('GET', `/viagens/administrativas/${viagemId}/paradas/${paradaId}/proximidade`, { cache: 'no-store', signal });
    if (typeof bruto !== 'object' || bruto === null || Array.isArray(bruto)) throw inesperada();
    const r = bruto as Record<string, unknown>;
    if (r.paradaId !== paradaId || typeof r.proximidade !== 'boolean' || typeof r.apresentado !== 'boolean' || typeof r.vigente !== 'boolean') throw inesperada();
    if (r.versaoRoteiro !== versaoRoteiro) throw new ApiError('O roteiro foi atualizado.', 409, [], 'PARADA_ESTADO_DESATUALIZADO');
    return { proximidade: r.proximidade, apresentado: r.apresentado, vigente: r.vigente };
  },
  async solicitarConfirmacao(viagemId: number, paradaId: number, versaoRoteiro: number, signal?: AbortSignal) {
    const bruto = await request<unknown>('POST', `/viagens/administrativas/${viagemId}/paradas/${paradaId}/solicitar-confirmacao`, { body: { versaoRoteiro }, cache: 'no-store', signal });
    if (typeof bruto !== 'object' || bruto === null || Array.isArray(bruto)) throw inesperada();
    const r = bruto as Record<string, unknown>;
    if (r.viagem_frota_id !== viagemId || r.parada_id !== paradaId || r.versao_roteiro !== versaoRoteiro ||
        typeof r.apresentado_em !== 'string' || !Number.isFinite(Date.parse(r.apresentado_em)) || r.respondido_em != null || r.invalidado_em != null) throw inesperada();
  },
  async avaliarPermanencia(viagemId: number, paradaId: number, signal?: AbortSignal) {
    const bruto = await request<unknown>('POST', `/viagens/administrativas/${viagemId}/paradas/${paradaId}/avaliar-permanencia`, { body: {}, cache: 'no-store', signal });
    if (typeof bruto !== 'object' || bruto === null || Array.isArray(bruto)) throw inesperada();
    const r = bruto as Record<string, unknown>;
    if (r.confirmada === false && typeof r.motivo === 'string') return { confirmada: false as const, motivo: r.motivo };
    if (r.confirmada !== true || r.paradaId !== paradaId || r.estado !== 'REALIZADA' || r.origemDecisao !== 'AUTOMATICA' ||
        typeof r.checkpointId !== 'number' || !Number.isSafeInteger(r.checkpointId) || r.checkpointId <= 0) throw inesperada();
    return { confirmada: true as const };
  },
  async decidir(
    viagemId: number,
    paradaId: number,
    entrada: { versaoRoteiro: number; chaveIdempotencia: string } & DecisaoParada,
    signal?: AbortSignal,
  ): Promise<ResultadoDecisaoParada> {
    const base = { versaoRoteiro: entrada.versaoRoteiro, chaveIdempotencia: entrada.chaveIdempotencia };
    const body = entrada.decisao === 'REALIZADA'
      ? { ...base, decisao: 'REALIZADA', evidencia: entrada.evidencia }
      : { ...base, decisao: 'NAO_REALIZADA', motivo: entrada.motivo.trim() };
    return normalizarResultadoDecisao(
      await request<unknown>('POST', `/viagens/administrativas/${viagemId}/paradas/${paradaId}/decidir`, {
        body,
        signal,
        cache: 'no-store',
      }),
      { paradaId, decisao: entrada.decisao },
    );
  },

  async consultarDispensas(viagemId: number, paradaId: number, versao: number, signal?: AbortSignal) {
    return normalizarDispensas(
      await request<unknown>('POST', '/viagens/gps/dispensas/consultar', {
        body: { marco: marcoDaParada(viagemId, paradaId, versao) },
        cache: 'no-store',
        signal,
      }),
    );
  },

  async pedirDispensa(viagemId: number, paradaId: number, versao: number, motivo: string, signal?: AbortSignal) {
    return request<unknown>('POST', '/viagens/gps/dispensas', {
      body: { marco: marcoDaParada(viagemId, paradaId, versao), motivo: motivo.trim() },
      signal,
    });
  },
};

export type FalhaGps = 'SEM_SUPORTE' | 'SEM_PERMISSAO' | 'INDISPONIVEL' | 'TEMPO_ESGOTADO';

export const MENSAGENS_FALHA_GPS: Record<FalhaGps, string> = {
  SEM_SUPORTE: 'Este aparelho não informa a localização.',
  SEM_PERMISSAO: 'A localização está bloqueada para o FSPH. Libere a permissão nas configurações do aparelho e tente de novo.',
  INDISPONIVEL: 'Não foi possível obter a localização agora. Tente de novo em local mais aberto.',
  TEMPO_ESGOTADO: 'A localização demorou demais.',
};

/** Tentativas da SCRUM-288/289: uma de 5 s e, se falhar por tempo ou indisponibilidade, outra de 15 s. */
export const TENTATIVAS_GPS_MS = [5_000, 15_000] as const;

const falhaGps = (falha: FalhaGps) => Object.assign(new Error(MENSAGENS_FALHA_GPS[falha]), { falha });

function lerPosicao(geo: Geolocation, timeout: number): Promise<PosicaoGps> {
  return new Promise((resolver, rejeitar) => {
    geo.getCurrentPosition(
      (posicao) => {
        // Sem horário de captura válido não há evidência: nada de completar com o relógio do aparelho
        const { latitude, longitude, accuracy } = posicao.coords;
        if (!Number.isFinite(posicao.timestamp) || posicao.timestamp <= 0 ||
            !Number.isFinite(latitude) || !Number.isFinite(longitude) || !Number.isFinite(accuracy) || accuracy < 0) {
          rejeitar(falhaGps('INDISPONIVEL'));
          return;
        }
        resolver({ latitude, longitude, precisaoMetros: accuracy, capturadoEm: new Date(posicao.timestamp).toISOString() });
      },
      (erro) => rejeitar(falhaGps(erro.code === 1 ? 'SEM_PERMISSAO' : erro.code === 3 ? 'TEMPO_ESGOTADO' : 'INDISPONIVEL')),
      { enableHighAccuracy: true, timeout, maximumAge: 0 },
    );
  });
}

/** Leitura nova (sem cache) e precisa da posição, em até duas tentativas; permissão negada não insiste. */
export async function capturarPosicaoAtual(
  geo: Geolocation | undefined = typeof navigator === 'undefined' ? undefined : navigator.geolocation,
  tentativas: readonly number[] = TENTATIVAS_GPS_MS,
): Promise<PosicaoGps> {
  if (!geo) throw falhaGps('SEM_SUPORTE');
  let ultima: unknown = falhaGps('INDISPONIVEL');
  for (const timeout of tentativas) {
    try {
      return await lerPosicao(geo, timeout);
    } catch (erro) {
      ultima = erro;
      if ((erro as { falha?: FalhaGps }).falha === 'SEM_PERMISSAO') break;
    }
  }
  throw ultima;
}
