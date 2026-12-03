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
import { useAuth } from './AuthContext';
import { tokenStorage } from '../services/api/http';
import {
  filaEmModoMemoria,
  limparFilaOffline,
  listarItensDaConta,
  obterCotaDaConta,
  purgarContasDiferentes,
  removerItemEMidiaDaFila,
  salvarItemNaFila,
} from '../services/offline/filaOfflineDb';
import {
  LIMITE_ACOES_OPERACIONAIS,
  LIMITE_BYTES_MIDIA_OFFLINE,
  LIMITE_FOTOS_OFFLINE,
  LIMITE_LOTES_PERCURSO,
  TTL_FILA_OFFLINE_MS,
  extrairFotoPendente,
  gerarUuidFila,
  type EstadoMotorFilaOffline,
  type EtapaSyncAtiva,
  type EventoItemSincronizado,
  type ItemFilaOffline,
  type PayloadItemFilaOffline,
  type ResumoCotaFilaOffline,
} from '../services/offline/filaOfflineTipos';
import {
  criarMotorFilaOffline,
  notificarMudancaFilaEntreAbas,
  type SnapshotMotorFila,
} from '../services/offline/motorFilaOffline';

const CANAL_FILA = 'fsph_fila_operacional';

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
  chaveDeduplicacao: string;
  resumo: string;
  payload: PayloadItemFilaOffline;
  ocorridoEm?: string;
  arquivoFoto?: { blob: Blob; nomeArquivo: string; mimeType: string };
}

