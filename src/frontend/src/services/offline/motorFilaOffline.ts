import { CODIGOS_REENVIAR_FOTO } from '../../types/evidenciaOdometro';
import type { Viagem } from '../../types/viagem';
import { novaChaveIdempotencia } from '../../utils/fotoOdometro';
import { reconciliarOperacaoGps } from '../../pages/viagens/reconciliarOperacaoGps';
import type {
  ContextoReconciliacaoOperacao,
  EstadoReconciliacaoOperacao,
} from '../../pages/viagens/useMarcoGps';
import { evidenciasOdometroApi } from '../api/evidenciasOdometroApi';
import { ApiError, CODIGO_CANCELADO, mensagemDeErro, tokenStorage } from '../api/http';
import { paradasAdministrativasApi } from '../api/paradasAdministrativasApi';
import { percursoGpsApi } from '../api/percursoGpsApi';
import { viagensApi } from '../api/viagensApi';
import {
  atualizarItemNaFila,
  listarItensDaConta,
  obterMidiaOffline,
  removerItemEMidiaDaFila,
  removerMidiaOffline,
} from './filaOfflineDb';
import {
  FOLGA_EXPIRACAO_EVIDENCIA_MS,
  MAX_REENVIOS_FOTO_EXPIRADA,
  atualizarFotoPendenteNoItem,
  calcularBackoffMs,
  extrairFotoPendente,
  type EstadoMotorFilaOffline,
  type EtapaSyncAtiva,
  type EventoItemSincronizado,
  type ItemFilaOffline,
  type RegistroReferenciaOffline,
} from './filaOfflineTipos';

const CANAL_FILA = 'fsph_fila_operacional';
const TRAVA_SYNC = 'fsph-sync-fila-operacional';

export interface SnapshotMotorFila {
  estadoMotor: EstadoMotorFilaOffline;
  etapaSyncAtiva: EtapaSyncAtiva;
  itemSincronizandoId: string | null;
}

export interface DepsMotorFilaOffline {
  contaId: () => number | null;
  sessaoValida: () => boolean;
  estaOnline?: () => boolean;
  agora?: () => number;
  aoMudarFila?: () => void | Promise<void>;
  aoMudarEstadoMotor?: (snapshot: SnapshotMotorFila) => void;
  aoSincronizarItem?: (evento: EventoItemSincronizado) => void;
  reconciliarOperacao?: (
    registro: Viagem,
    contexto: ContextoReconciliacaoOperacao,
    signal: AbortSignal,
  ) => Promise<EstadoReconciliacaoOperacao>;
}

function ehErroAutorizacao(erro: unknown): boolean {
  return erro instanceof ApiError && (erro.status === 401 || erro.status === 403);
}

function ehErroTransitorio(erro: unknown): boolean {
  if (!(erro instanceof ApiError)) return true;
  return erro.status === 0 || erro.status === 408 || erro.status === 429 || erro.status >= 500;
}

function ehErroReenviarFoto(erro: unknown): boolean {
  return (
    erro instanceof ApiError &&
    erro.codigo !== undefined &&
    (CODIGOS_REENVIAR_FOTO as readonly string[]).includes(erro.codigo)
  );
}

function evidenciaAindaValida(expiraEm: string | null, agoraMs: number): boolean {
  if (!expiraEm) return false;
  const expiraMs = Date.parse(expiraEm);
  if (!Number.isFinite(expiraMs)) return false;
  return expiraMs - agoraMs > FOLGA_EXPIRACAO_EVIDENCIA_MS;
}

