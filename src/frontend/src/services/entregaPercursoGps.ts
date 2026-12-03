import { ApiError } from './api/http';
import { percursoGpsApi, type LotePercursoGps } from './api/percursoGpsApi';
import type { AmostraPwa, ContextoCapturaPwa } from './capturaPeriodicaGpsPwa';
import { obterEpocaGravacaoFila, salvarItemNaFila } from './offline/filaOfflineDb';
import {
  TTL_FILA_OFFLINE_MS,
  grupoCausalDaViagem,
  type ItemFilaOffline,
} from './offline/filaOfflineTipos';
import { notificarMudancaFilaEntreAbas } from './offline/motorFilaOffline';
import type { Perfil } from '../types/usuario';

const AMOSTRAS_POR_LOTE = 50;
const LOTES_EM_MEMORIA = 4;
const JANELA_OFFLINE_MS = TTL_FILA_OFFLINE_MS;

type Pendente = { lote: LotePercursoGps; selado: boolean; tentativas: number };

export interface PersistenciaLotesPercurso {
  contaId: number;
  perfil: Perfil;
  geracaoSessao?: string | null;
  aoPersistirLote?: () => void;
}

function inicioDoLoteMs(lote: LotePercursoGps): number {
  const primeira = lote.amostras[0];
  if (!primeira) return Date.now();
  const parsed = Date.parse(primeira.tipo === 'PONTO' ? primeira.capturadoEm : primeira.inicioEm);
  return Number.isFinite(parsed) ? parsed : Date.now();
}

/**
 * Transporte de lotes periódicos de percurso GPS.
 * - Sem `persistencia` (flag `filaOffline` desligada): mantém o transporte original em memória.
 * - Com `persistencia` (flag `filaOffline` ligada): atua exclusivamente como produtor serializado
 *   para o IndexedDB protegido, delegando 100% do envio, ordenação causal e reconciliação ao
 *   `motorFilaOffline` (proprietário único).
 */
export function criarEntregaPercursoGps(deps: {
  sessaoValida: () => boolean;
  aoFalhar: (mensagem: string) => void;
  aoPerderAcesso: () => void;
  persistencia?: PersistenciaLotesPercurso;
  aoReceber?: (lote: LotePercursoGps, filaVazia: () => boolean) => void;
}) {
  if (deps.persistencia) {
    return criarProdutorPersistido(
      deps as Required<Pick<typeof deps, 'persistencia'>> & typeof deps,
    );
  }
  return criarTransporteEmMemoria(deps);
}

