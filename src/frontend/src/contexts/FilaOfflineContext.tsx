import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { recursoAtivo } from '../config/recursosBackend';
import { tokenStorage } from '../services/api/http';
import {
  descartarItemAtomico,
  executarLimpezaPendenteSeHouver,
  filaEmModoMemoria,
  existeLimpezaPendente,
  listarItensDaConta,
  obterCotaDaConta,
  obterEpocaGravacaoFila,
  obterModoArmazenamentoFila,
  purgarContasDiferentes,
  salvarItemNaFila,
  varrerExpiracaoFilaOffline,
} from '../services/offline/filaOfflineDb';
import {
  LIMITE_ACOES_OPERACIONAIS,
  LIMITE_BYTES_MIDIA_OFFLINE,
  LIMITE_FOTOS_OFFLINE,
  LIMITE_LOTES_PERCURSO,
  TTL_FILA_OFFLINE_MS,
  gerarUuidFila,
  type EstadoMotorFilaOffline,
  type EtapaSyncAtiva,
  type EventoItemSincronizado,
  type ItemFilaOffline,
  type ModoArmazenamentoFila,
  type PayloadItemFilaOffline,
  type ResumoCotaFilaOffline,
} from '../services/offline/filaOfflineTipos';
import {
  CANAL_FILA_OFFLINE,
  comTravaDeSincronizacao,
  criarMotorFilaOffline,
  notificarMudancaFilaEntreAbas,
  type MensagemCanalFila,
  type ProgressoSincronizacaoFila,
} from '../services/offline/motorFilaOffline';
import type { Perfil } from '../types/usuario';
import { useAuth } from './AuthContext';

const INTERVALO_VARREDURA_TTL_MS = 60_000;
const ITENS_VAZIOS: ItemFilaOffline[] = [];

const COTA_VAZIA: ResumoCotaFilaOffline = {
  acoesOperacionais: 0,
  limiteAcoes: LIMITE_ACOES_OPERACIONAIS,
  lotesPercurso: 0,
  limiteLotes: LIMITE_LOTES_PERCURSO,
  fotos: 0,
  limiteFotos: LIMITE_FOTOS_OFFLINE,
  bytesMidia: 0,
  limiteBytesMidia: LIMITE_BYTES_MIDIA_OFFLINE,
};

export interface EntradaEnfileirarItem {
  id?: string;
  grupoCausal: string;
  gruposAntecedentes?: string[];
  chaveDeduplicacao: string;
  resumo: string;
  payload: PayloadItemFilaOffline;
  ocorridoEm?: string;
  arquivoFoto?: { blob: Blob; nomeArquivo: string; mimeType: string };
  jaTransmitidoComIncerteza?: boolean;
}

export interface FilaOfflineContextValue {
  /** True quando a flag independente `filaOffline` (`VITE_FILA_OFFLINE_ATIVA`) está ligada. */
  ativo: boolean;
  sessaoPronta?: () => boolean;
  itens: ItemFilaOffline[];
  cota: ResumoCotaFilaOffline;
  estadoMotor: EstadoMotorFilaOffline;
  etapaSyncAtiva: EtapaSyncAtiva;
  itemSincronizandoId: string | null;
  contagemPendentes: number;
  contagemAtencao: number;
  contagemExpirados: number;
  armazenamentoDegradado: boolean;
  modoArmazenamento: ModoArmazenamentoFila;
  erroArmazenamento: string | null;
  painelAberto: boolean;
  abrirPainel: () => void;
  fecharPainel: () => void;
  enfileirar: (entrada: EntradaEnfileirarItem) => Promise<ItemFilaOffline>;
  sincronizarAgora: () => Promise<void>;
  descartarItem: (id: string) => Promise<void>;
  limparExpirados: () => Promise<void>;
  possuiPendenciaNoGrupo: (grupoCausal: string) => boolean;
  obterPendenciaPorChave: (chaveDeduplicacao: string) => ItemFilaOffline | undefined;
  aoSincronizarItem: (ouvinte: (evento: EventoItemSincronizado) => void) => () => void;
}