function contextoReconciliacaoDoItem(
  item: ItemFilaOffline,
): { registro: RegistroReferenciaOffline; contexto: ContextoReconciliacaoOperacao } | null {
  switch (item.payload.tipo) {
    case 'INICIAR_VIAGEM':
      return {
        registro: item.payload.dados.viagem,
        contexto: {
          operacao: item.payload.dados.viagem.tipo_operacao,
          registroId: item.payload.dados.viagem.id,
          etapa: 'SAIDA',
          versao: item.payload.dados.marcoGps?.versao ?? null,
          deslocamentoId: item.payload.dados.marcoGps?.deslocamentoId ?? null,
        },
      };
    case 'CHEGADA_LOCAL_SVO':
      return {
        registro: item.payload.dados.viagem,
        contexto: {
          operacao: 'SVO',
          registroId: item.payload.dados.viagem.id,
          etapa: 'CHEGADA',
          versao: item.payload.dados.marcoGps?.versao ?? null,
          deslocamentoId: item.payload.dados.marcoGps?.deslocamentoId ?? null,
        },
      };
    case 'FINALIZAR_VIAGEM':
      return {
        registro: item.payload.dados.viagem,
        contexto: {
          operacao: item.payload.dados.viagem.tipo_operacao,
          registroId: item.payload.dados.viagem.id,
          etapa: item.payload.dados.somenteOrdem ? 'ENTREGA' : 'FINAL',
          versao: item.payload.dados.marcoGps?.versao ?? null,
          deslocamentoId: item.payload.dados.marcoGps?.deslocamentoId ?? null,
        },
      };
    case 'FINALIZAR_DESLOCAMENTO_SVO':
      return {
        registro: item.payload.dados.viagem,
        contexto: {
          operacao: 'SVO',
          registroId: item.payload.dados.ordemReferenciaId,
          etapa: 'FINAL',
          versao: item.payload.dados.marcoGps?.versao ?? null,
          deslocamentoId: item.payload.dados.deslocamentoId,
        },
      };
    default:
      return null;
  }
}

async function comTravaMultiAba<T>(acao: () => Promise<T>): Promise<T | undefined> {
  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    return navigator.locks
      .request(TRAVA_SYNC, { ifAvailable: true }, async (lock) => {
        if (!lock) return undefined;
        return acao();
      })
      .catch(() => acao());
  }
  return acao();
}

export function notificarMudancaFilaEntreAbas(
  tipo: 'ATUALIZADA' | 'LIMPA',
  contaId?: number,
): void {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const canal = new BroadcastChannel(CANAL_FILA);
    canal.postMessage({ tipo, contaId });
    canal.close();
  } catch {
    /* BroadcastChannel indisponível. */
  }
}

