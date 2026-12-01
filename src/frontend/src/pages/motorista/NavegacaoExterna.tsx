import { ExternalLink, Navigation } from 'lucide-react';
import { linkGoogleMaps, linkWaze, type DestinoNavegacao } from '../../utils/navegacaoExterna';
import { cn } from '../../utils/cn';

// Abrir o próximo destino no Google Maps ou no Waze (SCRUM-286). Ação manual, para fazer com o carro parado:
// nada abre sozinho nem exige toque durante a condução. O PWA continua aberto ao voltar (nova janela).

const LINK =
  'inline-flex min-h-12 flex-1 items-center justify-center gap-2 rounded-lg border border-border bg-surface px-3 font-display text-sm font-semibold text-text no-underline active:bg-surface-hover';

export function NavegacaoExterna({
  destino,
  rotulo,
  className,
}: {
  destino: DestinoNavegacao;
  /** Ex.: "Destino" ou "Local da coleta"; entra no nome acessível dos links. */
  rotulo: string;
  className?: string;
}) {
  const google = linkGoogleMaps(destino);
  const waze = linkWaze(destino);
  if (!google && !waze) return null;
  return (
    <nav aria-label={`Navegar até: ${rotulo}`} className={cn('flex gap-2', className)}>
      {google && (
        <a
          className={LINK}
          href={google}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Abrir ${rotulo.toLowerCase()} no Google Maps (abre outro aplicativo)`}
        >
          <Navigation size={18} className="text-primary" aria-hidden="true" /> Google Maps
          <ExternalLink size={14} className="text-neutral" aria-hidden="true" />
        </a>
      )}
      {waze && (
        <a
          className={LINK}
          href={waze}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Abrir ${rotulo.toLowerCase()} no Waze (abre outro aplicativo)`}
        >
          <Navigation size={18} className="text-primary" aria-hidden="true" /> Waze
          <ExternalLink size={14} className="text-neutral" aria-hidden="true" />
        </a>
      )}
    </nav>
  );
}
