import {
  reconciliarDeslocamentoSvo,
  reconciliarOperacaoGps,
} from '../../pages/viagens/reconciliarOperacaoGps';
import type {
  ContextoReconciliacaoOperacao,
  EstadoReconciliacaoOperacao,
} from '../../pages/viagens/useMarcoGps';
import type { Perfil } from '../../types/usuario';
import type { Viagem } from '../../types/viagem';
import { evidenciasOdometroApi } from '../api/evidenciasOdometroApi';
import { ApiError, CODIGO_CANCELADO, mensagemDeErro, tokenStorage } from '../api/http';
import { paradasAdministrativasApi } from '../api/paradasAdministrativasApi';
import { percursoGpsApi, type LotePercursoGps } from '../api/percursoGpsApi';
import { roteiroAdministrativoApi } from '../api/roteiroAdministrativoApi';
import { viagensApi } from '../api/viagensApi';
import {
  adquirirLeaseSincronizacao,
  atualizarItemNaFila,
  executarLimpezaPendenteSeHouver,
  liberarLeaseSincronizacao,
  listarItensDaConta,
  obterEpocaGravacaoFila,
  obterMidiaOffline,
  removerItemEMidiaDaFila,
  removerMidiaOffline,
  renovarLeaseSincronizacao,
  varrerExpiracaoFilaOffline,
} from './filaOfflineDb';
import {
  FOLGA_EXPIRACAO_EVIDENCIA_MS,
  MAX_REENVIOS_FOTO_EXPIRADA,
  atualizarFotoPendenteNoItem,
  calcularBackoffMs,
  extrairFotoPendente,
  gerarUuidFila,
  sanitizarItemExpirado,
  type EstadoMotorFilaOffline,
  type EtapaSyncAtiva,
  type EventoItemSincronizado,
  type FotoOdometroNaFila,
  type ItemFilaOffline,
  type RegistroReferenciaOffline,
} from './filaOfflineTipos';

export const CANAL_FILA_OFFLINE = 'fsph_fila_operacional';
export const EVENTO_LOTE_PERCURSO_SINCRONIZADO = 'fsph:lote-percurso-sincronizado';
const NOME_LOCK_SINCRONIZACAO = 'fsph_fila_offline_sync';
const LEASE_TTL_MS = 30_000;
const LEASE_RENOVACAO_MS = 10_000;

export interface DetalheLotePercursoSincronizado {
  contaId: number;
  perfil: Perfil;
  lote: LotePercursoGps;
}

export interface MensagemCanalFila {
  tipo: 'ATUALIZADA' | 'LIMPA' | 'SINCRONIZACAO_CONCLUIDA';
  contaId?: number;
}

export interface ProgressoSincronizacaoFila {
  estado: EstadoMotorFilaOffline;
  itemAtualId: string | null;
  etapaAtiva: EtapaSyncAtiva;
  proximoEnvioEm: number | null;
  erroTrava?: string | null;
}

export interface DependenciasMotorFila {
  obterContaAtiva: () => {
    contaId: number;
    perfil: Perfil;
    geracaoSessao?: string | null;
  } | null;
  sessaoValida: () => boolean;
  agora?: () => number;
  aoMudarProgresso?: (progresso: ProgressoSincronizacaoFila) => void;
  aoSincronizarItem?: (evento: EventoItemSincronizado) => void;
  aoAtualizarLista?: () => void;
}

export function notificarMudancaFilaEntreAbas(
  tipo: MensagemCanalFila['tipo'],
  contaId?: number,
): void {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const canal = new BroadcastChannel(CANAL_FILA_OFFLINE);
    canal.postMessage({ tipo, contaId } satisfies MensagemCanalFila);
    canal.close();
  } catch {
    /* BroadcastChannel pode estar indisponível em contextos restritos. */
  }
}

function emitirLotePercursoSincronizado(detalhe: DetalheLotePercursoSincronizado): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(
      new CustomEvent<DetalheLotePercursoSincronizado>(EVENTO_LOTE_PERCURSO_SINCRONIZADO, {
        detail: detalhe,
      }),
    );
  } catch {
    /* Ambiente sem DOM completo. */
  }
}

function registroParaViagemMinima(ref: RegistroReferenciaOffline): Viagem {
  return {
    id: ref.id,
    tipo_operacao: ref.tipo_operacao,
    solicitacao_id: ref.solicitacao_id,
    veiculo_id: ref.veiculo_id,
    motorista_id: ref.motorista_id,
    status: ref.status,
    km_inicial: null,
    km_final: null,
  } as Viagem;
}

function erroDeRedeOuTransitorio(erro: unknown): boolean {
  if (!(erro instanceof ApiError)) return true;
  return erro.status === 0 || erro.status === 408 || erro.status === 429 || erro.status >= 500;
}

function erroDeAutenticacao(erro: unknown): boolean {
  return erro instanceof ApiError && (erro.status === 401 || erro.status === 403);
}

function erroEvidenciaExpirada(erro: unknown): boolean {
  return (
    erro instanceof ApiError &&
    (erro.codigo === 'EVIDENCIA_EXPIRADA' ||
      (erro.status === 422 && /evid[êe]ncia.*expirad|provis[óo]ri/i.test(erro.message)))
  );
}

function evidenciaAindaValida(foto: FotoOdometroNaFila, agoraMs: number): boolean {
  if (!foto.evidenciaIdObtido || !foto.evidenciaExpiraEm) return false;
  const expiraMs = Date.parse(foto.evidenciaExpiraEm);
  if (!Number.isFinite(expiraMs)) return false;
  return expiraMs - agoraMs > FOLGA_EXPIRACAO_EVIDENCIA_MS;
}