export interface FilaOfflineContextValue {
  itens: ItemFilaOffline[];
  cota: ResumoCotaFilaOffline;
  estadoMotor: EstadoMotorFilaOffline;
  etapaSyncAtiva: EtapaSyncAtiva;
  itemSincronizandoId: string | null;
  contagemPendentes: number;
  contagemAtencao: number;
  contagemExpirados: number;
  armazenamentoDegradado: boolean;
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

export function FilaOfflineProvider({ children }: { children: ReactNode }) {
  const { usuario, versaoSessao } = useAuth();
  const contaId = usuario?.id ?? null;
  const perfil = usuario?.perfil ?? null;

  const [itens, setItens] = useState<ItemFilaOffline[]>([]);
  const [cota, setCota] = useState<ResumoCotaFilaOffline>(COTA_VAZIA);
  const [armazenamentoDegradado, setArmazenamentoDegradado] = useState(false);
  const [painelAberto, setPainelAberto] = useState(false);
  const [snapshotMotor, setSnapshotMotor] = useState<SnapshotMotorFila>({
    estadoMotor: 'OCIOSO',
    etapaSyncAtiva: null,
    itemSincronizandoId: null,
  });

  const contaIdRef = useRef<number | null>(contaId);
  contaIdRef.current = contaId;
  const ouvintesSyncRef = useRef(new Set<(evento: EventoItemSincronizado) => void>());

  const recarregar = useCallback(async () => {
    const idAtual = contaIdRef.current;
    if (idAtual === null) {
      setItens([]);
      setCota(COTA_VAZIA);
      return;
    }
    const [lista, cotaAtual] = await Promise.all([
      listarItensDaConta(idAtual),
      obterCotaDaConta(idAtual),
    ]);
    if (contaIdRef.current !== idAtual) return;
    setItens(lista);
    setCota(cotaAtual);
    setArmazenamentoDegradado(filaEmModoMemoria());
  }, []);

  const motorRef = useRef<ReturnType<typeof criarMotorFilaOffline> | null>(null);
  if (!motorRef.current) {
    motorRef.current = criarMotorFilaOffline({
      contaId: () => contaIdRef.current,
      sessaoValida: () => contaIdRef.current !== null && tokenStorage.get() !== null,
      aoMudarFila: () => recarregar(),
      aoMudarEstadoMotor: (novo) => setSnapshotMotor(novo),
      aoSincronizarItem: (evento) => {
        for (const ouvinte of ouvintesSyncRef.current) {
          try {
            ouvinte(evento);
          } catch {
            /* Isola falha de ouvinte individual. */
          }
        }
      },
    });
  }

  // Isola por conta/sessão, purga resíduos de outra conta e aciona sync na inicialização/reconexão.
  useEffect(() => {
    const motor = motorRef.current!;
    if (contaId === null) {
      motor.interromper();
      setItens([]);
      setCota(COTA_VAZIA);
      setPainelAberto(false);
      return;
    }

    let ativo = true;
    void (async () => {
      await purgarContasDiferentes(contaId);
      if (!ativo || contaIdRef.current !== contaId) return;
      await recarregar();
      if (!ativo || contaIdRef.current !== contaId) return;
      void motor.sincronizar(false);
    })();

    const tentarSincronizar = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        void motor.sincronizar(false);
      }
    };
    const aoFicarOffline = () => {
      void recarregar();
      void motor.sincronizar(false);
    };
    const pararAoMudarToken = tokenStorage.aoMudar(() => {
      if (tokenStorage.get() === null) {
        motor.interromper();
      } else {
        motor.retomarAposReautenticacao();
      }
    });

    let canal: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        canal = new BroadcastChannel(CANAL_FILA);
        canal.addEventListener('message', (evento: MessageEvent<{ tipo?: string }>) => {
          if (evento.data?.tipo === 'LIMPA') {
            motor.interromper();
          }
          void recarregar();
        });
      } catch {
        canal = null;
      }
    }

    window.addEventListener('online', tentarSincronizar);
    window.addEventListener('offline', aoFicarOffline);
    window.addEventListener('focus', tentarSincronizar);
    document.addEventListener('visibilitychange', tentarSincronizar);

    return () => {
      ativo = false;
      motor.interromper();
      pararAoMudarToken();
      canal?.close();
      window.removeEventListener('online', tentarSincronizar);
      window.removeEventListener('offline', aoFicarOffline);
      window.removeEventListener('focus', tentarSincronizar);
      document.removeEventListener('visibilitychange', tentarSincronizar);
    };
  }, [contaId, versaoSessao, recarregar]);

  const enfileirar = useCallback(
    async (entrada: EntradaEnfileirarItem): Promise<ItemFilaOffline> => {
      if (contaId === null || perfil === null) {
        throw new Error('Sessão autenticada necessária para salvar na fila offline.');
      }
      const agoraMs = Date.now();
      const ocorridoEm = entrada.ocorridoEm ?? new Date(agoraMs).toISOString();
      const ocorridoMs = Date.parse(ocorridoEm);
      const baseExpiracao = Number.isFinite(ocorridoMs) ? Math.min(agoraMs, ocorridoMs) : agoraMs;

      const novoItem: ItemFilaOffline = {
        id: entrada.id ?? gerarUuidFila(),
        sequencia: 0,
        contaId,
        perfil,
        grupoCausal: entrada.grupoCausal,
        chaveDeduplicacao: entrada.chaveDeduplicacao,
        tipo: entrada.payload.tipo,
        resumo: entrada.resumo,
        payload: entrada.payload,
        ocorridoEm,
        criadoEm: agoraMs,
        expiraEm: baseExpiracao + TTL_FILA_OFFLINE_MS,
        status: 'PENDENTE',
        tentativas: 0,
        proximoEnvioEm: null,
        ultimoErro: null,
      };

      const salvo = await salvarItemNaFila(novoItem, entrada.arquivoFoto);
      await recarregar();
      notificarMudancaFilaEntreAbas('ATUALIZADA', contaId);

      if (navigator.onLine) {
        void motorRef.current?.sincronizar(false);
      } else {
        void motorRef.current?.sincronizar(false);
      }
      return salvo;
    },
    [contaId, perfil, recarregar],
  );

  const sincronizarAgora = useCallback(async () => {
    await motorRef.current?.sincronizar(true);
    await recarregar();
  }, [recarregar]);

  const descartarItem = useCallback(
    async (id: string) => {
      const alvo = itens.find((item) => item.id === id);
      if (!alvo || alvo.status === 'SINCRONIZANDO') return;
      const foto = extrairFotoPendente(alvo);
      await removerItemEMidiaDaFila(alvo.id, foto?.midiaId);
      await recarregar();
      notificarMudancaFilaEntreAbas('ATUALIZADA', contaId ?? undefined);
      if (navigator.onLine) {
        void motorRef.current?.sincronizar(false);
      }
    },
    [contaId, itens, recarregar],
  );

  const limparExpirados = useCallback(async () => {
    const expirados = itens.filter((item) => item.status === 'EXPIRADO');
    for (const item of expirados) {
      const foto = extrairFotoPendente(item);
      await removerItemEMidiaDaFila(item.id, foto?.midiaId);
    }
    await recarregar();
    notificarMudancaFilaEntreAbas('ATUALIZADA', contaId ?? undefined);
  }, [contaId, itens, recarregar]);

  const possuiPendenciaNoGrupo = useCallback(
    (grupoCausal: string) =>
      itens.some((item) => item.grupoCausal === grupoCausal && item.tipo !== 'LOTE_PERCURSO_GPS'),
    [itens],
  );

  const obterPendenciaPorChave = useCallback(
    (chaveDeduplicacao: string) =>
      itens.find(
        (item) => item.chaveDeduplicacao === chaveDeduplicacao && item.status !== 'EXPIRADO',
      ),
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
      itens,
      cota,
      estadoMotor: snapshotMotor.estadoMotor,
      etapaSyncAtiva: snapshotMotor.etapaSyncAtiva,
      itemSincronizandoId: snapshotMotor.itemSincronizandoId,
      contagemPendentes,
      contagemAtencao,
      contagemExpirados,
      armazenamentoDegradado,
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
      itens,
      cota,
      snapshotMotor,
      contagemPendentes,
      contagemAtencao,
      contagemExpirados,
      armazenamentoDegradado,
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

/** Limpeza global acionada no logout ou troca de conta para garantir zero vazamento entre contas. */
export async function encerrarFilaOfflineAoSair(): Promise<void> {
  notificarMudancaFilaEntreAbas('LIMPA');
  await limparFilaOffline();
}

// eslint-disable-next-line react-refresh/only-export-components
export function useFilaOfflineOpcional(): FilaOfflineContextValue | null {
  return useContext(FilaOfflineContext);
}

// eslint-disable-next-line react-refresh/only-export-components
export function useFilaOffline(): FilaOfflineContextValue {
  const ctx = useContext(FilaOfflineContext);
  if (!ctx) throw new Error('useFilaOffline deve ser usado dentro de <FilaOfflineProvider>');
  return ctx;
}
