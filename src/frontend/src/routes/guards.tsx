import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ArrowRight, RefreshCw } from 'lucide-react';
import { Link, Navigate, Outlet, useLocation } from 'react-router-dom';
import { OrientacaoFluxoInternoSvo } from '../components/layout/OrientacaoFluxoInternoSvo';
import { Alert, Badge, Button, Card } from '../components/ui';
import { useAuth } from '../contexts/AuthContext';
import { authApi } from '../services/api/authApi';
import { ApiError, CODIGO_CANCELADO, CODIGO_USUARIO_INATIVO } from '../services/api/http';
import type { Perfil } from '../types/usuario';
import { recursoAtivo } from '../config/recursosBackend';
import type { RecursoBackend } from '../config/recursosBackend';
import { usePermissao } from '../utils/permissoes';
import type { Permissao } from '../utils/permissoes';

function TelaCarregando() {
  return <div className="grid h-full place-items-center text-text-muted">Carregando…</div>;
}

/** Só deixa passar quem está logado e com autorização efetiva carregada (D51/deny-by-default). */
export function RotaProtegida() {
  const {
    usuario,
    autorizacao,
    carregando,
    carregandoAutorizacao,
    erroAutorizacao,
    recarregarAutorizacao,
    logout,
    versaoSessao,
  } = useAuth();
  const location = useLocation();

  if (carregando || carregandoAutorizacao) return <TelaCarregando />;
  if (!usuario) return <Navigate to="/login" replace state={{ de: location.pathname }} />;
  if (erroAutorizacao && !autorizacao) {
    return (
      <div className="grid min-h-screen place-items-center bg-bg p-6">
        <Card className="w-full max-w-md">
          <div className="flex flex-col gap-4">
            <Alert tone="danger" title="Não foi possível carregar suas permissões">
              {erroAutorizacao}
            </Alert>
            <div className="flex flex-wrap gap-2">
              {recarregarAutorizacao && (
                <Button variant="primary" onClick={recarregarAutorizacao}>
                  <RefreshCw size={15} aria-hidden="true" />
                  Tentar novamente
                </Button>
              )}
              <Button variant="outline" onClick={logout}>
                Sair
              </Button>
            </div>
          </div>
        </Card>
      </div>
    );
  }
  const chaveAutorizacao = autorizacao
    ? `${autorizacao.classe.id}:${autorizacao.versao_autorizacao}:${autorizacao.classe.versao_permissoes}`
    : 'legado';
  return <Outlet key={`${usuario.id}:${versaoSessao}:${chaveAutorizacao}`} />;
}

/** Só deixa passar quem tem um dos perfis. Se não tiver permissão, redireciona para a página 403. */
export function RotaPorPerfil({ perfis }: { perfis: Perfil[] }) {
  const { temPerfil } = useAuth();
  return temPerfil(...perfis) ? <Outlet /> : <Navigate to="/403" replace />;
}

/** Só deixa passar quem tem a permissão (ver utils/permissoes). Senão, página 403. */
export function RotaComPermissao({ permissao }: { permissao: Permissao }) {
  const { pode } = usePermissao();
  return pode(permissao) ? <Outlet /> : <Navigate to="/403" replace />;
}

/** Rotas públicas (login): quem já está logado vai direto à home. */
export function RotaPublica() {
  const { usuario, carregando } = useAuth();
  if (carregando) return <TelaCarregando />;
  if (usuario) return <Navigate to="/inicio" replace />;
  return <Outlet />;
}

/** Rota que só existe com a flag ligada (ver config/recursosBackend). Desligada, vai para a 404. */
export function RotaComRecurso({ recurso }: { recurso: RecursoBackend }) {
  return recursoAtivo(recurso) ? <Outlet /> : <Navigate to="/404" replace />;
}

const INTERVALO_MINIMO_REVALIDACAO_FOCO_MS = 15_000;

