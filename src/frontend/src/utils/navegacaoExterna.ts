import type { CoordenadaMapa } from '../types/mapa';

// Links para Google Maps e Waze (SCRUM-286, Q21 e ADR-04). Só endereço ou coordenadas vão na URL:
// nunca nome, identificador da viagem ou histórico. Sempre HTTPS, abertos fora do PWA.
// Google Maps URLs: https://developers.google.com/maps/documentation/urls/get-started
// Waze Deep Links: https://developers.google.com/waze/deeplinks

export interface DestinoNavegacao {
  endereco?: string | null;
  coordenadas?: CoordenadaMapa | null;
}

// A plataforma é a que abrirá o link, que pode diferir do dispositivo de origem.
type SuporteGoogleMaps = 'navegador-movel' | 'produto-com-suporte-a-nove';
const LIMITE_PARADAS = { 'navegador-movel': 3, 'produto-com-suporte-a-nove': 9 } as const;
const LIMITE_URL_GOOGLE_MAPS = 2048;

const coordenadaValida = (c?: CoordenadaMapa | null): c is CoordenadaMapa =>
  !!c &&
  Number.isFinite(c.latitude) &&
  Number.isFinite(c.longitude) &&
  Math.abs(c.latitude) <= 90 &&
  Math.abs(c.longitude) <= 180;

/** Coordenadas quando existem (mais precisas); senão, o endereço em texto. `null` se não houver nenhum dos dois. */
function alvo(destino: DestinoNavegacao): string | null {
  if (coordenadaValida(destino.coordenadas)) {
    return `${destino.coordenadas.latitude.toFixed(6)},${destino.coordenadas.longitude.toFixed(6)}`;
  }
  const texto = destino.endereco?.trim();
  return texto ? texto : null;
}

export function temDestino(destino: DestinoNavegacao): boolean {
  return alvo(destino) !== null;
}

/** Próximo destino no Google Maps, em modo dirigir. */
export function linkGoogleMaps(destino: DestinoNavegacao): string | null {
  const texto = alvo(destino);
  if (!texto) return null;
  const url = new URL('https://www.google.com/maps/dir/');
  url.searchParams.set('api', '1');
  url.searchParams.set('destination', texto);
  url.searchParams.set('travelmode', 'driving');
  const link = url.toString();
  return link.length <= LIMITE_URL_GOOGLE_MAPS ? link : null;
}

/** Próximo destino no Waze (aceita um destino só). */
export function linkWaze(destino: DestinoNavegacao): string | null {
  const url = new URL('https://waze.com/ul');
  if (coordenadaValida(destino.coordenadas)) {
    url.searchParams.set('ll', `${destino.coordenadas.latitude.toFixed(6)},${destino.coordenadas.longitude.toFixed(6)}`);
  } else {
    const texto = destino.endereco?.trim();
    if (!texto) return null;
    url.searchParams.set('q', texto);
  }
  url.searchParams.set('navigate', 'yes');
  return url.toString();
}

export type RoteiroCompleto =
  | { disponivel: true; url: string }
  | { disponivel: false; motivo: 'SEM_PARADAS' | 'PARADA_SEM_LOCAL' | 'ACIMA_DO_LIMITE' | 'SUPORTE_INDEFINIDO' | 'PARADA_AMBIGUA' | 'URL_LONGA' };

/**
 * Roteiro inteiro no Google Maps, na ordem definida (Q14): paradas restantes e o destino final. Não oferecido
 * se faltar local em alguma parada ou se passar do limite, para nunca abrir um roteiro incompleto.
 */
export function roteiroCompletoGoogleMaps(
  paradas: readonly DestinoNavegacao[],
  destinoFinal: DestinoNavegacao,
  suporte?: SuporteGoogleMaps,
): RoteiroCompleto {
  if (paradas.length === 0) return { disponivel: false, motivo: 'SEM_PARADAS' };
  if (!suporte) return { disponivel: false, motivo: 'SUPORTE_INDEFINIDO' };
  if (paradas.length > LIMITE_PARADAS[suporte]) return { disponivel: false, motivo: 'ACIMA_DO_LIMITE' };
  const intermediarias = paradas.map(alvo);
  const final = alvo(destinoFinal);
  if (intermediarias.some((p) => p === null) || final === null) return { disponivel: false, motivo: 'PARADA_SEM_LOCAL' };
  if (intermediarias.some((p) => p?.includes('|'))) return { disponivel: false, motivo: 'PARADA_AMBIGUA' };
  const url = new URL('https://www.google.com/maps/dir/');
  url.searchParams.set('api', '1');
  url.searchParams.set('destination', final);
  url.searchParams.set('waypoints', (intermediarias as string[]).join('|'));
  url.searchParams.set('travelmode', 'driving');
  const link = url.toString();
  if (link.length > LIMITE_URL_GOOGLE_MAPS) return { disponivel: false, motivo: 'URL_LONGA' };
  return { disponivel: true, url: link };
}
