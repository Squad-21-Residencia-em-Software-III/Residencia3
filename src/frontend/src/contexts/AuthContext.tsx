import { recursoAtivo } from '../config/recursosBackend';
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
  comTravaDeCookie,
  EVENTO_SESSAO_EXPIRADA,
  EVENTO_AUTORIZACAO_ATUALIZADA,
  EVENTO_AUTORIZACAO_REVALIDAR,
  tokenStorage,
} from '../services/api/http';
import type { AutorizacaoEfetiva } from '../types/classesAcesso';
import type { Perfil, Usuario } from '../types/usuario';
import { assinaturaAutorizacaoEfetiva } from '../utils/permissoes';
import { CHAVE_CLIQUE_PUSH } from '../sw/logicaPushSw';
import { lerIntencaoPush, suspenderApresentacao } from '../sw/estadoPush';
import {
  invalidarGravacoesFilaAnteriores,
  limparFilaOffline,
} from '../services/offline/filaOfflineDb';
import { notificarMudancaFilaEntreAbas } from '../services/offline/motorFilaOffline';
import { comLimite, invalidarOperacoesPush } from '../utils/operacoesPush';
import { CHAVE_SESSAO_CONHECIDA, limparContaTemaInicial, salvarContaTemaInicial } from '../utils/preferenciasTema';
import { ehRotaPublicaAnonima, ehRotaPublicaComSessaoConhecida } from '../utils/rotasPublicas';

const CANAL_AUTENTICACAO = 'fsph_auth';
const CHAVE_LOGOUT = 'fsph.auth.logout-pendente';
/**
 * Indicador não sensível de sessão previamente iniciada neste navegador (SCRUM-272).
 * Armazena apenas um identificador opaco de geração (nunca token, ID de usuário, e-mail,
 * perfil ou dados pessoais): serve exclusivamente para decidir se uma verificação controlada
 * via cookie HttpOnly é necessária em `/solicitar-svo` e proteger a propriedade entre abas.
 */
export { CHAVE_SESSAO_CONHECIDA };

const FORMATO_GERACAO = /^[\w-]{1,80}$/;

let logoutEmMemoria: string | null = null;
let geracaoSessaoEmMemoria: string | null = null;

