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

export function useAbaOperacao(
  permitidas: TipoFrota[],
  { priorizarAdministrativaComAlvo = false }: { priorizarAdministrativaComAlvo?: boolean } = {},
) {
  const [searchParams, setSearchParams] = useSearchParams();
  const abaUrl = searchParams.get('aba');
  const existeAlvoAdministrativo =
    priorizarAdministrativaComAlvo &&
    (searchParams.has('viagem') || searchParams.has('solicitacao'));
  const podeAdministrativo = permitidas.includes('ADMINISTRATIVA');
  const aguardaTratamentoAlvoSemAcesso = existeAlvoAdministrativo && !podeAdministrativo;
  const pedida = abaUrl ? OPERACAO_DA_ABA[abaUrl] : undefined;
  const ativa: TipoFrota | undefined = existeAlvoAdministrativo && podeAdministrativo
    ? 'ADMINISTRATIVA'
    : pedida && permitidas.includes(pedida) ? pedida : permitidas[0];

  useEffect(() => {
    if (existeAlvoAdministrativo && podeAdministrativo) {
      if (abaUrl !== ABA_DA_OPERACAO.ADMINISTRATIVA) {
        const proximos = new URLSearchParams(searchParams);
        proximos.set('aba', ABA_DA_OPERACAO.ADMINISTRATIVA);
        setSearchParams(proximos, { replace: true });
      }
      return;
    }
    // A página consumirá o alvo com feedback neutro; só depois normalizamos uma aba inválida.
    if (aguardaTratamentoAlvoSemAcesso) return;
    // Só corrige uma aba inválida; sem `?aba=` a URL fica como está
    if (abaUrl !== null && ativa && ABA_DA_OPERACAO[ativa] !== abaUrl) {
      const proximos = new URLSearchParams(searchParams);
      proximos.set('aba', ABA_DA_OPERACAO[ativa]);
      setSearchParams(proximos, { replace: true });
    }
  }, [
    abaUrl,
    ativa,
    aguardaTratamentoAlvoSemAcesso,
    existeAlvoAdministrativo,
    podeAdministrativo,
    searchParams,
    setSearchParams,
  ]);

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
