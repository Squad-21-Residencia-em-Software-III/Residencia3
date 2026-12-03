import { useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Clock,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { Alert, Badge, Button, Modal } from '../ui';
import { useAuth } from '../../contexts/AuthContext';
import { useFilaOffline } from '../../contexts/FilaOfflineContext';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import {
  extrairFotoPendente,
  type ItemFilaOffline,
  type StatusItemFilaOffline,
} from '../../services/offline/filaOfflineTipos';

function formatarMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
}

function formatarDataHora(iso: string): string {
  const data = new Date(iso);
  if (Number.isNaN(data.getTime())) return iso;
  return data.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'medium' });
}

function badgeDoStatus(status: StatusItemFilaOffline) {
  switch (status) {
    case 'PENDENTE':
      return <Badge tone="warning">Aguardando rede</Badge>;
    case 'SINCRONIZANDO':
      return <Badge tone="info">Sincronizando…</Badge>;
    case 'REQUER_ATENCAO':
      return <Badge tone="danger">Requer atenção</Badge>;
    case 'EXPIRADO':
      return <Badge tone="neutral">Expirado (&gt; 24 h)</Badge>;
  }
}

function etapaFotoTexto(
  item: ItemFilaOffline,
  etapaSyncAtiva: string | null,
  ativo: boolean,
): string | null {
  const foto = extrairFotoPendente(item);
  if (!foto) return null;
  if (ativo && etapaSyncAtiva === 'UPLOAD_FOTO') {
    return `1º passo: enviando foto (${formatarMb(foto.tamanhoBytes)})…`;
  }
  if (foto.evidenciaIdObtido) {
    return 'Foto já enviada · aguardando confirmação do marco (2º passo)';
  }
  return `Foto do odômetro na fila (${formatarMb(foto.tamanhoBytes)}) · envio em 2 passos`;
}

