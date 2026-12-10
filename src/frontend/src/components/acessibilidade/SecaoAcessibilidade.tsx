import { useEffect, useState } from 'react';
import { Badge, Button, Select } from '../ui';
import { useAcessibilidade } from '../../contexts/AcessibilidadeContext';
import {
  iguaisAoPadrao,
  type EscalaTexto,
  type Paleta,
} from '../../utils/preferenciasAcessibilidade';
import { cn } from '../../utils/cn';

type Opcao<V> = { valor: V; rotulo: string; detalhe?: string };

const TAMANHOS: Opcao<EscalaTexto>[] = [
  { valor: 0.875, rotulo: 'Menor', detalhe: '87,5%' },
  { valor: 1, rotulo: 'Padrão', detalhe: '100%' },
  { valor: 1.125, rotulo: 'Grande', detalhe: '112,5%' },
  { valor: 1.25, rotulo: 'Maior', detalhe: '125%' },
  { valor: 1.5, rotulo: 'Muito grande', detalhe: '150%' },
];

const PALETAS_OPCOES: Opcao<Paleta>[] = [
  { valor: 'padrao', rotulo: 'Padrão' },
  { valor: 'protanopia', rotulo: 'Protanopia', detalhe: 'Dificuldade com o vermelho' },
  { valor: 'deuteranopia', rotulo: 'Deuteranopia', detalhe: 'Dificuldade com o verde' },
  { valor: 'tritanopia', rotulo: 'Tritanopia', detalhe: 'Dificuldade com o azul e o amarelo' },
];

function usePrefereMenosMovimento() {
  const consulta = '(prefers-reduced-motion: reduce)';
  const [prefere, setPrefere] = useState(() => typeof window.matchMedia === 'function' && window.matchMedia(consulta).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const lista = window.matchMedia(consulta);
    const aoMudar = () => setPrefere(lista.matches);
    lista.addEventListener?.('change', aoMudar);
    return () => lista.removeEventListener?.('change', aoMudar);
  }, []);
  return prefere;
}

/**
 * Preferências de acessibilidade (SCRUM-305 e SCRUM-307). Tudo vale na hora, fica salvo no aparelho e é
 * separado por conta. Não mexe no tema nem nas preferências de alertas.
 */
