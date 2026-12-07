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
  const nome = useId();
  const idDescricao = `${nome}-descricao`;

  return (
    <section
      aria-labelledby={idTitulo}
      className={cn('space-y-3', !compacto && 'rounded-lg border border-border p-3.5')}
    >
      <div>
        <h3 id={idTitulo} className="font-display text-base font-semibold text-text">
          Aparência (tema)
        </h3>
        <p id={idDescricao} className="mt-0.5 text-xs text-text-muted">
          A escolha vale na hora e fica salva neste aparelho.
          {modo === 'sistema' && ` Ativo agora: ${resolvido === 'escuro' ? 'Escuro' : 'Claro'}.`}
        </p>
      </div>

      <fieldset className="m-0 min-w-0 border-0 p-0" aria-describedby={idDescricao}>
        <legend className="sr-only">Escolha o tema visual</legend>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {OPCOES_TEMA.map(({ valor, rotulo, detalhe, Icone }, indice) => {
            const selecionado = modo === valor;
            const idRotulo = `${nome}-${indice}`;
            const idDetalhe = `${nome}-${indice}-detalhe`;
            return (
              <label
                key={valor}
                className={cn(
                  'flex min-h-11 cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 text-sm transition-colors',
                  'has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary',
                  selecionado
                    ? 'border-primary bg-primary-soft font-semibold text-text'
                    : 'border-control-border bg-surface text-text-secondary hover:bg-surface-alt',
                )}
              >
                <input
                  type="radio"
                  name={nome}
                  className="mt-0.5 size-4 shrink-0 accent-primary"
                  checked={selecionado}
                  onChange={() => alterarModo(valor)}
                  aria-labelledby={idRotulo}
                  aria-describedby={idDetalhe}
                />
                <span className="min-w-0">
                  <span id={idRotulo} className="flex items-center gap-1.5">
                    <Icone size={14} className="shrink-0 text-primary" aria-hidden="true" />
                    <span>{rotulo}</span>
                  </span>
                  <span id={idDetalhe} className="block text-xs font-normal text-text-muted">
                    {detalhe}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>
    </section>
  );
}
