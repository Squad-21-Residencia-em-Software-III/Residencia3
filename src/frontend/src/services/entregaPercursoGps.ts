import { ApiError } from './api/http';
import { percursoGpsApi, type LotePercursoGps } from './api/percursoGpsApi';
import type { AmostraPwa, ContextoCapturaPwa } from './capturaPeriodicaGpsPwa';
import {
  obterEpocaGravacaoFila,
  salvarItemNaFila,
  atualizarLoteAberto,
  registrarFalhaPersistenciaGps,
} from './offline/filaOfflineDb';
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
  return { ...criarTransporteEmMemoria(deps), drenado: () => true };
}

const produtoresAtivos = new Set<{
  contaId: number;
  perfil: Perfil;
  drenar: (grupos: string[]) => Promise<void>;
}>();

export async function drenarPersistenciaPercurso(
  contaId: number,
  perfil: Perfil,
  grupos: string[],
) {
  await Promise.all(
    Array.from(produtoresAtivos)
      .filter((produtor) => produtor.contaId === contaId && produtor.perfil === perfil)
      .map((produtor) => produtor.drenar(grupos)),
  );
}

function criarProdutorPersistido(deps: {
  sessaoValida: () => boolean;
  aoFalhar: (mensagem: string) => void;
  persistencia: PersistenciaLotesPercurso;
}) {
  const { contaId, perfil, geracaoSessao, aoPersistirLote } = deps.persistencia;
  const epocaInicial = obterEpocaGravacaoFila();
  let encerrado = false;
  let cadeiaPersistencia: Promise<void> = Promise.resolve();
  let pendentes = 0;
  let aberto: { id: string; grupo: string; geracao: string; sessao: string } | undefined;
  const autorizado = () => deps.sessaoValida() && epocaInicial === obterEpocaGravacaoFila();
  async function selarAberto() {
    const anterior = aberto;
    if (!anterior) return;
    await atualizarLoteAberto(anterior.id, undefined, autorizado, AMOSTRAS_POR_LOTE);
    if (aberto === anterior) aberto = undefined;
  }
  const falhas = new Map<string, string>();
  const perdasPersistidas = new Set<string>();
  const produtor = {
    contaId,
    perfil,
    async drenar(grupos: string[]) {
      await cadeiaPersistencia;
      if (!autorizado()) {
        produtoresAtivos.delete(produtor);
        return;
      }
      for (const grupo of grupos) {
        const falha = falhas.get(grupo);
        if (falha && !perdasPersistidas.has(grupo)) throw new Error(falha);
      }
      if (aberto && grupos.includes(aberto.grupo)) await selarAberto();
    },
  };
  produtoresAtivos.add(produtor);

  function registrarFalha(grupo: string, erro: unknown) {
    if (!deps.sessaoValida()) return;
    const detalhe = erro instanceof Error ? ' ' + erro.message : '';
    const mensagem = 'Parte do percurso não pôde ser guardada. Há uma lacuna de GPS.' + detalhe;
    if (!falhas.has(grupo)) deps.aoFalhar(mensagem);
    falhas.set(grupo, mensagem);
  }

  return {
    adicionar(contexto: ContextoCapturaPwa, geracao: string, amostra: AmostraPwa) {
      if (encerrado || !deps.sessaoValida()) return;
      const grupo = grupoCausalDaViagem(
        contexto.operacao,
        contexto.viagemId,
        contexto.operacao === 'SVO' ? contexto.viagemId : null,
      );
      const lote: LotePercursoGps = {
        operacao: contexto.operacao,
        viagemId: contexto.viagemId,
        sessao: contexto.sessao,
        chaveLote: crypto.randomUUID(),
        geracao,
        amostras: [amostra],
      };
      const inicio = inicioDoLoteMs(lote);
      const registro: ItemFilaOffline = {
        id: lote.chaveLote,
        sequencia: 0,
        contaId,
        perfil,
        geracaoSessao: geracaoSessao ?? null,
        grupoCausal: grupo,
        chaveDeduplicacao: 'LOTE:' + lote.chaveLote,
        tipo: 'LOTE_PERCURSO_GPS',
        resumo: 'Lote de percurso',
        loteAbertoAte: Date.now() + Math.min(60_000, contexto.parametros.intervaloSegundos * 2000),
        payload: { tipo: 'LOTE_PERCURSO_GPS', dados: { lote } },
        ocorridoEm: new Date(inicio).toISOString(),
        criadoEm: Date.now(),
        expiraEm: inicio + JANELA_OFFLINE_MS,
        status: 'PENDENTE',
        tentativas: 0,
        proximoEnvioEm: null,
        ultimoErro: null,
      };
      const informarPerda = async (erro: unknown) => {
        const jaInformada = falhas.has(grupo);
        registrarFalha(grupo, erro);
        if (!jaInformada && autorizado()) {
          await registrarFalhaPersistenciaGps(registro, autorizado).then(
            () => perdasPersistidas.add(grupo),
            () => undefined,
          );
          notificarMudancaFilaEntreAbas('ATUALIZADA', contaId);
          aoPersistirLote?.();
        }
      };
      if (pendentes >= AMOSTRAS_POR_LOTE) {
        void informarPerda(undefined);
        return;
      }
      pendentes += 1;
      cadeiaPersistencia = cadeiaPersistencia
        .then(async () => {
          if (!autorizado()) return;
          if (
            aberto &&
            aberto.grupo === grupo &&
            aberto.geracao === geracao &&
            aberto.sessao === contexto.sessao &&
            (await atualizarLoteAberto(aberto.id, amostra, autorizado, AMOSTRAS_POR_LOTE))
          ) {
            aoPersistirLote?.();
            return;
          }
          await selarAberto();
          await salvarItemNaFila(registro, undefined, epocaInicial, autorizado);
          aberto = { id: lote.chaveLote, grupo, geracao, sessao: contexto.sessao };
          notificarMudancaFilaEntreAbas('ATUALIZADA', contaId);
          aoPersistirLote?.();
        })
        .catch(informarPerda)
        .finally(() => {
          pendentes -= 1;
        });
    },
    async sincronizar() {
      await cadeiaPersistencia;
      await selarAberto();
      if (autorizado()) aoPersistirLote?.();
    },
    drenado() {
      return pendentes === 0 && falhas.size === 0;
    },
    encerrar() {
      encerrado = true;
      void cadeiaPersistencia
        .then(selarAberto)
        .catch((erro: unknown) => {
          if (aberto) registrarFalha(aberto.grupo, erro);
        })
        .finally(() => {
          if (falhas.size === perdasPersistidas.size || !deps.sessaoValida())
            produtoresAtivos.delete(produtor);
        });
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
