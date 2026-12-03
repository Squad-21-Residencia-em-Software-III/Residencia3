import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { recursoAtivo } from '../../config/recursosBackend';
import { useAuth } from '../../contexts/AuthContext';
import { ApiError, CODIGO_CANCELADO, mensagemDeErro } from '../../services/api/http';
import {
  dispensaAtivaDoMarco,
  marcoGpsApi,
  type AlvoMarcoGps,
  type EntradaMarcoGps,
  type EvidenciaMarcoGps,
  type PedidoDispensaGps,
  type PoliticaMarcoGps,
} from '../../services/api/marcoGpsApi';
import { PERFIS } from '../../types/usuario';
import type { Viagem } from '../../types/viagem';
import {
  capturarPosicaoOperacional,
  ehErroGpsOperacional,
  precisaoGpsBaixa,
  type FalhaGpsOperacional,
  type PosicaoGpsOperacional,
} from '../../utils/geolocalizacaoOperacional';

export type EtapaOperacionalModal = 'SAIDA' | 'CHEGADA' | 'ENTREGA' | 'FINAL';

export interface OpcoesUseMarcoGps {
  viagem: Pick<Viagem, 'id' | 'tipo_operacao'>;
  etapa: EtapaOperacionalModal;
  deslocamentoId?: number;
  habilitado?: boolean;
  /** Quando há pedido de dispensa de foto no mesmo marco (SAIDA ou FINAL), vincula o pedido combinado. */
  excecaoFotoId?: number;
}

