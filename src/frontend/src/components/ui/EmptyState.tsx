import type { ReactNode } from 'react';
import { Inbox } from 'lucide-react';
import { cn } from '../../utils/cn';

export interface EmptyStateProps {
  title: string;
  description?: string;
  icon?: ReactNode;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({
  title,
  description,
  icon,
  action,
  className,
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center p-8 sm:p-12 text-center rounded-xl bg-surface-alt/60 border border-dashed border-border',
        className
      )}
    >
      <div className="w-12 h-12 rounded-full bg-neutral-bg text-text-subtle flex items-center justify-center mb-3">
        {icon ?? <Inbox size={24} />}
      </div>
      <h3 className="text-base font-bold font-display text-text tracking-tight">
        {title}
      </h3>
      {description && (
        <p className="text-xs sm:text-sm text-text-muted max-w-sm mt-1 mb-4 leading-relaxed">
          {description}
        </p>
      )}
      {action && <div className="mt-1">{action}</div>}
    </div>
  );
}

