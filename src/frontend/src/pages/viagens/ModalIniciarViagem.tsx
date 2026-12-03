import { useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { Alert, Button, Input, Modal } from '../../components/ui';
import { useFilaOfflineOpcional } from '../../contexts/FilaOfflineContext';
import { ApiError } from '../../services/api/http';
import type { EntradaMarcoGps } from '../../services/api/marcoGpsApi';
import {
  gerarUuidFila,
  grupoCausalDaViagem,
  type FotoOdometroNaFila,
  type RegistroReferenciaOffline,
} from '../../services/offline/filaOfflineTipos';
import type { Viagem } from '../../types/viagem';
import { cn } from '../../utils/cn';
import { CLASSES_ACOES_FOLHA } from './acoesFolha';
import { ERRO_LIMITE_ODOMETRO, KM_ODOMETRO_MAXIMO } from './limiteOdometro';
import { SecaoMarcoGps } from './SecaoMarcoGps';
import { SituacaoFotoOdometro } from './SituacaoFotoOdometro';
import { mensagemFalhaTransicao, useFotoOdometro } from './useFotoOdometro';
import { useMarcoGps, type OpcoesUseMarcoGps } from './useMarcoGps';

interface ModalIniciarViagemProps {
  viagem: Viagem;
  onClose: () => void;
  /** `evidenciaId`: foto da saída já enviada; `marcoGps`: localização ou exceção de GPS do marco. */
  onSalvar: (kmInicial: number, evidenciaId?: string, marcoGps?: EntradaMarcoGps) => Promise<void>;
  /** Motorista no celular: folha inferior, dados essenciais e botões maiores. */
  compacto?: boolean;
  /** Km atual do veículo, só como referência do valor mínimo. */
  kmReferencia?: number;
  onReconciliarOperacao?: OpcoesUseMarcoGps['onReconciliarOperacao'];
}

export function ModalIniciarViagem({
  viagem,
  onClose,
  onSalvar,
  compacto = false,
  kmReferencia,
  onReconciliarOperacao,
}: ModalIniciarViagemProps) {
  const [kmInicial, setKmInicial] = useState<string>('');
  const [erro, setErro] = useState<string>('');
  const [salvando, setSalvando] = useState(false);
  const [falhaAoSalvar, setFalhaAoSalvar] = useState(false);
  const [salvoOffline, setSalvoOffline] = useState(false);
  const envioEmCurso = useRef(false);
  const fila = useFilaOfflineOpcional();
  const chaveDedup = `SAIDA:${viagem.tipo_operacao}:${viagem.id}`;
  const jaNaFila = fila?.obterPendenciaPorChave(chaveDedup);
  const foto = useFotoOdometro(viagem, 'SAIDA');
  const gps = useMarcoGps({
    viagem,
    registro: viagem,
    etapa: 'SAIDA',
    excecaoFotoId: foto.pedido?.id,
    onReconciliarOperacao,
  });

  const enfileirarOffline = async (
    kmInicialNum: number,
    origem: 'OFFLINE_DIRETO' | 'FALLBACK_REDE',
  ): Promise<boolean> => {
    if (!fila?.ativo) return false;
    const marcoGps = gps.obterMarcoParaFilaOffline(origem);
    const idItem = marcoGps?.chave ?? gerarUuidFila();
    const fotoInfo = foto.prepararFotoParaFilaOffline();
    if (foto.fotoExigida && fotoInfo.tipo === 'AUSENTE') {
      setErro('Tire ou carregue a foto do odômetro na saída.');
      return false;
    }

    let evidenciaId: string | undefined;
    let fotoPendente: FotoOdometroNaFila | undefined;
    let arquivoFoto: { blob: Blob; nomeArquivo: string; mimeType: string } | undefined;

    if (fotoInfo.tipo === 'JA_ENVIADA') {
      evidenciaId = fotoInfo.evidenciaId;
      if (foto.arquivo) {
        fotoPendente = {
          midiaId: idItem,
          fase: 'SAIDA',
          viagemReferenciaId: viagem.id,
          tipoOperacao: viagem.tipo_operacao,
          nomeArquivo: foto.arquivo.name || 'odometro-saida.jpg',
          mimeType: foto.arquivo.type || 'image/jpeg',
          tamanhoBytes: foto.arquivo.size,
          chaveIdempotenciaFoto: gerarUuidFila(),
          evidenciaIdObtido: fotoInfo.evidenciaId,
          evidenciaExpiraEm: new Date(Date.now() + 25 * 60 * 1000).toISOString(),
          tentativasReenvioFoto: 0,
        };
        arquivoFoto = {
          blob: foto.arquivo,
          nomeArquivo: fotoPendente.nomeArquivo,
          mimeType: fotoPendente.mimeType,
        };
      }
    } else if (fotoInfo.tipo === 'PENDENTE_UPLOAD') {
      fotoPendente = {
        midiaId: idItem,
        fase: fotoInfo.fase,
        viagemReferenciaId: viagem.id,
        tipoOperacao: viagem.tipo_operacao,
        nomeArquivo: fotoInfo.arquivo.name || 'odometro-saida.jpg',
        mimeType: fotoInfo.arquivo.type || 'image/jpeg',
        tamanhoBytes: fotoInfo.arquivo.size,
        chaveIdempotenciaFoto: fotoInfo.chaveIdempotenciaFoto,
        evidenciaIdObtido: null,
        evidenciaExpiraEm: null,
        tentativasReenvioFoto: 0,
      };
      arquivoFoto = {
        blob: fotoInfo.arquivo,
        nomeArquivo: fotoPendente.nomeArquivo,
        mimeType: fotoPendente.mimeType,
      };
    }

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
      grupoCausal: grupoCausalDaViagem(
        viagem.tipo_operacao,
        viagem.id,
        gps.politica?.deslocamentoId,
      ),
      chaveDeduplicacao: chaveDedup,
      resumo:
        viagem.tipo_operacao === 'SVO'
          ? `Saída da coleta SVO #${viagem.id}`
          : `Saída da viagem #${viagem.id}`,
      ocorridoEm: marcoGps?.ocorridoEm ?? new Date().toISOString(),
      jaTransmitidoComIncerteza: origem === 'FALLBACK_REDE',
      payload: {
        tipo: 'INICIAR_VIAGEM',
        dados: {
          viagem: registroRef,
          kmInicial: kmInicialNum,
          evidenciaId,
          marcoGps,
          fotoPendente,
        },
      },
      arquivoFoto,
    });
    setSalvoOffline(true);
    return true;
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (
      envioEmCurso.current ||
      salvoOffline ||
      Boolean(jaNaFila) ||
      foto.consultando ||
      foto.validandoArquivo ||
      gps.bloqueadoPorEstado
    ) {
      return;
    }
    setErro('');
    setFalhaAoSalvar(false);

    const kmInicialNum = Number(kmInicial);
    if (!kmInicial || !Number.isInteger(kmInicialNum) || kmInicialNum < 0) {
      setErro('Informe o odômetro de saída como um número inteiro.');
      return;
    }
    if (kmInicialNum > KM_ODOMETRO_MAXIMO) {
      setErro(ERRO_LIMITE_ODOMETRO);
      return;
    }
    if (foto.fotoExigida && !foto.arquivo) {
      setErro('Tire ou carregue a foto do odômetro na saída.');
      return;
    }
    const erroGps = gps.validarProntoParaEnvio();
    if (erroGps) {
      setErro(erroGps);
      return;
    }

    envioEmCurso.current = true;
    setSalvando(true);
    try {
      if (fila?.ativo && typeof navigator !== 'undefined' && !navigator.onLine) {
        await enfileirarOffline(kmInicialNum, 'OFFLINE_DIRETO');
        envioEmCurso.current = false;
        setSalvando(false);
        return;
      }
      const evidenciaId = await foto.obterEvidenciaId();
      const marcoGps = gps.obterMarcoParaEnvio();
      if (marcoGps) await onSalvar(kmInicialNum, evidenciaId, marcoGps);
      else if (evidenciaId) await onSalvar(kmInicialNum, evidenciaId);
      else await onSalvar(kmInicialNum);
      onClose();
    } catch (error) {
      const semRede = error instanceof ApiError && error.status === 0;
      if (semRede && fila?.ativo) {
        try {
          await enfileirarOffline(kmInicialNum, 'FALLBACK_REDE');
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
      foto.tratarErroTransicao(error);
      gps.tratarErroTransicao(error);
      setErro(mensagemFalhaTransicao(error, 'saída'));
      setFalhaAoSalvar(true);
      envioEmCurso.current = false;
      setSalvando(false);
    }
  };

  return (
    <Modal
      title={`Iniciar Viagem #${viagem.id}`}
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
                A saída ainda não foi confirmada pelo servidor. Ela foi salva com segurança no
                aparelho e será enviada automaticamente assim que a conexão voltar.
              </p>
              {fila && (
                <div className="flex flex-wrap gap-2">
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
                </div>
              )}
            </div>
          </Alert>
        )}

        <div className="mb-4 rounded-md border border-slate-200 bg-slate-50 px-4 py-3 text-[0.8125rem]">
          <div className="font-bold text-slate-900">
            {compacto && !viagem.origem ? '' : `${viagem.origem ?? '—'} → `}
            {viagem.destino ?? '—'}
          </div>
          <div className="mt-0.5 text-xs text-slate-500">
            Veículo:{' '}
            <strong>
              {viagem.veiculo_modelo} ({viagem.veiculo_placa})
            </strong>
            {!compacto && (
              <>
                {' '}
                • Motorista: <strong>{viagem.motorista_nome}</strong>
              </>
            )}
          </div>
        </div>

        <Input
          label="Odômetro de Saída (Km Inicial) *"
          type="number"
          inputMode="numeric"
          className={cn(
            'min-h-11 text-base md:text-sm',
            compacto && 'min-h-13 text-xl font-bold md:text-xl',
          )}
          placeholder={kmReferencia ? `Último km: ${kmReferencia}` : 'Ex: 35000'}
          value={kmInicial}
          readOnly={salvando}
          onChange={(e: ChangeEvent<HTMLInputElement>) => setKmInicial(e.target.value)}
          min={0}
          max={KM_ODOMETRO_MAXIMO}
          required
        />

        <SituacaoFotoOdometro fase="SAIDA" foto={foto} disabled={salvando} />

        <SecaoMarcoGps
          gps={gps}
          disabled={salvando}
          excecaoFotoVinculada={Boolean(foto.pedido?.id)}
        />

        {foto.enviando && (
          <p role="status" className="mb-3 text-xs font-semibold text-primary">
            Enviando a foto... Em rede lenta isso pode levar alguns segundos.
          </p>
        )}

        <div
          className={
            compacto
              ? CLASSES_ACOES_FOLHA
              : 'mt-4 flex flex-col gap-2 md:mt-5 md:flex-row md:justify-end md:gap-3 [&>button]:min-h-11'
          }
        >
          {foto.enviando ? (
            <Button variant="ghost" type="button" onClick={foto.cancelarEnvio}>
              Cancelar envio
            </Button>
          ) : (
            <Button variant="ghost" type="button" onClick={onClose} disabled={salvando}>
              Voltar
            </Button>
          )}
          <Button
            type="submit"
            disabled={
              salvoOffline ||
              Boolean(jaNaFila) ||
              foto.consultando ||
              foto.validandoArquivo ||
              gps.bloqueadoPorEstado
            }
            aria-disabled={salvando || undefined}
            className="aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
          >
            {salvando
              ? foto.enviando
                ? 'Enviando foto...'
                : 'Iniciando...'
              : falhaAoSalvar
                ? 'Tentar novamente'
                : 'Confirmar Saída'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
