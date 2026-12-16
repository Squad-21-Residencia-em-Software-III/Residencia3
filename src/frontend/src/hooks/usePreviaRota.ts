import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { recursoAtivo } from '../config/recursosBackend';
import { coordenadaMapaValida } from '../utils/geometriaRota';
import { mapasApi } from '../services/api/mapasApi';
import type { CoordenadaMapa, OperacaoMapa, RespostaRotaMapa } from '../types/mapa';

export const ATRASO_PREVIA_MS = 600;

export type EstadoPreviaRota =
  | { tipo: 'incompleto' }
  | { tipo: 'mapas-desativados' }
  | { tipo: 'limite-tecnico' }
  | { tipo: 'calculando' }
  | { tipo: 'pronto'; rota: RespostaRotaMapa }
  | { tipo: 'indisponivel'; tentarNovamente?: () => void };

/**
 * Prévia da distância de um roteiro. Recalcula depois de uma pausa na edição e cancela a consulta
 * anterior, para nunca mostrar resultado de um roteiro que já mudou. Com algum ponto sem coordenada,
 * não calcula: o roteiro completo não é conhecido (Q49).
 */
export function usePreviaRota(
  pontos: (CoordenadaMapa | null)[],
  { operacao, retornarOrigem = false, identidade }: {
    operacao: OperacaoMapa;
    retornarOrigem?: boolean;
    identidade?: string | number;
  },
): EstadoPreviaRota {
  const [resultado, setResultado] = useState<{ chave: string; previa: EstadoPreviaRota } | null>(null);
  const [tentativa, setTentativa] = useState(0);
  const chave = JSON.stringify([pontos, retornarOrigem, operacao, identidade]);
  const mapasAtivos = recursoAtivo(operacao === 'SVO' ? 'mapasSvo' : 'mapasInternos');
  const completos = pontos.length >= 2 && pontos.every(coordenadaMapaValida);
  // Limites do endpoint /mapas/rota, incluindo o retorno no limite global.
  const excedeuLimite = pontos.length + Number(retornarOrigem) > 50 ||
    (operacao === 'ADM' && pontos.length > 10);
  const podeCalcular = mapasAtivos && completos && !excedeuLimite;
  const tentarNovamente = useCallback(() => setTentativa((atual) => atual + 1), []);

  useLayoutEffect(() => {
    setResultado(null);
  }, [chave, podeCalcular]);

  useEffect(() => {
    if (!podeCalcular) return;
    const [atuais, retorno, op] = JSON.parse(chave) as [CoordenadaMapa[], boolean, OperacaoMapa];
    const controle = new AbortController();
    const espera = setTimeout(() => {
      mapasApi
        .calcularRota({ pontos: atuais, operacao: op, retornarOrigem: retorno, signal: controle.signal })
        .then((rota) => {
          if (!controle.signal.aborted) setResultado({ chave, previa: { tipo: 'pronto', rota } });
        })
        .catch(() => {
          if (!controle.signal.aborted) setResultado({ chave, previa: { tipo: 'indisponivel' } });
        });
    }, ATRASO_PREVIA_MS);
    return () => {
      clearTimeout(espera);
      controle.abort();
    };
  }, [chave, podeCalcular, tentativa]);

  if (!mapasAtivos) return { tipo: 'mapas-desativados' };
  if (!completos) return { tipo: 'incompleto' };
  if (excedeuLimite) return { tipo: 'limite-tecnico' };
  const previa = resultado?.chave === chave ? resultado.previa : { tipo: 'calculando' as const };
  return previa.tipo === 'indisponivel' ? { ...previa, tentarNovamente } : previa;
}

export const formatarDistancia = (metros: number) =>
  metros < 1000
    ? `${Math.round(metros)} m`
    : `${(metros / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} km`;

export function textoPreviaRota(previa: EstadoPreviaRota, operacao: OperacaoMapa = 'SVO'): string {
  switch (previa.tipo) {
    case 'mapas-desativados':
      return 'A prévia do mapa e da distância está desativada.';
    case 'limite-tecnico':
      return 'O roteiro ultrapassa o limite de pontos do serviço de rotas. Você pode continuar sem a estimativa.';
    case 'incompleto':
      return 'Escolha todos os locais no mapa ou na busca para ver a distância do roteiro completo.';
    case 'calculando':
      return 'Calculando a distância…';
    case 'indisponivel':
      return operacao === 'ADM'
        ? 'Não foi possível calcular a rota agora. Você pode continuar e salvar a viagem mesmo assim.'
        : 'Não foi possível calcular a rota agora. Você pode continuar e salvar mesmo assim.';
    case 'pronto':
      return previa.rota.metodo === 'OSRM'
        ? `Rota calculada: ${formatarDistancia(previa.rota.distanciaMetros)}.`
        : `Distância estimada: ${formatarDistancia(previa.rota.distanciaMetros)}. Soma das distâncias em linha reta multiplicada por 1,3.`;
  }
}
