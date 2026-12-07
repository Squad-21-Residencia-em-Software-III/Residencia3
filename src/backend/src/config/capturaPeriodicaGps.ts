import { env } from './env';
import { AppError } from '../errors/AppError';

// Parâmetros seguros padrão para operação/demonstração (sobrescrevíveis por variável de ambiente).
export const CAPTURA_PERIODICA_GPS_PADRAO = Object.freeze({
  intervaloSegundos: 30,
  deslocamentoMetros: 50,
  continuidadeSegundos: 120,
});

function inteiroConfigurado(nome: string, maximo: number, padrao: number): number | null {
  const valor = process.env[nome]?.trim();
  if (!valor) return padrao;
  if (!/^[1-9]\d*$/.test(valor)) return null;
  const numero = Number(valor);
  return Number.isSafeInteger(numero) && numero <= maximo ? numero : null;
}

export function parametrosCapturaPeriodica() {
  const intervaloSegundos = inteiroConfigurado(
    'CAPTURA_PERIODICA_GPS_INTERVALO_SEGUNDOS',
    3600,
    CAPTURA_PERIODICA_GPS_PADRAO.intervaloSegundos,
  );
  const deslocamentoMetros = inteiroConfigurado(
    'CAPTURA_PERIODICA_GPS_DESLOCAMENTO_METROS',
    10000,
    CAPTURA_PERIODICA_GPS_PADRAO.deslocamentoMetros,
  );
  const continuidadeSegundos = inteiroConfigurado(
    'CAPTURA_PERIODICA_GPS_CONTINUIDADE_SEGUNDOS',
    86400,
    CAPTURA_PERIODICA_GPS_PADRAO.continuidadeSegundos,
  );
  const homologados = (process.env.CAPTURA_PERIODICA_GPS_PARAMETROS_HOMOLOGADOS ?? '').trim() || 'true';
  if (!env.recursosOperacionais.flags.capturaPeriodica ||
      homologados !== 'true' ||
      !intervaloSegundos || !deslocamentoMetros || !continuidadeSegundos || continuidadeSegundos < intervaloSegundos) {
    throw new AppError('Captura periódica indisponível.', 503, 'GPS_CONFIGURACAO_INDISPONIVEL');
  }
  return { intervaloSegundos, deslocamentoMetros, continuidadeSegundos };
}
