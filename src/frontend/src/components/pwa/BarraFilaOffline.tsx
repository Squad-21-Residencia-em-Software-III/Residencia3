import { AlertTriangle, Clock, Loader2, Lock, RefreshCw } from 'lucide-react';
import { Button } from '../ui';
import { useAuth } from '../../contexts/AuthContext';
import { useFilaOfflineOpcional } from '../../contexts/FilaOfflineContext';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import { PainelFilaOffline } from './PainelFilaOffline';

/**
 * Barra discreta de acompanhamento da fila offline protegida e sincronização automática.
 * Exibida somente quando há usuário autenticado e pendências, sincronização ativa ou itens em atenção.
 */
export function BarraFilaOffline() {
  const { usuario } = useAuth();
  const fila = useFilaOfflineOpcional();
  const online = useOnlineStatus();

  if (!usuario || !fila) return null;

  const {
    ativo,
    itens,
    estadoMotor,
    etapaSyncAtiva,
    contagemPendentes,
    contagemAtencao,
    contagemExpirados,
    erroArmazenamento,
    abrirPainel,
    sincronizarAgora,
  } = fila;

  if (itens.length === 0 && estadoMotor !== 'SINCRONIZANDO' && !erroArmazenamento) {
    return <PainelFilaOffline />;
  }

  const problemas = contagemAtencao + contagemExpirados;

  let classe = 'border-warning/35 bg-warning-bg text-warning';
  let icone = <Clock size={14} className="shrink-0" aria-hidden="true" />;
  let texto = `${contagemPendentes} ${contagemPendentes === 1 ? 'registro aguardando conexão' : 'registros aguardando conexão'} na fila offline.`;
  let rotuloBotao = `Ver fila (${itens.length})`;

  if (!ativo) {
    classe = 'border-warning/35 bg-warning-bg text-warning';
    icone = <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />;
    texto = `Fila offline desativada para novos envios (${itens.length} registro${itens.length === 1 ? '' : 's'} pendente${itens.length === 1 ? '' : 's'} para revisão ou descarte).`;
    rotuloBotao = `Revisar fila (${itens.length})`;
  } else if (erroArmazenamento && itens.length === 0) {
    classe = 'border-danger/35 bg-danger-soft text-danger-strong';
    icone = <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />;
    texto = erroArmazenamento;
    rotuloBotao = 'Ver detalhes';
  } else if (estadoMotor === 'SINCRONIZANDO') {
    classe = 'border-info/35 bg-primary-soft text-info';
    icone = <Loader2 size={14} className="shrink-0 animate-spin" aria-hidden="true" />;
    texto =
      etapaSyncAtiva === 'UPLOAD_FOTO'
        ? `Sincronizando fila offline: enviando foto do odômetro (${contagemPendentes} pendente${contagemPendentes === 1 ? '' : 's'})…`
        : `Sincronizando ${contagemPendentes} ${contagemPendentes === 1 ? 'registro pendente' : 'registros pendentes'}…`;
    rotuloBotao = 'Acompanhar fila';
  } else if (estadoMotor === 'PAUSADO_SESSAO') {
    classe = 'border-warning/35 bg-warning-bg text-warning';
    icone = <Lock size={14} className="shrink-0" aria-hidden="true" />;
    texto = `Sincronização pausada por sessão (${itens.length} item${itens.length === 1 ? '' : 'ns'} na fila).`;
    rotuloBotao = 'Ver fila';
  } else if (problemas > 0) {
    classe = 'border-danger/35 bg-danger-soft text-danger-strong';
    icone = <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />;
    texto = `${problemas} ${problemas === 1 ? 'registro da fila offline precisa de atenção' : 'registros da fila offline precisam de atenção'}.`;
    rotuloBotao = 'Revisar fila';
  } else if (online && contagemPendentes > 0) {
    classe = 'border-info/35 bg-primary-soft text-info';
    icone = <RefreshCw size={14} className="shrink-0" aria-hidden="true" />;
    texto = `${contagemPendentes} ${contagemPendentes === 1 ? 'registro aguardando reenvio automático' : 'registros aguardando reenvio automático'}.`;
    rotuloBotao = `Ver fila (${itens.length})`;
  }

  return (
    <>
      <div
        role="status"
        aria-live="polite"
        className={`flex flex-wrap items-center justify-center gap-2 border-b px-3 py-1.5 text-xs font-medium ${classe}`}
      >
        <span className="inline-flex items-center gap-1.5">
          {icone}
          <span>{texto}</span>
        </span>
        <div className="flex items-center gap-1.5">
          {ativo && online && contagemPendentes > 0 && estadoMotor !== 'SINCRONIZANDO' && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-h-7 px-2.5 py-0.5 text-[0.75rem]"
              onClick={() => void sincronizarAgora()}
            >
              Sincronizar agora
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-7 px-2.5 py-0.5 text-[0.75rem]"
            onClick={abrirPainel}
          >
            {rotuloBotao}
          </Button>
        </div>
      </div>
      <PainelFilaOffline />
    </>
  );
}