export interface PortalSvoContextValue {
  /** true enquanto permissões estão sendo revalidadas ou quando a última revalidação falhou. */
  bloqueadoParaEnvio: boolean;
  revalidandoPermissoes: boolean;
  /** Dispara revalidação imediata da capacidade efetiva junto a `GET /api/auth/me`. */
  revalidarPermissoes: () => void;
}

const PortalSvoContext = createContext<PortalSvoContextValue>({
  bloqueadoParaEnvio: false,
  revalidandoPermissoes: false,
  revalidarPermissoes: () => undefined,
});

// eslint-disable-next-line react-refresh/only-export-components
export function usePortalSvo(): PortalSvoContextValue {
  return useContext(PortalSvoContext);
}

/**
 * Valida defensivamente em runtime o contrato de capacidade de `GET /api/auth/me` (SCRUM-272):
 * exige objeto não nulo, correspondência estrita do `id` da sessão atual e booleano explícito
 * em `pode_registrar_svo_interno` (nunca interpreta ausente, null ou string como `false`).
 */
function extrairCapacidadeEfetivaSvo(dados: unknown, usuarioIdEsperado: number): boolean | null {
  if (typeof dados !== 'object' || dados === null || Array.isArray(dados)) return null;
  const registro = dados as Record<string, unknown>;
  if (typeof registro.id !== 'number' || registro.id !== usuarioIdEsperado) return null;
  if (typeof registro.pode_registrar_svo_interno !== 'boolean') return null;
  return registro.pode_registrar_svo_interno;
}

interface CapacidadeConfirmada {
  identidade: string;
  podeRegistrarSvoInterno: boolean;
}

interface ErroCapacidade {
  identidade: string;
  mensagem: string;
}

/**
 * Política explícita do portal público `/solicitar-svo` (SCRUM-272 / Q46 / C05):
 * - Visitante genuinamente anônimo: entra direto sem disparar `/auth/refresh` nem `/auth/me`.
 * - Sessão conhecida em verificação (F5 / nova aba): aguarda resolução antes de liberar o formulário.
 * - Falha na verificação da sessão conhecida: comunica claramente e exige decisão explícita do usuário.
 * - Usuário autenticado: valida em runtime `pode_registrar_svo_interno` booleano em `GET /api/auth/me`
 *   e oferece revalidação explícita ("Atualizar permissões") e ao retomar foco/visibilidade com limite
 *   de frequência, bloqueando submissão enquanto revalida sem descartar formulário já montado.
 */
