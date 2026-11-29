import { useEffect, useRef } from 'react';
import { Button } from '../../components/ui';
import { formatarDataHora } from './formatacao';

interface SecaoChamadoExternoSvoProps {
  /** Marco já gravado pelo servidor; vazio enquanto a análise não foi iniciada. */
  analiseIniciadaEm?: string | null;
  iniciando: boolean;
  /** Outra ação em andamento ou fora de hora (carregando, recusa aberta, confirmação aberta). */
  desabilitado: boolean;
  onIniciar: () => void;
}

/** Bloco "Chamado externo" do detalhe da triagem: início verificável da análise (SCRUM-266). */
export function SecaoChamadoExternoSvo({
  analiseIniciadaEm,
  iniciando,
  desabilitado,
  onIniciar,
}: SecaoChamadoExternoSvoProps) {
  const mensagemRef = useRef<HTMLParagraphElement>(null);
  const jaIniciada = useRef(Boolean(analiseIniciadaEm));

  // O botão some quando o marco chega; sem isso o foco do teclado se perderia no documento
  useEffect(() => {
    if (analiseIniciadaEm && !jaIniciada.current) {
      const ativo = document.activeElement;
      if (!ativo || ativo === document.body) mensagemRef.current?.focus();
    }
    jaIniciada.current = Boolean(analiseIniciadaEm);
  }, [analiseIniciadaEm]);

  return (
    <section aria-labelledby="analise-externa" className="rounded-lg border border-divider p-4">
      <h3 id="analise-externa" className="text-sm font-bold text-slate-900">
        Chamado externo
      </h3>
      {/* A região existe antes da mensagem para o leitor de tela anunciar quando ela surgir */}
      <div role="status" aria-live="polite">
        {analiseIniciadaEm && (
          <p ref={mensagemRef} tabIndex={-1} className="mt-2 text-sm text-slate-700 outline-none">
            Análise iniciada em {formatarDataHora(analiseIniciadaEm)}.
          </p>
        )}
      </div>
      {!analiseIniciadaEm && (
        <>
          <p className="mt-2 text-sm text-slate-500">
            Registre o início da análise para o solicitante acompanhar o andamento.
          </p>
          <Button
            size="sm"
            variant="outline"
            className="mt-3"
            onClick={onIniciar}
            disabled={iniciando || desabilitado}
          >
            {iniciando ? 'Iniciando...' : 'Iniciar análise'}
          </Button>
        </>
      )}
    </section>
  );
}