function criarProdutorPersistido(deps: {
  sessaoValida: () => boolean;
  aoFalhar: (mensagem: string) => void;
  aoPerderAcesso: () => void;
  persistencia: PersistenciaLotesPercurso;
}) {
  const { contaId, perfil, geracaoSessao, aoPersistirLote } = deps.persistencia;
  const epocaInicial = obterEpocaGravacaoFila();
  let encerrado = false;
  let loteAberto: LotePercursoGps | null = null;
  let temporizador: ReturnType<typeof setTimeout> | undefined;
  let cadeiaPersistencia: Promise<void> = Promise.resolve();
  let limiteInformado = false;

  function enfileirarPersistenciaSerial(lote: LotePercursoGps): Promise<void> {
    if (lote.amostras.length === 0) return Promise.resolve();
    const inicio = inicioDoLoteMs(lote);
    const registro: ItemFilaOffline = {
      id: lote.chaveLote,
      sequencia: 0,
      contaId,
      perfil,
      geracaoSessao: geracaoSessao ?? null,
      grupoCausal: grupoCausalDaViagem(
        lote.operacao,
        lote.viagemId,
        lote.operacao === 'SVO' ? lote.viagemId : null,
      ),
      chaveDeduplicacao: `LOTE:${lote.chaveLote}`,
      tipo: 'LOTE_PERCURSO_GPS',
      resumo: `Lote de percurso (${lote.amostras.length} amostras)`,
      payload: { tipo: 'LOTE_PERCURSO_GPS', dados: { lote } },
      ocorridoEm: new Date(inicio).toISOString(),
      criadoEm: Date.now(),
      expiraEm: inicio + JANELA_OFFLINE_MS,
      status: 'PENDENTE',
      tentativas: 0,
      proximoEnvioEm: null,
      ultimoErro: null,
    };

    cadeiaPersistencia = cadeiaPersistencia
      .then(async () => {
        if (encerrado || !deps.sessaoValida()) return;
        await salvarItemNaFila(registro, undefined, epocaInicial);
        limiteInformado = false;
        notificarMudancaFilaEntreAbas('ATUALIZADA', contaId);
        aoPersistirLote?.();
      })
      .catch((erro: unknown) => {
        if (encerrado || !deps.sessaoValida()) return;
        const msg =
          erro instanceof Error
            ? erro.message
            : 'Não foi possível persistir o lote de percurso na fila offline.';
        if (!limiteInformado) {
          deps.aoFalhar(msg);
          limiteInformado = true;
        }
      });
    return cadeiaPersistencia;
  }

  function selarEPersistirAtual(): Promise<void> {
    clearTimeout(temporizador);
    temporizador = undefined;
    if (!loteAberto || loteAberto.amostras.length === 0) return cadeiaPersistencia;
    const selado = loteAberto;
    loteAberto = null;
    return enfileirarPersistenciaSerial(selado);
  }

  function agendarSelagem(ms: number) {
    if (temporizador !== undefined || encerrado) return;
    temporizador = setTimeout(() => {
      temporizador = undefined;
      void selarEPersistirAtual();
    }, ms);
  }

  return {
    adicionar(contexto: ContextoCapturaPwa, geracao: string, amostra: AmostraPwa) {
      if (encerrado || !deps.sessaoValida()) return;
      if (
        loteAberto &&
        (loteAberto.geracao !== geracao ||
          loteAberto.operacao !== contexto.operacao ||
          loteAberto.viagemId !== contexto.viagemId ||
          loteAberto.sessao !== contexto.sessao)
      ) {
        void selarEPersistirAtual();
      }
      if (!loteAberto) {
        loteAberto = {
          operacao: contexto.operacao,
          viagemId: contexto.viagemId,
          sessao: contexto.sessao,
          chaveLote: crypto.randomUUID(),
          geracao,
          amostras: [],
        };
      }
      loteAberto.amostras.push(amostra);
      if (
        loteAberto.amostras.length >= AMOSTRAS_POR_LOTE ||
        (typeof navigator !== 'undefined' && !navigator.onLine)
      ) {
        void selarEPersistirAtual();
        return;
      }
      agendarSelagem(Math.min(60_000, contexto.parametros.intervaloSegundos * 2000));
    },
    async sincronizar() {
      if (encerrado || !deps.sessaoValida()) return;
      await selarEPersistirAtual();
      aoPersistirLote?.();
    },
    encerrar() {
      encerrado = true;
      clearTimeout(temporizador);
      temporizador = undefined;
      loteAberto = null;
    },
  };
}

function criarTransporteEmMemoria(deps: {
  sessaoValida: () => boolean;
  aoFalhar: (mensagem: string) => void;
  aoPerderAcesso: () => void;
  aoReceber?: (lote: LotePercursoGps, filaVazia: () => boolean) => void;
}) {
  const fila: Pendente[] = [];
  const envio = new AbortController();
  let temporizador: ReturnType<typeof setTimeout> | undefined;
  let enviando = false;
  let limiteInformado = false;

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
          deps.aoFalhar('Um lote de percurso excedeu a janela de sincronização.');
          continue;
        }
        item.selado = true;
        try {
          const recebido = await percursoGpsApi.enviarLote(item.lote, envio.signal);
          if (envio.signal.aborted || !deps.sessaoValida()) return;
          if (recebido.chaveLote !== item.lote.chaveLote) {
            throw new Error('Confirmação de lote incompatível.');
          }
          fila.shift();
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
        if (fila.length >= LOTES_EM_MEMORIA) {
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
        };
        fila.push(item);
      }
      item.lote.amostras.push(amostra);
      if (item.lote.amostras.length === AMOSTRAS_POR_LOTE) {
        item.selado = true;
        if (fila[0] === item) void sincronizar();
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
