import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { recursoAtivo } from '../../config/recursosBackend';
import { useAuth } from '../../contexts/AuthContext';
import { ApiError, CODIGO_CANCELADO, mensagemDeErro, tokenStorage } from '../../services/api/http';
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
import {
  lerPoliticaSessaoCache,
  salvarPoliticaSessaoCache,
} from '../../services/offline/filaOfflineDb';
import { reconciliarOperacaoGps } from './reconciliarOperacaoGps';

export type EtapaOperacionalModal = 'SAIDA' | 'CHEGADA' | 'ENTREGA' | 'FINAL';

export interface ContextoReconciliacaoOperacao {
  operacao: Viagem['tipo_operacao'];
  registroId: number;
  etapa: EtapaOperacionalModal;
  versao: number | null;
  deslocamentoId: number | null;
}

export interface EstadoReconciliacaoOperacao extends ContextoReconciliacaoOperacao {
  status: 'CONCLUIDO' | 'PENDENTE' | 'INDETERMINADO' | 'OBSOLETO';
  registroAtual?: Viagem;
}

export interface OpcoesUseMarcoGps {
  viagem: Pick<Viagem, 'id' | 'tipo_operacao'>;
  registro?: Viagem;
  etapa: EtapaOperacionalModal;
  deslocamentoId?: number;
  habilitado?: boolean;
  /** Quando há pedido de dispensa de foto no mesmo marco (SAIDA ou FINAL), vincula o pedido combinado. */
  excecaoFotoId?: number;
  /** Consulta o estado operacional canônico quando o resultado do envio é incerto. */
  onReconciliarOperacao?: (
    contexto: ContextoReconciliacaoOperacao,
    signal: AbortSignal,
  ) => EstadoReconciliacaoOperacao | Promise<EstadoReconciliacaoOperacao>;
}

export interface EstadoConflitoMarco {
  reconciliando: boolean;
  encerrado: boolean;
  mensagem: string;
  reenvioIndeterminado?: boolean;
}

const MAX_TIMEOUT_MS = 2_147_483_000;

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
  'GPS_DISPENSA_INVALIDA',
  'GPS_REGISTRO_ADMINISTRATIVO',
  'GPS_EMERGENCIA_INDISPONIVEL',
]);

function ehErroAutorizacao(erro: unknown): boolean {
  return erro instanceof ApiError && (erro.status === 401 || erro.status === 403);
}

function ehFalhaIncerta(erro: unknown): boolean {
  return (
    !(erro instanceof ApiError) || erro.status === 0 || erro.status === 408 || erro.status >= 500
  );
}

function useAuthSeguro() {
  try {
    return useAuth();
  } catch {
    return null;
  }
}

/**
 * Gerencia política, captura pontual (5 s -> 15 s), dispensas independentes de GPS,
 * registro administrativo sem GPS do escritório, recuperação de conflito 409 e exceção emergencial.
 */
