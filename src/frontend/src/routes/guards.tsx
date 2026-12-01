import { useEffect, useState } from 'react';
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

/** Só deixa passar quem está logado. Senão, manda para /login lembrando a página pedida. */
export function RotaProtegida() {
  const { usuario, carregando } = useAuth();
  const location = useLocation();

  if (carregando) return <TelaCarregando />;
  if (!usuario) return <Navigate to="/login" replace state={{ de: location.pathname }} />;
  return <Outlet />;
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

type EstadoCapacidadeSvo =
  | { chave: string; status: 'carregando' }
  | { chave: string; status: 'pronto'; podeRegistrarSvoInterno: boolean }
  | { chave: string; status: 'erro'; mensagem: string };

/**
 * Política explícita do portal público `/solicitar-svo` (SCRUM-272 / Q46 / C05):
 * - Visitante genuinamente anônimo: entra direto sem disparar `/auth/refresh`.
 * - Sessão conhecida em verificação (F5 / nova aba): aguarda resolução antes de liberar o formulário.
 * - Falha na verificação da sessão conhecida: comunica claramente e exige decisão explícita do usuário.
 * - Usuário autenticado: valida a capacidade efetiva no servidor (`GET /api/auth/me` ->
 *   `pode_registrar_svo_interno`, contemplando perfil vigente e associação ativa à unidade SVO para
 *   GESTOR_SVO). Nunca usa apenas a matriz estática de perfis do cliente para decidir.
 * - Demais perfis (e GESTOR_SVO sem associação SVO): usam o portal como cidadãos (`EXTERNA`),
 *   com faixa discreta de retorno ao sistema interno.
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
  const [estadoCapacidade, setEstadoCapacidade] = useState<EstadoCapacidadeSvo | null>(null);

  const chaveSessao = usuario ? `${usuario.id}:${versaoSessao}:${tentativaCapacidade}` : null;

  useEffect(() => {
    if (!usuario || !chaveSessao) return;

    const controller = new AbortController();
    let cancelado = false;

    void authApi
      .me(controller.signal)
      .then((dados) => {
        if (cancelado) return;
        setEstadoCapacidade({
          chave: chaveSessao,
          status: 'pronto',
          podeRegistrarSvoInterno: dados.pode_registrar_svo_interno === true,
        });
      })
      .catch((erro: unknown) => {
        if (cancelado) return;
        if (erro instanceof ApiError && erro.codigo === CODIGO_CANCELADO) return;
        if (
          erro instanceof ApiError &&
          (erro.status === 401 || (erro.status === 403 && erro.codigo === CODIGO_USUARIO_INATIVO))
        ) {
          // A camada HTTP já encerrou a sessão local e disparou EVENTO_SESSAO_EXPIRADA.
          return;
        }
        setEstadoCapacidade({
          chave: chaveSessao,
          status: 'erro',
          mensagem:
            'Não foi possível confirmar suas permissões no servidor. Tente novamente em instantes.',
        });
      });

    return () => {
      cancelado = true;
      controller.abort();
    };
  }, [usuario, chaveSessao]);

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
              className="inline-flex min-h-10 items-center justify-center rounded-lg bg-primary px-4 text-sm font-semibold text-white no-underline hover:bg-primary-hover"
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

  if (!usuario) return <Outlet />;

  const capacidadeAtual = estadoCapacidade?.chave === chaveSessao ? estadoCapacidade : null;

  if (!capacidadeAtual || capacidadeAtual.status === 'carregando') {
    return (
      <Card>
        <div role="status" aria-live="polite" className="py-8 text-center text-sm text-text-muted">
          Verificando acesso…
        </div>
      </Card>
    );
  }

  if (capacidadeAtual.status === 'erro') {
    return (
      <Card>
        <div className="flex flex-col gap-4">
          <Alert tone="warning" title="Não foi possível verificar seu acesso">
            {capacidadeAtual.mensagem}
          </Alert>
          <div className="flex flex-wrap items-center gap-2.5">
            <Button variant="primary" onClick={() => setTentativaCapacidade((n) => n + 1)}>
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

  if (capacidadeAtual.podeRegistrarSvoInterno) return <OrientacaoFluxoInternoSvo />;

  return (
    <div className="flex flex-col gap-4">
      <div
        role="status"
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface px-3.5 py-2.5 text-xs text-text-muted shadow-xs"
      >
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="neutral">Modo cidadão</Badge>
          <span>Envio externo sem vínculo ao perfil interno</span>
        </div>
        <Link
          to="/inicio"
          className="inline-flex items-center gap-1 font-semibold text-primary hover:underline"
        >
          Voltar ao sistema
          <ArrowRight size={13} aria-hidden="true" />
        </Link>
      </div>
      <Outlet />
    </div>
  );
}