export function criarMotorFilaOffline(deps: DepsMotorFilaOffline) {
  const estaOnline = () =>
    deps.estaOnline
      ? deps.estaOnline()
      : typeof navigator === 'undefined'
        ? true
        : navigator.onLine;
  const agora = () => (deps.agora ? deps.agora() : Date.now());
  const reconciliar = deps.reconciliarOperacao ?? reconciliarOperacaoGps;

  let geracao = 0;
  let executando = false;
  let pausadoPorSessao = false;
  let controlador: AbortController | null = null;
  let temporizadorBackoff: ReturnType<typeof setTimeout> | undefined;
  let snapshot: SnapshotMotorFila = {
    estadoMotor: 'OCIOSO',
    etapaSyncAtiva: null,
    itemSincronizandoId: null,
  };

  function emitirSnapshot(novo: SnapshotMotorFila) {
    if (
      snapshot.estadoMotor === novo.estadoMotor &&
      snapshot.etapaSyncAtiva === novo.etapaSyncAtiva &&
      snapshot.itemSincronizandoId === novo.itemSincronizandoId
    ) {
      return;
    }
    snapshot = novo;
    deps.aoMudarEstadoMotor?.(snapshot);
  }

  function limparTimer() {
    if (temporizadorBackoff !== undefined) {
      clearTimeout(temporizadorBackoff);
      temporizadorBackoff = undefined;
    }
  }

  function agendarProximaTentativa(ms: number, genEsperada: number) {
    limparTimer();
    if (genEsperada !== geracao || pausadoPorSessao || !estaOnline()) return;
    temporizadorBackoff = setTimeout(
      () => {
        temporizadorBackoff = undefined;
        if (genEsperada === geracao) {
          void sincronizar(false);
        }
      },
      Math.max(250, ms),
    );
  }

  async function derivarEstadoOcioso(contaId: number, genEsperada: number): Promise<void> {
    if (genEsperada !== geracao) return;
    const itens = await listarItensDaConta(contaId);
    if (genEsperada !== geracao) return;

    if (pausadoPorSessao) {
      emitirSnapshot({
        estadoMotor: 'PAUSADO_SESSAO',
        etapaSyncAtiva: null,
        itemSincronizandoId: null,
      });
      return;
    }

    if (itens.length === 0) {
      emitirSnapshot({ estadoMotor: 'OCIOSO', etapaSyncAtiva: null, itemSincronizandoId: null });
      return;
    }

    const pendentes = itens.filter((i) => i.status === 'PENDENTE' || i.status === 'SINCRONIZANDO');
    if (pendentes.length === 0) {
      emitirSnapshot({
        estadoMotor: 'SOMENTE_ATENCAO',
        etapaSyncAtiva: null,
        itemSincronizandoId: null,
      });
      return;
    }

    if (!estaOnline()) {
      emitirSnapshot({ estadoMotor: 'OFFLINE', etapaSyncAtiva: null, itemSincronizandoId: null });
      return;
    }

    const now = agora();
    const gruposBloqueados = new Set(
      itens
        .filter(
          (i) =>
            i.status === 'REQUER_ATENCAO' ||
            (i.status === 'EXPIRADO' && i.tipo !== 'LOTE_PERCURSO_GPS'),
        )
        .map((i) => i.grupoCausal),
    );
    const aguardandoBackoff = pendentes.filter(
      (i) =>
        !gruposBloqueados.has(i.grupoCausal) && i.proximoEnvioEm !== null && i.proximoEnvioEm > now,
    );
    if (aguardandoBackoff.length > 0) {
      const menorEspera = Math.min(
        ...aguardandoBackoff.map((i) => (i.proximoEnvioEm ?? now) - now),
      );
      agendarProximaTentativa(menorEspera, genEsperada);
      emitirSnapshot({
        estadoMotor: 'AGUARDANDO_BACKOFF',
        etapaSyncAtiva: null,
        itemSincronizandoId: null,
      });
      return;
    }

    emitirSnapshot({
      estadoMotor: 'SOMENTE_ATENCAO',
      etapaSyncAtiva: null,
      itemSincronizandoId: null,
    });
  }

  async function tentarReconciliarConflito(
    item: ItemFilaOffline,
    signal: AbortSignal,
  ): Promise<'CONCLUIDO' | 'REQUER_ATENCAO'> {
    const info = contextoReconciliacaoDoItem(item);
    if (!info) return 'REQUER_ATENCAO';
    try {
      const estado = await reconciliar(info.registro as unknown as Viagem, info.contexto, signal);
      if (estado.status === 'CONCLUIDO') {
        return 'CONCLUIDO';
      }
      return 'REQUER_ATENCAO';
    } catch {
      return 'REQUER_ATENCAO';
    }
  }

  async function enviarOperacaoPrincipal(
    item: ItemFilaOffline,
    evidenciaIdResolvido: string | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    switch (item.payload.tipo) {
      case 'INICIAR_VIAGEM': {
        const { viagem, kmInicial, marcoGps } = item.payload.dados;
        await viagensApi.iniciar(viagem, kmInicial, evidenciaIdResolvido, marcoGps);
        return;
      }
      case 'CHEGADA_LOCAL_SVO': {
        const { viagem, marcoGps } = item.payload.dados;
        await viagensApi.registrarChegadaLocalSvo(viagem.id, marcoGps);
        return;
      }
      case 'DECIDIR_PARADA_ADM': {
        const { viagemId, paradaId, versaoRoteiro, chaveIdempotencia, decisao } =
          item.payload.dados;
        await paradasAdministrativasApi.decidir(
          viagemId,
          paradaId,
          { versaoRoteiro, chaveIdempotencia, ...decisao },
          signal,
        );
        return;
      }
      case 'FINALIZAR_VIAGEM': {
        const { viagem, kmFinal, marcoGps } = item.payload.dados;
        await viagensApi.finalizar(viagem, kmFinal, evidenciaIdResolvido, marcoGps);
        return;
      }
      case 'FINALIZAR_DESLOCAMENTO_SVO': {
        const { deslocamentoId, kmFinal, marcoGps } = item.payload.dados;
        await viagensApi.finalizarDeslocamentoSvo(
          deslocamentoId,
          kmFinal,
          evidenciaIdResolvido,
          marcoGps,
        );
        return;
      }
      case 'LOTE_PERCURSO_GPS': {
        const { lote } = item.payload.dados;
        const recebido = await percursoGpsApi.enviarLote(lote, signal);
        if (recebido.chaveLote !== lote.chaveLote) {
          throw new ApiError('Confirmação de lote incompatível.', 502, [], 'RECIBO_LOTE_INVALIDO');
        }
      }
    }
  }

  async function processarItem(
    itemInicial: ItemFilaOffline,
    contaId: number,
    genEsperada: number,
    revisaoInicial: number,
    signal: AbortSignal,
  ): Promise<'CONCLUIDO' | 'PAUSADO_SESSAO' | 'BACKOFF' | 'ATENCAO' | 'EXPIRADO' | 'ABORTADO'> {
    const aindaValido = () =>
      !signal.aborted &&
      genEsperada === geracao &&
      deps.contaId() === contaId &&
      deps.sessaoValida() &&
      tokenStorage.revisao() === revisaoInicial;

    let item = itemInicial;
    const fotoInicial = extrairFotoPendente(item);

    // 1) Verificação de TTL 24 h antes do envio
    if (agora() > item.expiraEm) {
      if (fotoInicial) await removerMidiaOffline(fotoInicial.midiaId);
      if (item.tipo === 'LOTE_PERCURSO_GPS') {
        await removerItemEMidiaDaFila(item.id);
      } else {
        await atualizarItemNaFila({
          ...atualizarFotoPendenteNoItem(item, undefined),
          status: 'EXPIRADO',
          proximoEnvioEm: null,
          ultimoErro: {
            codigo: 'TTL_24H_EXPIRADO',
            mensagem: 'Este registro ultrapassou a janela de 24 horas aceita pelo servidor.',
          },
        });
      }
      await deps.aoMudarFila?.();
      notificarMudancaFilaEntreAbas('ATUALIZADA', contaId);
      return 'EXPIRADO';
    }

    // Marca como SINCRONIZANDO
    item = { ...item, status: 'SINCRONIZANDO' };
    await atualizarItemNaFila(item);
    await deps.aoMudarFila?.();

    const marcarAtencao = async (erro: { status?: number; codigo?: string; mensagem: string }) => {
      if (!aindaValido()) return;
      await atualizarItemNaFila({
        ...item,
        status: 'REQUER_ATENCAO',
        proximoEnvioEm: null,
        ultimoErro: erro,
      });
      await deps.aoMudarFila?.();
      notificarMudancaFilaEntreAbas('ATUALIZADA', contaId);
    };

    const concluirItem = async () => {
      const fotoAtual = extrairFotoPendente(item);
      await removerItemEMidiaDaFila(item.id, fotoAtual?.midiaId);
      deps.aoSincronizarItem?.({
        id: item.id,
        tipo: item.tipo,
        grupoCausal: item.grupoCausal,
        contaId,
      });
      await deps.aoMudarFila?.();
      notificarMudancaFilaEntreAbas('ATUALIZADA', contaId);
    };

    const agendarBackoffItem = async (erro: unknown) => {
      if (!aindaValido()) return;
      const tentativas = item.tentativas + 1;
      const retryAfter = erro instanceof ApiError ? erro.retryAfterSegundos : undefined;
      const espera = calcularBackoffMs(tentativas, retryAfter);
      await atualizarItemNaFila({
        ...item,
        status: 'PENDENTE',
        tentativas,
        proximoEnvioEm: agora() + espera,
        ultimoErro: {
          status: erro instanceof ApiError ? erro.status : 0,
          codigo: erro instanceof ApiError ? erro.codigo : undefined,
          mensagem: mensagemDeErro(erro),
        },
      });
      await deps.aoMudarFila?.();
      notificarMudancaFilaEntreAbas('ATUALIZADA', contaId);
    };

    // Loop controlado para suportar reenvio automático da foto em EVIDENCIA_EXPIRADA (Opção B)
    while (aindaValido()) {
      const fotoPendente = extrairFotoPendente(item);
      let evidenciaIdParaTransicao: string | undefined =
        item.payload.tipo === 'INICIAR_VIAGEM' ||
        item.payload.tipo === 'FINALIZAR_VIAGEM' ||
        item.payload.tipo === 'FINALIZAR_DESLOCAMENTO_SVO'
          ? item.payload.dados.evidenciaId
          : undefined;

      // ========== PASSO 1 (Opção B): Upload da foto do odômetro se pendente ou vencida (> 30 min) ==========
      if (fotoPendente) {
        const jaValida =
          fotoPendente.evidenciaIdObtido !== null &&
          evidenciaAindaValida(fotoPendente.evidenciaExpiraEm, agora());

        if (jaValida) {
          evidenciaIdParaTransicao = fotoPendente.evidenciaIdObtido!;
        } else {
          emitirSnapshot({
            estadoMotor: 'SINCRONIZANDO',
            etapaSyncAtiva: 'UPLOAD_FOTO',
            itemSincronizandoId: item.id,
          });

          const midia = await obterMidiaOffline(fotoPendente.midiaId, contaId);
          if (!aindaValido()) return 'ABORTADO';
          if (!midia) {
            await marcarAtencao({
              codigo: 'MIDIA_OFFLINE_AUSENTE',
              mensagem:
                'A foto do odômetro salva localmente não está mais disponível no navegador. Descarte e registre novamente.',
            });
            return 'ATENCAO';
          }

          // Se já havia evidenciaId vencido, renova a chave da foto antes de reenviar o Blob
          let chaveFoto = fotoPendente.chaveIdempotenciaFoto;
          if (fotoPendente.evidenciaIdObtido !== null) {
            chaveFoto = novaChaveIdempotencia();
            item = atualizarFotoPendenteNoItem(item, {
              ...fotoPendente,
              chaveIdempotenciaFoto: chaveFoto,
              evidenciaIdObtido: null,
              evidenciaExpiraEm: null,
            });
            await atualizarItemNaFila(item);
          }

          const arquivo = new File([midia.blob], midia.nomeArquivo, { type: midia.mimeType });
          try {
            const enviada = await evidenciasOdometroApi.enviar(
              { id: fotoPendente.viagemReferenciaId, tipo_operacao: fotoPendente.tipoOperacao },
              fotoPendente.fase,
              arquivo,
              { chaveIdempotencia: chaveFoto, signal },
            );
            if (!aindaValido()) return 'ABORTADO';
            if (!enviada?.id || typeof enviada.id !== 'string') {
              throw new ApiError(
                'Recibo inválido no envio da foto.',
                502,
                [],
                'RECIBO_FOTO_INVALIDO',
              );
            }
            item = atualizarFotoPendenteNoItem(item, {
              ...fotoPendente,
              chaveIdempotenciaFoto: chaveFoto,
              evidenciaIdObtido: enviada.id,
              evidenciaExpiraEm: enviada.expira_em,
            });
            await atualizarItemNaFila(item);
            evidenciaIdParaTransicao = enviada.id;
          } catch (erroUpload) {
            if (
              !aindaValido() ||
              (erroUpload instanceof ApiError && erroUpload.codigo === CODIGO_CANCELADO)
            ) {
              return 'ABORTADO';
            }
            if (ehErroAutorizacao(erroUpload)) {
              pausadoPorSessao = true;
              await atualizarItemNaFila({ ...item, status: 'PENDENTE' });
              await deps.aoMudarFila?.();
              return 'PAUSADO_SESSAO';
            }
            if (erroUpload instanceof ApiError && erroUpload.status === 409) {
              const reconciliado = await tentarReconciliarConflito(item, signal);
              if (!aindaValido()) return 'ABORTADO';
              if (reconciliado === 'CONCLUIDO') {
                await concluirItem();
                return 'CONCLUIDO';
              }
              await marcarAtencao({
                status: 409,
                codigo: erroUpload.codigo,
                mensagem: mensagemDeErro(erroUpload),
              });
              return 'ATENCAO';
            }
            if (ehErroTransitorio(erroUpload)) {
              await agendarBackoffItem(erroUpload);
              return 'BACKOFF';
            }
            await marcarAtencao({
              status: erroUpload instanceof ApiError ? erroUpload.status : undefined,
              codigo: erroUpload instanceof ApiError ? erroUpload.codigo : undefined,
              mensagem: mensagemDeErro(erroUpload),
            });
            return 'ATENCAO';
          }
        }
      }

      // ========== PASSO 2: Envio da transição / parada / lote operacional ==========
      emitirSnapshot({
        estadoMotor: 'SINCRONIZANDO',
        etapaSyncAtiva: 'ENVIO_OPERACIONAL',
        itemSincronizandoId: item.id,
      });

      try {
        await enviarOperacaoPrincipal(item, evidenciaIdParaTransicao, signal);
        if (!aindaValido()) return 'ABORTADO';
        await concluirItem();
        return 'CONCLUIDO';
      } catch (erroEnvio) {
        if (
          !aindaValido() ||
          (erroEnvio instanceof ApiError && erroEnvio.codigo === CODIGO_CANCELADO)
        ) {
          return 'ABORTADO';
        }
        if (ehErroAutorizacao(erroEnvio)) {
          pausadoPorSessao = true;
          await atualizarItemNaFila({ ...item, status: 'PENDENTE' });
          await deps.aoMudarFila?.();
          return 'PAUSADO_SESSAO';
        }

        // Opção B: se a foto STAGING venceu (30 min) entre o Passo 1 e o Passo 2, reenvia o Blob preservando o marco_gps
        const fotoAtual = extrairFotoPendente(item);
        if (
          fotoAtual &&
          ehErroReenviarFoto(erroEnvio) &&
          fotoAtual.tentativasReenvioFoto < MAX_REENVIOS_FOTO_EXPIRADA
        ) {
          item = atualizarFotoPendenteNoItem(item, {
            ...fotoAtual,
            chaveIdempotenciaFoto: novaChaveIdempotencia(),
            evidenciaIdObtido: null,
            evidenciaExpiraEm: null,
            tentativasReenvioFoto: fotoAtual.tentativasReenvioFoto + 1,
          });
          await atualizarItemNaFila(item);
          continue;
        }

        if (erroEnvio instanceof ApiError && erroEnvio.status === 409) {
          if (item.tipo === 'LOTE_PERCURSO_GPS') {
            await removerItemEMidiaDaFila(item.id);
            await deps.aoMudarFila?.();
            notificarMudancaFilaEntreAbas('ATUALIZADA', contaId);
            return 'ATENCAO';
          }
          const reconciliado = await tentarReconciliarConflito(item, signal);
          if (!aindaValido()) return 'ABORTADO';
          if (reconciliado === 'CONCLUIDO') {
            await concluirItem();
            return 'CONCLUIDO';
          }
          await marcarAtencao({
            status: 409,
            codigo: erroEnvio.codigo,
            mensagem: mensagemDeErro(erroEnvio),
          });
          return 'ATENCAO';
        }

        if (ehErroTransitorio(erroEnvio)) {
          await agendarBackoffItem(erroEnvio);
          return 'BACKOFF';
        }

        if (item.tipo === 'LOTE_PERCURSO_GPS') {
          await removerItemEMidiaDaFila(item.id);
          await deps.aoMudarFila?.();
          notificarMudancaFilaEntreAbas('ATUALIZADA', contaId);
          return 'ATENCAO';
        }

        await marcarAtencao({
          status: erroEnvio instanceof ApiError ? erroEnvio.status : undefined,
          codigo: erroEnvio instanceof ApiError ? erroEnvio.codigo : undefined,
          mensagem: mensagemDeErro(erroEnvio),
        });
        return 'ATENCAO';
      }
    }

    return 'ABORTADO';
  }

  async function sincronizar(forcarIgnorarBackoff = false): Promise<void> {
    if (executando) return;
    const contaId = deps.contaId();
    if (contaId === null || !deps.sessaoValida()) {
      pausadoPorSessao = true;
      emitirSnapshot({
        estadoMotor: contaId === null ? 'OCIOSO' : 'PAUSADO_SESSAO',
        etapaSyncAtiva: null,
        itemSincronizandoId: null,
      });
      return;
    }

    if (!estaOnline()) {
      const genAtual = geracao;
      await derivarEstadoOcioso(contaId, genAtual);
      return;
    }

    pausadoPorSessao = false;
    limparTimer();

    const genAtual = geracao;
    const revisaoInicial = tokenStorage.revisao();

    await comTravaMultiAba(async () => {
      if (executando || genAtual !== geracao) return;
      executando = true;
      const ctrl = new AbortController();
      controlador = ctrl;
      try {
        while (
          !ctrl.signal.aborted &&
          genAtual === geracao &&
          deps.contaId() === contaId &&
          deps.sessaoValida() &&
          tokenStorage.revisao() === revisaoInicial &&
          estaOnline()
        ) {
          const itens = await listarItensDaConta(contaId);
          if (ctrl.signal.aborted || genAtual !== geracao) break;

          const now = agora();
          const gruposBloqueados = new Set<string>();
          let proximo: ItemFilaOffline | undefined;

          for (const candidato of itens) {
            if (gruposBloqueados.has(candidato.grupoCausal)) continue;

            if (
              candidato.status === 'REQUER_ATENCAO' ||
              (candidato.status === 'EXPIRADO' && candidato.tipo !== 'LOTE_PERCURSO_GPS')
            ) {
              gruposBloqueados.add(candidato.grupoCausal);
              continue;
            }

            if (candidato.status !== 'PENDENTE' && candidato.status !== 'SINCRONIZANDO') {
              continue;
            }

            if (
              !forcarIgnorarBackoff &&
              candidato.proximoEnvioEm !== null &&
              candidato.proximoEnvioEm > now
            ) {
              gruposBloqueados.add(candidato.grupoCausal);
              continue;
            }

            proximo = candidato;
            break;
          }

          if (!proximo) break;

          const resultado = await processarItem(
            proximo,
            contaId,
            genAtual,
            revisaoInicial,
            ctrl.signal,
          );
          if (resultado === 'PAUSADO_SESSAO' || resultado === 'ABORTADO') {
            break;
          }
          // Após um ciclo forçado, respeita backoff caso um item tenha falhado novamente.
          forcarIgnorarBackoff = false;
        }
      } finally {
        if (controlador === ctrl) controlador = null;
        executando = false;
        if (genAtual === geracao && deps.contaId() === contaId) {
          await derivarEstadoOcioso(contaId, genAtual);
        }
      }
    });
  }

  function interromper() {
    geracao += 1;
    limparTimer();
    controlador?.abort();
    controlador = null;
    executando = false;
    pausadoPorSessao = false;
    emitirSnapshot({ estadoMotor: 'OCIOSO', etapaSyncAtiva: null, itemSincronizandoId: null });
  }

  function retomarAposReautenticacao() {
    pausadoPorSessao = false;
    void sincronizar(false);
  }

  return {
    sincronizar,
    interromper,
    retomarAposReautenticacao,
    snapshot: () => snapshot,
  };
}