const FilaOfflineContext = createContext<FilaOfflineContextValue | null>(null);

interface ContextoAtivo {
  contaId: number;
  perfil: Perfil;
  versaoSessao: number;
  geracaoSessao: string | null;
}

export function FilaOfflineProvider({ children }: { children: ReactNode }) {
  const { usuario, versaoSessao, geracaoSessao, carregando, sessaoFilaVigente } = useAuth();
  const ativo = recursoAtivo('filaOffline');
  const contaId = usuario?.id ?? null;
  const perfil = usuario?.perfil ?? null;
  const geracao = geracaoSessao ?? null;

  const [listaPersistida, setItens] = useState<ItemFilaOffline[]>([]);
  const [identidadeHidratada, hidratar] = useState<string | null>(null);
  const [cota, setCota] = useState<ResumoCotaFilaOffline>(COTA_VAZIA);
  const [armazenamentoDegradado, setArmazenamentoDegradado] = useState(false);
  const [modoArmazenamento, setModoArmazenamento] = useState<ModoArmazenamentoFila>(() =>
    obterModoArmazenamentoFila(),
  );
  const [erroArmazenamento, setErroArmazenamento] = useState<string | null>(null);
  const [painelAberto, setPainelAberto] = useState(false);
  const [progresso, setProgresso] = useState<ProgressoSincronizacaoFila>({
    estado: 'OCIOSO',
    itemAtualId: null,
    etapaAtiva: null,
    proximoEnvioEm: null,
  });

  const contextoRef = useRef<ContextoAtivo | null>(null);
  contextoRef.current =
    contaId !== null &&
    perfil !== null &&
    !carregando &&
    (sessaoFilaVigente?.() ?? tokenStorage.get() !== null)
      ? { contaId, perfil, versaoSessao, geracaoSessao: geracao }
      : null;

  const identidade = contextoRef.current
    ? [contaId, perfil, versaoSessao, geracao].join(':')
    : null;
  const prontidaoRef = useRef<(() => boolean) | null>(null);
  const sessaoPronta = useCallback(() => prontidaoRef.current?.() === true, []);
  const itens = identidade && identidade === identidadeHidratada ? listaPersistida : ITENS_VAZIOS;
  const geracaoEfeitoRef = useRef(0);
  const ouvintesSyncRef = useRef(new Set<(evento: EventoItemSincronizado) => void>());
  const timerBackoffRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const recarregar = useCallback(async () => {
    const ctx = contextoRef.current;
    const gen = geracaoEfeitoRef.current;
    if (!ctx) {
      setItens([]);
      setCota(COTA_VAZIA);
      setErroArmazenamento(null);
      return;
    }
    try {
      await varrerExpiracaoFilaOffline();
      const [lista, cotaAtual] = await Promise.all([
        listarItensDaConta(ctx.contaId, ctx.perfil),
        obterCotaDaConta(ctx.contaId, ctx.perfil),
      ]);
      if (geracaoEfeitoRef.current !== gen || !sessaoPronta()) return;
      setItens(lista);
      setCota(cotaAtual);
      setArmazenamentoDegradado(filaEmModoMemoria());
      setModoArmazenamento(obterModoArmazenamentoFila());
      setErroArmazenamento(null);
    } catch (erro) {
      if (geracaoEfeitoRef.current !== gen) return;
      setArmazenamentoDegradado(filaEmModoMemoria());
      setModoArmazenamento(obterModoArmazenamentoFila());
      setErroArmazenamento(
        erro instanceof Error
          ? erro.message
          : 'Não foi possível ler o armazenamento local protegido.',
      );
    }
  }, [sessaoPronta]);

  const motor = useMemo(
    () =>
      criarMotorFilaOffline({
        obterContaAtiva: () => {
          const ctx = contextoRef.current;
          return ctx
            ? { contaId: ctx.contaId, perfil: ctx.perfil, geracaoSessao: ctx.geracaoSessao }
            : null;
        },
        sessaoValida: () =>
          recursoAtivo('filaOffline') &&
          sessaoPronta() &&
          !(recursoAtivo('capturaPeriodica') && filaEmModoMemoria()),
        aoMudarProgresso: (novo) => {
          setProgresso(novo);
          if (novo.erroTrava) {
            setErroArmazenamento(novo.erroTrava);
          }
          if (timerBackoffRef.current) {
            clearTimeout(timerBackoffRef.current);
            timerBackoffRef.current = null;
          }
          if (novo.estado === 'AGUARDANDO_BACKOFF' && novo.proximoEnvioEm !== null) {
            const atraso = Math.min(60_000, Math.max(500, novo.proximoEnvioEm - Date.now()));
            timerBackoffRef.current = setTimeout(() => {
              timerBackoffRef.current = null;
              if (recursoAtivo('filaOffline')) {
                void motor.sincronizar();
              }
            }, atraso);
          }
        },
        aoSincronizarItem: (evento) => {
          for (const ouvinte of ouvintesSyncRef.current) {
            try {
              ouvinte(evento);
            } catch {
              /* Isola falhas de ouvintes individuais. */
            }
          }
        },
        aoAtualizarLista: () => {
          void recarregar();
        },
      }),
    [recarregar, sessaoPronta],
  );

  // Isolamento por conta/perfil/sessão, limpeza pendente, varredura TTL e hidratação inicial.
  useEffect(() => {
    const gen = ++geracaoEfeitoRef.current;
    prontidaoRef.current = null;
    hidratar(null);
    setItens([]);
    motor.cancelar();
    if (timerBackoffRef.current) {
      clearTimeout(timerBackoffRef.current);
      timerBackoffRef.current = null;
    }

    if (contaId === null || perfil === null || !identidade) {
      setItens([]);
      setCota(COTA_VAZIA);
      setPainelAberto(false);
      setErroArmazenamento(null);
      setProgresso({
        estado: 'OCIOSO',
        itemAtualId: null,
        etapaAtiva: null,
        proximoEnvioEm: null,
      });
      // Mesmo sem conta ativa, executa limpeza pendente e varredura TTL de 24 h sem expor dados.
      void executarLimpezaPendenteSeHouver()
        .catch(() => undefined)
        .then(() => varrerExpiracaoFilaOffline())
        .catch(() => undefined);
      return;
    }

    let cancelado = false;
    const inicializar = async () => {
      try {
        await executarLimpezaPendenteSeHouver();
        if (cancelado || geracaoEfeitoRef.current !== gen) return;
        await purgarContasDiferentes(
          contaId,
          perfil,
          geracao,
          () => !cancelado && (sessaoFilaVigente?.() ?? tokenStorage.get() !== null),
        );
        if (cancelado || geracaoEfeitoRef.current !== gen) return;
        await varrerExpiracaoFilaOffline();
        if (cancelado || geracaoEfeitoRef.current !== gen) return;
        const revisao = tokenStorage.revisao();
        prontidaoRef.current = () =>
          !cancelado &&
          geracaoEfeitoRef.current === gen &&
          revisao === tokenStorage.revisao() &&
          !existeLimpezaPendente() &&
          (sessaoFilaVigente?.() ?? tokenStorage.get() !== null);
        if (!sessaoPronta()) return;
        await recarregar();
        if (sessaoPronta()) hidratar(identidade);
        if (cancelado || geracaoEfeitoRef.current !== gen) return;
        if (ativo && typeof navigator !== 'undefined' && navigator.onLine) {
          void motor.sincronizar();
        }
      } catch (erro) {
        if (cancelado || geracaoEfeitoRef.current !== gen) return;
        setModoArmazenamento(obterModoArmazenamentoFila());
        setErroArmazenamento(
          erro instanceof Error
            ? erro.message
            : 'Falha ao inicializar o armazenamento local protegido.',
        );
      }
    };

    void inicializar();

    // Varredura periódica de TTL (24 h) independente de sincronização, inclusive offline.
    const timerTtl = setInterval(() => {
      if (cancelado || geracaoEfeitoRef.current !== gen) return;
      void recarregar();
    }, INTERVALO_VARREDURA_TTL_MS);

    return () => {
      cancelado = true;
      prontidaoRef.current = null;
      clearInterval(timerTtl);
      motor.cancelar();
      if (timerBackoffRef.current) {
        clearTimeout(timerBackoffRef.current);
        timerBackoffRef.current = null;
      }
    };
  }, [
    ativo,
    contaId,
    perfil,
    versaoSessao,
    geracao,
    identidade,
    motor,
    recarregar,
    sessaoFilaVigente,
    sessaoPronta,
  ]);

  // Gatilhos de rede, visibilidade, foco, renovação de token e comunicação entre abas.
  useEffect(() => {
    if (contaId === null || perfil === null) return;

    const tentarSincronizar = () => {
      void recarregar();
      if (!ativo) return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setProgresso((anterior) => ({ ...anterior, estado: 'OFFLINE' }));
        return;
      }
      if (tokenStorage.get() !== null) {
        void motor.sincronizar();
      }
    };

    const aoFicarOffline = () => {
      motor.cancelar();
      setProgresso({
        estado: 'OFFLINE',
        itemAtualId: null,
        etapaAtiva: null,
        proximoEnvioEm: null,
      });
      void recarregar();
    };

    const aoMudarVisibilidade = () => {
      if (document.visibilityState === 'visible') {
        tentarSincronizar();
      }
    };

    window.addEventListener('online', tentarSincronizar);
    window.addEventListener('offline', aoFicarOffline);
    window.addEventListener('focus', tentarSincronizar);
    document.addEventListener('visibilitychange', aoMudarVisibilidade);

    const pararToken = tokenStorage.aoMudar(() => {
      if (tokenStorage.get() !== null) {
        if (ativo) void motor.sincronizar();
      } else {
        motor.cancelar();
      }
    });

    let canal: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        canal = new BroadcastChannel(CANAL_FILA_OFFLINE);
        canal.addEventListener('message', (evento: MessageEvent<MensagemCanalFila>) => {
          const msg = evento.data;
          if (!msg) return;
          if (msg.tipo === 'LIMPA') {
            if (!sessaoPronta()) {
              prontidaoRef.current = null;
              hidratar(null);
              motor.cancelar();
            }
            void recarregar();
            return;
          }
          if (msg.contaId === undefined || msg.contaId === contaId) {
            void recarregar();
            if (msg.tipo === 'ATUALIZADA' && sessaoPronta()) void tentarSincronizar();
          }
        });
      } catch {
        canal = null;
      }
    }

    return () => {
      window.removeEventListener('online', tentarSincronizar);
      window.removeEventListener('offline', aoFicarOffline);
      window.removeEventListener('focus', tentarSincronizar);
      document.removeEventListener('visibilitychange', aoMudarVisibilidade);
      pararToken();
      canal?.close();
    };
  }, [ativo, contaId, perfil, versaoSessao, geracao, motor, recarregar, sessaoPronta]);

  const enfileirar = useCallback(
    async (entrada: EntradaEnfileirarItem): Promise<ItemFilaOffline> => {
      if (!ativo) {
        throw new Error('A fila offline está desativada nesta configuração.');
      }
      const ctx = contextoRef.current;
      if (!ctx) throw new Error('Entre novamente para registrar esta operação.');
      if (!sessaoPronta())
        throw new Error(
          'A fila está preparando o armazenamento da sessão. Tente novamente em instantes.',
        );
      const epoca = obterEpocaGravacaoFila();
      const agoraMs = Date.now();
      const item: ItemFilaOffline = {
        id: entrada.id ?? gerarUuidFila(),
        sequencia: 0,
        contaId: ctx.contaId,
        perfil: ctx.perfil,
        geracaoSessao: ctx.geracaoSessao,
        grupoCausal: entrada.grupoCausal,
        gruposAntecedentes: entrada.gruposAntecedentes,
        chaveDeduplicacao: entrada.chaveDeduplicacao,
        tipo:
          entrada.payload.tipo === 'EXPIRADO_SANITIZADO'
            ? entrada.payload.dados.tipoOriginal
            : entrada.payload.tipo,
        resumo: entrada.resumo,
        payload: entrada.payload,
        ocorridoEm: entrada.ocorridoEm ?? new Date(agoraMs).toISOString(),
        criadoEm: agoraMs,
        expiraEm:
          Math.min(agoraMs, Date.parse(entrada.ocorridoEm ?? '') || agoraMs) + TTL_FILA_OFFLINE_MS,
        status: 'PENDENTE',
        tentativas: 0,
        proximoEnvioEm: null,
        ultimoErro: null,
        jaTransmitidoComIncerteza: entrada.jaTransmitidoComIncerteza ?? false,
      };
      if (recursoAtivo('capturaPeriodica') && filaEmModoMemoria()) {
        throw new Error(
          'O armazenamento compartilhado da fila está indisponível. O envio está suspenso para preservar a ordem do percurso.',
        );
      }
      const salvo = await salvarItemNaFila(
        item,
        entrada.arquivoFoto,
        epoca,
        () => sessaoPronta() && epoca === obterEpocaGravacaoFila(),
      );
      notificarMudancaFilaEntreAbas('ATUALIZADA', ctx.contaId);
      await recarregar();
      if (typeof navigator !== 'undefined' && navigator.onLine && tokenStorage.get() !== null) {
        void motor.sincronizar();
      }
      return salvo;
    },
    [ativo, motor, recarregar, sessaoPronta],
  );

  const sincronizarAgora = useCallback(async () => {
    if (!ativo) return;
    await motor.sincronizar();
    await recarregar();
  }, [ativo, motor, recarregar]);

  const removerRegistros = useCallback(
    async (id?: string) => {
      const ctx = contextoRef.current;
      if (!ctx || !sessaoPronta()) throw new Error('A sessão da fila mudou.');
      const epoca = obterEpocaGravacaoFila();
      const revisao = tokenStorage.revisao();
      const sessaoValida = () => {
        const atual = contextoRef.current;
        return (
          sessaoPronta() &&
          tokenStorage.revisao() === revisao &&
          atual?.contaId === ctx.contaId &&
          atual.perfil === ctx.perfil &&
          atual.geracaoSessao === ctx.geracaoSessao &&
          atual.versaoSessao === ctx.versaoSessao
        );
      };
      const cancelamento = new AbortController();
      const pararAoMudarSessao = tokenStorage.aoMudar(() => cancelamento.abort());
      const execucao = await comTravaDeSincronizacao(async (posse, signal) => {
        if (!sessaoValida() || signal.aborted) return false;
        signal.addEventListener('abort', () => cancelamento.abort(), { once: true });
        const controle = {
          epoca,
          posse,
          signal: cancelamento.signal,
          sessaoValida,
          somenteExpirado: id === undefined,
        };
        if (id !== undefined) return descartarItemAtomico(id, ctx, controle);

        const itens = await listarItensDaConta(ctx.contaId, ctx.perfil);
        for (const item of itens) {
          if (item.status === 'EXPIRADO' && !(await descartarItemAtomico(item.id, ctx, controle)))
            return false;
        }
        return sessaoValida() && !cancelamento.signal.aborted;
      }).finally(pararAoMudarSessao);
      if (!execucao.executou || !execucao.resultado) {
        throw new Error('A exclusão não foi concluída. Verifique a sessão e tente novamente.');
      }
      notificarMudancaFilaEntreAbas('ATUALIZADA', ctx.contaId);
      await recarregar();
    },
    [recarregar, sessaoPronta],
  );

  const descartarItem = useCallback((id: string) => removerRegistros(id), [removerRegistros]);

  const limparExpirados = useCallback(async () => {
    try {
      await removerRegistros();
    } catch (erro) {
      setErroArmazenamento(
        erro instanceof Error ? erro.message : 'A limpeza dos registros expirados falhou.',
      );
    }
  }, [removerRegistros]);

  const possuiPendenciaNoGrupo = useCallback(
    (grupoCausal: string) =>
      itens.some(
        (i) => i.grupoCausal === grupoCausal || i.gruposAntecedentes?.includes(grupoCausal),
      ),
    [itens],
  );

  const obterPendenciaPorChave = useCallback(
    (chaveDeduplicacao: string) =>
      itens.find((i) => i.chaveDeduplicacao === chaveDeduplicacao && i.status !== 'EXPIRADO'),
    [itens],
  );

  const aoSincronizarItem = useCallback((ouvinte: (evento: EventoItemSincronizado) => void) => {
    ouvintesSyncRef.current.add(ouvinte);
    return () => {
      ouvintesSyncRef.current.delete(ouvinte);
    };
  }, []);

  const contagemPendentes = useMemo(
    () => itens.filter((i) => i.status === 'PENDENTE' || i.status === 'SINCRONIZANDO').length,
    [itens],
  );
  const contagemAtencao = useMemo(
    () => itens.filter((i) => i.status === 'REQUER_ATENCAO').length,
    [itens],
  );
  const contagemExpirados = useMemo(
    () => itens.filter((i) => i.status === 'EXPIRADO').length,
    [itens],
  );

  const value = useMemo<FilaOfflineContextValue>(
    () => ({
      ativo,
      sessaoPronta,
      itens,
      cota: identidade === identidadeHidratada && identidade ? cota : COTA_VAZIA,
      estadoMotor: progresso.estado,
      etapaSyncAtiva:
        identidade && identidade === identidadeHidratada ? progresso.etapaAtiva : null,
      itemSincronizandoId:
        identidade && identidade === identidadeHidratada ? progresso.itemAtualId : null,
      contagemPendentes,
      contagemAtencao,
      contagemExpirados,
      armazenamentoDegradado,
      modoArmazenamento,
      erroArmazenamento,
      painelAberto,
      abrirPainel: () => setPainelAberto(true),
      fecharPainel: () => setPainelAberto(false),
      enfileirar,
      sincronizarAgora,
      descartarItem,
      limparExpirados,
      possuiPendenciaNoGrupo,
      obterPendenciaPorChave,
      aoSincronizarItem,
    }),
    [
      ativo,
      sessaoPronta,
      identidade,
      identidadeHidratada,
      itens,
      cota,
      progresso,
      contagemPendentes,
      contagemAtencao,
      contagemExpirados,
      armazenamentoDegradado,
      modoArmazenamento,
      erroArmazenamento,
      painelAberto,
      enfileirar,
      sincronizarAgora,
      descartarItem,
      limparExpirados,
      possuiPendenciaNoGrupo,
      obterPendenciaPorChave,
      aoSincronizarItem,
    ],
  );

  return <FilaOfflineContext.Provider value={value}>{children}</FilaOfflineContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useFilaOffline(): FilaOfflineContextValue {
  const ctx = useContext(FilaOfflineContext);
  if (!ctx) throw new Error('useFilaOffline deve ser usado dentro de <FilaOfflineProvider>');
  return ctx;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useFilaOfflineOpcional(): FilaOfflineContextValue | null {
  return useContext(FilaOfflineContext);
}