function temIdempotenciaComprovada(item: ItemFilaOffline): boolean {
  switch (item.payload.tipo) {
    case 'DECIDIR_PARADA_ADM':
      return Boolean(item.payload.dados.chaveIdempotencia);
    case 'LOTE_PERCURSO_GPS':
      return Boolean(item.payload.dados.lote.chaveLote);
    case 'INICIAR_VIAGEM':
    case 'CHEGADA_LOCAL_SVO':
    case 'FINALIZAR_VIAGEM':
    case 'FINALIZAR_DESLOCAMENTO_SVO':
      return Boolean(item.payload.dados.marcoGps?.chave);
    case 'EXPIRADO_SANITIZADO':
      return false;
  }
}

function versaoCongeladaDoItem(item: ItemFilaOffline): number | undefined {
  switch (item.payload.tipo) {
    case 'INICIAR_VIAGEM':
    case 'CHEGADA_LOCAL_SVO':
    case 'FINALIZAR_VIAGEM':
    case 'FINALIZAR_DESLOCAMENTO_SVO':
      return item.payload.dados.marcoGps?.versao ?? undefined;
    default:
      return undefined;
  }
}

function contextoReconciliacaoDoItem(
  item: ItemFilaOffline,
): { viagem: Viagem; contexto: ContextoReconciliacaoOperacao } | null {
  switch (item.payload.tipo) {
    case 'INICIAR_VIAGEM': {
      const { viagem, marcoGps } = item.payload.dados;
      return {
        viagem: registroParaViagemMinima(viagem),
        contexto: {
          operacao: viagem.tipo_operacao,
          registroId: viagem.id,
          etapa: 'SAIDA',
          versao: marcoGps?.versao ?? null,
          deslocamentoId: marcoGps?.deslocamentoId ?? null,
        },
      };
    }
    case 'CHEGADA_LOCAL_SVO': {
      const { viagem, marcoGps } = item.payload.dados;
      return {
        viagem: registroParaViagemMinima(viagem),
        contexto: {
          operacao: 'SVO',
          registroId: viagem.id,
          etapa: 'CHEGADA',
          versao: marcoGps?.versao ?? null,
          deslocamentoId: marcoGps?.deslocamentoId ?? null,
        },
      };
    }
    case 'FINALIZAR_VIAGEM': {
      const { viagem, marcoGps, somenteOrdem } = item.payload.dados;
      return {
        viagem: registroParaViagemMinima(viagem),
        contexto: {
          operacao: viagem.tipo_operacao,
          registroId: viagem.id,
          etapa: somenteOrdem ? 'ENTREGA' : 'FINAL',
          versao: marcoGps?.versao ?? null,
          deslocamentoId: marcoGps?.deslocamentoId ?? null,
        },
      };
    }
    default:
      return null;
  }
}

export type ResultadoTrava<T> =
  { executou: true; resultado: T } | { executou: false; motivo: 'OCUPADA' | 'TRAVA_INDISPONIVEL' };

const ID_ABA_LOCAL = `aba_${gerarUuidFila()}`;

/**
 * Executa uma seção crítica com exclusão mútua real entre abas.
 * - Camada 1: Web Locks (`navigator.locks.request`), sem NUNCA reexecutar a callback fora da trava
 *   quando o erro foi lançado pela própria callback.
 * - Camada 2: Lease transacional no IndexedDB (`controle_trava`) com renovação periódica.
 * - Se nenhuma camada conseguir garantir exclusividade, bloqueia a execução sem rodar sem trava.
 */
export async function comTravaDeSincronizacao<T>(
  acao: () => Promise<T>,
  agora: () => number = Date.now,
): Promise<ResultadoTrava<T>> {
  const locks =
    typeof navigator !== 'undefined' && 'locks' in navigator
      ? (navigator as Navigator & { locks?: LockManager }).locks
      : undefined;

  if (locks && typeof locks.request === 'function') {
    let erroDaCallback: unknown = undefined;
    let houveErroDaCallback = false;
    let executou = false;
    let resultado!: T;
    let falhaDaApiDeLocks = false;

    try {
      await locks.request(NOME_LOCK_SINCRONIZACAO, { ifAvailable: true }, async (lock) => {
        if (!lock) return;
        executou = true;
        try {
          resultado = await acao();
        } catch (erro) {
          houveErroDaCallback = true;
          erroDaCallback = erro;
        }
      });
    } catch {
      falhaDaApiDeLocks = true;
    }

    if (houveErroDaCallback) {
      throw erroDaCallback;
    }
    if (!falhaDaApiDeLocks) {
      return executou ? { executou: true, resultado } : { executou: false, motivo: 'OCUPADA' };
    }
  }

  // Fallback transacional em IndexedDB quando Web Locks está ausente ou bloqueado.
  const adquiriu = await adquirirLeaseSincronizacao(ID_ABA_LOCAL, LEASE_TTL_MS, agora());
  if (!adquiriu) {
    return { executou: false, motivo: 'OCUPADA' };
  }
  const renovador = setInterval(() => {
    void renovarLeaseSincronizacao(ID_ABA_LOCAL, LEASE_TTL_MS, agora());
  }, LEASE_RENOVACAO_MS);

  try {
    const resultado = await acao();
    return { executou: true, resultado };
  } finally {
    clearInterval(renovador);
    await liberarLeaseSincronizacao(ID_ABA_LOCAL);
  }
}