export function SecaoAcessibilidade({
  toqueGrande = false,
  sozinha = false,
}: {
  toqueGrande?: boolean;
  /** Única coisa dentro de um diálogo já chamado Acessibilidade: sem título e sem moldura repetidos. */
  sozinha?: boolean;
}) {
  const { preferencias, alterar, restaurar } = useAcessibilidade();
  const aparelhoPedeMenosMovimento = usePrefereMenosMovimento();
  const [aviso, setAviso] = useState('');
  const padrao = iguaisAoPadrao(preferencias);

  return (
    <section
      aria-label="Acessibilidade"
      className={cn('divide-y divide-divider', !sozinha && 'rounded-lg border border-border p-3.5')}
    >
      {/* 1. Tamanho do texto: barra segmentada de 5 níveis */}
      <div className="space-y-2 pb-3.5">
        <div className="flex items-baseline justify-between gap-2">
          <span className="font-display text-sm font-semibold text-text">Tamanho do texto</span>
          <span className="text-[0.6875rem] text-text-muted">Padrão: 100%</span>
        </div>
        <div
          role="radiogroup"
          aria-label="Tamanho do texto"
          className="relative grid grid-cols-5 rounded-xl border border-border bg-neutral-bg p-1"
        >
          <span
            aria-hidden="true"
            style={{
              transform: `translateX(${Math.max(
                0,
                TAMANHOS.findIndex((t) => t.valor === preferencias.escalaTexto),
              ) * 100}%)`,
            }}
            className="pointer-events-none absolute top-1 bottom-1 left-1 w-[calc((100%-0.5rem)/5)] rounded-lg bg-surface shadow-2xs transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)]"
          />
          {TAMANHOS.map(({ valor, rotulo, detalhe }, indice) => {
            const selecionado = preferencias.escalaTexto === valor;
            return (
              <button
                key={String(valor)}
                type="button"
                role="radio"
                aria-checked={selecionado}
                tabIndex={selecionado ? 0 : -1}
                title={rotulo}
                onClick={() => alterar('escalaTexto', valor)}
                onKeyDown={(e) => {
                  let proximo = -1;
                  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                    proximo = (indice + 1) % TAMANHOS.length;
                  } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                    proximo = (indice - 1 + TAMANHOS.length) % TAMANHOS.length;
                  } else if (e.key === 'Home') {
                    proximo = 0;
                  } else if (e.key === 'End') {
                    proximo = TAMANHOS.length - 1;
                  }
                  if (proximo >= 0) {
                    e.preventDefault();
                    alterar('escalaTexto', TAMANHOS[proximo].valor);
                    const radios = e.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="radio"]');
                    radios?.[proximo]?.focus();
                  }
                }}
                className={cn(
                  'relative z-10 flex h-8 cursor-pointer items-center justify-center rounded-lg px-1 text-xs font-semibold whitespace-nowrap transition-colors duration-200',
                  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary',
                  selecionado ? 'text-text' : 'text-text-muted hover:text-text',
                )}
              >
                {detalhe}
              </button>
            );
          })}
        </div>
      </div>

      {/* 2. Alto contraste (Switch) */}
      <div className="flex items-center justify-between gap-3 py-3">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-text">Alto contraste</div>
          <div className="text-[0.6875rem] text-text-muted">
            Textos e bordas mais escuros e foco reforçado
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-label="Alto contraste"
          aria-checked={preferencias.contraste === 'alto'}
          onClick={() =>
            alterar('contraste', preferencias.contraste === 'alto' ? 'padrao' : 'alto')
          }
          className={cn(
            'relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors',
            preferencias.contraste === 'alto'
              ? 'border-primary bg-primary'
              : 'border-border-strong bg-neutral-bg',
          )}
        >
          <span
            className={cn(
              'inline-block h-4 w-4 rounded-full bg-white shadow-xs transition-transform',
              preferencias.contraste === 'alto' ? 'translate-x-6' : 'translate-x-1',
            )}
          />
        </button>
      </div>

      {/* 3. Reduzir animações (Switch) */}
      <div className="flex items-center justify-between gap-3 py-3">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-text">Reduzir animações</div>
          <div className="text-[0.6875rem] text-text-muted">
            {aparelhoPedeMenosMovimento && preferencias.movimento === 'sistema'
              ? 'Este aparelho já pede menos animação, e o sistema segue'
              : 'Painéis e avisos aparecem sem deslizar'}
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-label="Reduzir animações"
          aria-checked={preferencias.movimento === 'reduzido'}
          onClick={() =>
            alterar('movimento', preferencias.movimento === 'reduzido' ? 'sistema' : 'reduzido')
          }
          className={cn(
            'relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors',
            preferencias.movimento === 'reduzido'
              ? 'border-primary bg-primary'
              : 'border-border-strong bg-neutral-bg',
          )}
        >
          <span
            className={cn(
              'inline-block h-4 w-4 rounded-full bg-white shadow-xs transition-transform',
              preferencias.movimento === 'reduzido' ? 'translate-x-6' : 'translate-x-1',
            )}
          />
        </button>
      </div>

      {/* 4. Cores para daltonismo: Select compacto + Preview em 1 linha */}
      <div className="space-y-2.5 py-3">
        <Select
          label="Cores para daltonismo"
          value={preferencias.paleta}
          onChange={(e) => alterar('paleta', e.target.value as Paleta)}
        >
          {PALETAS_OPCOES.map((op) => (
            <option key={op.valor} value={op.valor}>
              {op.detalhe ? `${op.rotulo} (${op.detalhe})` : op.rotulo}
            </option>
          ))}
        </Select>
        <div
          role="group"
          className="flex flex-wrap items-center gap-1.5"
          aria-label="Exemplo de status com as cores escolhidas"
        >
          <Badge tone="success">Aprovada</Badge>
          <Badge tone="danger">Recusada</Badge>
          <Badge tone="warning">Pendente</Badge>
          <Badge tone="info">Em andamento</Badge>
          <Badge tone="purple">Agendada</Badge>
        </div>
      </div>

      {/* 5. Restaurar padrões */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-3">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={cn('px-2 text-xs text-text-muted hover:text-text', toqueGrande && 'min-h-11')}
          disabled={padrao}
          onClick={() => {
            restaurar();
            setAviso('Preferências de acessibilidade restauradas.');
          }}
        >
          Restaurar padrões
        </Button>
        <p role="status" className="text-xs text-neutral">
          {aviso}
        </p>
      </div>
    </section>
  );
}
