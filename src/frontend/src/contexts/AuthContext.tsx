import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import { encerrarPushAoSair, useVinculoPush } from '../hooks/useVinculoPush';
import { authApi } from '../services/api/authApi';
import {
  ApiError,
  CODIGO_USUARIO_INATIVO,
  EVENTO_SESSAO_EXPIRADA,
  tokenStorage,
} from '../services/api/http';
import type { Perfil, Usuario } from '../types/usuario';
import { CHAVE_CLIQUE_PUSH } from '../sw/logicaPushSw';
import { suspenderApresentacao } from '../sw/estadoPush';
import { comLimite, invalidarOperacoesPush } from '../utils/operacoesPush';
import { ehRotaPublicaAnonima, ehRotaPublicaComSessaoConhecida } from '../utils/rotasPublicas';

const CANAL_AUTENTICACAO = 'fsph_auth';
const CHAVE_LOGOUT = 'fsph.auth.logout-pendente';
/**
 * Indicador não sensível de sessão previamente iniciada neste navegador (SCRUM-272).
 * Nunca armazena token, PII ou permissão: serve apenas para decidir se uma verificação
 * controlada via cookie HttpOnly é necessária em cold start / F5 em `/solicitar-svo`.
 */
export const CHAVE_SESSAO_CONHECIDA = 'fsph.auth.sessao-ativa';
let logoutEmMemoria = false;
let sessaoConhecidaEmMemoria = false;

function logoutPendente(): boolean {
  try {
    return localStorage.getItem(CHAVE_LOGOUT) === '1';
  } catch {
    return logoutEmMemoria;
  }
}

function marcarLogout(pendente: boolean): void {
  logoutEmMemoria = pendente;
  try {
    if (pendente) localStorage.setItem(CHAVE_LOGOUT, '1');
    else localStorage.removeItem(CHAVE_LOGOUT);
  } catch {
    // A aba ainda mantém o logout em memória.
  }
}

function sessaoConhecida(): boolean {
  try {
    return localStorage.getItem(CHAVE_SESSAO_CONHECIDA) === '1';
  } catch {
    return sessaoConhecidaEmMemoria;
  }
}

function marcarSessaoConhecida(ativa: boolean): void {
  sessaoConhecidaEmMemoria = ativa;
  try {
    if (ativa) localStorage.setItem(CHAVE_SESSAO_CONHECIDA, '1');
    else localStorage.removeItem(CHAVE_SESSAO_CONHECIDA);
  } catch {
    // A aba mantém o indicador em memória.
  }
}

export interface FalhaVerificacaoSessao {
  tipo: 'expirada' | 'inativa' | 'rede';
  mensagem: string;
}

function comTravaDeCookie<T>(acao: () => Promise<T>): Promise<T> {
  return navigator.locks?.request('fsph-auth-cookie', acao) ?? acao();
}

async function concluirLogout() {
  if (!logoutPendente()) return;
  await comLimite(null, authApi.logout);
  marcarLogout(false);
}

