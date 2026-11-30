import { ArrowRight } from 'lucide-react';
import { Link, Navigate, Outlet, useLocation } from 'react-router-dom';
import { OrientacaoFluxoInternoSvo } from '../components/layout/OrientacaoFluxoInternoSvo';
import { Badge } from '../components/ui';
import { useAuth } from '../contexts/AuthContext';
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

/**
 * Política explícita do portal público `/solicitar-svo` (SCRUM-272 / Q46 / C05):
 * - Visitante anônimo: entra direto sem disparar `/auth/refresh`.
 * - Usuário autenticado com permissão para solicitar SVO internamente (Admin / Gestor SVO):
 *   recebe orientação para usar `/solicitacoes?aba=svo` (ou sair da conta para agir como cidadão).
 * - Demais perfis autenticados (Motoristas, Integrante SVO, Solicitante, Gestor de Frota):
 *   usam o portal como cidadãos (`EXTERNA`, sem ampliar RBAC), com faixa discreta de retorno.
 */
export function RotaPortalSvo() {
  const { usuario } = useAuth();
  const { pode } = usePermissao();

  if (!usuario) return <Outlet />;
  if (pode('triagemSvo.acessar')) return <OrientacaoFluxoInternoSvo />;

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
