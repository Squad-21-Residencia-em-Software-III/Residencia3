import type { ReactNode } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  Filter,
} from 'lucide-react';
import { cn } from '../../utils/cn';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { Button } from './Button';
import { PlusIcon } from './icons';

export function Table({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className="w-full overflow-x-auto">
      <table
        className={cn(
          'w-full border-collapse',
          '[&_th]:border-b [&_th]:border-divider [&_th]:px-2.5 [&_th]:py-2.5 [&_th]:text-left [&_th]:font-display [&_th]:text-[0.6875rem] [&_th]:font-bold [&_th]:tracking-[0.05em] [&_th]:whitespace-nowrap [&_th]:text-text-muted [&_th]:uppercase md:[&_th]:px-3.5 md:[&_th]:py-3',
          '[&_td]:px-2.5 [&_td]:py-2.5 [&_td]:align-middle [&_td]:text-[0.8125rem] [&_td]:break-words [&_td]:wrap-anywhere md:[&_td]:px-3.5 md:[&_td]:py-3 md:[&_td]:text-sm',
          '[&_td_button]:shrink-0 [&_td_button]:whitespace-nowrap',
          '[&_td:first-child]:pl-3 md:[&_td:first-child]:pl-5 [&_th:first-child]:pl-3 md:[&_th:first-child]:pl-5',
          '[&_td:last-child]:pr-3 md:[&_td:last-child]:pr-5 [&_th:last-child]:pr-3 md:[&_th:last-child]:pr-5',
          '[&_tbody_tr]:border-b [&_tbody_tr]:border-border [&_tbody_tr]:transition-colors [&_tbody_tr]:duration-100 [&_tbody_tr:last-child]:border-b-0 [&_tbody_tr:hover]:bg-surface-hover',
          '[&_td_.avatar]:hidden md:[&_td_.avatar]:inline-flex',
          className,
        )}
      >
        {children}
      </table>
    </div>
  );
}

export type SortDirection = 'asc' | 'desc';

type SortableHeaderProps = {
  label: string;
  /** Direção da coluna quando ela é a ordenação ativa; undefined quando não é. */
  direction?: SortDirection;
  onSort: () => void;
  className?: string;
};

/** Cabeçalho de coluna que alterna a ordenação crescente/decrescente ao ser clicado. */
export function SortableHeader({ label, direction, onSort, className }: SortableHeaderProps) {
  const Icone = direction === 'asc' ? ArrowUp : direction === 'desc' ? ArrowDown : ChevronsUpDown;
  return (
    <th
      className={className}
      aria-sort={direction === 'asc' ? 'ascending' : direction === 'desc' ? 'descending' : 'none'}
    >
      <button
        type="button"
        onClick={onSort}
        title={`Ordenar por ${label.toLowerCase()}`}
        className={cn(
          'group inline-flex cursor-pointer items-center gap-1 uppercase transition-colors hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary',
          direction && 'text-text',
        )}
      >
        {label}
        <Icone
          size={12}
          aria-hidden="true"
          className={cn(
            'transition-opacity',
            !direction && 'opacity-0 group-hover:opacity-70 group-focus-visible:opacity-70',
          )}
        />
      </button>
    </th>
  );
}

type TableToolbarProps = {
  title: string;
  subtitle?: string;
  newLabel?: string;
  onNew?: () => void;
  onFilter?: () => void;
  isFilterActive?: boolean;
  actions?: ReactNode;
  /** Ações compactas exibidas ao lado do botão principal na linha do título no mobile. */
  mobileTitleActions?: ReactNode;
  wrapActions?: boolean;
};

