import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Alert, Button, Modal, Textarea } from '../../components/ui';
import { useAuth } from '../../contexts/AuthContext';
import { veiculosApi } from '../../services/api/veiculosApi';
import { ApiError, mensagemDeErro } from '../../services/api/http';
import type { Veiculo } from '../../types/veiculo';

// SCRUM-407: retirar o veículo de circulação (INATIVO) ou devolvê-lo, sempre com motivo.
// O servidor confere a frota, as pendências e audita; nada é cancelado automaticamente.

interface Pendencia {
  tipo: 'VIAGEM_ADMINISTRATIVA' | 'ORDEM_SVO' | 'DESLOCAMENTO_SVO' | 'DESIGNACAO_SVO';
  id: number;
  status: string;
}

const ROTULO_PENDENCIA: Record<Pendencia['tipo'], string> = {
  VIAGEM_ADMINISTRATIVA: 'Viagem administrativa',
  ORDEM_SVO: 'Ordem SVO',
  DESLOCAMENTO_SVO: 'Deslocamento SVO',
  DESIGNACAO_SVO: 'Designação SVO',
};

const ROTULO_STATUS: Record<string, string> = {
  AGENDADA: 'agendada',
  EM_ANDAMENTO: 'em andamento',
  ALOCADA: 'alocada',
  EM_DESLOCAMENTO: 'em deslocamento',
  NO_LOCAL: 'no local',
  PLANEJADO: 'planejado',
  EM_CURSO: 'em curso',
  ATIVA: 'ativa',
};

const MOTIVO_MIN = 5;
const MOTIVO_MAX = 500;

function pendenciasDoErro(erro: unknown): Pendencia[] {
  if (!(erro instanceof ApiError) || erro.codigo !== 'VEICULO_COM_PENDENCIAS') return [];
  const lista = (erro.contexto as { pendencias?: unknown } | undefined)?.pendencias;
  return Array.isArray(lista) ? (lista as Pendencia[]) : [];
}

interface Props {
  veiculo: Veiculo | null;
  onClose: () => void;
  /** Recebe o veículo já atualizado pelo servidor. */
  onConcluido: (veiculo: Veiculo) => void;
  onAccessLost?: (erro: unknown) => void;
}

export function ModalSituacaoVeiculo({ veiculo, onClose, onConcluido, onAccessLost }: Props) {
  const { usuario } = useAuth();
  const [motivo, setMotivo] = useState('');
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [pendencias, setPendencias] = useState<Pendencia[]>([]);
  const alvoAtual = veiculo ? `${usuario?.id ?? 'anon'}:${veiculo.id}:${veiculo.status}` : null;
  const alvoRef = useRef<string | null>(alvoAtual);
  const montadoRef = useRef(true);
  alvoRef.current = alvoAtual;

  useEffect(() => {
    montadoRef.current = true;
    return () => {
      montadoRef.current = false;
    };
  }, []);

  useEffect(() => {
    setMotivo('');
    setSalvando(false);
    setErro(null);
    setPendencias([]);
  }, [alvoAtual]);

  if (!veiculo) return null;
  const reativando = veiculo.status === 'INATIVO';
  const motivoLimpo = motivo.trim();
  const motivoValido = motivoLimpo.length >= MOTIVO_MIN;

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (salvando) return;
    if (!motivoValido) {
      setErro(`Informe o motivo com pelo menos ${MOTIVO_MIN} caracteres.`);
      return;
    }
    const alvoDaRequisicao = alvoAtual;
    setSalvando(true);
    setErro(null);
    setPendencias([]);
    try {
      const atualizado = reativando
        ? await veiculosApi.reativar(veiculo.id, motivoLimpo)
        : await veiculosApi.inativar(veiculo.id, motivoLimpo);
      if (!montadoRef.current || alvoRef.current !== alvoDaRequisicao) return;
      onConcluido(atualizado);
    } catch (err) {
      if (!montadoRef.current || alvoRef.current !== alvoDaRequisicao) return;
      if (onAccessLost && err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        onAccessLost(err);
        return;
      }
      const lista = pendenciasDoErro(err);
      setPendencias(lista);
      setErro(lista.length ? 'O veículo tem compromissos ativos. Resolva-os antes de inativar:' : mensagemDeErro(err));
    } finally {
      if (montadoRef.current && alvoRef.current === alvoDaRequisicao) {
        setSalvando(false);
      }
    }
  };

  return (
    <Modal
      isOpen
      title={reativando ? `Reativar veículo ${veiculo.placa}` : `Inativar veículo ${veiculo.placa}`}
      onClose={salvando ? () => undefined : onClose}
      bloquearFechamento={salvando}
      hideFooter
      papel={reativando ? 'dialog' : 'alertdialog'}
      maxWidth={480}
    >
      <form onSubmit={(e) => void enviar(e)} className="flex flex-col gap-3" noValidate>
        <p className="m-0 text-sm text-text-secondary">
          {reativando
            ? 'O veículo volta a aparecer para agendamentos e alocações. O status é recalculado (manutenção, uso ou reserva em aberto).'
            : 'O veículo sai de circulação: não aparece como disponível e não pode ser agendado, alocado nem abastecido. Manutenções continuam permitidas e o histórico é mantido.'}
        </p>

        <Textarea
          label="Motivo"
          value={motivo}
          onChange={(e) => setMotivo(e.target.value)}
          maxLength={MOTIVO_MAX}
          rows={3}
          required
          placeholder={reativando ? 'Ex.: retorno após reparo da carroceria' : 'Ex.: veículo baixado por sinistro'}
          descricao={`${motivoLimpo.length}/${MOTIVO_MAX} caracteres (mínimo ${MOTIVO_MIN}). Fica registrado na auditoria.`}
        />

        {erro && (
          <Alert tone="danger">
            <span>{erro}</span>
            {pendencias.length > 0 && (
              <ul className="mt-1.5 mb-0 list-disc pl-5">
                {pendencias.map((p) => (
                  <li key={`${p.tipo}-${p.id}`}>
                    {ROTULO_PENDENCIA[p.tipo] ?? p.tipo} #{p.id} ({ROTULO_STATUS[p.status] ?? p.status})
                  </li>
                ))}
              </ul>
            )}
          </Alert>
        )}

        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={salvando}>
            Cancelar
          </Button>
          <Button type="submit" size="sm" variant={reativando ? 'primary' : 'danger'} disabled={salvando}>
            {salvando ? 'Salvando…' : reativando ? 'Reativar veículo' : 'Inativar veículo'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