export function useMarcoGps({
  viagem,
  registro,
  etapa,
  deslocamentoId,
  habilitado = true,
  excecaoFotoId,
  onReconciliarOperacao,
}: OpcoesUseMarcoGps) {
  const auth = useAuthSeguro();
  const usuario = auth?.usuario ?? null;
  const versaoSessao = auth?.versaoSessao ?? 0;
  const geracaoSessao = auth?.geracaoSessao ?? null;
  const [revisaoToken, setRevisaoToken] = useState(() => tokenStorage.revisao());

  useEffect(() => {
    return tokenStorage.aoMudar(() => {
      setRevisaoToken(tokenStorage.revisao());
    });
  }, []);

  const viagemId = viagem.id;
  const tipoOperacao = viagem.tipo_operacao;
  const flagGpsAtiva = habilitado && recursoAtivo('gpsObrigatorio');
  const consultarContextoFila = habilitado && recursoAtivo('filaOffline');
  const emergenciaPermitida = flagGpsAtiva && recursoAtivo('emergenciaGps');

  const ehMotorista =
    usuario?.perfil === PERFIS.MOTORISTA_FROTA || usuario?.perfil === PERFIS.MOTORISTA_SVO;
  const ehGestor =
    usuario?.perfil === PERFIS.ADMINISTRADOR ||
    usuario?.perfil === PERFIS.GESTOR_FROTA ||
    usuario?.perfil === PERFIS.GESTOR_SVO;

  const contexto = `${usuario?.id ?? ''}:${usuario?.perfil ?? ''}:${versaoSessao}:${revisaoToken}:${tipoOperacao}:${viagemId}:${etapa}:${deslocamentoId ?? ''}`;
  const contextoRef = useRef(contexto);
  contextoRef.current = contexto;
  const geracaoRef = useRef(0);
  const onReconciliarRef = useRef(onReconciliarOperacao);
  onReconciliarRef.current = onReconciliarOperacao;

  const [consultandoPolitica, setConsultandoPolitica] = useState(flagGpsAtiva);
  const [erroPolitica, setErroPolitica] = useState<string | null>(null);
  const [politica, setPolitica] = useState<PoliticaMarcoGps | null>(null);
  const [acessoRevogado, setAcessoRevogado] = useState(false);
  const [conflitoMarco, setConflitoMarco] = useState<EstadoConflitoMarco | null>(null);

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
  const [revalidacaoDispensaPendente, setRevalidacaoDispensaPendente] = useState(false);
  const [motivoDispensa, setMotivoDispensa] = useState('');
  const [instanteRelogio, setInstanteRelogio] = useState(() => Date.now());

  const [motivoAdministrativo, setMotivoAdministrativo] = useState('');
  const [modoEmergencia, setModoEmergencia] = useState(false);
  const [motivoEmergencia, setMotivoEmergencia] = useState('');

  const politicaCtrlRef = useRef<AbortController | null>(null);
  const capturaCtrlRef = useRef<AbortController | null>(null);
  const dispensasCtrlRef = useRef<AbortController | null>(null);
  const solicitarDispensaCtrlRef = useRef<AbortController | null>(null);
  const operacaoPoliticaIdRef = useRef(0);
  const operacaoCapturaIdRef = useRef(0);
  const operacaoDispensasIdRef = useRef(0);
  const operacaoSolicitarDispensaIdRef = useRef(0);
  const reconciliacaoCtrlRef = useRef<AbortController | null>(null);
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

  const contextoReconciliacao = useMemo<ContextoReconciliacaoOperacao>(
    () => ({
      operacao: tipoOperacao,
      registroId: viagemId,
      etapa,
      versao: politica?.versao ?? null,
      deslocamentoId: deslocamentoId ?? politica?.deslocamentoId ?? null,
    }),
    [deslocamentoId, etapa, politica?.deslocamentoId, politica?.versao, tipoOperacao, viagemId],
  );

  const exigido = flagGpsAtiva && !acessoRevogado && politica?.gpsObrigatorio === true;
  const permitePedidoSemAutorizacao = alvo !== null && 'ordemSaidaId' in alvo;
  const dispensaAprovada = useMemo(
    () => dispensaAtivaDoMarco(dispensas, permitePedidoSemAutorizacao, instanteRelogio),
    [dispensas, instanteRelogio, permitePedidoSemAutorizacao],
  );
  const dispensaExpirada = useMemo(
    () =>
      !dispensaAprovada
        ? (dispensas.find(
            (p) =>
              p.status === 'APROVADA' &&
              !p.revogada &&
              p.expiraEm !== null &&
              Date.parse(p.expiraEm) <= instanteRelogio,
          ) ?? null)
        : null,
    [dispensaAprovada, dispensas, instanteRelogio],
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

  // Atualiza a validade automaticamente no instante exato de vencimento da dispensa aprovada.
  useEffect(() => {
    const expiraIso = dispensaAprovada?.expiraEm;
    if (!expiraIso) return;
    const expiraMs = Date.parse(expiraIso);
    if (!Number.isFinite(expiraMs)) return;
    const restante = expiraMs - Date.now();
    if (restante <= 0) {
      setInstanteRelogio(Date.now());
      return;
    }
    const atraso = Math.min(restante + 25, MAX_TIMEOUT_MS);
    const timer = window.setTimeout(() => {
      setInstanteRelogio(Date.now());
    }, atraso);
    return () => {
      window.clearTimeout(timer);
    };
  }, [dispensaAprovada?.id, dispensaAprovada?.expiraEm, instanteRelogio]);

  // Revalida o relógio ao retomar o PWA (visibilidade ou foco) para não exibir dispensa vencida.
  useEffect(() => {
    if (!flagGpsAtiva) return;
    const atualizarRelogio = () => {
      if (document.visibilityState === 'visible') {
        setInstanteRelogio(Date.now());
      }
    };
    const aoFocar = () => setInstanteRelogio(Date.now());
    document.addEventListener('visibilitychange', atualizarRelogio);
    window.addEventListener('focus', aoFocar);
    return () => {
      document.removeEventListener('visibilitychange', atualizarRelogio);
      window.removeEventListener('focus', aoFocar);
    };
  }, [flagGpsAtiva]);

  const cancelarOperacoesEmCurso = useCallback(() => {
    politicaCtrlRef.current?.abort();
    politicaCtrlRef.current = null;
    capturaCtrlRef.current?.abort();
    capturaCtrlRef.current = null;
    dispensasCtrlRef.current?.abort();
    dispensasCtrlRef.current = null;
    solicitarDispensaCtrlRef.current?.abort();
    solicitarDispensaCtrlRef.current = null;
    reconciliacaoCtrlRef.current?.abort();
    reconciliacaoCtrlRef.current = null;
  }, []);

  const perderAutorizacao = useCallback(
    (erro: unknown) => {
      geracaoRef.current += 1;
      cancelarOperacoesEmCurso();
      tentativaCongeladaRef.current = null;
      setAcessoRevogado(true);
      setConflitoMarco(null);
      setConsultandoPolitica(false);
      setConsultandoDispensas(false);
      setEnviandoDispensa(false);
      setCapturando(false);
      setPolitica(null);
      setPosicao(null);
      setFalhaGps(null);
      setDispensas([]);
      setErroDispensa(null);
      setRevalidacaoDispensaPendente(false);
      setMotivoDispensa('');
      setMotivoAdministrativo('');
      setModoEmergencia(false);
      setMotivoEmergencia('');
      setErroPolitica(mensagemDeErro(erro));
    },
    [cancelarOperacoesEmCurso],
  );

  const consultarDispensas = useCallback(
    async (alvoConsulta: AlvoMarcoGps) => {
      dispensasCtrlRef.current?.abort();
      const ctrl = new AbortController();
      dispensasCtrlRef.current = ctrl;
      const ctx = contextoRef.current;
      const gen = geracaoRef.current;
      const opId = ++operacaoDispensasIdRef.current;

      setConsultandoDispensas(true);
      setErroDispensa(null);
      try {
        const lista = await marcoGpsApi.consultarDispensas(alvoConsulta, ctrl.signal);
        if (
          ctrl.signal.aborted ||
          ctx !== contextoRef.current ||
          gen !== geracaoRef.current ||
          opId !== operacaoDispensasIdRef.current
        ) {
          return;
        }
        setInstanteRelogio(Date.now());
        setDispensas(lista);
        setRevalidacaoDispensaPendente(false);
      } catch (erro) {
        if (
          ctrl.signal.aborted ||
          ctx !== contextoRef.current ||
          gen !== geracaoRef.current ||
          opId !== operacaoDispensasIdRef.current ||
          (erro instanceof ApiError && erro.codigo === CODIGO_CANCELADO)
        ) {
          return;
        }
        if (ehErroAutorizacao(erro)) {
          perderAutorizacao(erro);
          return;
        }
        setErroDispensa(mensagemDeErro(erro));
      } finally {
        if (
          !ctrl.signal.aborted &&
          ctx === contextoRef.current &&
          gen === geracaoRef.current &&
          opId === operacaoDispensasIdRef.current
        ) {
          setConsultandoDispensas(false);
        }
      }
    },
    [perderAutorizacao],
  );

  const capturarLocalizacao = useCallback(async () => {
    if (!ehMotorista || !flagGpsAtiva || acessoRevogado) return;
    capturaCtrlRef.current?.abort();
    const ctrl = new AbortController();
    capturaCtrlRef.current = ctrl;
    const ctx = contextoRef.current;
    const gen = geracaoRef.current;
    const opId = ++operacaoCapturaIdRef.current;

    tentativaCongeladaRef.current = null;
    setCapturando(true);
    setTentativaCaptura(1);
    setFalhaGps(null);
    setModoEmergencia(false);

    try {
      const obtida = await capturarPosicaoOperacional({
        signal: ctrl.signal,
        onTentativa: (numero) => {
          if (
            !ctrl.signal.aborted &&
            ctx === contextoRef.current &&
            gen === geracaoRef.current &&
            opId === operacaoCapturaIdRef.current
          ) {
            setTentativaCaptura(numero);
          }
        },
      });
      if (
        ctrl.signal.aborted ||
        ctx !== contextoRef.current ||
        gen !== geracaoRef.current ||
        opId !== operacaoCapturaIdRef.current
      ) {
        return;
      }
      setPosicao(obtida);
      setFalhaGps(null);
    } catch (erro) {
      if (
        ctrl.signal.aborted ||
        ctx !== contextoRef.current ||
        gen !== geracaoRef.current ||
        opId !== operacaoCapturaIdRef.current
      ) {
        return;
      }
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
      if (
        !ctrl.signal.aborted &&
        ctx === contextoRef.current &&
        gen === geracaoRef.current &&
        opId === operacaoCapturaIdRef.current
      ) {
        setCapturando(false);
      }
    }
  }, [acessoRevogado, ehMotorista, flagGpsAtiva]);

  const consultarPolitica = useCallback(
    async (opcoes?: { reconciliandoConflito?: boolean }) => {
      if (!flagGpsAtiva && !consultarContextoFila) {
        setConsultandoPolitica(false);
        setPolitica(null);
        setErroPolitica(null);
        return;
      }

      politicaCtrlRef.current?.abort();
      const ctrl = new AbortController();
      politicaCtrlRef.current = ctrl;
      const ctx = contextoRef.current;
      const gen = geracaoRef.current;
      const opId = ++operacaoPoliticaIdRef.current;
      const reconciliandoConflito = opcoes?.reconciliandoConflito === true;

      setConsultandoPolitica(true);
      setErroPolitica(null);
      if (!reconciliandoConflito) {
        setAcessoRevogado(false);
        setConflitoMarco(null);
      }

      try {
        const resultado = await marcoGpsApi.consultarPolitica(tipoOperacao, viagemId, ctrl.signal);
        if (
          ctrl.signal.aborted ||
          ctx !== contextoRef.current ||
          gen !== geracaoRef.current ||
          opId !== operacaoPoliticaIdRef.current
        ) {
          return;
        }
        setPolitica(resultado);
        setErroPolitica(null);
        setInstanteRelogio(Date.now());
        if (usuario?.id && recursoAtivo('filaOffline') && auth?.sessaoFilaVigente?.()) {
          void salvarPoliticaSessaoCache(usuario.id, tipoOperacao, viagemId, resultado, {
            perfil: usuario.perfil,
            geracaoSessao,
            autorizado: auth.sessaoFilaVigente,
          }).catch(() => undefined);
        }

        if (
          tipoOperacao === 'SVO' &&
          deslocamentoId !== undefined &&
          resultado.deslocamentoId !== deslocamentoId
        ) {
          tentativaCongeladaRef.current = null;
          setPosicao(null);
          setFalhaGps(null);
          setDispensas([]);
          setRevalidacaoDispensaPendente(false);
          setConflitoMarco({
            reconciliando: false,
            encerrado: true,
            mensagem: `O deslocamento desta ação mudou no servidor (agora #${resultado.deslocamentoId ?? 'indisponível'}). Feche este modal e abra uma nova ação para o deslocamento atual.`,
          });
          void Promise.resolve(
            onReconciliarRef.current?.(contextoReconciliacao, ctrl.signal),
          ).catch(() => undefined);
          return;
        }

        if (reconciliandoConflito) {
          // Só descarta a intenção incompatível após reconciliar a política canônica do servidor.
          tentativaCongeladaRef.current = null;
          setPosicao(null);
          setDispensas([]);
          setRevalidacaoDispensaPendente(false);
          void Promise.resolve(
            onReconciliarRef.current?.(contextoReconciliacao, ctrl.signal),
          ).catch(() => undefined);

          const acaoEncerrada =
            tipoOperacao === 'SVO' &&
            etapa === 'SAIDA' &&
            resultado.saidaFisicaRegistrada &&
            deslocamentoId === undefined &&
            resultado.deslocamentoId !== null;

          if (acaoEncerrada) {
            setConflitoMarco({
              reconciliando: false,
              encerrado: true,
              mensagem:
                'A saída física deste deslocamento já foi registrada no servidor. Feche o modal e atualize a tela.',
            });
            return;
          }

          if (!resultado.gpsObrigatorio) {
            setConflitoMarco({
              reconciliando: false,
              encerrado: false,
              mensagem:
                'Os dados oficiais da operação foram atualizados no servidor. Revise e confirme novamente.',
            });
            return;
          }

          const descricaoVersao =
            resultado.versao !== null
              ? `versão ${resultado.versao}`
              : resultado.deslocamentoId !== null
                ? `deslocamento #${resultado.deslocamentoId}`
                : 'contexto atual';
          setConflitoMarco({
            reconciliando: false,
            encerrado: false,
            mensagem: `O contexto operacional foi atualizado no servidor (${descricaoVersao}). Confira os dados e confirme novamente.`,
          });

          if (ehMotorista) {
            const alvoResolvido = montarAlvoMarcoGps(
              { id: viagemId, tipo_operacao: tipoOperacao },
              etapa,
              resultado,
              deslocamentoId,
            );
            if (alvoResolvido) void consultarDispensas(alvoResolvido);
            void capturarLocalizacao();
          }
          return;
        }

        if (flagGpsAtiva && resultado.gpsObrigatorio && ehMotorista) {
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
          gen !== geracaoRef.current ||
          opId !== operacaoPoliticaIdRef.current ||
          (erro instanceof ApiError && erro.codigo === CODIGO_CANCELADO)
        ) {
          return;
        }
        if (ehErroAutorizacao(erro)) {
          perderAutorizacao(erro);
          return;
        }
        const semConexao =
          !reconciliandoConflito &&
          usuario?.id !== undefined &&
          ((erro instanceof ApiError && erro.status === 0) ||
            (typeof navigator !== 'undefined' && !navigator.onLine));
        if (semConexao && recursoAtivo('filaOffline')) {
          const emCache = auth?.sessaoFilaVigente?.()
            ? await lerPoliticaSessaoCache(usuario.id, tipoOperacao, viagemId, Date.now(), {
                perfil: usuario.perfil,
                geracaoSessao,
              })
            : null;
          if (
            ctrl.signal.aborted ||
            ctx !== contextoRef.current ||
            gen !== geracaoRef.current ||
            opId !== operacaoPoliticaIdRef.current
          ) {
            return;
          }
          if (emCache && auth?.sessaoFilaVigente?.()) {
            setPolitica(emCache);
            setErroPolitica(null);
            setInstanteRelogio(Date.now());
            if (flagGpsAtiva && emCache.gpsObrigatorio && ehMotorista) {
              void capturarLocalizacao();
            }
            return;
          }
        }
        setPolitica(null);
        if (reconciliandoConflito) {
          const encerradoNoServidor =
            erro instanceof ApiError &&
            (erro.status === 404 || erro.status === 409 || erro.status === 422);
          if (encerradoNoServidor) {
            tentativaCongeladaRef.current = null;
            setDispensas([]);
            setConflitoMarco({
              reconciliando: false,
              encerrado: true,
              mensagem: mensagemDeErro(erro),
            });
            void Promise.resolve(
              onReconciliarRef.current?.(contextoReconciliacao, ctrl.signal),
            ).catch(() => undefined);
            return;
          }
          setConflitoMarco({
            reconciliando: false,
            encerrado: false,
            mensagem:
              'Não foi possível reconciliar a versão atual no servidor. Consulte novamente antes de tentar enviar.',
          });
        }
        setErroPolitica(mensagemDeErro(erro));
      } finally {
        if (
          !ctrl.signal.aborted &&
          ctx === contextoRef.current &&
          gen === geracaoRef.current &&
          opId === operacaoPoliticaIdRef.current
        ) {
          setConsultandoPolitica(false);
        }
      }
    },
    [
      capturarLocalizacao,
      consultarDispensas,
      deslocamentoId,
      ehMotorista,
      etapa,
      flagGpsAtiva,
      perderAutorizacao,
      politica,
      posicao,
      tipoOperacao,
      viagemId,
    ],
  );

  // Reinicia completamente ao trocar sessão/conta/viagem/etapa e cancela operações ao desmontar.
  useEffect(() => {
    geracaoRef.current += 1;
    cancelarOperacoesEmCurso();
    tentativaCongeladaRef.current = null;
    setAcessoRevogado(false);
    setConflitoMarco(null);
    setPolitica(null);
    setErroPolitica(null);
    setCapturando(false);
    setPosicao(null);
    setFalhaGps(null);
    setDispensas([]);
    setConsultandoDispensas(false);
    setEnviandoDispensa(false);
    setErroDispensa(null);
    setRevalidacaoDispensaPendente(false);
    setMotivoDispensa('');
    setMotivoAdministrativo('');
    setModoEmergencia(false);
    setMotivoEmergencia('');
    setInstanteRelogio(Date.now());
    void consultarPolitica();
    return () => {
      geracaoRef.current += 1;
      cancelarOperacoesEmCurso();
    };
    // `consultarPolitica` usa `posicao` apenas na reconciliação de conflito; o reset de contexto não depende de `posicao`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cancelarOperacoesEmCurso, contexto, flagGpsAtiva, consultarContextoFila]);

  const solicitarDispensa = useCallback(async () => {
    if (!alvo || !ehMotorista || enviandoDispensa || acessoRevogado) return;
    const texto = motivoDispensa.trim();
    if (texto.length < 3) {
      setErroDispensa('Informe o motivo da dispensa de GPS (mínimo de 3 caracteres).');
      return;
    }

    solicitarDispensaCtrlRef.current?.abort();
    const ctrl = new AbortController();
    solicitarDispensaCtrlRef.current = ctrl;
    const ctx = contextoRef.current;
    const gen = geracaoRef.current;
    const opId = ++operacaoSolicitarDispensaIdRef.current;
    const alvoCaptura = alvo;

    setEnviandoDispensa(true);
    setErroDispensa(null);
    try {
      const podeVincularFoto = etapa === 'SAIDA' || etapa === 'FINAL';
      const criado = await marcoGpsApi.solicitarDispensa(alvoCaptura, texto, {
        ...(podeVincularFoto && excecaoFotoId ? { excecaoFotoId } : {}),
        signal: ctrl.signal,
      });
      if (
        ctrl.signal.aborted ||
        ctx !== contextoRef.current ||
        gen !== geracaoRef.current ||
        opId !== operacaoSolicitarDispensaIdRef.current
      ) {
        return;
      }
      setInstanteRelogio(Date.now());
      setDispensas((anterior) => [criado, ...anterior.filter((p) => p.id !== criado.id)]);
      setMotivoDispensa('');
      setRevalidacaoDispensaPendente(false);
    } catch (erro) {
      if (
        ctrl.signal.aborted ||
        ctx !== contextoRef.current ||
        gen !== geracaoRef.current ||
        opId !== operacaoSolicitarDispensaIdRef.current ||
        (erro instanceof ApiError && erro.codigo === CODIGO_CANCELADO)
      ) {
        return;
      }
      if (ehErroAutorizacao(erro)) {
        perderAutorizacao(erro);
        return;
      }
      if (ehFalhaIncerta(erro)) {
        setRevalidacaoDispensaPendente(true);
        setErroDispensa(
          `${mensagemDeErro(erro)} Atualize o status da dispensa antes de reenviar para confirmar se o servidor já registrou o pedido.`,
        );
      } else {
        setErroDispensa(mensagemDeErro(erro));
      }
    } finally {
      if (
        !ctrl.signal.aborted &&
        ctx === contextoRef.current &&
        gen === geracaoRef.current &&
        opId === operacaoSolicitarDispensaIdRef.current
      ) {
        setEnviandoDispensa(false);
      }
    }
  }, [
    acessoRevogado,
    alvo,
    ehMotorista,
    enviandoDispensa,
    etapa,
    excecaoFotoId,
    motivoDispensa,
    perderAutorizacao,
  ]);

  const atualizarDispensas = useCallback(() => {
    if (alvo && !acessoRevogado) void consultarDispensas(alvo);
  }, [acessoRevogado, alvo, consultarDispensas]);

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
      if (!emergenciaPermitida || acessoRevogado) return;
      tentativaCongeladaRef.current = null;
      setModoEmergencia(ativo);
    },
    [acessoRevogado, emergenciaPermitida],
  );

  const validarProntoParaEnvio = useCallback((): string | null => {
    if (!flagGpsAtiva) return null;
    if (acessoRevogado) {
      return 'Sua autorização para este registro foi encerrada. Atualize a sessão antes de continuar.';
    }
    if (conflitoMarco?.reconciliando) {
      return 'Aguarde a atualização dos dados oficiais da operação no servidor.';
    }
    if (conflitoMarco?.encerrado) {
      return conflitoMarco.mensagem;
    }
    if (
      tipoOperacao === 'SVO' &&
      deslocamentoId !== undefined &&
      politica?.deslocamentoId !== deslocamentoId
    ) {
      return 'O deslocamento mudou. Feche este modal e abra uma nova ação para o deslocamento atual.';
    }
    if (consultandoPolitica) return 'Aguarde a verificação dos requisitos de localização.';
    if (erroPolitica) {
      return 'Não foi possível verificar os requisitos de GPS. Atualize antes de confirmar.';
    }
    if (!exigido) return null;

    // Se já há tentativa congelada por falha ambígua anterior, preserva o retry idempotente.
    if (tentativaCongeladaRef.current) return null;

    if (ehGestor) {
      if (!motivoAdministrativo.trim()) {
        return 'Informe a justificativa do registro administrativo para continuar.';
      }
      return null;
    }

    if (capturando) return 'Aguarde a conclusão da leitura de localização.';
    if (posicao) return null;

    // Reavalia validade da dispensa no instante exato da nova ação.
    const agora = Date.now();
    const dispensaValidaAgora = dispensaAtivaDoMarco(dispensas, permitePedidoSemAutorizacao, agora);
    if (dispensaValidaAgora) return null;
    if (dispensaAprovada && !dispensaValidaAgora) {
      setInstanteRelogio(agora);
      return 'A dispensa de GPS expirou. Capture a localização ou solicite uma nova dispensa.';
    }

    if (emergenciaPermitida && modoEmergencia) {
      if (motivoEmergencia.trim().length < 5) {
        return 'Informe o motivo obrigatório da exceção emergencial (ao menos 5 caracteres).';
      }
      return null;
    }

    return 'Capture a localização GPS ou aguarde uma dispensa aprovada para confirmar esta ação.';
  }, [
    acessoRevogado,
    capturando,
    conflitoMarco,
    consultandoPolitica,
    dispensaAprovada,
    dispensas,
    ehGestor,
    emergenciaPermitida,
    erroPolitica,
    exigido,
    flagGpsAtiva,
    modoEmergencia,
    motivoAdministrativo,
    motivoEmergencia,
    permitePedidoSemAutorizacao,
    deslocamentoId,
    politica,
    posicao,
    tipoOperacao,
  ]);

  /**
   * Constrói (ou reutiliza em caso de retry ambíguo) o objeto `marco_gps` pronto para a API.
   * Retorna `undefined` quando o GPS não é exigido pela flag/política.
   */
  const obterMarcoParaEnvio = useCallback((): EntradaMarcoGps | undefined => {
    if (acessoRevogado) {
      throw new Error('Sessão ou autorização encerrada para este registro.');
    }
    if (conflitoMarco?.reconciliando || conflitoMarco?.encerrado) {
      throw new Error(conflitoMarco.mensagem);
    }
    if (!exigido || !politica) return undefined;

    if (tentativaCongeladaRef.current) {
      return tentativaCongeladaRef.current.entrada;
    }

    const agora = Date.now();
    const dispensaValidaAgora = dispensaAtivaDoMarco(dispensas, permitePedidoSemAutorizacao, agora);

    let evidencia: EvidenciaMarcoGps;
    if (ehGestor) {
      evidencia = {
        origem: 'REGISTRO_ADMINISTRATIVO',
        motivo: motivoAdministrativo.trim(),
      };
    } else if (posicao) {
      evidencia = { origem: 'GPS', gps: posicao };
    } else if (dispensaValidaAgora) {
      evidencia =
        dispensaValidaAgora.autorizacaoId !== null
          ? { origem: 'DISPENSA', autorizacaoId: dispensaValidaAgora.autorizacaoId }
          : { origem: 'DISPENSA', pedidoId: dispensaValidaAgora.id };
    } else if (emergenciaPermitida && modoEmergencia) {
      evidencia = { origem: 'EMERGENCIA', motivo: motivoEmergencia.trim() };
    } else {
      if (dispensaAprovada) {
        setInstanteRelogio(agora);
        throw new Error(
          'A dispensa de GPS expirou. Capture a localização ou solicite uma nova dispensa.',
        );
      }
      throw new Error('Evidência de localização GPS indisponível para o marco.');
    }

    const chave = novaChaveMarco();
    const deslocamentoAlvo = deslocamentoId ?? politica.deslocamentoId ?? undefined;
    const entrada: EntradaMarcoGps = {
      chave,
      versao: politica.versao,
      ...(tipoOperacao === 'SVO' && deslocamentoAlvo ? { deslocamentoId: deslocamentoAlvo } : {}),
      evidencia,
    };
    tentativaCongeladaRef.current = { chave, entrada };
    return entrada;
  }, [
    acessoRevogado,
    conflitoMarco,
    deslocamentoId,
    dispensaAprovada,
    dispensas,
    ehGestor,
    emergenciaPermitida,
    exigido,
    modoEmergencia,
    motivoAdministrativo,
    motivoEmergencia,
    permitePedidoSemAutorizacao,
    politica,
    posicao,
    tipoOperacao,
  ]);

  const obterMarcoParaFilaOffline = useCallback(
    (
      origem: 'OFFLINE_DIRETO' | 'FALLBACK_REDE' = 'OFFLINE_DIRETO',
    ): EntradaMarcoGps | undefined => {
      // Se já existe uma tentativa congelada (ex.: tentativa online cujo transporte falhou),
      // preserva exatamente o mesmo payload/hash sem acrescentar `ocorridoEm` retroativamente.
      if (tentativaCongeladaRef.current) {
        return tentativaCongeladaRef.current.entrada;
      }
      const base = obterMarcoParaEnvio();
      if (!base) return undefined;
      if (origem === 'FALLBACK_REDE' || base.ocorridoEm) return base;
      const comHorario: EntradaMarcoGps = {
        ...base,
        ocorridoEm: new Date().toISOString(),
      };
      tentativaCongeladaRef.current = { chave: base.chave, entrada: comHorario };
      return comHorario;
    },
    [obterMarcoParaEnvio],
  );

  /**
   * Classifica o erro da transição:
   * - 401/403: invalida autorização, limpa estado protegido e impede reenvio com evidência antiga.
   * - 409 GPS_MARCO_CONFLITO: bloqueia envio obsoleto e reconcilia política/versão/deslocamento no servidor.
   * - 409 GPS_CAPTURA_REUTILIZADA: libera chave e exige nova captura de GPS.
   * - 422 GPS_DISPENSA_INVALIDA: invalida dispensa local, libera chave e reconsulta dispensas.
   * - 400/422 definitivos: libera chave (e limpa GPS ou reconsulta política conforme o código).
   * - Rede/5xx/429: preserva `tentativaCongeladaRef` para retry idempotente.
   * - GPS_REENVIO_CONFLITO: bloqueia o retry até reconciliar o estado canônico.
   */
  const reconciliarReenvio = useCallback(async () => {
    const ctx = contextoRef.current;
    const gen = geracaoRef.current;
    reconciliacaoCtrlRef.current?.abort();
    const ctrl = new AbortController();
    reconciliacaoCtrlRef.current = ctrl;
    const contexto = contextoReconciliacao;
    setConflitoMarco({
      reconciliando: true,
      encerrado: true,
      reenvioIndeterminado: true,
      mensagem: 'Verificando o estado atual da operação no servidor…',
    });

    try {
      const reconciliar = onReconciliarRef.current;
      const resultado = reconciliar
        ? await reconciliar(contexto, ctrl.signal)
        : registro
          ? await reconciliarOperacaoGps(registro, contexto, ctrl.signal)
          : undefined;
      if (ctrl.signal.aborted || ctx !== contextoRef.current || gen !== geracaoRef.current) return;

      const identidadeCorreta =
        resultado?.operacao === contexto.operacao &&
        resultado.registroId === contexto.registroId &&
        resultado.etapa === contexto.etapa &&
        (resultado.versao === null || Number.isSafeInteger(resultado.versao)) &&
        (resultado.deslocamentoId === null || Number.isSafeInteger(resultado.deslocamentoId));

      if (!identidadeCorreta) {
        setConflitoMarco({
          reconciliando: false,
          encerrado: true,
          reenvioIndeterminado: true,
          mensagem:
            'A consulta não confirmou a identidade e a etapa da operação. A tentativa permanece bloqueada.',
        });
        return;
      }

      if (resultado.status === 'OBSOLETO') {
        tentativaCongeladaRef.current = null;
        setPosicao(null);
        setFalhaGps(null);
        setDispensas([]);
        setConflitoMarco({
          reconciliando: false,
          encerrado: true,
          mensagem:
            'A operação foi cancelada, alterada ou deixou de corresponder a este modal. Feche esta ação e atualize a tela.',
        });
        return;
      }

      if (resultado.status === 'CONCLUIDO') {
        tentativaCongeladaRef.current = null;
        setPosicao(null);
        setDispensas([]);
        setConflitoMarco({
          reconciliando: false,
          encerrado: true,
          mensagem:
            'A operação já foi concluída no servidor. O estado da tela foi atualizado; não reenvie esta ação.',
        });
        return;
      }

      if (resultado.status === 'PENDENTE' && resultado.deslocamentoId === contexto.deslocamentoId) {
        tentativaCongeladaRef.current = null;
        setPosicao(null);
        setFalhaGps(null);
        setDispensas([]);
        setRevalidacaoDispensaPendente(false);
        setConflitoMarco(null);
        void consultarPolitica();
        return;
      }

      setConflitoMarco({
        reconciliando: false,
        encerrado: true,
        reenvioIndeterminado: true,
        mensagem:
          resultado.status === 'PENDENTE' || resultado.deslocamentoId !== contexto.deslocamentoId
            ? 'O deslocamento atual mudou. Feche este modal e abra uma nova ação para o deslocamento correto.'
            : 'Não foi possível confirmar o resultado da operação. A tentativa está bloqueada; atualize o estado antes de qualquer novo envio.',
      });
    } catch (erro) {
      if (
        ctrl.signal.aborted ||
        ctx !== contextoRef.current ||
        gen !== geracaoRef.current ||
        (erro instanceof ApiError && erro.codigo === CODIGO_CANCELADO)
      )
        return;
      if (ehErroAutorizacao(erro)) {
        perderAutorizacao(erro);
        return;
      }
      setConflitoMarco({
        reconciliando: false,
        encerrado: true,
        reenvioIndeterminado: true,
        mensagem: `${mensagemDeErro(erro)} A tentativa está bloqueada; atualize o estado antes de qualquer novo envio.`,
      });
    }
  }, [contextoReconciliacao, consultarPolitica, perderAutorizacao, registro]);

  const tratarErroTransicao = useCallback(
    (erro: unknown) => {
      if (!(erro instanceof ApiError)) return;

      if (ehErroAutorizacao(erro)) {
        perderAutorizacao(erro);
        return;
      }

      if (erro.status === 409 && erro.codigo === 'GPS_MARCO_CONFLITO') {
        setConflitoMarco({
          reconciliando: true,
          encerrado: false,
          mensagem:
            'A versão ou o deslocamento deste registro foi alterado no servidor. Atualizando o contexto oficial…',
        });
        void consultarPolitica({ reconciliandoConflito: true });
        return;
      }

      if (erro.status === 409 && erro.codigo === 'GPS_REENVIO_CONFLITO') {
        setConflitoMarco({
          reconciliando: false,
          encerrado: true,
          reenvioIndeterminado: true,
          mensagem:
            'A chave de reenvio não pode mais ser usada. Verifique o estado da operação antes de tentar novamente.',
        });
        return;
      }

      if (erro.status === 409 && erro.codigo === 'GPS_CAPTURA_REUTILIZADA') {
        tentativaCongeladaRef.current = null;
        setPosicao(null);
        setFalhaGps({
          codigo: 'INDISPONIVEL',
          mensagem: 'Esta leitura de GPS já foi utilizada em outro marco. Capture novamente.',
        });
        return;
      }

      const definitivo =
        erro.status === 400 ||
        erro.status === 422 ||
        (erro.codigo !== undefined && CODIGOS_REGENERAR_MARCO.has(erro.codigo));

      if (definitivo) {
        tentativaCongeladaRef.current = null;
        if (erro.codigo === 'GPS_DISPENSA_INVALIDA') {
          setDispensas([]);
          setInstanteRelogio(Date.now());
          if (alvo) void consultarDispensas(alvo);
        }
        if (erro.codigo === 'GPS_HORARIO_INVALIDO' || erro.codigo === 'GPS_FORA_DO_PERIODO') {
          setPosicao(null);
        }
        if (erro.codigo === 'GPS_OBRIGATORIO') {
          void consultarPolitica();
        }
      }
    },
    [alvo, consultarDispensas, consultarPolitica, perderAutorizacao],
  );

  const baixaPrecisao = posicao !== null && precisaoGpsBaixa(posicao);
  const bloqueadoPorEstado =
    consultandoPolitica ||
    capturando ||
    acessoRevogado ||
    conflitoMarco?.reconciliando === true ||
    conflitoMarco?.encerrado === true;
  const prontoParaConfirmar = validarProntoParaEnvio() === null;

  return {
    ativo: flagGpsAtiva,
    exigido,
    ehMotorista,
    ehGestor,
    emergenciaPermitida,
    politica,
    alvo,
    acessoRevogado,
    conflitoMarco,
    bloqueadoPorEstado,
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
    dispensaExpirada,
    pedidoPendente,
    ultimoPedidoRecusado,
    consultandoDispensas,
    enviandoDispensa,
    erroDispensa,
    revalidacaoDispensaPendente,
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
    validarProntoParaEnvio,
    obterMarcoParaEnvio,
    obterMarcoParaFilaOffline,
    tratarErroTransicao,
    reconciliarReenvio,
    prontoParaConfirmar,
  };
}

export type EstadoMarcoGps = ReturnType<typeof useMarcoGps>;