interface AuthContextValue {
  usuario: Usuario | null;
  versaoSessao: number;
  /** true enquanto a sessão (cookie HttpOnly) está sendo verificada via silent refresh. */
  carregando: boolean;
  /** Preenchido quando uma sessão previamente iniciada falha ao ser verificada em rota pública. */
  falhaVerificacaoSessao?: FalhaVerificacaoSessao | null;
  retentarVerificacaoSessao?: () => void;
  continuarComoAnonimo?: () => void;
  login: (email: string, senha: string) => Promise<void>;
  logout: () => void;
  temPerfil: (...perfis: Perfil[]) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function criarCanalAutenticacao(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  try {
    return new BroadcastChannel(CANAL_AUTENTICACAO);
  } catch {
    return null;
  }
}

export function AuthProvider({
  children,
  pathname = window.location.pathname,
}: {
  children: ReactNode;
  pathname?: string;
}) {
  const [usuario, setUsuario] = useState<Usuario | null>(null);
  const [versaoSessao, avancarSessao] = useState(0);
  const [falhaVerificacaoSessao, setFalhaVerificacaoSessao] =
    useState<FalhaVerificacaoSessao | null>(null);
  const [restauracaoPendente, setRestauracaoPendente] = useState(true);
  const ehRotaAnonima = ehRotaPublicaAnonima(pathname);
  const deveVerificarSessaoConhecida =
    ehRotaPublicaComSessaoConhecida(pathname) && sessaoConhecida() && !logoutPendente();
  const carregando =
    restauracaoPendente && !usuario && (!ehRotaAnonima || deveVerificarSessaoConhecida);
  const canalRef = useRef<BroadcastChannel | null>(null);
  const geracaoAuth = useRef(0);

  useEffect(() => {
    const aoConectar = () => {
      void comTravaDeCookie(concluirLogout).catch(() => undefined);
    };
    window.addEventListener('online', aoConectar);
    if (logoutPendente()) aoConectar();
    return () => window.removeEventListener('online', aoConectar);
  }, []);

  // Cold start / F5: restaura sessão em rotas internas e, de forma controlada, em `/solicitar-svo`
  // apenas quando há indicador de sessão previamente iniciada. Visitantes anônimos e `/acompanhar`
  // nunca disparam `/auth/refresh`.
  useEffect(() => {
    if (!carregando) return;
    let cancelado = false;
    const geracao = geracaoAuth.current;
    const verificacaoPublica = deveVerificarSessaoConhecida;
    const atual = () => !cancelado && geracaoAuth.current === geracao;
    void comTravaDeCookie(async () => {
      if (!atual()) return null;
      if (logoutPendente()) {
        await concluirLogout();
        return null;
      }
      return comLimite(null, authApi.refresh);
    })
      .then((sessao) => {
        if (!atual() || !sessao || logoutPendente()) return;
        marcarSessaoConhecida(true);
        setFalhaVerificacaoSessao(null);
        tokenStorage.set(sessao.token);
        setUsuario(sessao.usuario);
      })
      .catch((erro: unknown) => {
        if (!atual()) return;
        tokenStorage.clear();
        setUsuario(null);
        const sessaoInvalida =
          erro instanceof ApiError && (erro.status === 401 || erro.status === 403);
        if (sessaoInvalida) {
          marcarSessaoConhecida(false);
        }
        if (verificacaoPublica) {
          if (
            erro instanceof ApiError &&
            erro.status === 403 &&
            erro.codigo === CODIGO_USUARIO_INATIVO
          ) {
            setFalhaVerificacaoSessao({
              tipo: 'inativa',
              mensagem: erro.mensagemCompleta,
            });
          } else if (sessaoInvalida) {
            setFalhaVerificacaoSessao({
              tipo: 'expirada',
              mensagem:
                'Sua sessão anterior expirou ou foi encerrada. Você pode entrar novamente ou continuar como cidadão.',
            });
          } else {
            setFalhaVerificacaoSessao({
              tipo: 'rede',
              mensagem:
                'Não foi possível verificar sua sessão no momento. Tente novamente ou continue como cidadão.',
            });
          }
        }
      })
      .finally(() => {
        if (atual()) setRestauracaoPendente(false);
      });
    return () => {
      cancelado = true;
    };
  }, [carregando, deveVerificarSessaoConhecida]);

  useVinculoPush(usuario?.id);

  const limparEstadoLocal = useCallback(() => {
    geracaoAuth.current += 1;
    avancarSessao((versao) => versao + 1);
    invalidarOperacoesPush();
    marcarSessaoConhecida(false);
    tokenStorage.clear();
    setRestauracaoPendente(false);
    setFalhaVerificacaoSessao(null);
    setUsuario(null);
  }, []);

  // Token expirado/invalidado em qualquer chamada: limpa memória e volta para o login.
  useEffect(() => {
    window.addEventListener(EVENTO_SESSAO_EXPIRADA, limparEstadoLocal);
    return () => window.removeEventListener(EVENTO_SESSAO_EXPIRADA, limparEstadoLocal);
  }, [limparEstadoLocal]);

  // Sincronização multi-aba: ao deslogar em uma aba, todas as demais encerram a sessão local.
  useEffect(() => {
    const canal = criarCanalAutenticacao();
    canalRef.current = canal;
    const aoReceberMensagem = (evento: MessageEvent<{ tipo?: string }>) => {
      if (evento.data?.tipo === 'LOGOUT') {
        limparEstadoLocal();
      }
    };

    const aoMudarStorage = (evento: StorageEvent) => {
      if (evento.key === CHAVE_LOGOUT && evento.newValue === '1') limparEstadoLocal();
    };
    canal?.addEventListener('message', aoReceberMensagem);
    window.addEventListener('storage', aoMudarStorage);
    return () => {
      canal?.removeEventListener('message', aoReceberMensagem);
      canal?.close();
      window.removeEventListener('storage', aoMudarStorage);
      if (canalRef.current === canal) canalRef.current = null;
    };
  }, [limparEstadoLocal]);

  const login = useCallback(async (email: string, senha: string) => {
    const geracao = ++geracaoAuth.current;
    const garantirAtual = () => {
      if (geracaoAuth.current !== geracao) throw new Error('A sessão foi encerrada.');
    };
    const resultado = await comTravaDeCookie(async () => {
      garantirAtual();
      const resultado = await comLimite(null, (signal) => authApi.login(email, senha, signal));
      garantirAtual();
      marcarLogout(false);
      return resultado;
    });
    avancarSessao((versao) => versao + 1);
    invalidarOperacoesPush();
    canalRef.current?.postMessage({ tipo: 'LOGOUT' });
    await comLimite(null, () => suspenderApresentacao(false)).catch(() => undefined);
    garantirAtual();
    marcarSessaoConhecida(true);
    setFalhaVerificacaoSessao(null);
    tokenStorage.set(resultado.token);
    setRestauracaoPendente(false);
    setUsuario(resultado.usuario);
  }, []);

  const logout = useCallback(() => {
    // Antes de limpar: o cancelamento no servidor usa o token desta sessão
    marcarLogout(true);
    marcarSessaoConhecida(false);
    void encerrarPushAoSair(tokenStorage.get());
    limparEstadoLocal();
    try {
      sessionStorage.removeItem(CHAVE_CLIQUE_PUSH);
    } catch {
      /* Armazenamento indisponível. */
    }
    canalRef.current?.postMessage({ tipo: 'LOGOUT' });
    void comTravaDeCookie(concluirLogout).catch(() => undefined);
  }, [limparEstadoLocal]);

  const retentarVerificacaoSessao = useCallback(() => {
    setFalhaVerificacaoSessao(null);
    setRestauracaoPendente(true);
  }, []);

  const continuarComoAnonimo = useCallback(() => {
    marcarSessaoConhecida(false);
    setFalhaVerificacaoSessao(null);
    setRestauracaoPendente(false);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      usuario,
      versaoSessao,
      carregando,
      falhaVerificacaoSessao,
      retentarVerificacaoSessao,
      continuarComoAnonimo,
      login,
      logout,
      temPerfil: (...perfis) => usuario !== null && perfis.includes(usuario.perfil),
    }),
    [
      usuario,
      versaoSessao,
      carregando,
      falhaVerificacaoSessao,
      retentarVerificacaoSessao,
      continuarComoAnonimo,
      login,
      logout,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth deve ser usado dentro de <AuthProvider>');
  return ctx;
}