export type ResultadoProcessamentoItem =
  'SINCRONIZADO' | 'BACKOFF' | 'PAUSADO_SESSAO' | 'ATENCAO' | 'EXPIRADO' | 'CANCELADO';

type DecisaoPreValidacao =
  | { status: 'PENDENTE' }
  | { status: 'CONCLUIDO' }
  | { status: 'OBSOLETO'; motivo: string }
  | { status: 'INDETERMINADO'; motivo: string };

export function criarMotorFilaOffline(deps: DependenciasMotorFila) {
  const agora = deps.agora ?? Date.now;
  let controleAtivo: AbortController | null = null;
  let rodando = false;

  const emitirProgresso = (progresso: ProgressoSincronizacaoFila) => {
    deps.aoMudarProgresso?.(progresso);
  };

  function contextoAindaValido(
    contaEsperada: { contaId: number; perfil: Perfil; geracaoSessao?: string | null },
    revisaoTokenInicial: number,
    epocaInicial: number,
    signal: AbortSignal,
  ): boolean {
    if (signal.aborted || !deps.sessaoValida()) return false;
    if (tokenStorage.revisao() !== revisaoTokenInicial) return false;
    if (obterEpocaGravacaoFila() !== epocaInicial) return false;
    const atual = deps.obterContaAtiva();
    if (!atual) return false;
    if (atual.contaId !== contaEsperada.contaId || atual.perfil !== contaEsperada.perfil) {
      return false;
    }
    if (
      contaEsperada.geracaoSessao &&
      atual.geracaoSessao &&
      atual.geracaoSessao !== contaEsperada.geracaoSessao
    ) {
      return false;
    }
    return true;
  }

  /**
   * Revalidação canônica obrigatória imediatamente antes de cada upload ou mutação.
   * Nunca altera a versão, atribuição ou alvo congelado no payload.
   */
  async function revalidarAntesDeEnviar(
    item: ItemFilaOffline,
    signal: AbortSignal,
  ): Promise<DecisaoPreValidacao> {
    switch (item.payload.tipo) {
      case 'EXPIRADO_SANITIZADO':
        return { status: 'OBSOLETO', motivo: item.payload.dados.motivo };

      case 'FINALIZAR_DESLOCAMENTO_SVO': {
        const d = item.payload.dados;
        const rec = await reconciliarDeslocamentoSvo(
          {
            deslocamentoId: d.deslocamentoId,
            ordemReferenciaId: d.ordemReferenciaId,
            versaoEsperada: d.marcoGps?.versao ?? undefined,
            registro: d.viagem,
          },
          signal,
        );
        if (rec.status === 'CONCLUIDO') return { status: 'CONCLUIDO' };
        if (rec.status === 'PENDENTE') return { status: 'PENDENTE' };
        if (rec.status === 'OBSOLETO') {
          return {
            status: 'OBSOLETO',
            motivo:
              'O deslocamento SVO, sua versão ou alocação mudou no servidor antes da sincronização. Este registro offline tornou-se obsoleto.',
          };
        }
        return {
          status: 'INDETERMINADO',
          motivo: 'Não foi possível confirmar o estado atual do deslocamento SVO no servidor.',
        };
      }

      case 'INICIAR_VIAGEM':
      case 'CHEGADA_LOCAL_SVO':
      case 'FINALIZAR_VIAGEM': {
        const info = contextoReconciliacaoDoItem(item);
        if (!info) {
          return { status: 'INDETERMINADO', motivo: 'Contexto de reconciliação indisponível.' };
        }
        const rec: EstadoReconciliacaoOperacao = await reconciliarOperacaoGps(
          info.viagem,
          info.contexto,
          signal,
        );
        if (rec.status === 'CONCLUIDO') return { status: 'CONCLUIDO' };
        if (rec.status === 'OBSOLETO') {
          return {
            status: 'OBSOLETO',
            motivo:
              'A viagem, alocação, deslocamento ou situação mudou no servidor antes da sincronização. Este registro offline tornou-se obsoleto.',
          };
        }
        if (rec.status === 'PENDENTE') {
          const versaoCongelada = versaoCongeladaDoItem(item);
          if (
            versaoCongelada !== undefined &&
            rec.versao !== null &&
            rec.versao !== versaoCongelada
          ) {
            return {
              status: 'OBSOLETO',
              motivo:
                'A versão do roteiro ou deslocamento mudou no servidor enquanto este registro estava offline. Registre novamente com o contexto atual.',
            };
          }
          return { status: 'PENDENTE' };
        }
        return {
          status: 'INDETERMINADO',
          motivo: 'Não foi possível determinar o estado atual da operação no servidor.',
        };
      }

      case 'DECIDIR_PARADA_ADM': {
        const d = item.payload.dados;
        const roteiro = await roteiroAdministrativoApi.consultar(d.solicitacaoId, signal);
        if (roteiro.viagemId !== d.viagemId) {
          return {
            status: 'OBSOLETO',
            motivo: 'O roteiro retornado pelo servidor não corresponde mais a esta viagem.',
          };
        }
        if (roteiro.versaoRoteiro !== d.versaoRoteiro) {
          return {
            status: 'OBSOLETO',
            motivo:
              'A versão do roteiro administrativo mudou no servidor antes da sincronização da parada.',
          };
        }
        const parada = roteiro.paradas.find((p) => p.id === d.paradaId);
        if (!parada) {
          return {
            status: 'OBSOLETO',
            motivo: 'Esta parada não consta mais no roteiro vigente da viagem.',
          };
        }
        if (parada.estado !== 'PENDENTE') {
          if (parada.estado === d.decisao.decisao) {
            return { status: 'CONCLUIDO' };
          }
          return {
            status: 'OBSOLETO',
            motivo: `A parada #${d.numeroParada} já foi encerrada no servidor como ${parada.estado}.`,
          };
        }
        const proximaPendente = roteiro.paradas.find((p) => p.estado === 'PENDENTE');
        if (proximaPendente && proximaPendente.id !== d.paradaId) {
          return {
            status: 'OBSOLETO',
            motivo: `A parada #${d.numeroParada} não é mais a próxima parada pendente do roteiro.`,
          };
        }
        return { status: 'PENDENTE' };
      }

      case 'LOTE_PERCURSO_GPS': {
        const { lote } = item.payload.dados;
        const ctx = await percursoGpsApi.consultarCaptura(signal);
        if (!ctx) {
          return {
            status: 'OBSOLETO',
            motivo:
              'A captura periódica de percurso não está mais ativa para esta viagem no servidor.',
          };
        }
        if (
          ctx.operacao !== lote.operacao ||
          ctx.viagemId !== lote.viagemId ||
          ctx.sessao !== lote.sessao
        ) {
          return {
            status: 'OBSOLETO',
            motivo:
              'O contexto de captura periódica mudou no servidor (sessão, viagem ou operação divergente).',
          };
        }
        return { status: 'PENDENTE' };
      }
    }
  }

  async function garantirFotoEvidencia(
    item: ItemFilaOffline,
    contaAtiva: { contaId: number; perfil: Perfil; geracaoSessao?: string | null },
    revisaoToken: number,
    epocaInicial: number,
    signal: AbortSignal,
    forcarNovoUpload = false,
  ): Promise<
    { itemAtualizado: ItemFilaOffline; evidenciaId: string } | { falha: ResultadoProcessamentoItem }
  > {
    const foto = extrairFotoPendente(item);
    if (!foto) {
      const jaExistente =
        item.payload.tipo === 'INICIAR_VIAGEM' ||
        item.payload.tipo === 'FINALIZAR_VIAGEM' ||
        item.payload.tipo === 'FINALIZAR_DESLOCAMENTO_SVO'
          ? item.payload.dados.evidenciaId
          : undefined;
      return { itemAtualizado: item, evidenciaId: jaExistente ?? '' };
    }

    if (!forcarNovoUpload && evidenciaAindaValida(foto, agora())) {
      return { itemAtualizado: item, evidenciaId: foto.evidenciaIdObtido! };
    }

    if (forcarNovoUpload && foto.tentativasReenvioFoto >= MAX_REENVIOS_FOTO_EXPIRADA) {
      const atualizado: ItemFilaOffline = {
        ...item,
        status: 'REQUER_ATENCAO',
        proximoEnvioEm: null,
        ultimoErro: {
          codigo: 'LIMITE_REENVIO_FOTO',
          mensagem:
            'A foto do odômetro expirou repetidamente antes da conclusão da transição. Revise ou descarte este registro.',
        },
      };
      await atualizarItemNaFila(atualizado, epocaInicial);
      return { falha: 'ATENCAO' };
    }

    const midia = await obterMidiaOffline(foto.midiaId, contaAtiva.contaId, contaAtiva.perfil);
    if (!midia) {
      const atualizado: ItemFilaOffline = {
        ...item,
        status: 'REQUER_ATENCAO',
        proximoEnvioEm: null,
        ultimoErro: {
          codigo: 'MIDIA_AUSENTE',
          mensagem:
            'A foto do odômetro armazenada localmente não está mais disponível. Descarte e registre novamente.',
        },
      };
      await atualizarItemNaFila(atualizado, epocaInicial);
      return { falha: 'ATENCAO' };
    }

    emitirProgresso({
      estado: 'SINCRONIZANDO',
      itemAtualId: item.id,
      etapaAtiva: 'UPLOAD_FOTO',
      proximoEnvioEm: null,
    });

    const arquivo = new File([midia.blob], foto.nomeArquivo, { type: foto.mimeType });
    const chaveUpload =
      forcarNovoUpload || foto.evidenciaIdObtido ? gerarUuidFila() : foto.chaveIdempotenciaFoto;

    const resposta = await evidenciasOdometroApi.enviar(
      { id: foto.viagemReferenciaId, tipo_operacao: foto.tipoOperacao },
      foto.fase,
      arquivo,
      { chaveIdempotencia: chaveUpload, signal },
    );

    if (!contextoAindaValido(contaAtiva, revisaoToken, epocaInicial, signal)) {
      return { falha: 'CANCELADO' };
    }
    if (!resposta.id) {
      throw new Error('Resposta inválida ao enviar foto do odômetro.');
    }

    const fotoAtualizada: FotoOdometroNaFila = {
      ...foto,
      chaveIdempotenciaFoto: chaveUpload,
      evidenciaIdObtido: resposta.id,
      evidenciaExpiraEm: resposta.expira_em,
      tentativasReenvioFoto: forcarNovoUpload
        ? foto.tentativasReenvioFoto + 1
        : foto.tentativasReenvioFoto,
    };
    const itemAtualizado = atualizarFotoPendenteNoItem(item, fotoAtualizada);
    await atualizarItemNaFila(itemAtualizado, epocaInicial);
    return { itemAtualizado, evidenciaId: resposta.id };
  }

  async function executarTransmissao(
    item: ItemFilaOffline,
    evidenciaIdResolvido: string | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    switch (item.payload.tipo) {
      case 'INICIAR_VIAGEM': {
        const d = item.payload.dados;
        const recibo = await viagensApi.iniciar(
          { id: d.viagem.id, tipo_operacao: d.viagem.tipo_operacao },
          d.kmInicial,
          evidenciaIdResolvido || d.evidenciaId,
          d.marcoGps,
          signal,
        );
        if (!recibo || recibo.id !== d.viagem.id) {
          throw new Error('Recibo de saída incompatível com a viagem.');
        }
        return;
      }
      case 'CHEGADA_LOCAL_SVO': {
        const d = item.payload.dados;
        const recibo = await viagensApi.registrarChegadaLocalSvo(d.viagem.id, d.marcoGps, signal);
        if (!recibo || recibo.id !== d.viagem.id) {
          throw new Error('Recibo de chegada SVO incompatível com a ordem.');
        }
        return;
      }
      case 'DECIDIR_PARADA_ADM': {
        const d = item.payload.dados;
        const recibo = await paradasAdministrativasApi.decidir(
          d.viagemId,
          d.paradaId,
          {
            versaoRoteiro: d.versaoRoteiro,
            chaveIdempotencia: d.chaveIdempotencia,
            ...d.decisao,
          },
          signal,
        );
        if (!recibo || recibo.paradaId !== d.paradaId) {
          throw new Error('Recibo de parada incompatível com a parada enviada.');
        }
        return;
      }
      case 'FINALIZAR_VIAGEM': {
        const d = item.payload.dados;
        const recibo = await viagensApi.finalizar(
          { id: d.viagem.id, tipo_operacao: d.viagem.tipo_operacao },
          d.kmFinal,
          d.somenteOrdem ? undefined : evidenciaIdResolvido || d.evidenciaId,
          d.marcoGps,
          signal,
        );
        if (!recibo || recibo.id !== d.viagem.id) {
          throw new Error('Recibo de finalização incompatível com a viagem.');
        }
        return;
      }
      case 'FINALIZAR_DESLOCAMENTO_SVO': {
        const d = item.payload.dados;
        const recibo = await viagensApi.finalizarDeslocamentoSvo(
          d.deslocamentoId,
          d.kmFinal,
          evidenciaIdResolvido || d.evidenciaId,
          d.marcoGps,
          signal,
        );
        if (
          !recibo ||
          recibo.deslocamentoId !== d.deslocamentoId ||
          recibo.status !== 'CONCLUIDO'
        ) {
          throw new Error('Recibo de encerramento físico incompatível com o deslocamento SVO.');
        }
        return;
      }
      case 'LOTE_PERCURSO_GPS': {
        const d = item.payload.dados;
        const recebido = await percursoGpsApi.enviarLote(d.lote, signal);
        if (!recebido || recebido.chaveLote !== d.lote.chaveLote) {
          throw new Error('Confirmação de lote de percurso incompatível.');
        }
        return;
      }
      case 'EXPIRADO_SANITIZADO':
        throw new Error('Registro expirado não pode ser enviado.');
    }
  }

  async function concluirItem(
    item: ItemFilaOffline,
    contaAtiva: { contaId: number; perfil: Perfil; geracaoSessao?: string | null },
  ): Promise<void> {
    const foto = extrairFotoPendente(item);
    await removerItemEMidiaDaFila(item.id, foto?.midiaId);
    deps.aoSincronizarItem?.({
      id: item.id,
      tipo: item.tipo,
      grupoCausal: item.grupoCausal,
      contaId: contaAtiva.contaId,
    });
    notificarMudancaFilaEntreAbas('ATUALIZADA', contaAtiva.contaId);
    deps.aoAtualizarLista?.();

    // Para lote de percurso GPS: só libera avaliação automática da SCRUM-286 quando o grupo causal
    // inteiro está drenado (nenhum pendente, lacuna retida, falha definitiva ou expirado restante).
    if (item.payload.tipo === 'LOTE_PERCURSO_GPS') {
      const restantes = await listarItensDaConta(contaAtiva.contaId, contaAtiva.perfil);
      const grupoAindaTemPendencias = restantes.some((r) => r.grupoCausal === item.grupoCausal);
      if (!grupoAindaTemPendencias && deps.sessaoValida()) {
        emitirLotePercursoSincronizado({
          contaId: contaAtiva.contaId,
          perfil: contaAtiva.perfil,
          lote: item.payload.dados.lote,
        });
      }
    }
  }

  async function marcarExpirado(item: ItemFilaOffline, epocaInicial: number): Promise<void> {
    const foto = extrairFotoPendente(item);
    if (foto) {
      await removerMidiaOffline(foto.midiaId);
    }
    await atualizarItemNaFila(sanitizarItemExpirado(item), epocaInicial);
  }

  async function marcarAtencao(
    item: ItemFilaOffline,
    erro: { status?: number; codigo?: string; mensagem: string },
    epocaInicial: number,
  ): Promise<void> {
    await atualizarItemNaFila(
      {
        ...item,
        status: 'REQUER_ATENCAO',
        proximoEnvioEm: null,
        ultimoErro: erro,
      },
      epocaInicial,
    );
  }

  async function processarItem(
    itemInicial: ItemFilaOffline,
    contaAtiva: { contaId: number; perfil: Perfil; geracaoSessao?: string | null },
    revisaoToken: number,
    epocaInicial: number,
    signal: AbortSignal,
  ): Promise<ResultadoProcessamentoItem> {
    if (!contextoAindaValido(contaAtiva, revisaoToken, epocaInicial, signal)) {
      return 'CANCELADO';
    }

    if (agora() > itemInicial.expiraEm) {
      await marcarExpirado(itemInicial, epocaInicial);
      return 'EXPIRADO';
    }

    let item: ItemFilaOffline = {
      ...itemInicial,
      status: 'SINCRONIZANDO',
      proximoEnvioEm: null,
    };
    const gravouInicio = await atualizarItemNaFila(item, epocaInicial);
    if (!gravouInicio) return 'CANCELADO';
    deps.aoAtualizarLista?.();

    // 1) Revalidação canônica obrigatória ANTES de qualquer upload ou mutação
    try {
      const decisao = await revalidarAntesDeEnviar(item, signal);
      if (!contextoAindaValido(contaAtiva, revisaoToken, epocaInicial, signal)) {
        await atualizarItemNaFila({ ...item, status: 'PENDENTE' }, epocaInicial).catch(
          () => undefined,
        );
        return 'CANCELADO';
      }
      if (decisao.status === 'CONCLUIDO') {
        await concluirItem(item, contaAtiva);
        return 'SINCRONIZADO';
      }
      if (decisao.status === 'OBSOLETO') {
        await marcarAtencao(
          item,
          { codigo: 'OPERACAO_OBSOLETA', mensagem: decisao.motivo },
          epocaInicial,
        );
        return 'ATENCAO';
      }
      if (decisao.status === 'INDETERMINADO') {
        await marcarAtencao(
          item,
          { codigo: 'ESTADO_INDETERMINADO', mensagem: decisao.motivo },
          epocaInicial,
        );
        return 'ATENCAO';
      }
      // Se reautenticou em nova sessão e a revalidação canônica confirmou elegibilidade, libera a flag.
      if (item.requerRevalidacaoSessao) {
        item = { ...item, requerRevalidacaoSessao: false };
        await atualizarItemNaFila(item, epocaInicial);
      }
    } catch (erroPre) {
      if (
        !contextoAindaValido(contaAtiva, revisaoToken, epocaInicial, signal) ||
        (erroPre instanceof ApiError && erroPre.codigo === CODIGO_CANCELADO)
      ) {
        return 'CANCELADO';
      }
      if (erroDeAutenticacao(erroPre)) {
        await atualizarItemNaFila(
          {
            ...item,
            status: 'PENDENTE',
            proximoEnvioEm: null,
            ultimoErro: {
              status: (erroPre as ApiError).status,
              codigo: (erroPre as ApiError).codigo,
              mensagem: 'Sessão expirada ou sem autorização. Entre novamente para sincronizar.',
            },
          },
          epocaInicial,
        );
        return 'PAUSADO_SESSAO';
      }
      if (
        erroPre instanceof ApiError &&
        erroPre.status === 404 &&
        erroPre.codigo === 'RECURSO_DESATIVADO'
      ) {
        await marcarAtencao(
          item,
          {
            status: 404,
            codigo: 'RECURSO_DESATIVADO',
            mensagem: 'Este recurso operacional está desativado no servidor.',
          },
          epocaInicial,
        );
        return 'ATENCAO';
      }
      if (erroDeRedeOuTransitorio(erroPre)) {
        const tentativas = item.tentativas + 1;
        const esperaMs = calcularBackoffMs(
          tentativas,
          erroPre instanceof ApiError ? erroPre.retryAfterSegundos : undefined,
        );
        await atualizarItemNaFila(
          {
            ...item,
            status: 'PENDENTE',
            tentativas,
            proximoEnvioEm: agora() + esperaMs,
            ultimoErro: {
              status: erroPre instanceof ApiError ? erroPre.status : 0,
              codigo: erroPre instanceof ApiError ? erroPre.codigo : undefined,
              mensagem:
                'Não foi possível revalidar o estado atual no servidor. Nova tentativa agendada.',
            },
          },
          epocaInicial,
        );
        return 'BACKOFF';
      }
      await marcarAtencao(
        item,
        {
          status: erroPre instanceof ApiError ? erroPre.status : undefined,
          codigo: erroPre instanceof ApiError ? erroPre.codigo : undefined,
          mensagem: mensagemDeErro(erroPre),
        },
        epocaInicial,
      );
      return 'ATENCAO';
    }

    // 2) Proteção contra retry cego de contrato sem idempotência comprovada após transmissão incerta
    if (item.jaTransmitidoComIncerteza && !temIdempotenciaComprovada(item)) {
      await marcarAtencao(
        item,
        {
          codigo: 'REENVIO_SEM_IDEMPOTENCIA',
          mensagem:
            'Houve uma tentativa anterior sem confirmação de resposta e esta ação não possui chave de idempotência no servidor. Confira a viagem antes de decidir se deve registrar novamente ou descartar.',
        },
        epocaInicial,
      );
      return 'ATENCAO';
    }

    let tentativasPasso2 = 0;
    let forcarReenvioFoto = false;

    while (tentativasPasso2 <= MAX_REENVIOS_FOTO_EXPIRADA) {
      if (!contextoAindaValido(contaAtiva, revisaoToken, epocaInicial, signal)) {
        return 'CANCELADO';
      }
      // Revalida TTL também entre etapas (Etapa 1 → Etapa 2).
      if (agora() > item.expiraEm) {
        await marcarExpirado(item, epocaInicial);
        return 'EXPIRADO';
      }

      try {
        // Passo 1 (Opção B): garantir evidencia_id da foto do odômetro quando aplicável
        let evidenciaId: string | undefined;
        if (extrairFotoPendente(item)) {
          const resultadoFoto = await garantirFotoEvidencia(
            item,
            contaAtiva,
            revisaoToken,
            epocaInicial,
            signal,
            forcarReenvioFoto,
          );
          if ('falha' in resultadoFoto) {
            return resultadoFoto.falha;
          }
          item = resultadoFoto.itemAtualizado;
          evidenciaId = resultadoFoto.evidenciaId;
          forcarReenvioFoto = false;

          // Revalida TTL após upload antes de executar Etapa 2
          if (agora() > item.expiraEm) {
            await marcarExpirado(item, epocaInicial);
            return 'EXPIRADO';
          }
        }

        // Passo 2: executar mutação operacional mantendo exatamente o payload congelado
        emitirProgresso({
          estado: 'SINCRONIZANDO',
          itemAtualId: item.id,
          etapaAtiva: 'ENVIO_OPERACIONAL',
          proximoEnvioEm: null,
        });

        await executarTransmissao(item, evidenciaId, signal);

        if (!contextoAindaValido(contaAtiva, revisaoToken, epocaInicial, signal)) {
          return 'CANCELADO';
        }

        await concluirItem(item, contaAtiva);
        return 'SINCRONIZADO';
      } catch (erro) {
        if (
          !contextoAindaValido(contaAtiva, revisaoToken, epocaInicial, signal) ||
          (erro instanceof ApiError && erro.codigo === CODIGO_CANCELADO)
        ) {
          return 'CANCELADO';
        }

        if (erroDeAutenticacao(erro)) {
          await atualizarItemNaFila(
            {
              ...item,
              status: 'PENDENTE',
              proximoEnvioEm: null,
              ultimoErro: {
                status: (erro as ApiError).status,
                codigo: (erro as ApiError).codigo,
                mensagem: 'Sessão expirada ou sem autorização. Entre novamente para sincronizar.',
              },
            },
            epocaInicial,
          );
          return 'PAUSADO_SESSAO';
        }

        // Foto provisória expirada (30 min): reenvia apenas a foto preservando marco_gps e ocorridoEm
        if (erroEvidenciaExpirada(erro) && extrairFotoPendente(item)) {
          tentativasPasso2 += 1;
          if (tentativasPasso2 <= MAX_REENVIOS_FOTO_EXPIRADA) {
            // Revalida contexto operacional antes de renovar a evidência
            const recAntesFoto = await revalidarAntesDeEnviar(item, signal);
            if (recAntesFoto.status === 'CONCLUIDO') {
              await concluirItem(item, contaAtiva);
              return 'SINCRONIZADO';
            }
            if (recAntesFoto.status !== 'PENDENTE') {
              await marcarAtencao(
                item,
                { codigo: 'OPERACAO_OBSOLETA', mensagem: recAntesFoto.motivo },
                epocaInicial,
              );
              return 'ATENCAO';
            }
            forcarReenvioFoto = true;
            continue;
          }
        }

        // Conflito 409: reconciliar com o estado canônico do servidor
        if (erro instanceof ApiError && erro.status === 409) {
          try {
            const rec = await revalidarAntesDeEnviar(item, signal);
            if (!contextoAindaValido(contaAtiva, revisaoToken, epocaInicial, signal)) {
              return 'CANCELADO';
            }
            if (rec.status === 'CONCLUIDO') {
              await concluirItem(item, contaAtiva);
              return 'SINCRONIZADO';
            }
          } catch {
            /* Se a reconciliação também falhar, exibe o conflito para revisão explícita. */
          }
          await marcarAtencao(
            item,
            {
              status: 409,
              codigo: erro.codigo,
              mensagem: mensagemDeErro(erro),
            },
            epocaInicial,
          );
          return 'ATENCAO';
        }

        // Falha transitória (rede / 408 / 429 / 5xx): backoff exponencial + marca incerteza
        if (erroDeRedeOuTransitorio(erro)) {
          const tentativas = item.tentativas + 1;
          const esperaMs = calcularBackoffMs(
            tentativas,
            erro instanceof ApiError ? erro.retryAfterSegundos : undefined,
          );
          await atualizarItemNaFila(
            {
              ...item,
              status: 'PENDENTE',
              tentativas,
              jaTransmitidoComIncerteza: true,
              proximoEnvioEm: agora() + esperaMs,
              ultimoErro: {
                status: erro instanceof ApiError ? erro.status : 0,
                codigo: erro instanceof ApiError ? erro.codigo : undefined,
                mensagem:
                  erro instanceof ApiError && erro.status === 429
                    ? 'Servidor solicitou aguardar antes de reenviar.'
                    : 'Sem confirmação do servidor. Nova tentativa agendada automaticamente.',
              },
            },
            epocaInicial,
          );
          return 'BACKOFF';
        }

        // Falha definitiva (400 / 404 / 413 / 422): exige ação explícita do usuário
        await marcarAtencao(
          item,
          {
            status: erro instanceof ApiError ? erro.status : undefined,
            codigo: erro instanceof ApiError ? erro.codigo : undefined,
            mensagem: mensagemDeErro(erro),
          },
          epocaInicial,
        );
        return 'ATENCAO';
      }
    }

    return 'ATENCAO';
  }

  async function sincronizar(): Promise<void> {
    if (rodando) return;
    const contaAtiva = deps.obterContaAtiva();
    if (!contaAtiva || !deps.sessaoValida()) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      emitirProgresso({
        estado: 'OFFLINE',
        itemAtualId: null,
        etapaAtiva: null,
        proximoEnvioEm: null,
      });
      return;
    }

    rodando = true;
    const controle = new AbortController();
    controleAtivo = controle;
    const revisaoToken = tokenStorage.revisao();
    const epocaInicial = obterEpocaGravacaoFila();

    try {
      const execucao = await comTravaDeSincronizacao(async () => {
        await executarLimpezaPendenteSeHouver();
        await varrerExpiracaoFilaOffline(agora());

        // Retoma com segurança qualquer item órfão que ficou em SINCRONIZANDO após queda/reload
        const iniciais = await listarItensDaConta(contaAtiva.contaId, contaAtiva.perfil);
        for (const item of iniciais) {
          if (item.status === 'SINCRONIZANDO') {
            await atualizarItemNaFila(
              { ...item, status: 'PENDENTE', jaTransmitidoComIncerteza: true },
              epocaInicial,
            );
          }
        }

        const gruposBloqueados = new Set<string>();
        let pausadoPorSessao = false;

        while (contextoAindaValido(contaAtiva, revisaoToken, epocaInicial, controle.signal)) {
          if (typeof navigator !== 'undefined' && !navigator.onLine) break;
          await varrerExpiracaoFilaOffline(agora());

          const todos = await listarItensDaConta(contaAtiva.contaId, contaAtiva.perfil);
          const agoraMs = agora();

          // Qualquer antecedente REQUER_ATENCAO ou EXPIRADO bloqueia dependentes do mesmo grupo causal
          for (const item of todos) {
            if (item.status === 'REQUER_ATENCAO' || item.status === 'EXPIRADO') {
              gruposBloqueados.add(item.grupoCausal);
            }
          }

          let candidato: ItemFilaOffline | undefined;
          for (const item of todos) {
            if (gruposBloqueados.has(item.grupoCausal)) continue;
            if (item.status !== 'PENDENTE') {
              gruposBloqueados.add(item.grupoCausal);
              continue;
            }
            if (item.proximoEnvioEm !== null && item.proximoEnvioEm > agoraMs) {
              gruposBloqueados.add(item.grupoCausal);
              continue;
            }
            candidato = item;
            break;
          }

          if (!candidato) break;

          const resultado = await processarItem(
            candidato,
            contaAtiva,
            revisaoToken,
            epocaInicial,
            controle.signal,
          );
          deps.aoAtualizarLista?.();

          if (resultado === 'CANCELADO') break;
          if (resultado === 'PAUSADO_SESSAO') {
            pausadoPorSessao = true;
            break;
          }
          if (resultado === 'BACKOFF' || resultado === 'ATENCAO' || resultado === 'EXPIRADO') {
            gruposBloqueados.add(candidato.grupoCausal);
          }
        }

        const finais = await listarItensDaConta(contaAtiva.contaId, contaAtiva.perfil);
        const pendentes = finais.filter((i) => i.status === 'PENDENTE');
        const proximo = pendentes.reduce<number | null>((menor, item) => {
          if (item.proximoEnvioEm === null) return menor;
          return menor === null ? item.proximoEnvioEm : Math.min(menor, item.proximoEnvioEm);
        }, null);

        if (pausadoPorSessao) {
          emitirProgresso({
            estado: 'PAUSADO_SESSAO',
            itemAtualId: null,
            etapaAtiva: null,
            proximoEnvioEm: null,
          });
        } else if (typeof navigator !== 'undefined' && !navigator.onLine) {
          emitirProgresso({
            estado: 'OFFLINE',
            itemAtualId: null,
            etapaAtiva: null,
            proximoEnvioEm: null,
          });
        } else if (pendentes.length > 0 && proximo !== null) {
          emitirProgresso({
            estado: 'AGUARDANDO_BACKOFF',
            itemAtualId: null,
            etapaAtiva: null,
            proximoEnvioEm: proximo,
          });
        } else if (finais.length > 0) {
          emitirProgresso({
            estado: 'SOMENTE_ATENCAO',
            itemAtualId: null,
            etapaAtiva: null,
            proximoEnvioEm: null,
          });
        } else {
          emitirProgresso({
            estado: 'OCIOSO',
            itemAtualId: null,
            etapaAtiva: null,
            proximoEnvioEm: null,
          });
        }

        notificarMudancaFilaEntreAbas('SINCRONIZACAO_CONCLUIDA', contaAtiva.contaId);
      }, agora);

      if (!execucao.executou && execucao.motivo === 'TRAVA_INDISPONIVEL') {
        emitirProgresso({
          estado: 'SOMENTE_ATENCAO',
          itemAtualId: null,
          etapaAtiva: null,
          proximoEnvioEm: null,
          erroTrava:
            'Não foi possível garantir exclusividade entre abas para sincronização automática.',
        });
      }
    } finally {
      if (controleAtivo === controle) {
        controleAtivo = null;
      }
      rodando = false;
    }
  }

  function cancelar(): void {
    controleAtivo?.abort();
    controleAtivo = null;
  }

  return {
    sincronizar,
    cancelar,
  };
}
