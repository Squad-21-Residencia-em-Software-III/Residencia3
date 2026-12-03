/**
 * Captura pontual de geolocalização para marcos operacionais (saída, chegada, entrega e encerramento).
 * - Exige contexto seguro (HTTPS ou localhost) e API `navigator.geolocation`.
 * - Executa primeira tentativa de até 5 s e, em falha por tempo ou indisponibilidade, segunda tentativa de até 15 s.
 * - Cancelável via `AbortSignal` (ao desmontar modal, fechar tela ou trocar sessão).
 * - Coordenadas nunca são editadas pelo usuário; precisão > 150 m gera aviso sem bloquear o registro.
 */

export const LIMITE_PRECISAO_GPS_METROS = 150;
export const TENTATIVAS_GPS_MS = [5_000, 15_000] as const;

export interface PosicaoGpsOperacional {
  latitude: number;
  longitude: number;
  precisaoMetros: number;
  capturadoEm: string;
}

export type FalhaGpsOperacional =
  | 'CONTEXTO_INSEGURO'
  | 'SEM_SUPORTE'
  | 'SEM_PERMISSAO'
  | 'INDISPONIVEL'
  | 'TEMPO_ESGOTADO'
  | 'CANCELADO';

export const MENSAGENS_FALHA_GPS_OPERACIONAL: Record<FalhaGpsOperacional, string> = {
  CONTEXTO_INSEGURO:
    'A captura de localização exige acesso seguro (HTTPS). Use o endereço oficial do sistema ou solicite dispensa de GPS.',
  SEM_SUPORTE: 'Este aparelho ou navegador não oferece leitura de localização.',
  SEM_PERMISSAO:
    'A localização está bloqueada para o FSPH. Libere a permissão nas configurações do aparelho e tente novamente, ou solicite dispensa de GPS.',
  INDISPONIVEL:
    'Não foi possível obter a localização agora. Tente novamente em local mais aberto ou solicite dispensa de GPS.',
  TEMPO_ESGOTADO:
    'A leitura de localização demorou além do esperado. Tente novamente em local mais aberto ou solicite dispensa de GPS.',
  CANCELADO: 'Captura de localização cancelada.',
};

export interface ErroGpsOperacional extends Error {
  falha: FalhaGpsOperacional;
}

export function criarErroGps(falha: FalhaGpsOperacional): ErroGpsOperacional {
  return Object.assign(new Error(MENSAGENS_FALHA_GPS_OPERACIONAL[falha]), { falha });
}

export function ehErroGpsOperacional(erro: unknown): erro is ErroGpsOperacional {
  return (
    erro instanceof Error &&
    'falha' in erro &&
    typeof (erro as ErroGpsOperacional).falha === 'string'
  );
}

export function contextoSeguroParaGps(): boolean {
  if (typeof window === 'undefined') return true;
  if (typeof window.isSecureContext === 'boolean') return window.isSecureContext;
  return window.location.protocol === 'https:' || window.location.hostname === 'localhost';
}

export function precisaoGpsBaixa(posicao: Pick<PosicaoGpsOperacional, 'precisaoMetros'>): boolean {
  return posicao.precisaoMetros > LIMITE_PRECISAO_GPS_METROS;
}

export interface OpcoesCapturaGps {
  signal?: AbortSignal;
  onTentativa?: (numero: 1 | 2, limiteMs: number) => void;
  geo?: Pick<Geolocation, 'getCurrentPosition'>;
  contextoSeguro?: boolean;
}

function lerPosicaoComCancelamento(
  geo: Pick<Geolocation, 'getCurrentPosition'>,
  timeout: number,
  signal?: AbortSignal,
): Promise<PosicaoGpsOperacional> {
  return new Promise((resolver, rejeitar) => {
    if (signal?.aborted) {
      rejeitar(criarErroGps('CANCELADO'));
      return;
    }

    let finalizado = false;
    const encerrar = (acao: () => void) => {
      if (finalizado) return;
      finalizado = true;
      signal?.removeEventListener('abort', aoCancelar);
      acao();
    };

    const aoCancelar = () => encerrar(() => rejeitar(criarErroGps('CANCELADO')));
    signal?.addEventListener('abort', aoCancelar, { once: true });

    try {
      geo.getCurrentPosition(
        (posicao) => {
          encerrar(() => {
            const { latitude, longitude, accuracy } = posicao.coords;
            if (
              !Number.isFinite(posicao.timestamp) ||
              posicao.timestamp <= 0 ||
              !Number.isFinite(latitude) ||
              latitude < -90 ||
              latitude > 90 ||
              !Number.isFinite(longitude) ||
              longitude < -180 ||
              longitude > 180 ||
              !Number.isFinite(accuracy) ||
              accuracy < 0
            ) {
              rejeitar(criarErroGps('INDISPONIVEL'));
              return;
            }
            resolver({
              latitude,
              longitude,
              precisaoMetros: accuracy,
              capturadoEm: new Date(posicao.timestamp).toISOString(),
            });
          });
        },
        (erro) => {
          encerrar(() => {
            const codigo: FalhaGpsOperacional =
              erro.code === 1
                ? 'SEM_PERMISSAO'
                : erro.code === 3
                  ? 'TEMPO_ESGOTADO'
                  : 'INDISPONIVEL';
            rejeitar(criarErroGps(codigo));
          });
        },
        { enableHighAccuracy: true, maximumAge: 0, timeout },
      );
    } catch {
      encerrar(() => rejeitar(criarErroGps('INDISPONIVEL')));
    }
  });
}

/**
 * Executa a captura de localização operacional com duas tentativas (5 s e, se necessário, 15 s).
 * Em permissão negada ou cancelamento, interrompe imediatamente sem segunda tentativa.
 */
export async function capturarPosicaoOperacional(
  opcoes: OpcoesCapturaGps = {},
): Promise<PosicaoGpsOperacional> {
  const { signal, onTentativa } = opcoes;
  if (signal?.aborted) throw criarErroGps('CANCELADO');

  const seguro = opcoes.contextoSeguro ?? contextoSeguroParaGps();
  if (!seguro) throw criarErroGps('CONTEXTO_INSEGURO');

  const geo = opcoes.geo ?? (typeof navigator !== 'undefined' ? navigator.geolocation : undefined);
  if (!geo) throw criarErroGps('SEM_SUPORTE');

  let ultimaFalha: ErroGpsOperacional = criarErroGps('INDISPONIVEL');
  for (let indice = 0; indice < TENTATIVAS_GPS_MS.length; indice += 1) {
    if (signal?.aborted) throw criarErroGps('CANCELADO');
    const limiteMs = TENTATIVAS_GPS_MS[indice]!;
    onTentativa?.((indice + 1) as 1 | 2, limiteMs);
    try {
      return await lerPosicaoComCancelamento(geo, limiteMs, signal);
    } catch (erro) {
      if (ehErroGpsOperacional(erro)) {
        ultimaFalha = erro;
        if (erro.falha === 'SEM_PERMISSAO' || erro.falha === 'CANCELADO') {
          throw erro;
        }
      } else {
        ultimaFalha = criarErroGps('INDISPONIVEL');
      }
    }
  }
  throw ultimaFalha;
}
