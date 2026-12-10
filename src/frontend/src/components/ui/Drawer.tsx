import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { CloseIcon } from './icons';
import { cn } from '../../utils/cn';
import { createPortal } from 'react-dom';
import { ContextoDialogo, useDialogoAcessivel } from '../../hooks/useDialogoAcessivel';

export interface DrawerProps {
  isOpen: boolean;
  onClose: () => void;
  title: ReactNode;
  subtitle?: ReactNode;
  headerActions?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
  width?: string;
  telaInteira?: boolean;
  bloquearFechamento?: boolean;
  fecharComEscape?: boolean;
}

export function Drawer({
  isOpen,
  onClose,
  title,
  subtitle,
  headerActions,
  children,
  footer,
  className,
  width = 'max-w-lg',
  telaInteira = false,
  bloquearFechamento = false,
  fecharComEscape = true,
}: DrawerProps) {
  const [mounted, setMounted] = useState(isOpen);
  const [visible, setVisible] = useState(false);
  const painel = useRef<HTMLDivElement>(null);
  const camada = useRef<HTMLDivElement>(null);
  const idTitulo = useId();
  const idSubtitulo = useId();

  useEffect(() => {
    if (isOpen) {
      setMounted(true);
      let segundoFrame: number | undefined;
      const raf = requestAnimationFrame(() => {
        void painel.current?.offsetWidth;
        segundoFrame = requestAnimationFrame(() => {
          setVisible(true);
        });
      });
      return () => {
        cancelAnimationFrame(raf);
        if (segundoFrame !== undefined) cancelAnimationFrame(segundoFrame);
      };
    } else {
      setVisible(false);
      const timer = setTimeout(() => {
        setMounted(false);
      }, 400);
      return () => clearTimeout(timer);
    }
  }, [isOpen]);

  // Foco dentro do painel, Escape só no de cima e foco de volta para quem abriu (SCRUM-306). Solto já no
  // início da animação de fechar
  const contexto = useDialogoAcessivel({
    aberto: mounted && isOpen,
    dialogo: painel,
    camada,
    aoFechar: onClose,
    fecharComEscape: fecharComEscape && !bloquearFechamento,
  });

  if (!mounted) return null;

  return createPortal(
    <div ref={camada} className="pointer-events-none fixed inset-0 z-119 flex justify-end overflow-hidden">
      {/* A camada inline da pilha substitui a classe base enquanto o drawer está ativo. */}
      {/* Backdrop com transição fade-in / fade-out suave */}
      <div
        className={cn(
          'fixed inset-0 transition-opacity duration-[400ms] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none',
          telaInteira ? 'bg-[#0d1b35]/45 backdrop-blur-[3px]' : 'bg-slate-950/40 backdrop-blur-[2px]',
          visible ? 'opacity-100' : 'opacity-0',
          visible && isOpen && 'pointer-events-auto'
        )}
        // SCRUM-324: o fundo não fecha o painel; a saída é o X (ou Escape).
        aria-hidden="true"
        data-fundo-dialogo
      />

      {/* Painel Lateral com transição slide-in / slide-out suave premium */}
      <div
        ref={painel}
        role="dialog"
        aria-modal="true"
        inert={!isOpen}
        aria-hidden={isOpen ? undefined : true}
        aria-labelledby={idTitulo}
        aria-describedby={subtitle ? idSubtitulo : undefined}
        tabIndex={-1}
        className={cn(
          'relative z-10 flex h-full w-full min-w-0 flex-col bg-surface wrap-anywhere',
          'border-l border-divider shadow-[-16px_0_48px_rgba(0,0,0,0.16)]',
          'transform-gpu transition-transform duration-[400ms] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none',
          visible ? 'translate-x-0' : 'translate-x-full',
          visible && isOpen && 'pointer-events-auto',
          width,
          className
        )}
      >
        {/* Cabeçalho */}
        <div className="shrink-0 border-b border-divider px-4 py-4 sm:px-6 sm:py-5">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 id={idTitulo} className="font-display text-xl font-bold tracking-tight text-text">
                  {title}
                </h2>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {headerActions}
              <button
                type="button"
                onClick={onClose}
                aria-label="Fechar painel"
                data-fechar-dialogo
                disabled={bloquearFechamento}
                className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md border border-border bg-surface text-text-subtle transition-colors hover:border-danger/40 hover:bg-danger-bg hover:text-danger disabled:opacity-60 [[data-layout=motorista]_&]:size-11"
              >
                <CloseIcon size={16} />
              </button>
            </div>
          </div>
          {subtitle && (
            <p id={idSubtitulo} className="mt-1.5 font-sans text-xs text-text-muted">
              {subtitle}
            </p>
          )}
        </div>

        {/* Corpo com rolagem própria */}
        <ContextoDialogo value={contexto}>
          <div className="flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6 sm:py-6">
            {children}
          </div>

          {/* Rodapé fixo (opcional) */}
          {footer && (
            <div className="shrink-0 border-t border-divider bg-surface px-4 py-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-4">
              {footer}
            </div>
          )}
        </ContextoDialogo>
      </div>
    </div>,
    document.body,
  );
}

