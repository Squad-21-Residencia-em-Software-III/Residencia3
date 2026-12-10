import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { TipoFrota } from '../types/veiculo';

/** Valor de `?aba=` de cada operação. */
export const ABA_DA_OPERACAO: Record<TipoFrota, string> = {
  ADMINISTRATIVA: 'administrativo',
  SVO: 'svo',
};

const OPERACAO_DA_ABA: Record<string, TipoFrota> = {
  administrativo: 'ADMINISTRATIVA',
  svo: 'SVO',
};

/**
 * Aba Administrativo/SVO guardada na URL (`?aba=administrativo|svo`), como em EquipePage.
 * Aba ausente ou não permitida ao perfil cai na primeira permitida e a URL é corrigida, sem
 * liberar nada além do que o perfil já pode ver.
 */
export function linkViagemAdministrativa(solicitacaoId: number, viagemId?: number | null): string {
  return viagemId
    ? `/viagens?aba=administrativo&viagem=${viagemId}&solicitacao=${solicitacaoId}`
    : `/viagens?aba=administrativo&solicitacao=${solicitacaoId}`;
}

export function useAbaOperacao(permitidas: TipoFrota[]) {
  const [searchParams, setSearchParams] = useSearchParams();
  const abaUrl = searchParams.get('aba');
  const pedida = abaUrl ? OPERACAO_DA_ABA[abaUrl] : undefined;
  const ativa: TipoFrota | undefined =
    pedida && permitidas.includes(pedida) ? pedida : permitidas[0];

  useEffect(() => {
    // O fluxo do deep-link administrativo normaliza a aba junto com o consumo do alvo.
    // Evita que os dois efeitos concorram e sobrescrevam parâmetros da mesma URL.
    if (searchParams.has('viagem') || searchParams.has('solicitacao')) return;
    // Só corrige uma aba inválida; sem `?aba=` a URL fica como está
    if (abaUrl !== null && ativa && ABA_DA_OPERACAO[ativa] !== abaUrl) {
      const proximos = new URLSearchParams(searchParams);
      proximos.set('aba', ABA_DA_OPERACAO[ativa]);
      setSearchParams(proximos, { replace: true });
    }
  }, [abaUrl, ativa, searchParams, setSearchParams]);

  const mudar = (operacao: TipoFrota) => {
    if (permitidas.includes(operacao)) {
      const proximos = new URLSearchParams(searchParams);
      proximos.set('aba', ABA_DA_OPERACAO[operacao]);
      setSearchParams(proximos);
    }
  };

  return { ativa, mudar };
}

/** Conserva filtros ao remontar o painel da operação, enquanto o módulo estiver aberto. */
export function useFiltrosPorOperacao<Filtros extends object>(
  operacao: TipoFrota | undefined,
  iniciais: Filtros,
) {
  const [porOperacao, setPorOperacao] = useState<Partial<Record<TipoFrota, Filtros>>>({});
  const filtros = operacao ? porOperacao[operacao] ?? iniciais : iniciais;

  const atualizarFiltros = (parcial: Partial<Filtros>) => {
    if (!operacao) return;
    setPorOperacao((anteriores) => ({
      ...anteriores,
      [operacao]: { ...(anteriores[operacao] ?? iniciais), ...parcial },
    }));
  };

  return { filtros, atualizarFiltros };
}
