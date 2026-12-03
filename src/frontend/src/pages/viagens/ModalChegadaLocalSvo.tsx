import { useRef, useState, type FormEvent } from 'react';
import { Alert, Button, Modal } from '../../components/ui';
import type { EntradaMarcoGps } from '../../services/api/marcoGpsApi';
import { mensagemDeErro } from '../../services/api/http';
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
  const envioEmCurso = useRef(false);
  const gps = useMarcoGps({
    viagem,
    registro: viagem,
    etapa: 'CHEGADA',
    onReconciliarOperacao,
  });

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (envioEmCurso.current || gps.bloqueadoPorEstado) return;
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
      const marcoGps = gps.obterMarcoParaEnvio();
      await onConfirmar(viagem, marcoGps);
      onClose();
    } catch (error) {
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
            disabled={gps.bloqueadoPorEstado}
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