export function RotaPortalSvo() {
  const {
    usuario,
    versaoSessao,
    carregando,
    falhaVerificacaoSessao,
    retentarVerificacaoSessao,
    continuarComoAnonimo,
  } = useAuth();

  const [tentativaCapacidade, setTentativaCapacidade] = useState(0);
  const [capacidadeConfirmada, setCapacidadeConfirmada] = useState<CapacidadeConfirmada | null>(
    null,
  );
  const [erroCapacidade, setErroCapacidade] = useState<ErroCapacidade | null>(null);
  const [emVerificacaoChave, setEmVerificacaoChave] = useState<string | null>(null);

  const sequenciaReqRef = useRef(0);
  const ultimaConsultaEmRef = useRef(0);

  const usuarioId = usuario?.id ?? null;
  const identidadeSessao = usuarioId !== null ? `${usuarioId}:${versaoSessao}` : null;
  const chaveExecucao =
    identidadeSessao !== null ? `${identidadeSessao}:${tentativaCapacidade}` : null;

  const revalidarPermissoes = useCallback(() => {
    setTentativaCapacidade((n) => n + 1);
  }, []);

  useEffect(() => {
    if (usuarioId === null || !identidadeSessao || !chaveExecucao) return;

    const controller = new AbortController();
    let cancelado = false;
    const reqId = ++sequenciaReqRef.current;
    ultimaConsultaEmRef.current = Date.now();
    setEmVerificacaoChave(chaveExecucao);
    setErroCapacidade((anterior) => (anterior?.identidade === identidadeSessao ? null : anterior));

    void authApi
      .me(controller.signal)
      .then((dados) => {
        if (cancelado || sequenciaReqRef.current !== reqId) return;
        const capacidade = extrairCapacidadeEfetivaSvo(dados, usuarioId);
        if (capacidade === null) {
          setErroCapacidade({
            identidade: identidadeSessao,
            mensagem:
              'Resposta incompatível ao verificar suas permissões no servidor. Tente novamente em instantes.',
          });
          setEmVerificacaoChave(null);
          return;
        }
        setCapacidadeConfirmada({
          identidade: identidadeSessao,
          podeRegistrarSvoInterno: capacidade,
        });
        setErroCapacidade(null);
        setEmVerificacaoChave(null);
      })
      .catch((erro: unknown) => {
        if (cancelado || sequenciaReqRef.current !== reqId) return;
        if (erro instanceof ApiError && erro.codigo === CODIGO_CANCELADO) return;
        if (
          erro instanceof ApiError &&
          (erro.status === 401 || (erro.status === 403 && erro.codigo === CODIGO_USUARIO_INATIVO))
        ) {
          // A camada HTTP já encerrou a sessão local e disparou EVENTO_SESSAO_EXPIRADA.
          setEmVerificacaoChave(null);
          return;
        }
        setErroCapacidade({
          identidade: identidadeSessao,
          mensagem:
            'Não foi possível confirmar suas permissões no servidor. Tente novamente em instantes.',
        });
        setEmVerificacaoChave(null);
      });

    return () => {
      cancelado = true;
      controller.abort();
    };
  }, [usuarioId, identidadeSessao, chaveExecucao]);

  // Revalidação controlada ao retomar foco/visibilidade na aba (somente para sessão autenticada,
  // nunca para visitante anônimo e com intervalo mínimo para evitar requisições excessivas).
  useEffect(() => {
    if (!identidadeSessao) return;

    const aoRetomarAba = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (Date.now() - ultimaConsultaEmRef.current < INTERVALO_MINIMO_REVALIDACAO_FOCO_MS) return;
      setTentativaCapacidade((n) => n + 1);
    };

    document.addEventListener('visibilitychange', aoRetomarAba);
    window.addEventListener('focus', aoRetomarAba);
    return () => {
      document.removeEventListener('visibilitychange', aoRetomarAba);
      window.removeEventListener('focus', aoRetomarAba);
    };
  }, [identidadeSessao]);

  const confirmadaDaSessao =
    identidadeSessao && capacidadeConfirmada?.identidade === identidadeSessao
      ? capacidadeConfirmada
      : null;
  const erroDaSessao =
    identidadeSessao && erroCapacidade?.identidade === identidadeSessao ? erroCapacidade : null;
  const revalidando =
    Boolean(chaveExecucao && emVerificacaoChave === chaveExecucao) ||
    Boolean(identidadeSessao && !confirmadaDaSessao && !erroDaSessao);
  const bloqueadoParaEnvio = Boolean(identidadeSessao && (revalidando || erroDaSessao !== null));

  const contextoPortal = useMemo<PortalSvoContextValue>(
    () => ({
      bloqueadoParaEnvio,
      revalidandoPermissoes: revalidando,
      revalidarPermissoes,
    }),
    [bloqueadoParaEnvio, revalidando, revalidarPermissoes],
  );

  if (carregando) {
    return (
      <Card>
        <div role="status" aria-live="polite" className="py-8 text-center text-sm text-text-muted">
          Verificando sessão…
        </div>
      </Card>
    );
  }

  if (!usuario && falhaVerificacaoSessao) {
    return (
      <Card>
        <div className="flex flex-col gap-4">
          <Alert tone="warning" title="Sessão anterior indisponível">
            {falhaVerificacaoSessao.mensagem}
          </Alert>
          <div className="flex flex-wrap items-center gap-2.5">
            <Link
              to="/login"
              className="inline-flex min-h-10 items-center justify-center rounded-lg bg-action-primary px-4 text-sm font-semibold text-on-action no-underline hover:bg-action-primary-hover"
            >
              Entrar novamente
            </Link>
            {falhaVerificacaoSessao.tipo === 'rede' && retentarVerificacaoSessao && (
              <Button variant="outline" onClick={retentarVerificacaoSessao}>
                <RefreshCw size={15} aria-hidden="true" />
                Tentar novamente
              </Button>
            )}
            {continuarComoAnonimo && (
              <Button variant="ghost" onClick={continuarComoAnonimo}>
                Continuar como cidadão
              </Button>
            )}
          </div>
        </div>
      </Card>
    );
  }

  if (!usuario) {
    return (
      <PortalSvoContext.Provider value={contextoPortal}>
        <Outlet />
      </PortalSvoContext.Provider>
    );
  }

  // Primeira verificação desta sessão ainda sem resultado prévio
  if (!confirmadaDaSessao) {
    if (erroDaSessao) {
      return (
        <Card>
          <div className="flex flex-col gap-4">
            <Alert tone="warning" title="Não foi possível verificar seu acesso">
              {erroDaSessao.mensagem}
            </Alert>
            <div className="flex flex-wrap items-center gap-2.5">
              <Button variant="primary" onClick={revalidarPermissoes}>
                <RefreshCw size={15} aria-hidden="true" />
                Tentar novamente
              </Button>
              <Link
                to="/inicio"
                className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-border-strong px-4 text-sm font-semibold text-text no-underline hover:bg-surface-alt"
              >
                Voltar ao sistema
                <ArrowRight size={14} aria-hidden="true" />
              </Link>
            </div>
          </div>
        </Card>
      );
    }

    return (
      <Card>
        <div role="status" aria-live="polite" className="py-8 text-center text-sm text-text-muted">
          Verificando acesso…
        </div>
      </Card>
    );
  }

  if (confirmadaDaSessao.podeRegistrarSvoInterno) {
    return (
      <div className="flex flex-col gap-3">
        {erroDaSessao && (
          <Alert tone="warning" title="Não foi possível atualizar suas permissões">
            {erroDaSessao.mensagem}
          </Alert>
        )}
        <OrientacaoFluxoInternoSvo
          onRevalidarPermissoes={revalidarPermissoes}
          revalidando={revalidando}
        />
      </div>
    );
  }

  return (
    <PortalSvoContext.Provider value={contextoPortal}>
      <div className="flex flex-col gap-4">
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface px-3.5 py-2.5 text-xs text-text-muted shadow-xs"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="neutral">Modo cidadão</Badge>
            <span>
              {revalidando
                ? 'Revalidando permissões no servidor…'
                : 'Envio externo sem vínculo ao perfil interno'}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={revalidando}
              onClick={revalidarPermissoes}
            >
              <RefreshCw size={13} aria-hidden="true" />
              {revalidando ? 'Verificando…' : 'Atualizar permissões'}
            </Button>
            <Link
              to="/inicio"
              className="inline-flex items-center gap-1 font-semibold text-primary hover:underline"
            >
              Voltar ao sistema
              <ArrowRight size={13} aria-hidden="true" />
            </Link>
          </div>
        </div>

        {erroDaSessao && (
          <Alert tone="warning" title="Permissões pendentes de confirmação">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{erroDaSessao.mensagem}</span>
              <Button type="button" variant="outline" size="sm" onClick={revalidarPermissoes}>
                <RefreshCw size={14} aria-hidden="true" />
                Tentar novamente
              </Button>
            </div>
          </Alert>
        )}

        <div
          inert={bloqueadoParaEnvio || undefined}
          aria-busy={revalidando || undefined}
          className={bloqueadoParaEnvio ? 'pointer-events-none opacity-60 select-none' : undefined}
        >
          <Outlet />
        </div>
      </div>
    </PortalSvoContext.Provider>
  );
}
