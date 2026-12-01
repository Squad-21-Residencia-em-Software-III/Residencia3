import { env } from './env';
import { AppError } from '../errors/AppError';

function inteiroConfigurado(nome: string, maximo: number): number | null {
  const valor = process.env[nome];
  if (!valor || !/^[1-9]\d*$/.test(valor)) return null;
  const numero = Number(valor);
  return Number.isSafeInteger(numero) && numero <= maximo ? numero : null;
}

export function parametrosCapturaPeriodica() {
  const intervaloSegundos = inteiroConfigurado('CAPTURA_PERIODICA_GPS_INTERVALO_SEGUNDOS', 3600);
  const deslocamentoMetros = inteiroConfigurado('CAPTURA_PERIODICA_GPS_DESLOCAMENTO_METROS', 10000);
  const continuidadeSegundos = inteiroConfigurado('CAPTURA_PERIODICA_GPS_CONTINUIDADE_SEGUNDOS', 86400);
  if (!env.recursosOperacionais.flags.capturaPeriodica ||
      process.env.CAPTURA_PERIODICA_GPS_PARAMETROS_HOMOLOGADOS !== 'true' ||
      !intervaloSegundos || !deslocamentoMetros || !continuidadeSegundos || continuidadeSegundos < intervaloSegundos) {
    throw new AppError('Captura periódica indisponível.', 503, 'GPS_CONFIGURACAO_INDISPONIVEL');
  }
  return { intervaloSegundos, deslocamentoMetros, continuidadeSegundos };
}