export function PainelFilaOffline() {
  const { usuario } = useAuth();
  const online = useOnlineStatus();
  const {
    ativo,
    itens,
    cota,
    estadoMotor,
    etapaSyncAtiva,
    itemSincronizandoId,
    contagemExpirados,
    armazenamentoDegradado,
    erroArmazenamento,
    painelAberto,
    fecharPainel,
    sincronizarAgora,
    descartarItem,
    limparExpirados,
  } = useFilaOffline();

  const [confirmandoId, setConfirmandoId] = useState<string | null>(null);
  const [processandoId, setProcessandoId] = useState<string | null>(null);
  const [erroAcao, setErroAcao] = useState<string | null>(null);

  if (!painelAberto) return null;

  const sincronizando = estadoMotor === 'SINCRONIZANDO';

  const confirmarDescarte = async (id: string) => {
    setErroAcao(null);
    setProcessandoId(id);
    try {
      await descartarItem(id);
      setConfirmandoId(null);
    } catch (erro) {
      setErroAcao(erro instanceof Error ? erro.message : 'Não foi possível descartar este item.');
    } finally {
      setProcessandoId(null);
    }
  };

  return (
    <Modal title="Fila de sincronização offline" onClose={fecharPainel} gerenciarFoco>
      <div className="space-y-4">
        <div className="rounded-xl border border-border bg-surface-alt p-3 text-xs text-text-secondary">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-semibold text-text">
              <ShieldCheck size={15} className="text-primary" aria-hidden="true" />
              {usuario ? `Conta #${usuario.id} • ${usuario.nome}` : 'Fila isolada da conta'}
            </span>
            <span className="inline-flex items-center gap-1 text-text-muted">
              <Clock size={13} aria-hidden="true" />
              Validade: 24 h
            </span>
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-divider pt-2 text-[0.75rem]">
            <span>
              Registros: <strong>{cota.acoesOperacionais}</strong> / {cota.limiteAcoes}
              {cota.lotesPercurso > 0 &&
                ` • Lotes percurso: ${cota.lotesPercurso}/${cota.limiteLotes}`}
            </span>
            <span className="inline-flex items-center gap-1">
              <Camera size={13} className="text-text-muted" aria-hidden="true" />
              Fotos: <strong>{cota.fotos}</strong>/{cota.limiteFotos} ({formatarMb(cota.bytesMidia)}{' '}
              / {formatarMb(cota.limiteBytesMidia)})
            </span>
          </div>
        </div>

        {!ativo && (
          <Alert tone="warning" title="Fila offline desativada nesta configuração">
            Novos enfileiramentos e reenvios automáticos estão desligados. Os registros abaixo
            permanecem apenas para consulta ou descarte seguro (respeitando a validade de 24 h).
          </Alert>
        )}

        {armazenamentoDegradado && (
          <Alert tone="warning" title="Armazenamento persistente indisponível">
            O navegador bloqueou o banco local (IndexedDB). As pendências estão mantidas apenas
            enquanto esta aba permanecer aberta.
          </Alert>
        )}

        {erroArmazenamento && (
          <Alert tone="danger" title="Atenção ao armazenamento local">
            {erroArmazenamento}
          </Alert>
        )}

        {erroAcao && <Alert tone="danger">{erroAcao}</Alert>}

        {estadoMotor === 'PAUSADO_SESSAO' && (
          <Alert tone="warning" title="Sincronização pausada por sessão">
            <span className="inline-flex items-center gap-1.5">
              <Lock size={14} aria-hidden="true" />
              Revalide sua sessão com a mesma conta para retomar o envio automático.
            </span>
          </Alert>
        )}

        {itens.length === 0 ? (
          <Alert tone="success">
            <span className="inline-flex items-center gap-1.5">
              <CheckCircle2 size={15} aria-hidden="true" />
              Nenhum registro pendente. Todos os dados desta conta estão sincronizados.
            </span>
          </Alert>
        ) : (
          <ul className="grid gap-3">
            {itens.map((item) => {
              const ativo = itemSincronizandoId === item.id;
              const textoFoto = etapaFotoTexto(item, etapaSyncAtiva, ativo);
              const ocupado = item.status === 'SINCRONIZANDO' || processandoId === item.id;

              return (
                <li
                  key={item.id}
                  className={
                    item.status === 'REQUER_ATENCAO'
                      ? 'rounded-xl border border-danger/40 bg-danger-soft/45 p-3 text-xs'
                      : 'rounded-xl border border-border bg-surface p-3 text-xs'
                  }
                >
                  <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-text">
                      #{item.sequencia} • {item.resumo}
                    </span>
                    {badgeDoStatus(item.status)}
                  </div>

                  <p className="text-text-muted">
                    Ocorrência: <strong>{formatarDataHora(item.ocorridoEm)}</strong> • Chave{' '}
                    <span className="font-mono">{item.id.slice(0, 8)}</span>
                  </p>

                  {textoFoto && (
                    <p className="mt-1 inline-flex items-center gap-1.5 font-medium text-primary">
                      {ativo && etapaSyncAtiva === 'UPLOAD_FOTO' ? (
                        <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                      ) : (
                        <Camera size={13} aria-hidden="true" />
                      )}
                      <span>{textoFoto}</span>
                    </p>
                  )}

                  {item.ultimoErro && (
                    <Alert
                      tone={item.status === 'REQUER_ATENCAO' ? 'danger' : 'warning'}
                      className="mt-2"
                    >
                      <span className="inline-flex items-start gap-1.5">
                        <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                        <span>
                          {item.ultimoErro.codigo ? `${item.ultimoErro.codigo}: ` : ''}
                          {item.ultimoErro.mensagem}
                        </span>
                      </span>
                    </Alert>
                  )}

                  <div className="mt-2.5 flex flex-wrap items-center justify-end gap-2">
                    {confirmandoId === item.id ? (
                      <div className="flex w-full flex-wrap items-center justify-between gap-2 rounded-lg border border-danger/35 bg-danger-soft px-2.5 py-2 text-danger-strong">
                        <span>Confirmar descarte? Este registro não será enviado.</span>
                        <div className="flex gap-1.5">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={ocupado}
                            onClick={() => setConfirmandoId(null)}
                          >
                            Cancelar
                          </Button>
                          <Button
                            type="button"
                            variant="danger-outline"
                            size="sm"
                            disabled={ocupado}
                            onClick={() => void confirmarDescarte(item.id)}
                          >
                            Sim, descartar
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <Button
                        type="button"
                        variant="danger-outline"
                        size="sm"
                        disabled={ocupado}
                        onClick={() => setConfirmandoId(item.id)}
                      >
                        <Trash2 size={13} aria-hidden="true" />
                        Descartar
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-divider pt-3">
          <div className="flex flex-wrap gap-2">
            {contagemExpirados > 0 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={sincronizando}
                onClick={() => void limparExpirados()}
              >
                Limpar expirados ({contagemExpirados})
              </Button>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={fecharPainel}>
              Fechar
            </Button>
            {ativo && itens.some((i) => i.status === 'PENDENTE') && (
              <Button
                type="button"
                size="sm"
                disabled={!online || sincronizando}
                onClick={() => void sincronizarAgora()}
              >
                {sincronizando ? (
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                ) : (
                  <RefreshCw size={14} aria-hidden="true" />
                )}
                {sincronizando ? 'Sincronizando…' : 'Sincronizar agora'}
              </Button>
            )}
          </div>
        </div>
        <p className="m-0 text-[0.72rem] text-text-muted">
          Se o aplicativo for recarregado sem internet, os registros permanecem protegidos no
          dispositivo e voltam a aparecer após a confirmação da sua sessão com conexão.
        </p>
      </div>
    </Modal>
  );
}
