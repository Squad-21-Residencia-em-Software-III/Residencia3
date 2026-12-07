import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from './AuthContext';
import { ehRotaPublicaAnonima } from '../utils/rotasPublicas';
import {
  aplicarTemaNoDocumento,
  carregarTema,
  carregarTemaSessao,
  chaveTemaDe,
  limparTemaSessao,
  resolverTema,
  salvarTema,
  salvarTemaSessao,
  sistemaPrefereEscuro,
  TEMA_PADRAO,
  type ModoTema,
  type TemaResolvido,
} from '../utils/preferenciasTema';

interface TemaValor {
  modo: ModoTema;
  resolvido: TemaResolvido;
  alterarModo: (novo: ModoTema) => void;
}

const TemaContext = createContext<TemaValor | null>(null);

function useEscuroDoSistema(): boolean {
  const [escuro, setEscuro] = useState(sistemaPrefereEscuro);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const consulta = window.matchMedia('(prefers-color-scheme: dark)');
    const aoMudar = () => setEscuro(consulta.matches);
    setEscuro(consulta.matches);
    consulta.addEventListener?.('change', aoMudar);
    return () => consulta.removeEventListener?.('change', aoMudar);
  }, []);

  return escuro;
}

function ehRotaSemTemaEscuroInicial(pathname: string): boolean {
  return pathname === '/login' || ehRotaPublicaAnonima(pathname);
}

/**
 * Precisa estar dentro de BrowserRouter e AuthProvider:
 * - Portal externo (`/solicitar-svo`, `/acompanhar`) e `/login` iniciam sempre no modo claro.
 * - Usuários autenticados mantêm sua configuração salva por conta no `localStorage`.
 */
export function TemaProvider({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const { usuario, carregando } = useAuth();
  const escuroSistema = useEscuroDoSistema();

  const rotaPublica = ehRotaSemTemaEscuroInicial(pathname);
  const dono = carregando ? null : (usuario?.id ?? null);

  // Estado da conta autenticada (persistido no localStorage por usuario.id)
  const [estadoConta, setEstadoConta] = useState<{ dono: number | null; modo: ModoTema }>(() => ({
    dono,
    modo: dono !== null ? carregarTema(dono) : carregarTemaSessao(),
  }));

  // Estado volátil apenas para escolha manual durante a visita ao portal externo (sempre inicia em claro)
  const [modoPortal, setModoPortal] = useState<ModoTema>(TEMA_PADRAO);

  // Ao trocar de conta (login / logout), recarrega a preferência da nova conta
  if (estadoConta.dono !== dono) {
    const proximoModo =
      dono !== null ? carregarTema(dono) : carregando ? carregarTemaSessao() : TEMA_PADRAO;
    setEstadoConta({ dono, modo: proximoModo });
  }

  // Ao entrar/sair do portal externo, garante que o portal sempre comece no modo claro
  useEffect(() => {
    if (rotaPublica) {
      setModoPortal(TEMA_PADRAO);
    }
  }, [rotaPublica]);

  // Sincroniza a chave de sessão para evitar flash no F5 quando autenticado e limpar no logout
  useEffect(() => {
    if (carregando) return;
    if (dono !== null) {
      salvarTemaSessao(estadoConta.modo);
    } else {
      limparTemaSessao();
    }
  }, [carregando, dono, estadoConta.modo]);

  const modo = rotaPublica
    ? pathname === '/login'
      ? TEMA_PADRAO
      : modoPortal
    : estadoConta.dono === dono
      ? estadoConta.modo
      : dono !== null
        ? carregarTema(dono)
        : carregarTemaSessao();

  const resolvido = resolverTema(modo, escuroSistema);

  useEffect(() => {
    aplicarTemaNoDocumento(modo, document.documentElement, escuroSistema);
  }, [modo, escuroSistema]);

  // A mesma conta em outra aba: acompanha a mudança
  useEffect(() => {
    if (dono === null) return;
    const aoMudarEmOutraAba = (evento: StorageEvent) => {
      if (evento.key !== null && evento.key !== chaveTemaDe(dono)) return;
      setEstadoConta({ dono, modo: carregarTema(dono) });
    };
    window.addEventListener('storage', aoMudarEmOutraAba);
    return () => window.removeEventListener('storage', aoMudarEmOutraAba);
  }, [dono]);

  const alterarModo = useCallback(
    (novo: ModoTema) => {
      if (rotaPublica) {
        setModoPortal(novo);
        return;
      }
      if (dono !== null) {
        salvarTema(dono, novo);
      }
      setEstadoConta({ dono, modo: novo });
    },
    [dono, rotaPublica],
  );

  const valor = useMemo<TemaValor>(
    () => ({ modo, resolvido, alterarModo }),
    [modo, resolvido, alterarModo],
  );

  return <TemaContext.Provider value={valor}>{children}</TemaContext.Provider>;
}

/** Fora do provider (telas e testes isolados): começa no modo claro e aplica na hora. */
function useTemaAvulso(ativo: boolean): TemaValor {
  const escuroSistema = useEscuroDoSistema();
  const [modo, setModo] = useState<ModoTema>(TEMA_PADRAO);

  return useMemo(() => {
    const alterarModo = (novo: ModoTema) => {
      if (!ativo) return;
      aplicarTemaNoDocumento(novo, document.documentElement, escuroSistema);
      setModo(novo);
    };
    return {
      modo,
      resolvido: resolverTema(modo, escuroSistema),
      alterarModo,
    };
  }, [ativo, modo, escuroSistema]);
}

// eslint-disable-next-line react-refresh/only-export-components
export function useTema(): TemaValor {
  const valor = useContext(TemaContext);
  const avulso = useTemaAvulso(valor === null);
  return valor ?? avulso;
}
