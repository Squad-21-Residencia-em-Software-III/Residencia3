import { ApiError } from './api/http';
import { percursoGpsApi, type LotePercursoGps } from './api/percursoGpsApi';
import type { AmostraPwa, ContextoCapturaPwa } from './capturaPeriodicaGpsPwa';
import {
  listarItensDaConta,
  removerItemEMidiaDaFila,
  salvarItemNaFila,
} from './offline/filaOfflineDb';
import {
  LIMITE_LOTES_PERCURSO,
  TTL_FILA_OFFLINE_MS,
  grupoCausalDaViagem,
  type ItemFilaOffline,
} from './offline/filaOfflineTipos';
import { notificarMudancaFilaEntreAbas } from './offline/motorFilaOffline';
import type { Perfil } from '../types/usuario';

const AMOSTRAS_POR_LOTE = 50;
const LOTES_EM_MEMORIA = 4;
const JANELA_OFFLINE_MS = TTL_FILA_OFFLINE_MS;

type Pendente = { lote: LotePercursoGps; selado: boolean; tentativas: number; persistido: boolean };

export interface PersistenciaLotesPercurso {
  contaId: number;
  perfil: Perfil;
  aoAtualizarFila?: () => void;
}

function inicioDoLoteMs(lote: LotePercursoGps): number {
  const primeira = lote.amostras[0];
  if (!primeira) return Date.now();
  const parsed = Date.parse(primeira.tipo === 'PONTO' ? primeira.capturadoEm : primeira.inicioEm);
  return Number.isFinite(parsed) ? parsed : Date.now();
}

/**
 * Transporte de lotes periódicos de percurso GPS.
 * Quando recebe `persistencia`, grava lotes selados/pendentes no IndexedDB protegido da conta
 * (TTL 24 h, conferência de `chaveLote` antes de remover e limpeza imediata no logout).
 */
