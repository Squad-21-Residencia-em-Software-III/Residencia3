import type { ReactNode } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Card, CLASSES_CARD } from "./Card";
import { cn } from "../../utils/cn";

const metricCardVariants = cva("p-5 transition-all duration-150", {
  variants: {
    tone: {
      primary: "",
      success: "",
      warning: "",
      danger: "",
      info: "",
      purple: "",
      neutral: "",
    },
    isClickable: {
      true: "cursor-pointer select-none hover:border-border-strong hover:shadow-sm",
      false: "",
    },
    isActive: {
      true: "border-2 shadow-sm",
      false: "",
    },
  },
  compoundVariants: [
    { tone: "primary", isActive: true, className: "border-primary" },
    { tone: "success", isActive: true, className: "border-success" },
    { tone: "warning", isActive: true, className: "border-warning" },
    { tone: "danger", isActive: true, className: "border-danger" },
    { tone: "info", isActive: true, className: "border-info" },
    { tone: "purple", isActive: true, className: "border-purple" },
    { tone: "neutral", isActive: true, className: "border-border-strong" },
  ],
  defaultVariants: {
    tone: "primary",
    isClickable: false,
    isActive: false,
  },
});

const metricValueVariants = cva(
  "font-display text-2xl leading-tight font-extrabold",
  {
    variants: {
      tone: {
        primary: "text-primary",
        success: "text-success",
        warning: "text-warning",
        danger: "text-danger-strong",
        info: "text-info",
        purple: "text-purple",
        neutral: "text-text",
      },
    },
    defaultVariants: {
      tone: "primary",
    },
  },
);

const metricIconVariants = cva(
  "flex h-11 w-11 shrink-0 items-center justify-center rounded-xl",
  {
    variants: {
      tone: {
        primary: "bg-primary-soft text-primary",
        success: "bg-success-bg text-success",
        warning: "bg-warning-bg text-warning",
        danger: "bg-danger-soft text-danger-strong",
        info: "bg-info-bg text-info",
        purple: "bg-purple-bg text-purple",
        neutral: "bg-neutral-bg text-neutral",
      },
    },
    defaultVariants: {
      tone: "primary",
    },
  },
);

export type MetricTone = NonNullable<
  VariantProps<typeof metricCardVariants>["tone"]
>;

export interface MetricCardProps {
  label: string;
  value: ReactNode;
  icon?: ReactNode;
  tone?: MetricTone;
  subtitle?: ReactNode;
  trend?: {
    value: string;
    isPositive?: boolean;
  };
  isActive?: boolean;
  onClick?: () => void;
  className?: string;
}

export function MetricCard({
  label,
  value,
  icon,
  tone = "primary",
  subtitle,
  trend,
  isActive,
  onClick,
  className,
}: MetricCardProps) {
  const estilo = cn(metricCardVariants({ tone, isClickable: Boolean(onClick), isActive }), className);
  const conteudo = (
    <>
      <span className="flex items-center justify-between gap-3">
        <span className="min-w-0 flex-1">
          <span className={cn('block', metricValueVariants({ tone }))}>{value}</span>
          <span className="mt-1 block text-xs font-semibold text-text-muted">
            {label} {isActive && <span aria-hidden={onClick ? true : undefined}>· Ativo</span>}
          </span>
          {subtitle && (
            <span className="mt-0.5 block text-xs text-text-muted">{subtitle}</span>
          )}
        </span>
        {icon && <span className={metricIconVariants({ tone })} aria-hidden="true">{icon}</span>}
      </span>
      {trend && (
        <span className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-border pt-3 text-xs">
          <span
            className={cn(
              "font-semibold",
              trend.isPositive ? "text-success" : "text-danger",
            )}
          >
            {trend.value}
          </span>
          <span className="text-text-muted">vs período anterior</span>
        </span>
      )}
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-pressed={isActive}
        className={cn(CLASSES_CARD, 'w-full text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary', estilo)}
      >
        {conteudo}
      </button>
    );
  }
  return <Card className={estilo}>{conteudo}</Card>;
}
