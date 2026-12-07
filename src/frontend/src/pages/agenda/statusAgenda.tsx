import type { StatusViagem } from '../../types/viagem';
import { LABELS_STATUS_VIAGEM } from '../../types/viagem';
import { cn } from '../../utils/cn';

// Status na agenda sem depender só da cor (SCRUM-307): cada um tem cor (que acompanha as paletas de
// daltonismo) e um padrão próprio, repetido na legenda. Em escala de cinza, o padrão continua diferenciando.
const LISTRAS = 'bg-[repeating-linear-gradient(45deg,transparent_0_3px,rgb(255_255_255/0.55)_3px_6px)]';
const CRUZADO = 'bg-[repeating-linear-gradient(-45deg,transparent_0_2px,rgb(255_255_255/0.6)_2px_4px)]';

/** Marcador cheio (barras da semana, pontos dos blocos e amostras da legenda). */
export const MARCADOR_STATUS: Record<StatusViagem, string> = {
  EM_ANDAMENTO: 'bg-info',
  NO_LOCAL: cn('bg-warning', LISTRAS),
  AGENDADA: 'border-2 border-dashed border-purple bg-purple-bg',
  CONCLUIDA: 'bg-text-subtle',
  CANCELADA: cn('bg-danger opacity-75', CRUZADO),
};

/** Bloco com texto (visão do dia). */
export const BLOCO_STATUS: Record<StatusViagem, string> = {
  EM_ANDAMENTO: 'border-info/40 bg-info-bg text-info hover:border-info',
  NO_LOCAL: 'border-warning/40 bg-warning-bg text-warning hover:border-warning',
  AGENDADA: 'border-dashed border-purple/50 bg-purple-bg text-purple hover:border-purple',
  CONCLUIDA: 'border-border-strong bg-surface-alt text-text-muted hover:border-text-muted',
  CANCELADA: 'border-danger/30 bg-danger-bg text-danger-strong opacity-75 hover:border-danger',
};

const ORDEM: StatusViagem[] = ['AGENDADA', 'EM_ANDAMENTO', 'NO_LOCAL', 'CONCLUIDA', 'CANCELADA'];

export function rotuloStatusAgenda(status: StatusViagem): string {
  return LABELS_STATUS_VIAGEM[status];
}

/** Legenda com os mesmos marcadores das barras. */
export function LegendaStatusAgenda() {
  return (
    <ul className="m-0 flex list-none flex-wrap items-center justify-start gap-2.5 p-0 md:gap-4" aria-label="Legenda dos status">
      {ORDEM.map((status) => (
        <li key={status} className="flex items-center gap-1.5 text-xs font-medium text-text-muted">
          <span className={cn('size-3 shrink-0 rounded-[2px]', MARCADOR_STATUS[status])} aria-hidden="true" />
          <span>{rotuloStatusAgenda(status)}</span>
        </li>
      ))}
    </ul>
  );
}