export function TableToolbar({
  title,
  subtitle,
  newLabel,
  onNew,
  onFilter,
  isFilterActive,
  actions,
  mobileTitleActions,
  wrapActions,
}: TableToolbarProps) {
  const telaLarga = useMediaQuery('(min-width: 48rem)', true);
  const temSecundarias = Boolean(actions || onFilter);

  return (
    <div className="flex flex-col items-stretch justify-between gap-2.5 border-b border-divider px-3.5 py-3 md:flex-row md:flex-wrap md:items-center md:gap-3 md:px-6 md:py-4">
      <div className="flex items-center justify-between gap-2 md:block">
        <div className="min-w-0">
          <h2 className="truncate text-[0.9375rem] font-bold text-text md:text-base">{title}</h2>
          {subtitle && <p className="mt-0.5 text-xs text-text-muted">{subtitle}</p>}
        </div>
        {!telaLarga && (mobileTitleActions || onNew) && (
          <div className="flex shrink-0 items-center gap-1.5">
            {mobileTitleActions}
            {onNew && (
              <Button size="sm" onClick={onNew}>
                <PlusIcon /> {newLabel ?? 'Novo'}
              </Button>
            )}
          </div>
        )}
      </div>
      {(temSecundarias || (onNew && telaLarga)) && (
        <div
          className={cn(
            'flex w-full items-center gap-2 md:w-auto md:gap-3 [&>button]:justify-center',
            wrapActions
              ? 'flex-wrap'
              : 'flex-wrap md:flex-nowrap',
          )}
        >
          {actions}
          {onFilter && (
            <Button
              variant="outline"
              size="sm"
              onClick={onFilter}
              title="Alternar filtros"
            >
              <Filter size={13} className="mr-1.5" aria-hidden="true" /> Filtrar
              {isFilterActive && (
                <>
                  <span className="ml-1.5 h-1.5 w-1.5 rounded-full bg-primary" aria-hidden="true" />
                  <span className="sr-only"> (filtros ativos)</span>
                </>
              )}
            </Button>
          )}
          {onNew && telaLarga && (
            <Button size="sm" onClick={onNew}>
              <PlusIcon /> {newLabel ?? 'Novo'}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function getPageNumbers(currentPage: number, totalPages: number): (number | 'ellipsis')[] {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }

  if (currentPage <= 4) {
    return [1, 2, 3, 4, 5, 'ellipsis', totalPages];
  }

  if (currentPage >= totalPages - 3) {
    return [
      1,
      'ellipsis',
      totalPages - 4,
      totalPages - 3,
      totalPages - 2,
      totalPages - 1,
      totalPages,
    ];
  }

  return [1, 'ellipsis', currentPage - 1, currentPage, currentPage + 1, 'ellipsis', totalPages];
}

export type PaginationProps = {
  currentPage?: number;
  totalItems?: number;
  pageSize?: number;
  onPageChange?: (page: number) => void;
  // Compatibilidade com telas legadas
  showing?: string;
  total?: number;
};

export function Pagination({
  currentPage = 1,
  totalItems,
  pageSize = 10,
  onPageChange,
  showing,
  total,
}: PaginationProps) {
  const totalCount = totalItems ?? total ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const hasMultiplePages = Boolean(onPageChange && totalPages > 1);

  const startItem = totalCount === 0 ? 0 : (currentPage - 1) * pageSize + 1;
  const endItem = Math.min(currentPage * pageSize, totalCount);
  const showingText = showing ?? `${startItem}–${endItem}`;

  const pages = hasMultiplePages ? getPageNumbers(currentPage, totalPages) : [];

  return (
    <div className="grid grid-cols-1 items-center gap-3 border-t border-divider bg-surface-alt px-3.5 py-3 md:grid-cols-3 md:px-6 md:py-3.5">
      {/* 1. Lado esquerdo: Contador de registros */}
      <div className="text-center text-xs text-text-muted md:text-left">
        {totalCount === 0 ? (
          <span>Nenhum registro encontrado</span>
        ) : (
          <span>
            Exibindo <strong className="font-semibold text-text">{showingText}</strong> de{' '}
            <strong className="font-semibold text-text">{totalCount}</strong> registros
          </span>
        )}
      </div>

      {/* 2. Centro: Controles de página com foco centralizado */}
      <div className="flex items-center justify-center">
        {hasMultiplePages && (
          <nav aria-label="Navegação de páginas" className="inline-flex items-center gap-1">
            <button
              type="button"
              onClick={() => onPageChange?.(currentPage - 1)}
              disabled={currentPage <= 1}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-surface text-text-muted transition-all duration-150 hover:border-border-strong hover:bg-surface-hover hover:text-text disabled:pointer-events-none disabled:opacity-40"
              aria-label="Página anterior"
              title="Página anterior"
            >
              <ChevronLeft size={15} />
            </button>

            {pages.map((p, idx) => {
              if (p === 'ellipsis') {
                return (
                  <span
                    key={`ellipsis-${idx}`}
                    className="flex h-8 w-6 select-none items-center justify-center text-xs text-text-muted"
                  >
                    …
                  </span>
                );
              }

              const isActive = p === currentPage;
              return (
                <button
                  key={p}
                  type="button"
                  onClick={() => onPageChange?.(p)}
                  aria-current={isActive ? 'page' : undefined}
                  className={cn(
                    'inline-flex h-8 min-w-[32px] items-center justify-center rounded-lg px-2 text-xs font-semibold transition-all duration-150',
                    isActive
                      ? 'border border-primary bg-action-primary text-on-action shadow-2xs'
                      : 'border border-transparent bg-transparent text-text-secondary hover:border-border hover:bg-surface hover:text-text',
                  )}
                >
                  {p}
                </button>
              );
            })}

            <button
              type="button"
              onClick={() => onPageChange?.(currentPage + 1)}
              disabled={currentPage >= totalPages}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-surface text-text-muted transition-all duration-150 hover:border-border-strong hover:bg-surface-hover hover:text-text disabled:pointer-events-none disabled:opacity-40"
              aria-label="Próxima página"
              title="Próxima página"
            >
              <ChevronRight size={15} />
            </button>
          </nav>
        )}
      </div>

      {/* 3. Lado direito: Resumo da página para balancear a grade */}
      <div className="hidden text-right text-xs text-text-muted md:block">
        {hasMultiplePages && (
          <span>
            Página <strong className="font-semibold text-text">{currentPage}</strong> de{' '}
            <strong className="font-semibold text-text">{totalPages}</strong>
          </span>
        )}
      </div>
    </div>
  );
}

export function TableFilterCollapse({
  isOpen,
  children,
}: {
  isOpen: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        'grid transition-[grid-template-rows,opacity] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]',
        isOpen
          ? 'grid-rows-[1fr] opacity-100 border-b border-divider'
          : 'grid-rows-[0fr] opacity-0 border-b-0 pointer-events-none'
      )}
    >
      {/* Recolhido, os filtros saem também do Tab e dos leitores de tela (SCRUM-306) */}
      <div className="overflow-hidden" inert={!isOpen ? true : undefined}>
        <div className="flex flex-col gap-2.5 bg-surface-alt px-3.5 py-3 sm:flex-row sm:flex-wrap sm:items-center md:px-6 md:py-3">
          {children}
        </div>
      </div>
    </div>
  );
}
