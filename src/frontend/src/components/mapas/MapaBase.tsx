import { Component, Suspense, lazy, useEffect, useRef, useState, type ErrorInfo, type ReactNode } from 'react';
import { useTemaResolvido } from '../../contexts/TemaContext';
import { verificarSuporteWebgl } from '../../utils/suporteWebgl';
import type { MapaBaseCanvasProps } from './MapaBaseCanvas';

const MapaBaseCanvasLazy = lazy(() => import('./MapaBaseCanvas'));

export interface MapaBaseProps extends Omit<MapaBaseCanvasProps, 'onErroCarregamento' | 'onCarregamentoConcluido' | 'tentativa'> {
  fallback?: ReactNode;
  mensagemFallback?: string;
  onIndisponivel?: (motivo: 'webgl' | 'erro') => void;
  onDisponivel?: () => void;
}

interface LimiteErroProps {
  onErro: () => void;
  fallback: ReactNode;
  tentativa: string;
  children: ReactNode;
}

interface LimiteErroState {
  houveErro: boolean;
}

class LimiteErroMapa extends Component<LimiteErroProps, LimiteErroState> {
  state: LimiteErroState = { houveErro: false };

  static getDerivedStateFromError(): LimiteErroState {
    return { houveErro: true };
  }

  componentDidCatch(_erro: Error, _info: ErrorInfo) {
    this.props.onErro();
  }

  componentDidUpdate(anteriores: LimiteErroProps) {
    if (this.state.houveErro && anteriores.tentativa !== this.props.tentativa) {
      this.setState({ houveErro: false });
    }
  }

  render() {
    if (this.state.houveErro) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}

export function MapaBase({
  fallback,
  mensagemFallback = 'O mapa interativo não pôde ser carregado neste dispositivo. Continue informando o endereço manualmente.',
  onIndisponivel,
  onDisponivel,
  altura = '320px',
  tema,
  ...propsCanvas
}: MapaBaseProps) {
  const temaContexto = useTemaResolvido();
  const temaMapa = tema ?? temaContexto ?? 'claro';
  const [webglDisponivel, setWebglDisponivel] = useState<boolean>();
  const [falha, setFalha] = useState<{ tema: typeof temaMapa }>();
  const [tentativa, setTentativa] = useState(0);
  const suporteVerificado = useRef(false);
  const motivoComunicado = useRef<typeof falha | 'webgl'>(undefined);
  const falhaAtual = falha?.tema === temaMapa ? falha : undefined;
  const motivo = webglDisponivel === false ? 'webgl' : falhaAtual ? 'erro' : undefined;

  useEffect(() => {
    if (suporteVerificado.current) return;
    suporteVerificado.current = true;
    setWebglDisponivel(verificarSuporteWebgl());
  }, []);

  useEffect(() => {
    const falhaComunicavel = motivo === 'webgl' ? motivo : falhaAtual;
    if (!motivo || !onIndisponivel || motivoComunicado.current === falhaComunicavel) return;
    motivoComunicado.current = falhaComunicavel;
    onIndisponivel(motivo);
  }, [motivo, falhaAtual, onIndisponivel]);

  const acionarErro = () => setFalha({ tema: temaMapa });

  const conteudoFallback = fallback ?? (
    <div
      role="status"
      aria-live="polite"
      className="flex w-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border-strong bg-surface-alt p-6 text-center text-sm text-text-strong"
      style={{ minHeight: altura }}
    >
      <p className="font-medium text-text">Mapa indisponível no momento</p>
      <p className="max-w-md text-xs text-text-muted">{mensagemFallback}</p>
    </div>
  );

  useEffect(() => {
    if (falha && falha.tema !== temaMapa) setFalha(undefined);
  }, [falha, temaMapa]);

  if (motivo === 'webgl') return <>{conteudoFallback}</>;
  const carregando = (
    <div
      role="status"
      aria-live="polite"
      className="flex w-full items-center justify-center rounded-xl border border-border bg-neutral-bg text-sm text-text-muted"
      style={{ height: altura }}
    >
      Carregando mapa...
    </div>
  );

  if (webglDisponivel === undefined) return carregando;

  return (
    <>
      <div hidden={!!falhaAtual}>
        <LimiteErroMapa onErro={acionarErro} fallback={carregando} tentativa={`${temaMapa}-${tentativa}`}>
          <Suspense fallback={carregando}>
            <MapaBaseCanvasLazy
              {...propsCanvas}
              tema={temaMapa}
              altura={altura}
              tentativa={tentativa}
              onErroCarregamento={acionarErro}
              onCarregamentoConcluido={() => {
                setFalha(undefined);
                onDisponivel?.();
              }}
            />
          </Suspense>
        </LimiteErroMapa>
      </div>
      {falhaAtual && (
        <>
          {conteudoFallback}
          <button
            type="button"
            className="min-h-11 px-3 text-sm font-semibold text-primary"
            onClick={() => {
              setFalha(undefined);
              setTentativa((anterior) => anterior + 1);
            }}
          >
            Tentar carregar o mapa novamente
          </button>
        </>
      )}
    </>
  );
}
