import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from './AuthContext';
import {
  aplicarTemaNoDocumento,
  carregarTemaDaRota,
  chaveTemaDe,
  CHAVE_SESSAO_CONHECIDA,
  CHAVE_TEMA_SESSAO,
  CONSULTA_TEMA_SISTEMA,
  contaTemaInicial,
  resolverTema,
  salvarTema,
  sistemaPrefereEscuro,
  temaSempreAnonimo,
  type ModoTema,
  type TemaResolvido,
} from '../utils/preferenciasTema';

interface TemaValor {
  modo: ModoTema;
  resolvido: TemaResolvido;
  alterarModo: (novo: ModoTema) => void;
}

const TemaContext = createContext<TemaValor | null>(null);

function assinarSistema(aoMudar: () => void) {
  const consulta = window.matchMedia?.(CONSULTA_TEMA_SISTEMA);
  consulta?.addEventListener?.('change', aoMudar);
  return () => consulta?.removeEventListener?.('change', aoMudar);
}

export function TemaProvider({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const { usuario, carregando } = useAuth();
  const [temporarios, setTemporarios] = useState<Record<string, ModoTema | undefined>>({});
  const dono =
    temaSempreAnonimo(pathname) ? null : usuario?.id ?? (carregando ? contaTemaInicial() : null);
  const chave = chaveTemaDe(dono);

  const assinar = useCallback((aoMudar: () => void) => {
    const aoMudarStorage = (evento: StorageEvent) => {
      if (evento.key === null || evento.key === chave || evento.key === CHAVE_TEMA_SESSAO ||
          evento.key === CHAVE_SESSAO_CONHECIDA) {
        aoMudar();
      }
    };
    window.addEventListener('storage', aoMudarStorage);
    return () => window.removeEventListener('storage', aoMudarStorage);
  }, [chave]);

  const ler = () => {
    const conta = carregando && !usuario && !temaSempreAnonimo(pathname) ? contaTemaInicial() : dono;
    return temporarios[chaveTemaDe(conta)] ?? carregarTemaDaRota(conta, pathname);
  };
  const modo = useSyncExternalStore(assinar, ler);
  const escuroSistema = useSyncExternalStore(assinarSistema, sistemaPrefereEscuro);
  const resolvido = resolverTema(modo, escuroSistema);

  useLayoutEffect(() => {
    aplicarTemaNoDocumento(modo, document.documentElement, escuroSistema);
    document.documentElement.style.removeProperty('background-color');
  }, [modo, escuroSistema]);

  const alterarModo = useCallback((novo: ModoTema) => {
    // Uma sessão ainda não confirmada nunca recebe gravações pela preferência antecipada.
    if (carregando && dono !== null && !usuario) return;
    const persistido = salvarTema(dono, novo);
    setTemporarios((anteriores) => ({ ...anteriores, [chave]: persistido ? undefined : novo }));
  }, [carregando, chave, dono, usuario]);

  const valor = useMemo(() => ({ modo, resolvido, alterarModo }), [modo, resolvido, alterarModo]);
  return <TemaContext.Provider value={valor}>{children}</TemaContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useTema(): TemaValor {
  const valor = useContext(TemaContext);
  if (!valor) throw new Error('useTema deve ser usado dentro de TemaProvider');
  return valor;
}

// Mapas também podem ser renderizados de forma independente.
export function useTemaResolvido(): TemaResolvido | undefined {
  return useContext(TemaContext)?.resolvido;
}
