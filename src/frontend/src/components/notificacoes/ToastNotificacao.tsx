import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { dialogoSuperior, observarDialogoSuperior, revisaoDosDialogos } from '../../hooks/useDialogoAcessivel';
import { AlertOctagon, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { useNotificacoesOpcional } from '../../contexts/NotificacoesContext';
import type { SeveridadeNotificacao } from '../../types/notificacao';
import { ApiError } from '../../services/api/http';
import { notificacoesApi } from '../../services/api/notificacoesApi';
import { idNotificacao } from '../../sw/logicaPushSw';
import { comLimite, sinalDaSessao } from '../../utils/operacoesPush';
import { cn } from '../../utils/cn';
import { resolverDestinoNotificacao } from '../../utils/destinoNotificacao';

const DURACAO_TOAST_MS = 8_000;

const ESTILO_TOAST: Record<SeveridadeNotificacao, { caixa: string; Icone: typeof Info }> = {
  info: { caixa: 'bg-info-bg text-info', Icone: Info },
  success: { caixa: 'bg-success-bg text-success', Icone: CheckCircle2 },
  warning: { caixa: 'bg-warning-bg text-warning', Icone: AlertTriangle },
  danger: { caixa: 'bg-danger-bg text-danger-strong', Icone: AlertOctagon },
};

/**
 * Toast flutuante para notificações recebidas com o aplicativo aberto em primeiro plano.
 * Deduplicado por `id` no `NotificacoesContext`.
 */
export function ToastNotificacao() {
  const ctx = useNotificacoesOpcional();
  const { usuario } = useAuth();
  const navigate = useNavigate();
  const dialogo = useSyncExternalStore(observarDialogoSuperior, dialogoSuperior);

  const toast = ctx?.toastAtivo ?? null;
  const toastAtual = useRef(toast);
  useLayoutEffect(() => {
    toastAtual.current = toast;
    return () => { toastAtual.current = null; };
  }, [toast]);
  const fecharToast = ctx?.fecharToast;
  const marcarLida = ctx?.marcarLida;

  useEffect(() => {
    if (!toast || !fecharToast || dialogo) return;
    const timer = window.setTimeout(() => {
      if (!dialogoSuperior() && toastAtual.current === toast) fecharToast();
    }, DURACAO_TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [toast, fecharToast, dialogo]);

  if (dialogo) {
    return createPortal(
      <div role="status" aria-live="polite" aria-atomic="true" className={cn(toast && 'shrink-0')}>
        {toast && (
          <p className="border-b border-divider bg-surface-alt px-4 py-2 text-xs text-text" key={toast.id}>
            Nova notificação. As ações ficam disponíveis ao fechar os diálogos.
          </p>
        )}
      </div>,
      dialogo,
    );
  }

  if (!toast || !fecharToast) return null;

  const { caixa, Icone } = ESTILO_TOAST[toast.severidade ?? 'info'] ?? ESTILO_TOAST.info;

  const aoAbrir = async () => {
    if (dialogoSuperior() || !usuario || !idNotificacao(toast.id)) return;
    const revisao = revisaoDosDialogos();
    const acaoValida = () => toastAtual.current === toast && revisaoDosDialogos() === revisao;
    const id = toast.id;
    const sinal = sinalDaSessao();
    try {
      const item = await comLimite(sinal, (signal) => notificacoesApi.obter(id, signal));
      if (sinal.aborted || !acaoValida() || item.id !== id) return;
      fecharToast();
      navigate(resolverDestinoNotificacao(item.acesso_revogado ? null : item.url_destino, usuario.perfil).url);
      if (!item.acesso_revogado) void marcarLida?.(id);
    } catch (erro) {
      if (!sinal.aborted && acaoValida() && erro instanceof ApiError && [400, 403, 404].includes(erro.status)) {
        fecharToast();
        navigate(resolverDestinoNotificacao(null, usuario.perfil).url);
      }
    }
  };

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="toast-notificacao"
      className="fixed right-4 bottom-20 z-70 w-[calc(100vw-2rem)] max-w-sm rounded-xl border border-border bg-surface p-3.5 text-text shadow-xl md:bottom-5"
    >
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className={cn('mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg', caixa)}
        >
          <Icone size={16} />
        </span>

        <div className="min-w-0 flex-1">
          <p className="font-display text-xs font-bold text-text">{toast.titulo}</p>
          <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-text-secondary">
            {toast.mensagem}
          </p>
          <div className="mt-2.5 flex items-center gap-2">
            <button
              type="button"
              onClick={aoAbrir}
              className="cursor-pointer rounded-md bg-action-primary px-2.5 py-1 font-display text-xs font-semibold text-on-action transition-colors hover:bg-action-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              Abrir
            </button>
            <button
              type="button"
              onClick={fecharToast}
              className="cursor-pointer rounded-md px-2 py-1 text-xs font-medium text-text-muted transition-colors hover:bg-surface-alt hover:text-text"
            >
              Dispensar
            </button>
          </div>
        </div>

        <button
          type="button"
          onClick={fecharToast}
          aria-label="Fechar notificação"
          className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-text-muted transition-colors hover:bg-surface-alt hover:text-text"
        >
          <X size={15} />
        </button>
      </div>
    </div>
  );
}
