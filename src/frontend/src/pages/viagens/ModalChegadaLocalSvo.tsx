import { useRef, useState, type FormEvent } from 'react';
import { Alert, Button, Modal } from '../../components/ui';
import { useFilaOfflineOpcional } from '../../contexts/FilaOfflineContext';
import type { EntradaMarcoGps } from '../../services/api/marcoGpsApi';
import { ApiError, mensagemDeErro } from '../../services/api/http';
import {
  gerarUuidFila,
  grupoCausalDaViagem,
  type RegistroReferenciaOffline,
} from '../../services/offline/filaOfflineTipos';
import type { Viagem } from '../../types/viagem';
import { CLASSES_ACOES_FOLHA } from './acoesFolha';
import { SecaoMarcoGps } from './SecaoMarcoGps';
import { useMarcoGps, type OpcoesUseMarcoGps } from './useMarcoGps';

interface ModalChegadaLocalSvoProps {
  viagem: Viagem;
  compacto?: boolean;
  onClose: () => void;
  onConfirmar: (viagem: Viagem, marcoGps?: EntradaMarcoGps) => Promise<void>;
  onReconciliarOperacao?: OpcoesUseMarcoGps['onReconciliarOperacao'];
}

/**
 * Confirmação de "Cheguei ao local" da coleta SVO com captura de localização GPS
 * ou dispensa aprovada para o marco de chegada.
 */
export function ModalChegadaLocalSvo({
  viagem,
  compacto = false,
  onClose,
  onConfirmar,
  onReconciliarOperacao,
}: ModalChegadaLocalSvoProps) {
  const [erro, setErro] = useState<string>('');
  const [salvando, setSalvando] = useState(false);
  const [falhaAoSalvar, setFalhaAoSalvar] = useState(false);
  const [salvoOffline, setSalvoOffline] = useState(false);
  const envioEmCurso = useRef(false);
  const fila = useFilaOfflineOpcional();
  const chaveDedup = `CHEGADA:SVO:${viagem.id}`;
  const jaNaFila = fila?.obterPendenciaPorChave(chaveDedup);
  const gps = useMarcoGps({
    viagem,
    registro: viagem,
    etapa: 'CHEGADA',
    onReconciliarOperacao,
  });

  const enfileirarOffline = async (origem: 'OFFLINE_DIRETO' | 'FALLBACK_REDE') => {
    if (!fila?.ativo) return;
    const marcoGps = gps.obterMarcoParaFilaOffline(origem);
    const idItem = marcoGps?.chave ?? gerarUuidFila();
    const registroRef: RegistroReferenciaOffline = {
      id: viagem.id,
      tipo_operacao: viagem.tipo_operacao,
      solicitacao_id: viagem.solicitacao_id,
      veiculo_id: viagem.veiculo_id,
      motorista_id: viagem.motorista_id,
      status: viagem.status,
    };
    await fila.enfileirar({
      id: idItem,
      grupoCausal: grupoCausalDaViagem('SVO', viagem.id, gps.politica?.deslocamentoId),
      chaveDeduplicacao: chaveDedup,
      resumo: `Chegada ao local — Coleta SVO #${viagem.id}`,
      ocorridoEm: marcoGps?.ocorridoEm ?? new Date().toISOString(),
      jaTransmitidoComIncerteza: origem === 'FALLBACK_REDE',
      payload: {
        tipo: 'CHEGADA_LOCAL_SVO',
        dados: { viagem: registroRef, marcoGps },
      },
    });
    setSalvoOffline(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (envioEmCurso.current || salvoOffline || Boolean(jaNaFila) || gps.bloqueadoPorEstado) return;
    setErro('');
    setFalhaAoSalvar(false);

    const erroGps = gps.validarProntoParaEnvio();
    if (erroGps) {
      setErro(erroGps);
      return;
    }

    envioEmCurso.current = true;
    setSalvando(true);
    try {
      if (fila?.ativo && typeof navigator !== 'undefined' && !navigator.onLine) {
        await enfileirarOffline('OFFLINE_DIRETO');
        envioEmCurso.current = false;
        setSalvando(false);
        return;
      }
      const marcoGps = gps.obterMarcoParaEnvio();
      await onConfirmar(viagem, marcoGps);
      onClose();
    } catch (error) {
      const semRede = error instanceof ApiError && error.status === 0;
      if (semRede && fila?.ativo) {
        try {
          await enfileirarOffline('FALLBACK_REDE');
          envioEmCurso.current = false;
          setSalvando(false);
          return;
        } catch (erroFila) {
          setErro(
            erroFila instanceof Error
              ? erroFila.message
              : 'Não foi possível salvar na fila offline.',
          );
          setFalhaAoSalvar(true);
          envioEmCurso.current = false;
          setSalvando(false);
          return;
        }
      }
      gps.tratarErroTransicao(error);
      setErro(mensagemDeErro(error));
      setFalhaAoSalvar(true);
      envioEmCurso.current = false;
      setSalvando(false);
    }
  };

  return (
    <Modal
      title="Confirmar chegada ao local"
      onClose={onClose}
      gerenciarFoco
      ajustarAoTeclado
      bloquearFechamento={salvando}
      folhaInferior={compacto}
    >
      <form noValidate onSubmit={handleSubmit}>
        {erro && (
          <Alert tone="danger" className="mb-4">
            {erro}
          </Alert>
        )}

        {(salvoOffline || jaNaFila) && (
          <Alert tone="warning" className="mb-4" title="Salvo na fila offline">
            <div className="space-y-2">
              <p>
                A chegada ao local ainda não foi confirmada pelo servidor. Ela foi salva no aparelho
                e será enviada automaticamente ao reconectar.
              </p>
              {fila && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    onClose();
                    fila.abrirPainel();
                  }}
                >
                  Ver fila offline
                </Button>
              )}
            </div>
          </Alert>
        )}

        <div className="mb-4 rounded-md border border-border bg-surface-alt px-4 py-3 text-[0.8125rem]">
          <div className="font-bold text-text">
            Coleta SVO #{viagem.id}
            {viagem.origem ? ` • ${viagem.origem}` : ''}
          </div>
          {viagem.destino && (
            <div className="mt-0.5 text-xs text-text-muted">Destino: {viagem.destino}</div>
          )}
        </div>

        <SecaoMarcoGps gps={gps} disabled={salvando} />

        <div
          className={
            compacto
              ? CLASSES_ACOES_FOLHA
              : 'mt-4 flex flex-col gap-2 md:mt-5 md:flex-row md:justify-end md:gap-3 [&>button]:min-h-11'
          }
        >
          <Button variant="ghost" type="button" onClick={onClose} disabled={salvando}>
            Voltar
          </Button>
          <Button
            type="submit"
            disabled={salvoOffline || Boolean(jaNaFila) || gps.bloqueadoPorEstado}
            aria-disabled={salvando || undefined}
            className="aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
          >
            {salvando
              ? 'Registrando chegada…'
              : falhaAoSalvar
                ? 'Tentar novamente'
                : 'Confirmar chegada'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