function gerarGeracaoOpaca(): string {
  if (typeof crypto !== 'undefined') {
    if (typeof crypto.randomUUID === 'function') {
      return `g_${crypto.randomUUID()}`;
    }
    if (typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      return `g_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
    }
  }
  return `g_${Math.random().toString(36).slice(2)}_${Date.now().toString(36)}`;
}

function lerLogoutPendente(): string | null {
  try {
    const valor = localStorage.getItem(CHAVE_LOGOUT);
    logoutEmMemoria = valor && valor.trim() !== '' ? valor : null;
    return logoutEmMemoria;
  } catch {
    return logoutEmMemoria;
  }
}

function logoutPendente(): boolean {
  return lerLogoutPendente() !== null;
}

function marcarLogout(marcador: string | null): void {
  logoutEmMemoria = marcador;
  try {
    if (marcador) localStorage.setItem(CHAVE_LOGOUT, marcador);
    else localStorage.removeItem(CHAVE_LOGOUT);
  } catch {
    // A aba mantém o marcador de logout em memória quando o armazenamento não está disponível.
  }
}

function lerGeracaoSessaoConhecida(): string | null {
  try {
    const bruto = localStorage.getItem(CHAVE_SESSAO_CONHECIDA);
    if (!bruto) {
      geracaoSessaoEmMemoria = null;
      return null;
    }
    const limpo = bruto.trim();
    const valido = FORMATO_GERACAO.test(limpo) ? limpo : null;
    geracaoSessaoEmMemoria = valido;
    return valido;
  } catch {
    return geracaoSessaoEmMemoria;
  }
}

function sessaoConhecida(): boolean {
  return lerGeracaoSessaoConhecida() !== null;
}

function gravarGeracaoSessaoConhecida(geracao: string): void {
  geracaoSessaoEmMemoria = geracao;
  try {
    localStorage.setItem(CHAVE_SESSAO_CONHECIDA, geracao);
  } catch {
    // Fallback apenas na memória desta aba quando Web Storage está bloqueado.
  }
}

/**
 * Invalidação condicional do indicador compartilhado: só remove `CHAVE_SESSAO_CONHECIDA`
 * quando ela ainda pertence à geração alvo, impedindo que uma aba/operação antiga apague
 * o indicador de uma sessão mais recente iniciada em outra aba.
 */
function invalidarIndicadorCompartilhado(geracaoAlvo: string | null): void {
  if (!geracaoAlvo) return;
  try {
    const atual = localStorage.getItem(CHAVE_SESSAO_CONHECIDA)?.trim() ?? null;
    if (atual === geracaoAlvo) {
      localStorage.removeItem(CHAVE_SESSAO_CONHECIDA);
      limparContaTemaInicial(geracaoAlvo);
      geracaoSessaoEmMemoria = null;
    }
  } catch {
    if (geracaoSessaoEmMemoria === geracaoAlvo) {
      geracaoSessaoEmMemoria = null;
    }
  }
}

export interface FalhaVerificacaoSessao {
  tipo: 'expirada' | 'inativa' | 'rede';
  mensagem: string;
}

type MensagemCanalAuth =
  { tipo: 'LOGOUT'; geracao?: string } | { tipo: 'SESSAO_SUBSTITUIDA'; geracao: string };

async function concluirLogout(marcadorEsperado?: string) {
  const atual = lerLogoutPendente();
  if (!atual) return;
  if (marcadorEsperado !== undefined && atual !== marcadorEsperado) return;
  // Se uma nova sessão já foi estabelecida e gravou novo indicador, um logout offline antigo não deve derrubá-la.
  if (lerGeracaoSessaoConhecida() !== null) {
    if (lerLogoutPendente() === atual) marcarLogout(null);
    return;
  }
  await comLimite(null, authApi.logout);
  if (lerLogoutPendente() === atual) {
    marcarLogout(null);
  }
}

interface AuthContextValue {
  usuario: Usuario | null;
  autorizacao?: AutorizacaoEfetiva | null;
  carregandoAutorizacao?: boolean;
  erroAutorizacao?: string | null;
  recarregarAutorizacao?: () => void;
  versaoSessao: number;
  /** Identificador opaco da geração da sessão ativa (nunca token ou credencial). */
  geracaoSessao?: string | null;
  sessaoFilaVigente?: () => boolean;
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
  const [autorizacao, setAutorizacao] = useState<AutorizacaoEfetiva | null>(null);
  const [autorizacaoUsuarioId, setAutorizacaoUsuarioId] = useState<number | null>(null);
  const [erroAutorizacao, setErroAutorizacao] = useState<string | null>(null);
  const [tentativaAutorizacao, setTentativaAutorizacao] = useState(0);
  const [versaoSessao, avancarSessao] = useState(0);
  const [geracaoSessao, setGeracaoSessao] = useState<string | null>(null);
  const [falhaVerificacaoSessao, setFalhaVerificacaoSessao] =
    useState<FalhaVerificacaoSessao | null>(null);
  const [restauracaoPendente, setRestauracaoPendente] = useState(true);
  const [ignorarSessaoNestaAba, setIgnorarSessaoNestaAba] = useState(false);

  const ehRotaAnonima = ehRotaPublicaAnonima(pathname);
  const deveVerificarSessaoConhecida =
    ehRotaPublicaComSessaoConhecida(pathname) &&
    !ignorarSessaoNestaAba &&
    sessaoConhecida() &&
    !logoutPendente();
  const carregando =
    restauracaoPendente && !usuario && (!ehRotaAnonima || deveVerificarSessaoConhecida);

  const canalRef = useRef<BroadcastChannel | null>(null);
  const geracaoAuth = useRef(0);
  const geracaoObservadaRef = useRef<string | null>(lerGeracaoSessaoConhecida());
  const reqAutorizacaoRef = useRef(0);
  const ultimaConsultaAutorizacaoRef = useRef(0);

  const possuiEndpointAutorizacao = typeof authApi.autorizacao === 'function';
  const autorizacaoAtual =
    usuario && autorizacaoUsuarioId === usuario.id ? autorizacao : null;
  const carregandoAutorizacao = Boolean(
    usuario &&
      possuiEndpointAutorizacao &&
      !ehRotaAnonima &&
      !autorizacaoAtual &&
      !erroAutorizacao,
  );

  const recarregarAutorizacao = useCallback(() => {
    setErroAutorizacao(null);
    setTentativaAutorizacao((n) => n + 1);
  }, []);

  // Carrega a autorização efetiva da sessão vigente (D51: respostas atrasadas são descartadas).
  useEffect(() => {
    if (!usuario || !possuiEndpointAutorizacao || ehRotaAnonima) {
      return;
    }
    const controller = new AbortController();
    const reqId = ++reqAutorizacaoRef.current;
    const usuarioEsperadoId = usuario.id;
    let cancelado = false;
    ultimaConsultaAutorizacaoRef.current = Date.now();
    setErroAutorizacao(null);

    void authApi
      .autorizacao(controller.signal)
      .then((dados) => {
        if (cancelado || reqAutorizacaoRef.current !== reqId) return;
        if (!dados || typeof dados !== 'object' || !Array.isArray(dados.capacidades)) {
          setAutorizacao(null);
          setAutorizacaoUsuarioId(null);
          setErroAutorizacao('Resposta inválida ao carregar as permissões da sessão.');
          return;
        }
        setAutorizacao((anterior) => {
          if (
            anterior &&
            assinaturaAutorizacaoEfetiva(anterior) !== assinaturaAutorizacaoEfetiva(dados)
          ) {
            invalidarOperacoesPush();
            invalidarGravacoesFilaAnteriores();
            avancarSessao((v) => v + 1);
          }
          return dados;
        });
        setAutorizacaoUsuarioId(usuarioEsperadoId);
        setErroAutorizacao(null);
        setUsuario((atual) => {
          if (!atual || atual.id !== usuarioEsperadoId) return atual;
          if (
            atual.perfil_acesso_id === dados.classe.id &&
            atual.classe_nome === dados.classe.nome
          ) {
            return atual;
          }
          return {
            ...atual,
            perfil_acesso_id: dados.classe.id,
            classe_nome: dados.classe.nome,
          };
        });
      })
      .catch((erro: unknown) => {
        if (cancelado || reqAutorizacaoRef.current !== reqId) return;
        if (erro instanceof ApiError && (erro.status === 401 || erro.codigo === 'CANCELADO')) {
          return;
        }
        setAutorizacao(null);
        setAutorizacaoUsuarioId(null);
        setErroAutorizacao(
          erro instanceof ApiError
            ? erro.mensagemCompleta
            : 'Não foi possível verificar suas permissões no servidor.',
        );
      });

    return () => {
      cancelado = true;
      controller.abort();
    };
  }, [usuario?.id, tentativaAutorizacao, possuiEndpointAutorizacao, ehRotaAnonima]);

  // Revalidação controlada ao retomar foco da aba ou sofrer 403 (D51) sem polling contínuo.
  useEffect(() => {
    if (!usuario || !possuiEndpointAutorizacao || ehRotaAnonima) return;
    const aoRetomarAba = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (Date.now() - ultimaConsultaAutorizacaoRef.current < 5_000) return;
      setTentativaAutorizacao((n) => n + 1);
    };
    const aoRevalidarPorNegativa = () => {
      if (Date.now() - ultimaConsultaAutorizacaoRef.current < 1_500) return;
      setTentativaAutorizacao((n) => n + 1);
    };
    document.addEventListener('visibilitychange', aoRetomarAba);
    window.addEventListener('focus', aoRetomarAba);
    window.addEventListener(EVENTO_AUTORIZACAO_REVALIDAR, aoRevalidarPorNegativa);
    return () => {
      document.removeEventListener('visibilitychange', aoRetomarAba);
      window.removeEventListener('focus', aoRetomarAba);
      window.removeEventListener(EVENTO_AUTORIZACAO_REVALIDAR, aoRevalidarPorNegativa);
    };
  }, [usuario?.id, possuiEndpointAutorizacao, ehRotaAnonima]);

  useEffect(() => {
    const aoConectar = () => {
      void comTravaDeCookie(() => concluirLogout()).catch(() => undefined);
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
    const geracaoTentada = lerGeracaoSessaoConhecida();
    const atual = () => !cancelado && geracaoAuth.current === geracao;

    void comTravaDeCookie(async () => {
      if (!atual()) return null;
      if (logoutPendente()) {
        await concluirLogout();
        return null;
      }
      const sessao = await comLimite(null, authApi.refresh);
      if (!atual() || !sessao || logoutPendente()) return null;
      // Registra ou preserva a geração opaca após confirmação efetiva do servidor (inclusive em rotas internas).
      const geracaoConfirmada = lerGeracaoSessaoConhecida() ?? gerarGeracaoOpaca();
      gravarGeracaoSessaoConhecida(geracaoConfirmada);
      return { sessao, geracaoConfirmada };
    })
      .then((resultado) => {
        if (!atual() || !resultado || logoutPendente()) return;
        geracaoObservadaRef.current = resultado.geracaoConfirmada;
        setGeracaoSessao(resultado.geracaoConfirmada);
        setIgnorarSessaoNestaAba(false);
        setFalhaVerificacaoSessao(null);
        tokenStorage.set(resultado.sessao.token, resultado.sessao.usuario, resultado.sessao.versaoAutorizacao);
        salvarContaTemaInicial(resultado.sessao.usuario.id, resultado.geracaoConfirmada);
        setUsuario(resultado.sessao.usuario);
      })
      .catch((erro: unknown) => {
        if (!atual()) return;
        tokenStorage.clear();
        setUsuario(null);
        const sessaoInvalida =
          erro instanceof ApiError && (erro.status === 401 || erro.status === 403);
        if (sessaoInvalida) {
          invalidarIndicadorCompartilhado(geracaoTentada);
          if (geracaoObservadaRef.current === geracaoTentada) {
            geracaoObservadaRef.current = null;
          }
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

  useVinculoPush(usuario?.id, versaoSessao);

  /**
   * Limpeza estritamente local desta aba: invalida operações em andamento na aba, limpa o
   * access token em memória e remove o usuário local, sem apagar o indicador compartilhado
   * que outra aba possa ter estabelecido.
   */
  const limparSessaoLocalAba = useCallback(() => {
    geracaoAuth.current += 1;
    reqAutorizacaoRef.current += 1;
    geracaoObservadaRef.current = null;
    setGeracaoSessao(null);
    setAutorizacao(null);
    setAutorizacaoUsuarioId(null);
    setErroAutorizacao(null);
    avancarSessao((versao) => versao + 1);
    invalidarOperacoesPush();
    invalidarGravacoesFilaAnteriores();
    tokenStorage.clear();
    setRestauracaoPendente(false);
    setFalhaVerificacaoSessao(null);
    setUsuario(null);
  }, []);

  // Token expirado/conta desativada em chamada autenticada desta aba: remove o indicador
  // compartilhado somente se ainda pertencer à geração observada por esta aba.
  useEffect(() => {
    const aoExpirarSessao = () => {
      const geracaoDestaAba = geracaoObservadaRef.current;
      invalidarIndicadorCompartilhado(geracaoDestaAba);
      limparSessaoLocalAba();
    };
    const aoAtualizarAutorizacao = (evento: Event) => {
      const { detail } = evento as CustomEvent<Usuario>;
      reqAutorizacaoRef.current += 1;
      setAutorizacao(null);
      setAutorizacaoUsuarioId(null);
      setErroAutorizacao(null);
      invalidarOperacoesPush();
      invalidarGravacoesFilaAnteriores();
      avancarSessao((versao) => versao + 1);
      setUsuario(detail);
      setTentativaAutorizacao((n) => n + 1);
    };
    window.addEventListener(EVENTO_SESSAO_EXPIRADA, aoExpirarSessao);
    window.addEventListener(EVENTO_AUTORIZACAO_ATUALIZADA, aoAtualizarAutorizacao);
    return () => {
      window.removeEventListener(EVENTO_SESSAO_EXPIRADA, aoExpirarSessao);
      window.removeEventListener(EVENTO_AUTORIZACAO_ATUALIZADA, aoAtualizarAutorizacao);
    };
  }, [limparSessaoLocalAba]);

  // Sincronização multi-aba: distingue substituição de sessão no login vs. logout explícito,
  // nunca apagando o indicador compartilhado de uma geração mais recente.
  useEffect(() => {
    const canal = criarCanalAutenticacao();
    canalRef.current = canal;
    const aoReceberMensagem = (evento: MessageEvent<MensagemCanalAuth>) => {
      const dados = evento.data;
      if (!dados || typeof dados !== 'object') return;

      if (dados.tipo === 'SESSAO_SUBSTITUIDA') {
        if (geracaoObservadaRef.current !== dados.geracao) {
          limparSessaoLocalAba();
        }
        return;
      }

      if (dados.tipo === 'LOGOUT') {
        if (
          dados.geracao !== undefined &&
          geracaoObservadaRef.current !== null &&
          geracaoObservadaRef.current !== dados.geracao
        ) {
          // Mensagem atrasada de uma sessão anterior: esta aba já está em geração mais nova.
          return;
        }
        limparSessaoLocalAba();
      }
    };

    const aoMudarStorage = (evento: StorageEvent) => {
      if (evento.key === CHAVE_LOGOUT && evento.newValue) {
        const observada = geracaoObservadaRef.current;
        if (observada === null || evento.newValue === '1' || evento.newValue === observada) {
          limparSessaoLocalAba();
        }
        return;
      }
      if (evento.key === CHAVE_SESSAO_CONHECIDA) {
        const observada = geracaoObservadaRef.current;
        if (!observada) return;
        if (evento.newValue && evento.newValue !== observada) {
          limparSessaoLocalAba();
        } else if (evento.newValue === null && evento.oldValue === observada) {
          limparSessaoLocalAba();
        }
      }
    };

    canal?.addEventListener('message', aoReceberMensagem);
    window.addEventListener('storage', aoMudarStorage);
    return () => {
      canal?.removeEventListener('message', aoReceberMensagem);
      canal?.close();
      window.removeEventListener('storage', aoMudarStorage);
      if (canalRef.current === canal) canalRef.current = null;
    };
  }, [limparSessaoLocalAba]);

  const login = useCallback(async (email: string, senha: string) => {
    const geracao = ++geracaoAuth.current;
    if (recursoAtivo('filaOffline')) {
      invalidarGravacoesFilaAnteriores();
      tokenStorage.clear();
      setUsuario(null);
      setGeracaoSessao(null);
    }
    const garantirAtual = () => {
      if (geracaoAuth.current !== geracao) throw new Error('A sessão foi encerrada.');
    };
    const { resultado, novaGeracao } = await comTravaDeCookie(async () => {
      garantirAtual();
      const respostaLogin = await comLimite(null, (signal) => authApi.login(email, senha, signal));
      garantirAtual();
      const geracaoCriada = gerarGeracaoOpaca();
      marcarLogout(null);
      gravarGeracaoSessaoConhecida(geracaoCriada);
      return { resultado: respostaLogin, novaGeracao: geracaoCriada };
    });
    garantirAtual();
    geracaoObservadaRef.current = novaGeracao;
    setGeracaoSessao(novaGeracao);
    setIgnorarSessaoNestaAba(false);
    avancarSessao((versao) => versao + 1);
    invalidarOperacoesPush();
    canalRef.current?.postMessage({
      tipo: 'SESSAO_SUBSTITUIDA',
      geracao: novaGeracao,
    } satisfies MensagemCanalAuth);
    const intencaoPush = await lerIntencaoPush().catch(() => undefined);
    await comLimite(null, () => suspenderApresentacao(false, intencaoPush)).catch(() => undefined);
    garantirAtual();
    setFalhaVerificacaoSessao(null);
    tokenStorage.set(resultado.token, resultado.usuario, resultado.versaoAutorizacao);
    salvarContaTemaInicial(resultado.usuario.id, novaGeracao);
    setRestauracaoPendente(false);
    setUsuario(resultado.usuario);
  }, []);

  const logout = useCallback(() => {
    // Antes de limpar: o cancelamento no servidor usa o token e a geração desta sessão
    const geracaoSaindo = geracaoObservadaRef.current ?? lerGeracaoSessaoConhecida();
    const marcadorLogout = geracaoSaindo ?? '1';
    const tokenSaindo = tokenStorage.get();

    marcarLogout(marcadorLogout);
    invalidarIndicadorCompartilhado(geracaoSaindo);
    void encerrarPushAoSair(tokenSaindo);
    invalidarGravacoesFilaAnteriores();
    notificarMudancaFilaEntreAbas('LIMPA');
    void limparFilaOffline(undefined, geracaoSaindo).catch(() => undefined);
    limparSessaoLocalAba();
    try {
      sessionStorage.removeItem(CHAVE_CLIQUE_PUSH);
    } catch {
      /* Armazenamento indisponível. */
    }
    canalRef.current?.postMessage(
      geracaoSaindo
        ? ({ tipo: 'LOGOUT', geracao: geracaoSaindo } satisfies MensagemCanalAuth)
        : ({ tipo: 'LOGOUT' } satisfies MensagemCanalAuth),
    );
    void comTravaDeCookie(() => concluirLogout(marcadorLogout)).catch(() => undefined);
  }, [limparSessaoLocalAba]);

  const retentarVerificacaoSessao = useCallback(() => {
    setIgnorarSessaoNestaAba(false);
    setFalhaVerificacaoSessao(null);
    setRestauracaoPendente(true);
  }, []);

  const continuarComoAnonimo = useCallback(() => {
    // Escolha deliberada apenas nesta aba: não apaga indicador de sessão ativa em outra aba
    // e garante limpeza de qualquer credencial em memória local.
    setIgnorarSessaoNestaAba(true);
    limparSessaoLocalAba();
  }, [limparSessaoLocalAba]);

  const revisaoConfirmada = tokenStorage.revisao();
  const sessaoFilaVigente = useCallback(() => {
    if (
      !usuario ||
      carregando ||
      !geracaoSessao ||
      !tokenStorage.get() ||
      tokenStorage.revisao() !== revisaoConfirmada
    )
      return false;
    try {
      return (
        localStorage.getItem(CHAVE_SESSAO_CONHECIDA) === geracaoSessao &&
        !localStorage.getItem(CHAVE_LOGOUT)
      );
    } catch {
      return false;
    }
  }, [usuario, geracaoSessao, carregando, revisaoConfirmada]);

  const value = useMemo<AuthContextValue>(
    () => ({
      usuario,
      autorizacao: autorizacaoAtual,
      carregandoAutorizacao,
      erroAutorizacao,
      recarregarAutorizacao,
      versaoSessao,
      geracaoSessao,
      sessaoFilaVigente,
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
      autorizacaoAtual,
      carregandoAutorizacao,
      erroAutorizacao,
      recarregarAutorizacao,
      versaoSessao,
      geracaoSessao,
      sessaoFilaVigente,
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
export function useAuthOpcional(): AuthContextValue | null {
  return useContext(AuthContext);
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth deve ser usado dentro de <AuthProvider>');
  return ctx;
}
