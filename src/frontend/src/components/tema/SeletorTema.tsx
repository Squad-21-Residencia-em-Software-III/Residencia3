import { useId } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useTema } from '../../contexts/TemaContext';
import type { ModoTema } from '../../utils/preferenciasTema';
import { cn } from '../../utils/cn';

type OpcaoTema = {
  valor: ModoTema;
  rotulo: string;
  detalhe: string;
  Icone: LucideIcon;
};

const OPCOES_TEMA: OpcaoTema[] = [
  { valor: 'claro', rotulo: 'Claro', detalhe: 'Fundo claro padrão', Icone: Sun },
  { valor: 'escuro', rotulo: 'Escuro', detalhe: 'Grafite azulado escuro', Icone: Moon },
  { valor: 'sistema', rotulo: 'Automático', detalhe: 'Segue o aparelho', Icone: Monitor },
];

/**
 * Seletor de tema visual (SCRUM-299 / SCRUM-303): claro, escuro ou automático (sistema).
 * Independente das preferências de acessibilidade e persistido por conta/visitante neste aparelho.
 */
export function SeletorTema({ compacto = false }: { compacto?: boolean }) {
  const { modo, resolvido, alterarModo } = useTema();
  const idTitulo = useId();

  return (
    <section
      aria-labelledby={idTitulo}
      className={cn('space-y-2.5', !compacto && 'rounded-lg border border-border p-3.5')}
    >
      <div className="flex items-baseline justify-between gap-2">
        <h3 id={idTitulo} className="font-display text-sm font-semibold text-text">
          Aparência (tema)
        </h3>
        {modo === 'sistema' && (
          <span className="text-[0.6875rem] text-text-muted">
            Ativo: {resolvido === 'escuro' ? 'Escuro' : 'Claro'}
          </span>
        )}
      </div>

      <div
        role="radiogroup"
        aria-labelledby={idTitulo}
        className="relative grid grid-cols-3 rounded-xl border border-border bg-neutral-bg p-1"
      >
        <span
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute top-1 bottom-1 left-1 w-[calc((100%-0.5rem)/3)] rounded-lg bg-surface shadow-2xs transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)]',
            modo === 'escuro'
              ? 'translate-x-full'
              : modo === 'sistema'
                ? 'translate-x-[200%]'
                : 'translate-x-0',
          )}
        />
        {OPCOES_TEMA.map(({ valor, rotulo, detalhe, Icone }, indice) => {
          const selecionado = modo === valor;
          return (
            <button
              key={valor}
              type="button"
              role="radio"
              aria-checked={selecionado}
              tabIndex={selecionado ? 0 : -1}
              title={detalhe}
              onClick={() => alterarModo(valor)}
              onKeyDown={(e) => {
                let proximo = -1;
                if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                  proximo = (indice + 1) % OPCOES_TEMA.length;
                } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                  proximo = (indice - 1 + OPCOES_TEMA.length) % OPCOES_TEMA.length;
                } else if (e.key === 'Home') {
                  proximo = 0;
                } else if (e.key === 'End') {
                  proximo = OPCOES_TEMA.length - 1;
                }
                if (proximo >= 0) {
                  e.preventDefault();
                  alterarModo(OPCOES_TEMA[proximo].valor);
                  const radios = e.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="radio"]');
                  radios?.[proximo]?.focus();
                }
              }}
              className={cn(
                'relative z-10 flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-semibold whitespace-nowrap transition-colors duration-200',
                'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary',
                selecionado ? 'text-text' : 'text-text-muted hover:text-text',
              )}
            >
              <Icone size={14} className="shrink-0 text-primary" aria-hidden="true" />
              <span>{rotulo}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