function novaChaveMarco(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function montarAlvoMarcoGps(
  viagem: Pick<Viagem, 'id' | 'tipo_operacao'>,
  etapa: EtapaOperacionalModal,
  politica: PoliticaMarcoGps,
  deslocamentoExplicito?: number,
): AlvoMarcoGps | null {
  if (viagem.tipo_operacao === 'ADMINISTRATIVA') {
    if (etapa !== 'SAIDA' && etapa !== 'FINAL') return null;
    return {
      operacao: 'ADMINISTRATIVA',
      viagemId: viagem.id,
      etapa,
      versao: politica.versao,
    };
  }

  const deslocamentoId = deslocamentoExplicito ?? politica.deslocamentoId;
  if (etapa === 'SAIDA') {
    if (deslocamentoId === null) {
      return { operacao: 'SVO', ordemSaidaId: viagem.id, etapa: 'SAIDA', versao: null };
    }
    return {
      operacao: 'SVO',
      deslocamentoId,
      etapa: 'SAIDA',
      versao: politica.versao,
    };
  }

  if (deslocamentoId === null) return null;

  if (etapa === 'FINAL') {
    return {
      operacao: 'SVO',
      deslocamentoId,
      etapa: 'FINAL',
      versao: politica.versao,
    };
  }

  return {
    operacao: 'SVO',
    deslocamentoId,
    etapa,
    ordemId: viagem.id,
    versao: politica.versao,
  };
}

const CODIGOS_REGENERAR_MARCO = new Set([
  'GPS_OBRIGATORIO',
  'GPS_HORARIO_INVALIDO',
  'GPS_FORA_DO_PERIODO',
  'GPS_CAPTURA_REUTILIZADA',
  'GPS_DISPENSA_INVALIDA',
  'GPS_REGISTRO_ADMINISTRATIVO',
  'GPS_EMERGENCIA_INDISPONIVEL',
]);

function useAuthSeguro() {
  try {
    return useAuth();
  } catch {
    return null;
  }
}

/**
 * Gerencia política, captura pontual (5 s -> 15 s), dispensas independentes de GPS,
 * registro administrativo sem GPS do escritório e exceção emergencial nos modais operacionais.
 */
export function useMarcoGps({
  viagem,
  etapa,
  deslocamentoId,
  habilitado = true,
  excecaoFotoId,
}: OpcoesUseMarcoGps) {
  const auth = useAuthSeguro();
  const usuario = auth?.usuario ?? null;
  const versaoSessao = auth?.versaoSessao ?? 0;
  const viagemId = viagem.id;
  const tipoOperacao = viagem.tipo_operacao;
  const flagGpsAtiva = habilitado && recursoAtivo('gpsObrigatorio');
  const emergenciaPermitida = flagGpsAtiva && recursoAtivo('emergenciaGps');

  const ehMotorista =
    usuario?.perfil === PERFIS.MOTORISTA_FROTA || usuario?.perfil === PERFIS.MOTORISTA_SVO;
  const ehGestor =
    usuario?.perfil === PERFIS.ADMINISTRADOR ||
    usuario?.perfil === PERFIS.GESTOR_FROTA ||
    usuario?.perfil === PERFIS.GESTOR_SVO;

  const contexto = `${usuario?.id ?? ''}:${usuario?.perfil ?? ''}:${versaoSessao}:${tipoOperacao}:${viagemId}:${etapa}:${deslocamentoId ?? ''}`;
  const contextoRef = useRef(contexto);
  contextoRef.current = contexto;

  const [consultandoPolitica, setConsultandoPolitica] = useState(flagGpsAtiva);
  const [erroPolitica, setErroPolitica] = useState<string | null>(null);
  const [politica, setPolitica] = useState<PoliticaMarcoGps | null>(null);

  const [capturando, setCapturando] = useState(false);
  const [tentativaCaptura, setTentativaCaptura] = useState<1 | 2>(1);
  const [posicao, setPosicao] = useState<PosicaoGpsOperacional | null>(null);
  const [falhaGps, setFalhaGps] = useState<{
    codigo: FalhaGpsOperacional;
    mensagem: string;
  } | null>(null);

  const [dispensas, setDispensas] = useState<PedidoDispensaGps[]>([]);
  const [consultandoDispensas, setConsultandoDispensas] = useState(false);
  const [enviandoDispensa, setEnviandoDispensa] = useState(false);
  const [erroDispensa, setErroDispensa] = useState<string | null>(null);
  const [motivoDispensa, setMotivoDispensa] = useState('');

  const [motivoAdministrativo, setMotivoAdministrativo] = useState('');
  const [modoEmergencia, setModoEmergencia] = useState(false);
  const [motivoEmergencia, setMotivoEmergencia] = useState('');

  const politicaCtrlRef = useRef<AbortController | null>(null);
  const capturaCtrlRef = useRef<AbortController | null>(null);
  const dispensasCtrlRef = useRef<AbortController | null>(null);
  const tentativaCongeladaRef = useRef<{ chave: string; entrada: EntradaMarcoGps } | null>(null);

  const alvo = useMemo(
    () =>
      politica
        ? montarAlvoMarcoGps(
            { id: viagemId, tipo_operacao: tipoOperacao },
            etapa,
            politica,
            deslocamentoId,
          )
        : null,
    [deslocamentoId, etapa, politica, tipoOperacao, viagemId],
  );

  const exigido = flagGpsAtiva && politica?.gpsObrigatorio === true;
  const permitePedidoSemAutorizacao = alvo !== null && 'ordemSaidaId' in alvo;
  const dispensaAprovada = useMemo(
    () => dispensaAtivaDoMarco(dispensas, permitePedidoSemAutorizacao),
    [dispensas, permitePedidoSemAutorizacao],
  );
  const pedidoPendente = useMemo(
    () => dispensas.find((p) => p.status === 'PENDENTE' && !p.revogada) ?? null,
    [dispensas],
  );
  const ultimoPedidoRecusado = useMemo(
    () =>
      !dispensaAprovada && !pedidoPendente
        ? (dispensas.find((p) => p.status === 'RECUSADA') ?? null)
        : null,
    [dispensaAprovada, dispensas, pedidoPendente],
  );

  const cancelarOperacoesEmCurso = useCallback(() => {
    politicaCtrlRef.current?.abort();
    politicaCtrlRef.current = null;
    capturaCtrlRef.current?.abort();
    capturaCtrlRef.current = null;
    dispensasCtrlRef.current?.abort();
    dispensasCtrlRef.current = null;
  }, []);

  const consultarDispensas = useCallback(async (alvoConsulta: AlvoMarcoGps) => {
    dispensasCtrlRef.current?.abort();
    const ctrl = new AbortController();
    dispensasCtrlRef.current = ctrl;
    const ctx = contextoRef.current;
    setConsultandoDispensas(true);
    setErroDispensa(null);
    try {
      const lista = await marcoGpsApi.consultarDispensas(alvoConsulta, ctrl.signal);
      if (ctrl.signal.aborted || ctx !== contextoRef.current) return;
      setDispensas(lista);
    } catch (erro) {
      if (
        ctrl.signal.aborted ||
        ctx !== contextoRef.current ||
        (erro instanceof ApiError && erro.codigo === CODIGO_CANCELADO)
      ) {
        return;
      }
      setErroDispensa(mensagemDeErro(erro));
    } finally {
      if (ctx === contextoRef.current && !ctrl.signal.aborted) {
        setConsultandoDispensas(false);
      }
    }
  }, []);

  const capturarLocalizacao = useCallback(async () => {
    if (!ehMotorista || !flagGpsAtiva) return;
    capturaCtrlRef.current?.abort();
    const ctrl = new AbortController();
    capturaCtrlRef.current = ctrl;
    const ctx = contextoRef.current;

    tentativaCongeladaRef.current = null;
    setCapturando(true);
    setTentativaCaptura(1);
    setFalhaGps(null);
    setModoEmergencia(false);

    try {
      const obtida = await capturarPosicaoOperacional({
        signal: ctrl.signal,
        onTentativa: (numero) => {
          if (!ctrl.signal.aborted && ctx === contextoRef.current) {
            setTentativaCaptura(numero);
          }
        },
      });
      if (ctrl.signal.aborted || ctx !== contextoRef.current) return;
      setPosicao(obtida);
      setFalhaGps(null);
    } catch (erro) {
      if (ctrl.signal.aborted || ctx !== contextoRef.current) return;
      setPosicao(null);
      if (ehErroGpsOperacional(erro)) {
        if (erro.falha === 'CANCELADO') return;
        setFalhaGps({ codigo: erro.falha, mensagem: erro.message });
      } else {
        setFalhaGps({
          codigo: 'INDISPONIVEL',
          mensagem:
            'Não foi possível obter a localização agora. Tente novamente ou solicite dispensa.',
        });
      }
    } finally {
      if (ctx === contextoRef.current && !ctrl.signal.aborted) {
        setCapturando(false);
      }
    }
  }, [ehMotorista, flagGpsAtiva]);

  const consultarPolitica = useCallback(async () => {
    if (!flagGpsAtiva) {
      setConsultandoPolitica(false);
      setPolitica(null);
      setErroPolitica(null);
      return;
    }

    politicaCtrlRef.current?.abort();
    const ctrl = new AbortController();
    politicaCtrlRef.current = ctrl;
    const ctx = contextoRef.current;

    setConsultandoPolitica(true);
    setErroPolitica(null);
    try {
      const resultado = await marcoGpsApi.consultarPolitica(tipoOperacao, viagemId, ctrl.signal);
      if (ctrl.signal.aborted || ctx !== contextoRef.current) return;
      setPolitica(resultado);
      setErroPolitica(null);

      if (resultado.gpsObrigatorio && ehMotorista) {
        const alvoResolvido = montarAlvoMarcoGps(
          { id: viagemId, tipo_operacao: tipoOperacao },
          etapa,
          resultado,
          deslocamentoId,
        );
        if (alvoResolvido) void consultarDispensas(alvoResolvido);
        void capturarLocalizacao();
      }
    } catch (erro) {
      if (
        ctrl.signal.aborted ||
        ctx !== contextoRef.current ||
        (erro instanceof ApiError && erro.codigo === CODIGO_CANCELADO)
      ) {
        return;
      }
      setPolitica(null);
      setErroPolitica(mensagemDeErro(erro));
    } finally {
      if (ctx === contextoRef.current && !ctrl.signal.aborted) {
        setConsultandoPolitica(false);
      }
    }
  }, [
    capturarLocalizacao,
    consultarDispensas,
    deslocamentoId,
    ehMotorista,
    etapa,
    flagGpsAtiva,
    tipoOperacao,
    viagemId,
  ]);

  // Reinicia completamente ao trocar sessão/conta/viagem/etapa e cancela capturas ao desmontar.
  useEffect(() => {
    tentativaCongeladaRef.current = null;
    setPosicao(null);
    setFalhaGps(null);
    setDispensas([]);
    setErroDispensa(null);
    setMotivoDispensa('');
    setMotivoAdministrativo('');
    setModoEmergencia(false);
    setMotivoEmergencia('');
    void consultarPolitica();
    return () => {
      cancelarOperacoesEmCurso();
    };
  }, [cancelarOperacoesEmCurso, consultarPolitica, contexto]);

  const solicitarDispensa = useCallback(async () => {
    if (!alvo || !ehMotorista || enviandoDispensa) return;
    const texto = motivoDispensa.trim();
    if (texto.length < 3) {
      setErroDispensa('Informe o motivo da dispensa de GPS (mínimo de 3 caracteres).');
      return;
    }
    setEnviandoDispensa(true);
    setErroDispensa(null);
    try {
      const podeVincularFoto = etapa === 'SAIDA' || etapa === 'FINAL';
      const criado = await marcoGpsApi.solicitarDispensa(alvo, texto, {
        ...(podeVincularFoto && excecaoFotoId ? { excecaoFotoId } : {}),
      });
      setDispensas((anterior) => [criado, ...anterior.filter((p) => p.id !== criado.id)]);
      setMotivoDispensa('');
    } catch (erro) {
      setErroDispensa(mensagemDeErro(erro));
    } finally {
      setEnviandoDispensa(false);
    }
  }, [alvo, ehMotorista, enviandoDispensa, etapa, excecaoFotoId, motivoDispensa]);

  const atualizarDispensas = useCallback(() => {
    if (alvo) void consultarDispensas(alvo);
  }, [alvo, consultarDispensas]);

  const alterarMotivoAdministrativo = useCallback((valor: string) => {
    tentativaCongeladaRef.current = null;
    setMotivoAdministrativo(valor);
  }, []);

  const alterarMotivoEmergencia = useCallback((valor: string) => {
    tentativaCongeladaRef.current = null;
    setMotivoEmergencia(valor);
  }, []);

  const ativarModoEmergencia = useCallback(
    (ativo: boolean) => {
      if (!emergenciaPermitida) return;
      tentativaCongeladaRef.current = null;
      setModoEmergencia(ativo);
    },
    [emergenciaPermitida],
  );

  const validarProntoParaEnvio = useCallback((): string | null => {
    if (!flagGpsAtiva) return null;
    if (consultandoPolitica) return 'Aguarde a verificação dos requisitos de localização.';
    if (erroPolitica) {
      return 'Não foi possível verificar os requisitos de GPS. Atualize antes de confirmar.';
    }
    if (!exigido) return null;

    if (ehGestor) {
      if (!motivoAdministrativo.trim()) {
        return 'Informe a justificativa do registro administrativo para continuar.';
      }
      return null;
    }

    if (capturando) return 'Aguarde a conclusão da leitura de localização.';
    if (posicao) return null;
    if (dispensaAprovada) return null;
    if (emergenciaPermitida && modoEmergencia) {
      if (motivoEmergencia.trim().length < 5) {
        return 'Informe o motivo obrigatório da exceção emergencial (ao menos 5 caracteres).';
      }
      return null;
    }

    return 'Capture a localização GPS ou aguarde uma dispensa aprovada para confirmar esta ação.';
  }, [
    capturando,
    consultandoPolitica,
    dispensaAprovada,
    ehGestor,
    emergenciaPermitida,
    erroPolitica,
    exigido,
    flagGpsAtiva,
    modoEmergencia,
    motivoAdministrativo,
    motivoEmergencia,
    posicao,
  ]);

  /**
   * Constrói (ou reutiliza em caso de retry ambíguo) o objeto `marco_gps` pronto para a API.
   * Retorna `undefined` quando o GPS não é exigido pela flag/política.
   */
  const obterMarcoParaEnvio = useCallback((): EntradaMarcoGps | undefined => {
    if (!exigido || !politica) return undefined;

    if (tentativaCongeladaRef.current) {
      return tentativaCongeladaRef.current.entrada;
    }

    let evidencia: EvidenciaMarcoGps;
    if (ehGestor) {
      evidencia = {
        origem: 'REGISTRO_ADMINISTRATIVO',
        motivo: motivoAdministrativo.trim(),
      };
    } else if (posicao) {
      evidencia = { origem: 'GPS', gps: posicao };
    } else if (dispensaAprovada) {
      evidencia =
        dispensaAprovada.autorizacaoId !== null
          ? { origem: 'DISPENSA', autorizacaoId: dispensaAprovada.autorizacaoId }
          : { origem: 'DISPENSA', pedidoId: dispensaAprovada.id };
    } else if (emergenciaPermitida && modoEmergencia) {
      evidencia = { origem: 'EMERGENCIA', motivo: motivoEmergencia.trim() };
    } else {
      throw new Error('Evidência de localização GPS indisponível para o marco.');
    }

    const chave = novaChaveMarco();
    const deslocamentoAlvo = deslocamentoId ?? politica.deslocamentoId ?? undefined;
    const entrada: EntradaMarcoGps = {
      chave,
      versao: politica.versao,
      ...(viagem.tipo_operacao === 'SVO' && deslocamentoAlvo
        ? { deslocamentoId: deslocamentoAlvo }
        : {}),
      evidencia,
    };
    tentativaCongeladaRef.current = { chave, entrada };
    return entrada;
  }, [
    deslocamentoId,
    dispensaAprovada,
    ehGestor,
    emergenciaPermitida,
    exigido,
    modoEmergencia,
    motivoAdministrativo,
    motivoEmergencia,
    politica,
    posicao,
    viagem.tipo_operacao,
  ]);

  /**
   * Em falha ambígua (5xx/rede/timeout), mantém `tentativaCongeladaRef` intacta para retry idempotente.
   * Em erro definitivo de validação GPS (400/422), libera a chave e recarrega política/dispensas.
   */
  const tratarErroTransicao = useCallback(
    (erro: unknown) => {
      if (!(erro instanceof ApiError)) return;
      const definitivo =
        erro.status === 400 ||
        erro.status === 422 ||
        (erro.codigo !== undefined && CODIGOS_REGENERAR_MARCO.has(erro.codigo));
      if (definitivo) {
        tentativaCongeladaRef.current = null;
        if (erro.codigo === 'GPS_DISPENSA_INVALIDA' && alvo) {
          void consultarDispensas(alvo);
        }
        if (erro.codigo === 'GPS_OBRIGATORIO' || erro.codigo === 'GPS_MARCO_CONFLITO') {
          void consultarPolitica();
        }
      }
    },
    [alvo, consultarDispensas, consultarPolitica],
  );

  const baixaPrecisao = posicao !== null && precisaoGpsBaixa(posicao);
  const prontoParaConfirmar = validarProntoParaEnvio() === null;

  return {
    ativo: flagGpsAtiva,
    exigido,
    ehMotorista,
    ehGestor,
    emergenciaPermitida,
    politica,
    alvo,
    consultandoPolitica,
    erroPolitica,
    consultarPolitica,
    capturando,
    tentativaCaptura,
    posicao,
    baixaPrecisao,
    falhaGps,
    capturarLocalizacao,
    dispensas,
    dispensaAprovada,
    pedidoPendente,
    ultimoPedidoRecusado,
    consultandoDispensas,
    enviandoDispensa,
    erroDispensa,
    motivoDispensa,
    setMotivoDispensa,
    solicitarDispensa,
    atualizarDispensas,
    motivoAdministrativo,
    alterarMotivoAdministrativo,
    modoEmergencia,
    ativarModoEmergencia,
    motivoEmergencia,
    alterarMotivoEmergencia,
    prontoParaConfirmar,
    validarProntoParaEnvio,
    obterMarcoParaEnvio,
    tratarErroTransicao,
  };
}

export type EstadoMarcoGps = ReturnType<typeof useMarcoGps>;
