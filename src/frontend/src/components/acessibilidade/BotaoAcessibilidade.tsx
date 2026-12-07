import { useState } from 'react';
import { Accessibility } from 'lucide-react';
import { Modal } from '../ui';
import { cn } from '../../utils/cn';
import { SecaoAcessibilidade } from './SecaoAcessibilidade';
import { SeletorTema } from '../tema/SeletorTema';

/**
 * Acesso às preferências de acessibilidade em telas sem login (entrada no sistema e portal público).
 * Nas áreas autenticadas, a seção fica nas preferências do aplicativo.
 */
export function BotaoAcessibilidade({
  className,
  superficie = 'escura',
  formato = 'pilula',
  mostrarTema = false,
}: {
  className?: string;
  superficie?: 'clara' | 'escura';
  formato?: 'pilula' | 'circular';
  /** No portal público exibe também o seletor de tema; no login fica apenas acessibilidade. */
  mostrarTema?: boolean;
}) {
  const [aberto, setAberto] = useState(false);
  const circular = formato === 'circular';

  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label={circular ? 'Acessibilidade' : undefined}
        title={circular ? 'Acessibilidade' : undefined}
        onClick={() => setAberto(true)}
        className={cn(
          'inline-flex cursor-pointer items-center justify-center rounded-full border font-sans text-sm font-semibold transition-all',
          circular
            ? 'h-12 w-12 shadow-[0_6px_20px_rgba(11,47,92,0.22)] ring-1 ring-border hover:shadow-[0_8px_24px_rgba(11,47,92,0.28)]'
            : 'min-h-11 gap-2 px-4',
          superficie === 'clara'
            ? 'border-border-strong bg-surface text-primary hover:bg-primary-soft'
            : 'border-white/20 bg-white/10 text-white hover:bg-white/20',
          !circular && superficie === 'clara' && 'text-text hover:bg-surface-alt',
          className,
        )}
      >
        <Accessibility size={circular ? 22 : 18} aria-hidden="true" />
        {!circular && 'Acessibilidade'}
      </button>
      <Modal
        isOpen={aberto}
        title={mostrarTema ? 'Aparência e acessibilidade' : 'Acessibilidade'}
        onClose={() => setAberto(false)}
        maxWidth={560}
      >
        {mostrarTema ? (
          <div className="space-y-4">
            <SeletorTema />
            <SecaoAcessibilidade />
          </div>
        ) : (
          <SecaoAcessibilidade sozinha />
        )}
      </Modal>
    </>
  );
}
