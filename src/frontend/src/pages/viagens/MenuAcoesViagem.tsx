import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { MoreVertical } from 'lucide-react';
import { cn } from '../../utils/cn';

export interface ItemMenuAcao {
  id: string;
  label: string;
  icon?: ReactNode;
  onClick: () => void;
  tone?: 'default' | 'danger';
  disabled?: boolean;
}

interface MenuAcoesViagemProps {
  itens: ItemMenuAcao[];
  ariaLabel?: string;
}

export function MenuAcoesViagem({ itens, ariaLabel = 'Mais ações' }: MenuAcoesViagemProps) {
  const [aberto, setAberto] = useState(false);
  const [posicao, setPosicao] = useState<{
    top: number;
    right: number;
    acima: boolean;
    maxHeight: number;
  }>({
    top: 0,
    right: 0,
    acima: false,
    maxHeight: 320,
  });
  const botaoRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const atualizarPosicao = () => {
    const rect = botaoRef.current?.getBoundingClientRect();
    if (!rect) return;
    const espacoAbaixo = Math.max(0, window.innerHeight - rect.bottom - 8);
    const espacoAcima = Math.max(0, rect.top - 8);
    const alturaMedida = menuRef.current?.getBoundingClientRect().height ?? 0;
    const alturaEstimada = alturaMedida > 0 ? alturaMedida : Math.max(48, itens.length * 44 + 12);
    const abrirAcima = espacoAbaixo < alturaEstimada && espacoAcima > espacoAbaixo;
    const espacoDisponivel = abrirAcima ? espacoAcima : espacoAbaixo;
    setPosicao({
      top: abrirAcima ? Math.max(8, rect.top - 6) : Math.min(window.innerHeight - 16, rect.bottom + 6),
      right: Math.max(8, window.innerWidth - rect.right),
      acima: abrirAcima,
      maxHeight: Math.max(48, Math.min(espacoDisponivel, window.innerHeight - 16)),
    });
  };

  useEffect(() => {
    if (!aberto) return;
    atualizarPosicao();
    const raf = window.requestAnimationFrame(() => {
      atualizarPosicao();
      const primeiro = menuRef.current?.querySelector<HTMLButtonElement>(
        '[role="menuitem"]:not(:disabled)',
      );
      primeiro?.focus();
    });

    const aoTeclar = (evento: KeyboardEvent) => {
      if (evento.key === 'Escape') {
        setAberto(false);
        botaoRef.current?.focus();
        return;
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(evento.key)) return;
      const botoes = Array.from(
        menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [],
      );
      if (botoes.length === 0) return;
      evento.preventDefault();
      const atual = document.activeElement as HTMLButtonElement | null;
      const idx = atual ? botoes.indexOf(atual) : -1;
      let proximo = 0;
      if (evento.key === 'ArrowDown') {
        proximo = idx >= 0 ? (idx + 1) % botoes.length : 0;
      } else if (evento.key === 'ArrowUp') {
        proximo = idx >= 0 ? (idx - 1 + botoes.length) % botoes.length : botoes.length - 1;
      } else if (evento.key === 'Home') {
        proximo = 0;
      } else if (evento.key === 'End') {
        proximo = botoes.length - 1;
      }
      botoes[proximo]?.focus();
    };
    const aoClicarFora = (evento: PointerEvent) => {
      const alvo = evento.target as Node;
      if (!botaoRef.current?.contains(alvo) && !menuRef.current?.contains(alvo)) {
        setAberto(false);
      }
    };
    const aoRolar = (evento: Event) => {
      if (
        menuRef.current &&
        evento.target instanceof Node &&
        menuRef.current.contains(evento.target)
      ) {
        return;
      }
      setAberto(false);
    };

    document.addEventListener('keydown', aoTeclar);
    document.addEventListener('pointerdown', aoClicarFora);
    window.addEventListener('scroll', aoRolar, true);
    window.addEventListener('resize', aoRolar);
    return () => {
      window.cancelAnimationFrame(raf);
      document.removeEventListener('keydown', aoTeclar);
      document.removeEventListener('pointerdown', aoClicarFora);
      window.removeEventListener('scroll', aoRolar, true);
      window.removeEventListener('resize', aoRolar);
    };
  }, [aberto, itens.length]);

  if (itens.length === 0) return null;

  return (
    <>
      <button
        ref={botaoRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={aberto}
        aria-label={ariaLabel}
        title={ariaLabel}
        onClick={(e) => {
          e.stopPropagation();
          setAberto((atual) => !atual);
        }}
        className={cn(
          'inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-sm border transition-colors focus-visible:outline-2 focus-visible:outline-primary sm:h-[34px] sm:w-[34px]',
          aberto
            ? 'border-primary/50 bg-primary-soft text-primary'
            : 'border-border bg-surface text-text-muted hover:border-border-strong hover:bg-surface-hover hover:text-text',
        )}
      >
        <MoreVertical size={15} aria-hidden="true" />
      </button>

      {aberto &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label={ariaLabel}
            style={{
              position: 'fixed',
              top: posicao.top,
              right: posicao.right,
              transform: posicao.acima ? 'translateY(-100%)' : undefined,
              maxHeight: posicao.maxHeight,
            }}
            onClick={(e) => e.stopPropagation()}
            className="z-130 min-w-[210px] overflow-y-auto rounded-xl border border-border bg-surface p-1.5 shadow-menu motion-safe:animate-tab-fade sm:min-w-[190px] sm:rounded-lg sm:p-1"
          >
            {itens.map((item) => (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                disabled={item.disabled}
                onClick={(e) => {
                  e.stopPropagation();
                  setAberto(false);
                  item.onClick();
                }}
                className={cn(
                  'flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-0 sm:gap-2 sm:rounded-md sm:px-2.5 sm:py-2 sm:text-xs',
                  item.tone === 'danger'
                    ? 'text-danger hover:bg-danger-soft active:bg-danger-soft'
                    : 'text-text-secondary hover:bg-surface-hover hover:text-text active:bg-surface-hover',
                )}
              >
                {item.icon && <span className="shrink-0">{item.icon}</span>}
                <span>{item.label}</span>
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
