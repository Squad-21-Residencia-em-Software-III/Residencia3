import { useEffect, useState } from 'react';
import { LABELS_ORIGEM_EVIDENCIA, LABELS_TIPO_DECISAO_VINCULO } from '../../types/multa';
import type { HistoricoVinculo } from '../../types/multa';
import { multasApi } from '../../services/api/multasApi';
import { mensagemDeErro } from '../../services/api/http';

interface Props {
  multaId: number;
  /** Muda a cada decisão gravada para recarregar a lista aberta. */
  versao: number;
}

const quando = (iso: string) =>
  new Date(iso).toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

/** Histórico saneado das decisões de vínculo: autor, data, anterior → novo e motivo. */
export function HistoricoVinculoMulta({ multaId, versao }: Props) {
  const [aberto, setAberto] = useState(false);
  const [itens, setItens] = useState<HistoricoVinculo[] | null>(null);
  const [erro, setErro] = useState('');

  useEffect(() => {
    if (!aberto) return;
    let ativo = true;
    multasApi
      .historicoVinculo(multaId)
      .then((lista) => {
        if (ativo) {
          setItens(lista);
          setErro('');
        }
      })
      .catch((e) => ativo && setErro(mensagemDeErro(e)));
    return () => {
      ativo = false;
    };
  }, [aberto, multaId, versao]);

  return (
    <details
      className="mt-3 text-sm"
      onToggle={(e) => setAberto((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary className="cursor-pointer font-semibold text-text-secondary">
        Histórico de decisões do vínculo
      </summary>
      <div aria-live="polite" className="mt-2">
        {erro && <p className="text-danger-strong">Não foi possível carregar o histórico: {erro}</p>}
        {!erro && itens === null && <p className="text-text-muted">Carregando…</p>}
        {itens?.length === 0 && <p className="text-text-muted">Nenhuma decisão registrada.</p>}
        {itens && itens.length > 0 && (
          <ol className="grid gap-2">
            {itens.map((h) => (
              <li key={h.id} className="rounded-md border border-border p-2.5">
                <p>
                  <strong>{LABELS_TIPO_DECISAO_VINCULO[h.tipo_decisao]}</strong>: de{' '}
                  {h.motorista_anterior_nome ?? (h.motorista_anterior_id ? `motorista ${h.motorista_anterior_id}` : 'sem vínculo')}{' '}
                  para{' '}
                  {h.motorista_novo_nome ?? (h.motorista_novo_id ? `motorista ${h.motorista_novo_id}` : 'sem vínculo')}
                </p>
                <p className="text-xs text-text-muted">
                  {quando(h.decidido_em)} · por {h.autor_nome ?? `usuário ${h.autor_id}`} ·{' '}
                  {LABELS_ORIGEM_EVIDENCIA[h.origem_evidencia]}
                  {h.evidencia_id ? ` #${h.evidencia_id}` : ''}
                </p>
                {h.motivo && <p className="mt-1">Motivo: {h.motivo}</p>}
              </li>
            ))}
          </ol>
        )}
      </div>
    </details>
  );
}