export function criarEntregaPercursoGps(deps: {
  sessaoValida: () => boolean;
  aoFalhar: (mensagem: string) => void;
  aoPerderAcesso: () => void;
  persistencia?: PersistenciaLotesPercurso;
  aoReceber?: (lote: LotePercursoGps, filaVazia: () => boolean) => void;
}) {
  const fila: Pendente[] = [];
  const envio = new AbortController();
  const limiteLotes = deps.persistencia ? LIMITE_LOTES_PERCURSO : LOTES_EM_MEMORIA;
  let temporizador: ReturnType<typeof setTimeout> | undefined;
  let enviando = false;
  let limiteInformado = false;

  async function persistirLote(item: Pendente): Promise<void> {
    if (!deps.persistencia || item.persistido || item.lote.amostras.length === 0) return;
    const { contaId, perfil, aoAtualizarFila } = deps.persistencia;
    const inicio = inicioDoLoteMs(item.lote);
    const registro: ItemFilaOffline = {
      id: item.lote.chaveLote,
      sequencia: 0,
      contaId,
      perfil,
      grupoCausal: grupoCausalDaViagem(
        item.lote.operacao,
        item.lote.viagemId,
        item.lote.operacao === 'SVO' ? item.lote.viagemId : null,
      ),
      chaveDeduplicacao: `LOTE:${item.lote.chaveLote}`,
      tipo: 'LOTE_PERCURSO_GPS',
      resumo: `Lote de percurso (${item.lote.amostras.length} amostras)`,
      payload: { tipo: 'LOTE_PERCURSO_GPS', dados: { lote: item.lote } },
      ocorridoEm: new Date(inicio).toISOString(),
      criadoEm: Date.now(),
      expiraEm: inicio + JANELA_OFFLINE_MS,
      status: 'PENDENTE',
      tentativas: item.tentativas,
      proximoEnvioEm: null,
      ultimoErro: null,
    };
    try {
      await salvarItemNaFila(registro);
      item.persistido = true;
      notificarMudancaFilaEntreAbas('ATUALIZADA', contaId);
      aoAtualizarFila?.();
    } catch {
      /* Mantém em memória se o limite já foi atingido ou storage estiver indisponível. */
    }
  }

  async function removerLotePersistido(chaveLote: string): Promise<void> {
    if (!deps.persistencia) return;
    await removerItemEMidiaDaFila(chaveLote);
    notificarMudancaFilaEntreAbas('ATUALIZADA', deps.persistencia.contaId);
    deps.persistencia.aoAtualizarFila?.();
  }

  // Restaura lotes persistidos da conta ativa ao abrir/recarregar o PWA.
  if (deps.persistencia) {
    const contaId = deps.persistencia.contaId;
    void listarItensDaConta(contaId).then((salvos) => {
      if (envio.signal.aborted || !deps.sessaoValida()) return;
      for (const item of salvos) {
        if (item.payload.tipo !== 'LOTE_PERCURSO_GPS') continue;
        const { lote } = item.payload.dados;
        const jaNaFila = fila.some((p) => p.lote.chaveLote === lote.chaveLote);
        if (!jaNaFila) {
          fila.push({
            lote,
            selado: true,
            tentativas: item.tentativas,
            persistido: true,
          });
        }
      }
      if (fila.length > 0 && podeEnviar()) {
        void sincronizar();
      }
    });
  }

  function podeEnviar() {
    return (
      !envio.signal.aborted &&
      deps.sessaoValida() &&
      navigator.onLine &&
      document.visibilityState === 'visible'
    );
  }

  function agendar(ms: number) {
    if (temporizador !== undefined || !podeEnviar()) return;
    temporizador = setTimeout(() => {
      temporizador = undefined;
      void sincronizar();
    }, ms);
  }

  async function sincronizar() {
    if (enviando || !podeEnviar()) return;
    clearTimeout(temporizador);
    temporizador = undefined;
    enviando = true;
    try {
      while (fila.length > 0 && podeEnviar()) {
        const item = fila[0]!;
        const inicio = inicioDoLoteMs(item.lote);
        if (Date.now() - inicio > JANELA_OFFLINE_MS) {
          fila.shift();
          if (deps.persistencia) {
            await removerLotePersistido(item.lote.chaveLote);
          }
          deps.aoFalhar('Um lote de percurso excedeu a janela de sincronização.');
          continue;
        }
        item.selado = true;
        if (deps.persistencia) {
          await persistirLote(item);
        }
        try {
          const recebido = await percursoGpsApi.enviarLote(item.lote, envio.signal);
          if (envio.signal.aborted || !deps.sessaoValida()) return;
          if (recebido.chaveLote !== item.lote.chaveLote) {
            throw new Error('Confirmação de lote incompatível.');
          }
          fila.shift();
          if (deps.persistencia) {
            await removerLotePersistido(item.lote.chaveLote);
          }
          limiteInformado = false;
          if (fila.length === 0 && podeEnviar()) {
            deps.aoReceber?.(item.lote, () => fila.length === 0 && podeEnviar());
          }
        } catch (erro) {
          if (envio.signal.aborted || !deps.sessaoValida()) return;
          if (
            erro instanceof ApiError &&
            [400, 401, 403, 404, 409, 413, 422].includes(erro.status)
          ) {
            fila.shift();
            if (erro.status !== 401 && erro.status !== 403) {
              await removerLotePersistido(item.lote.chaveLote);
            }
            deps.aoFalhar('Um lote de percurso foi recusado pelo servidor.');
            if ([401, 403, 404, 409].includes(erro.status)) deps.aoPerderAcesso();
            continue;
          }
          item.tentativas += 1;
          const espera = Math.min(60_000, 2000 * 2 ** Math.min(item.tentativas, 5));
          const servidor = erro instanceof ApiError ? (erro.retryAfterSegundos ?? 0) * 1000 : 0;
          agendar(Math.max(espera, servidor));
          return;
        }
      }
    } finally {
      enviando = false;
    }
  }

  return {
    adicionar(contexto: ContextoCapturaPwa, geracao: string, amostra: AmostraPwa) {
      if (envio.signal.aborted || !deps.sessaoValida()) return;
      let item = fila.at(-1);
      if (!item || item.selado || item.lote.geracao !== geracao) {
        if (fila.length >= limiteLotes) {
          if (!limiteInformado) deps.aoFalhar('Limite de pendências de percurso atingido.');
          limiteInformado = true;
          return;
        }
        const { operacao, viagemId, sessao } = contexto;
        item = {
          lote: {
            operacao,
            viagemId,
            sessao,
            chaveLote: crypto.randomUUID(),
            geracao,
            amostras: [],
          },
          selado: false,
          tentativas: 0,
          persistido: false,
        };
        fila.push(item);
      }
      item.lote.amostras.push(amostra);
      if (item.lote.amostras.length === AMOSTRAS_POR_LOTE) {
        item.selado = true;
        void persistirLote(item);
        if (fila[0] === item) void sincronizar();
      } else if (typeof navigator !== 'undefined' && !navigator.onLine) {
        // Sem internet, sela e persiste logo no IndexedDB para sobreviver ao fechamento do PWA.
        item.selado = true;
        void persistirLote(item);
      }
      agendar(Math.min(60_000, contexto.parametros.intervaloSegundos * 2000));
    },
    sincronizar,
    encerrar() {
      envio.abort();
      clearTimeout(temporizador);
      fila.length = 0;
    },
  };
}
