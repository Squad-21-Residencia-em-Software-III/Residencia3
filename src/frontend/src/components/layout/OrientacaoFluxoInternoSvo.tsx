import { useId } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, LogOut, RefreshCw } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { LABELS_PERFIS } from '../../types/usuario';
import { Badge, Button, Card } from '../ui';

const DESTINO_INTERNO_SVO = '/solicitacoes?aba=svo';

export interface OrientacaoFluxoInternoSvoProps {
  onRevalidarPermissoes?: () => void;
  revalidando?: boolean;
}

/**
 * Orientação exibida na rota `/solicitar-svo` quando um usuário autenticado possui capacidade
 * efetiva confirmada pelo servidor para registrar chamados SVO no fluxo interno
 * (ADMINISTRADOR ou GESTOR_SVO associado à unidade SVO).
 */
export function OrientacaoFluxoInternoSvo({
  onRevalidarPermissoes,
  revalidando = false,
}: OrientacaoFluxoInternoSvoProps = {}) {
  const idTitulo = useId();
  const navigate = useNavigate();
  const { usuario, logout } = useAuth();

  if (!usuario) return null;

  const rotuloPerfil = LABELS_PERFIS[usuario.perfil] ?? usuario.perfil;

  return (
    <section aria-labelledby={idTitulo}>
      <Card className="p-5 sm:p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2.5 border-b border-divider pb-3.5">
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-text">{usuario.nome}</p>
            <p className="text-xs text-text-muted">Sessão interna ativa</p>
          </div>
          <Badge tone="info">{rotuloPerfil}</Badge>
        </div>

        <h1 id={idTitulo} className="font-display text-xl font-extrabold tracking-tight text-text">
          Utilize o fluxo interno do SVO
        </h1>
        <p className="mt-1.5 text-sm leading-relaxed text-text-muted">
          Sua conta possui acesso ativo ao registro e à triagem interna de chamados do SVO. Use o
          módulo interno para manter a autoria e o acompanhamento corretos.
        </p>

        <div className="mt-5">
          <Button
            type="button"
            variant="primary"
            className="w-full"
            disabled={revalidando}
            onClick={() => navigate(DESTINO_INTERNO_SVO)}
          >
            Ir para Solicitações SVO
            <ArrowRight size={16} aria-hidden="true" />
          </Button>
        </div>

        <div className="mt-5 rounded-xl bg-surface-alt px-4 py-3">
          <p className="text-xs text-text-muted">
            Deseja sincronizar seu perfil ou acessar com outra conta?
          </p>
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
            {onRevalidarPermissoes ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={revalidando}
                onClick={onRevalidarPermissoes}
              >
                <RefreshCw size={14} aria-hidden="true" />
                {revalidando ? 'Verificando…' : 'Atualizar permissões'}
              </Button>
            ) : (
              <span />
            )}
            <Button
              type="button"
              variant="danger-outline"
              size="sm"
              disabled={revalidando}
              onClick={logout}
            >
              <LogOut size={14} aria-hidden="true" />
              Sair da conta
            </Button>
          </div>
        </div>
      </Card>
    </section>
  );
}
