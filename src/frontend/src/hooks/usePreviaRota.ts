import { useEffect, useState } from 'react';
import { mapasApi } from '../services/api/mapasApi';
import type { CoordenadaMapa, OperacaoMapa, RespostaRotaMapa } from '../types/mapa';

export const ATRASO_PREVIA_MS = 600;

export type EstadoPreviaRota =
  | { tipo: 'incompleto' }
  | { tipo: 'calculando' }
  | { tipo: 'pronto'; rota: RespostaRotaMapa }
  | { tipo: 'indisponivel' };

/**
 * Prévia da distância de um roteiro. Recalcula depois de uma pausa na edição e cancela a consulta
 * anterior, para nunca mostrar resultado de um roteiro que já mudou. Com algum ponto sem coordenada,
 * não calcula: o roteiro completo não é conhecido (Q49).
 */
export function usePreviaRota(
  pontos: (CoordenadaMapa | null)[],
  { operacao, retornarOrigem = false }: { operacao: OperacaoMapa; retornarOrigem?: boolean },
): EstadoPreviaRota {
  const [previa, setPrevia] = useState<EstadoPreviaRota>({ tipo: 'incompleto' });
  const chave = JSON.stringify([pontos, retornarOrigem, operacao]);

  useEffect(() => {
    const [atuais, retorno, op] = JSON.parse(chave) as [(CoordenadaMapa | null)[], boolean, OperacaoMapa];
    if (atuais.length < 2 || atuais.some((p) => p === null)) {
      setPrevia({ tipo: 'incompleto' });
      return;
    }
    setPrevia({ tipo: 'calculando' });
    const controle = new AbortController();
    const espera = setTimeout(() => {
      mapasApi
        .calcularRota({ pontos: atuais, operacao: op, retornarOrigem: retorno, signal: controle.signal })
        .then((rota) => {
          if (!controle.signal.aborted) setPrevia({ tipo: 'pronto', rota });
        })
        .catch(() => {
          if (!controle.signal.aborted) setPrevia({ tipo: 'indisponivel' });
        });
    }, ATRASO_PREVIA_MS);
    return () => {
      clearTimeout(espera);
      controle.abort();
    };
  }, [chave]);

  return previa;
}

export const formatarDistancia = (metros: number) =>
  metros < 1000
    ? `${Math.round(metros)} m`
    : `${(metros / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} km`;

export function textoPreviaRota(previa: EstadoPreviaRota): string {
  switch (previa.tipo) {
    case 'incompleto':
      return 'Escolha todos os locais no mapa ou na busca para ver a distância do roteiro completo.';
    case 'calculando':
      return 'Calculando a distância…';
    case 'indisponivel':
      return 'Não foi possível calcular a rota agora. Você pode continuar e salvar mesmo assim.';
    case 'pronto':
      return previa.rota.metodo === 'OSRM'
        ? `Rota calculada: ${formatarDistancia(previa.rota.distanciaMetros)}.`
        : `Distância aproximada em linha reta: ${formatarDistancia(previa.rota.distanciaMetros)}. O serviço de rotas está indisponível.`;
  }
}
