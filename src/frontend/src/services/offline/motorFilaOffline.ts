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
import { authApi } from '../api/authApi';
import { evidenciasOdometroApi } from '../api/evidenciasOdometroApi';
import {
  ApiError,
  CODIGO_CANCELADO,
  CODIGO_SESSAO_RENOVADA,
  mensagemDeErro,
  semReenvioAutomatico,
  tokenStorage,
} from '../api/http';
import { paradasAdministrativasApi } from '../api/paradasAdministrativasApi';
import { percursoGpsApi, type LotePercursoGps } from '../api/percursoGpsApi';
import { roteiroAdministrativoApi } from '../api/roteiroAdministrativoApi';
import { viagensApi } from '../api/viagensApi';
import {
  adquirirLeaseSincronizacao,
  atualizarItemNaFila,
  executarLimpezaPendenteSeHouver,
  filaEmModoMemoria,
  type PosseFila,
  liberarLeaseSincronizacao,
  listarItensDaConta,
  obterEpocaGravacaoFila,
  obterMidiaOffline,
  removerItemEMidiaDaFila,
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

function versaoCongeladaDoItem(item: ItemFilaOffline): number | null | undefined {
  switch (item.payload.tipo) {
    case 'INICIAR_VIAGEM':
    case 'CHEGADA_LOCAL_SVO':
    case 'FINALIZAR_VIAGEM':
    case 'FINALIZAR_DESLOCAMENTO_SVO':
      return item.payload.dados.marcoGps
        ? item.payload.dados.marcoGps.versao
        : item.payload.dados.viagem.versaoOperacao;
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
          deslocamentoId: marcoGps?.deslocamentoId ?? viagem.deslocamentoId ?? null,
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
          deslocamentoId: marcoGps?.deslocamentoId ?? viagem.deslocamentoId ?? null,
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
          deslocamentoId: marcoGps?.deslocamentoId ?? viagem.deslocamentoId ?? null,
        },
      };
    }
    default:
      return null;
  }
}

export type ResultadoTrava<T> =
  { executou: true; resultado: T } | { executou: false; motivo: 'OCUPADA' | 'TRAVA_INDISPONIVEL' };

export async function comTravaDeSincronizacao<T>(
  acao: (posse: PosseFila | undefined, signal: AbortSignal) => Promise<T>,
  agora: () => number = Date.now,
): Promise<ResultadoTrava<T>> {
  const controle = new AbortController();
  const semTrava = { executou: false, motivo: 'TRAVA_INDISPONIVEL' } as const;
  const ocupada = { executou: false, motivo: 'OCUPADA' } as const;

  async function comLease(webLock: boolean): Promise<ResultadoTrava<T>> {
    if (webLock && filaEmModoMemoria()) {
      return { executou: true, resultado: await acao(undefined, controle.signal) };
    }

    const donoId = gerarUuidFila();
    try {
      if (!(await adquirirLeaseSincronizacao(donoId, LEASE_TTL_MS, agora()))) return ocupada;
    } catch {
      return semTrava;
    }
    const renovar = async () => {
      try {
        if (await renovarLeaseSincronizacao(donoId, LEASE_TTL_MS, agora)) return;
      } catch {
        // A execução anterior perdeu a capacidade de comprovar sua posse.
      }
      controle.abort();
    };
    const timer = setInterval(() => void renovar(), LEASE_RENOVACAO_MS);
    try {
      const resultado = await acao({ donoId, agora }, controle.signal);
      return controle.signal.aborted ? ocupada : { executou: true, resultado };
    } finally {
      clearInterval(timer);
      await liberarLeaseSincronizacao(donoId);
    }
  }

  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (!locks?.request) return comLease(false);
  let entrou = false;
  try {
    return await locks.request(NOME_LOCK_SINCRONIZACAO, { ifAvailable: true }, async (lock) => {
      entrou = true;
      return lock ? comLease(true) : ocupada;
    });
  } catch (erro) {
    if (entrou) throw erro;
    return comLease(false);
  }
}

export type ResultadoProcessamentoItem =
  'SINCRONIZADO' | 'BACKOFF' | 'PAUSADO_SESSAO' | 'ATENCAO' | 'EXPIRADO' | 'CANCELADO';

type DecisaoPreValidacao =
  | { status: 'PENDENTE' }
  | { status: 'TRANSICAO_JA_OCORREU'; motivo: string }
  | { status: 'OBSOLETO'; motivo: string }
  | { status: 'INDETERMINADO'; motivo: string };

export function criarMotorFilaOffline(deps: DependenciasMotorFila) {
  const agora = deps.agora ?? Date.now;
  let controleAtivo: AbortController | null = null;
  let rodando = false;
  let solicitadoDuranteExecucao = false;
  let revisaoPausada: number | undefined;
  let perdeuPosse = false;
  let posse: PosseFila | undefined;

  const gravar = (item: ItemFilaOffline, epoca: number) =>
    atualizarItemNaFila(item, epoca, posse, agora(), () =>
      Boolean(controleAtivo && !controleAtivo.signal.aborted && deps.sessaoValida()),
    );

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
            versaoEsperada: d.versao ?? d.marcoGps?.versao ?? undefined,
            registro: d.viagem,
          },
          signal,
        );
        if (rec.status === 'CONCLUIDO') {
          return {
            status: 'TRANSICAO_JA_OCORREU',
            motivo: 'O servidor registra a transição, mas ainda falta o recibo desta intenção.',
          };
        }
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
        if (rec.status === 'CONCLUIDO') {
          return {
            status: 'TRANSICAO_JA_OCORREU',
            motivo: 'O servidor registra a transição, mas ainda falta o recibo desta intenção.',
          };
        }
        if (rec.status === 'OBSOLETO') {
          return {
            status: 'OBSOLETO',
            motivo:
              'A viagem, alocação, deslocamento ou situação mudou no servidor antes da sincronização. Este registro offline tornou-se obsoleto.',
          };
        }
        if (rec.status === 'PENDENTE') {
          const versaoCongelada = versaoCongeladaDoItem(item);
          if (versaoCongelada !== undefined && rec.versao !== versaoCongelada) {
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
        const [roteiro, viagens] = await Promise.all([
          roteiroAdministrativoApi.consultar(d.solicitacaoId, signal),
          viagensApi.listar(signal),
        ]);
        const atual = viagens.find(
          (viagem) => viagem.id === d.viagemId && viagem.tipo_operacao === 'ADMINISTRATIVA',
        );
        if (
          !atual ||
          atual.solicitacao_id !== d.solicitacaoId ||
          (d.motoristaId !== undefined && atual.motorista_id !== d.motoristaId) ||
          (d.veiculoId !== undefined && atual.veiculo_id !== d.veiculoId)
        ) {
          return { status: 'OBSOLETO', motivo: 'A atribuição da viagem administrativa mudou.' };
        }
        if (roteiro.viagemId !== d.viagemId) {
          return {
            status: 'OBSOLETO',
            motivo: 'O roteiro retornado pelo servidor não corresponde mais a esta viagem.',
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
            return {
              status: 'TRANSICAO_JA_OCORREU',
              motivo: 'A parada já foi decidida e ainda falta o recibo desta intenção.',
            };
          }
          return {
            status: 'OBSOLETO',
            motivo: `A parada #${d.numeroParada} já foi encerrada no servidor como ${parada.estado}.`,
          };
        }
        if (roteiro.versaoRoteiro !== d.versaoRoteiro) {
          return {
            status: 'OBSOLETO',
            motivo:
              'A versão do roteiro administrativo mudou no servidor antes da sincronização da parada.',
          };
        }
        if (atual.status !== 'EM_ANDAMENTO')
          return { status: 'OBSOLETO', motivo: 'A viagem administrativa não está em andamento.' };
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
    foto: FotoOdometroNaFila,
    contaAtiva: { contaId: number; perfil: Perfil },
    signal: AbortSignal,
    forcarNovoUpload: boolean,
    preparar: (item: ItemFilaOffline) => Promise<void>,
    atualizar: (item: ItemFilaOffline) => Promise<void>,
  ): Promise<void> {
    const midia = await obterMidiaOffline(foto.midiaId, contaAtiva.contaId, contaAtiva.perfil);
    if (!midia)
      throw new ApiError(
        'A foto armazenada localmente não está mais disponível.',
        422,
        [],
        'MIDIA_AUSENTE',
      );

    if (forcarNovoUpload || foto.evidenciaIdObtido) {
      if (foto.tentativasReenvioFoto >= MAX_REENVIOS_FOTO_EXPIRADA) {
        throw new ApiError(
          'A foto expirou repetidamente. Revise o registro.',
          422,
          [],
          'LIMITE_REENVIO_FOTO',
        );
      }
      foto = {
        ...foto,
        chaveIdempotenciaFoto: gerarUuidFila(),
        evidenciaIdObtido: null,
        evidenciaExpiraEm: null,
        tentativasReenvioFoto: foto.tentativasReenvioFoto + 1,
      };
      item = atualizarFotoPendenteNoItem(item, foto);
      await atualizar(item);
    }
    await preparar(item);
    const arquivo = new File([midia.blob], foto.nomeArquivo, { type: foto.mimeType });
    const resposta = await evidenciasOdometroApi.enviar(
      { id: foto.viagemReferenciaId, tipo_operacao: foto.tipoOperacao },
      foto.fase,
      arquivo,
      { chaveIdempotencia: foto.chaveIdempotenciaFoto, signal },
    );
    if (!resposta.id) throw new ApiError('Resposta inválida ao enviar foto do odômetro.', 502);
    await atualizar(
      atualizarFotoPendenteNoItem(item, {
        ...foto,
        evidenciaIdObtido: resposta.id,
        evidenciaExpiraEm: resposta.expira_em,
      }),
    );
  }

  async function executarTransmissao(
    item: ItemFilaOffline,
    evidenciaIdResolvido: string | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    function reciboMarcoValido(resposta: object, temMarco: boolean): boolean {
      if (!temMarco) return true;
      if (!('marcoGps' in resposta)) return false;
      const recibo = resposta.marcoGps as {
        confirmadoEm?: string;
        checkpointId?: number | null;
      } | null;
      return Boolean(
        recibo &&
        Number.isFinite(Date.parse(recibo.confirmadoEm ?? '')) &&
        (recibo.checkpointId === null || Number.isSafeInteger(recibo.checkpointId)),
      );
    }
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
        if (
          !recibo ||
          recibo.id !== d.viagem.id ||
          !reciboMarcoValido(recibo, Boolean(d.marcoGps))
        ) {
          throw new ApiError('Recibo de saída incompatível com a viagem.', 502);
        }
        return;
      }
      case 'CHEGADA_LOCAL_SVO': {
        const d = item.payload.dados;
        const recibo = await viagensApi.registrarChegadaLocalSvo(d.viagem.id, d.marcoGps, signal);
        if (
          !recibo ||
          recibo.id !== d.viagem.id ||
          !reciboMarcoValido(recibo, Boolean(d.marcoGps))
        ) {
          throw new ApiError('Recibo de chegada SVO incompatível com a ordem.', 502);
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
        if (!recibo || recibo.paradaId !== d.paradaId || recibo.origemDecisao !== 'MANUAL') {
          throw new ApiError('Recibo de parada incompatível com a parada enviada.', 502);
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
        if (
          !recibo ||
          recibo.id !== d.viagem.id ||
          !reciboMarcoValido(recibo, Boolean(d.marcoGps))
        ) {
          throw new ApiError('Recibo de finalização incompatível com a viagem.', 502);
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
          recibo.status !== 'CONCLUIDO' ||
          !reciboMarcoValido(recibo, Boolean(d.marcoGps))
        ) {
          throw new ApiError(
            'Recibo de encerramento físico incompatível com o deslocamento SVO.',
            502,
          );
        }
        return;
      }
      case 'LOTE_PERCURSO_GPS': {
        const d = item.payload.dados;
        const recebido = await percursoGpsApi.enviarLote(d.lote, signal);
        if (!recebido || recebido.chaveLote !== d.lote.chaveLote) {
          throw new ApiError('Confirmação de lote de percurso incompatível.', 502);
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
    epoca: number,
  ): Promise<boolean> {
    const foto = extrairFotoPendente(item);
    if (
      !(await removerItemEMidiaDaFila(item.id, foto?.midiaId, epoca, posse, agora(), () =>
        Boolean(controleAtivo && !controleAtivo.signal.aborted && deps.sessaoValida()),
      ))
    )
      return false;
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
    return true;
  }

  async function processarItem(
    inicial: ItemFilaOffline,
    contaAtiva: { contaId: number; perfil: Perfil; geracaoSessao?: string | null },
    revisaoToken: number,
    epoca: number,
    signal: AbortSignal,
  ): Promise<ResultadoProcessamentoItem> {
    let item = inicial;
    const valido = () => contextoAindaValido(contaAtiva, revisaoToken, epoca, signal);
    const cancelado = () => new ApiError('Execução invalidada.', 0, [], CODIGO_CANCELADO);
    const atualizar = async (novo: ItemFilaOffline) => {
      if (!valido() || !(await gravar(novo, epoca))) throw cancelado();
      item = novo;
    };
    const confirmarPosse = async () => {
      if (posse) {
        try {
          perdeuPosse = !(await renovarLeaseSincronizacao(posse.donoId, LEASE_TTL_MS, agora));
        } catch {
          perdeuPosse = true;
        }
        if (perdeuPosse) throw cancelado();
      }
      if (!valido() || agora() >= item.expiraEm) throw cancelado();
    };
    const validar = async (permitirRecibo: boolean) => {
      const [decisao, usuario] = await Promise.all([
        revalidarAntesDeEnviar(item, signal),
        authApi.me(signal),
      ]);
      if (
        usuario.id !== contaAtiva.contaId ||
        usuario.perfil !== contaAtiva.perfil ||
        usuario.ativo === false
      ) {
        throw new ApiError('A conta ou o perfil mudou antes do envio.', 403);
      }
      if (decisao.status === 'PENDENTE') return;
      if (permitirRecibo && decisao.status === 'TRANSICAO_JA_OCORREU') return;
      throw new ApiError(
        decisao.motivo,
        409,
        [],
        decisao.status === 'OBSOLETO' ? 'OPERACAO_OBSOLETA' : 'ESTADO_INDETERMINADO',
      );
    };

    try {
      await atualizar({
        ...item,
        status: 'SINCRONIZANDO',
        proximoEnvioEm: null,
        loteAbertoAte: undefined,
      });
      deps.aoAtualizarLista?.();
      let renovarFoto = false;
      for (let tentativa = 0; tentativa <= MAX_REENVIOS_FOTO_EXPIRADA; tentativa += 1) {
        const incerta = item.jaTransmitidoComIncerteza;
        if (incerta && (!temIdempotenciaComprovada(item) || item.requerRevalidacaoSessao)) {
          throw new ApiError(
            'A resposta anterior é incerta e esta operação não aceita reenvio idempotente.',
            409,
            [],
            'REENVIO_SEM_IDEMPOTENCIA',
          );
        }
        const foto = extrairFotoPendente(item);
        if (!incerta && foto && (renovarFoto || !evidenciaAindaValida(foto, agora()))) {
          emitirProgresso({
            estado: 'SINCRONIZANDO',
            itemAtualId: item.id,
            etapaAtiva: 'UPLOAD_FOTO',
            proximoEnvioEm: null,
          });
          await garantirFotoEvidencia(
            item,
            foto,
            contaAtiva,
            signal,
            renovarFoto,
            async () => {
              await validar(false);
              await confirmarPosse();
            },
            atualizar,
          );
        }

        // O indicador deve sobreviver a reload ou cancelamento depois do envio.
        await validar(Boolean(incerta));
        await atualizar({
          ...item,
          jaTransmitidoComIncerteza: true,
          requerRevalidacaoSessao: false,
        });
        await confirmarPosse();
        emitirProgresso({
          estado: 'SINCRONIZANDO',
          itemAtualId: item.id,
          etapaAtiva: 'ENVIO_OPERACIONAL',
          proximoEnvioEm: null,
        });
        try {
          await executarTransmissao(
            item,
            extrairFotoPendente(item)?.evidenciaIdObtido ?? undefined,
            signal,
          );
        } catch (erro) {
          if (!incerta && erro instanceof ApiError && erro.codigo === CODIGO_SESSAO_RENOVADA) {
            await atualizar({ ...item, jaTransmitidoComIncerteza: false });
          }
          if (
            !incerta &&
            erroEvidenciaExpirada(erro) &&
            extrairFotoPendente(item) &&
            tentativa < MAX_REENVIOS_FOTO_EXPIRADA
          ) {
            await atualizar({ ...item, jaTransmitidoComIncerteza: false });
            renovarFoto = true;
            continue;
          }
          throw erro;
        }

        if (!valido() || !(await concluirItem(item, contaAtiva, epoca))) return 'CANCELADO';
        return 'SINCRONIZADO';
      }
    } catch (erro) {
      if (
        !valido() ||
        agora() >= item.expiraEm ||
        (erro instanceof ApiError && erro.codigo === CODIGO_CANCELADO)
      )
        return 'CANCELADO';
      const auth = erroDeAutenticacao(erro);
      const transitorio = erroDeRedeOuTransitorio(erro);
      const tentativas = item.tentativas + Number(transitorio);
      const ultimoErro = {
        status: erro instanceof ApiError ? erro.status : undefined,
        codigo: erro instanceof ApiError ? erro.codigo : undefined,
        mensagem: mensagemDeErro(erro),
      };
      if (
        !(await gravar(
          {
            ...item,
            status: auth || transitorio ? 'PENDENTE' : 'REQUER_ATENCAO',
            tentativas,
            proximoEnvioEm: transitorio
              ? agora() +
                calcularBackoffMs(
                  tentativas,
                  erro instanceof ApiError ? erro.retryAfterSegundos : undefined,
                )
              : null,
            ultimoErro,
          },
          epoca,
        ))
      )
        return 'CANCELADO';
      return auth ? 'PAUSADO_SESSAO' : transitorio ? 'BACKOFF' : 'ATENCAO';
    }
    return 'ATENCAO';
  }

  async function sincronizar(): Promise<void> {
    if (rodando) {
      solicitadoDuranteExecucao = true;
      return;
    }
    if (revisaoPausada === tokenStorage.revisao()) return;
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
    perdeuPosse = false;
    const controle = new AbortController();
    semReenvioAutomatico(controle.signal);
    controleAtivo = controle;
    const revisaoToken = tokenStorage.revisao();
    const epocaInicial = obterEpocaGravacaoFila();

    try {
      const execucao = await comTravaDeSincronizacao(async (posseAtual, sinalTrava) => {
        posse = posseAtual;
        if (sinalTrava.aborted) return;
        sinalTrava.addEventListener('abort', () => controle.abort(), { once: true });
        if (!contextoAindaValido(contaAtiva, revisaoToken, epocaInicial, controle.signal)) return;
        await executarLimpezaPendenteSeHouver();
        await varrerExpiracaoFilaOffline(agora());

        // Retoma com segurança qualquer item órfão que ficou em SINCRONIZANDO após queda/reload
        const iniciais = await listarItensDaConta(contaAtiva.contaId, contaAtiva.perfil);
        for (const item of iniciais) {
          if (item.status === 'SINCRONIZANDO') {
            await gravar(
              {
                ...item,
                status: 'PENDENTE',
                jaTransmitidoComIncerteza: item.jaTransmitidoComIncerteza ?? true,
              },
              epocaInicial,
            );
          }
        }

        let pausadoPorSessao = false;
        const primeiras = (itens: ItemFilaOffline[]) => {
          const grupos = new Set<string>();
          return itens.filter((item) => {
            const chaves = [item.grupoCausal, ...(item.gruposAntecedentes ?? [])];
            const bloqueado = chaves.some((chave) => grupos.has(chave));
            for (const chave of chaves) grupos.add(chave);
            return !bloqueado && item.status === 'PENDENTE';
          });
        };

        while (contextoAindaValido(contaAtiva, revisaoToken, epocaInicial, controle.signal)) {
          if (typeof navigator !== 'undefined' && !navigator.onLine) break;
          await varrerExpiracaoFilaOffline(agora());
          const todos = await listarItensDaConta(contaAtiva.contaId, contaAtiva.perfil);
          const candidato = primeiras(todos).find(
            (item) =>
              item.reservaGpsAte === undefined &&
              Math.max(item.proximoEnvioEm ?? 0, item.loteAbertoAte ?? 0) <= agora(),
          );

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
            revisaoPausada = revisaoToken;
            pausadoPorSessao = true;
            break;
          }
        }

        await varrerExpiracaoFilaOffline(agora());
        if (controle.signal.aborted) return;
        const finais = await listarItensDaConta(contaAtiva.contaId, contaAtiva.perfil);
        const pendentes = primeiras(finais);
        const proximo = pendentes.reduce<number | null>((menor, item) => {
          const prazo = Math.max(item.proximoEnvioEm ?? 0, item.loteAbertoAte ?? 0);
          if (!prazo) return menor;
          return menor === null ? prazo : Math.min(menor, prazo);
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

      if (
        (perdeuPosse || (!execucao.executou && execucao.motivo === 'OCUPADA')) &&
        deps.sessaoValida()
      ) {
        const itens = await listarItensDaConta(contaAtiva.contaId, contaAtiva.perfil);
        if (itens.some((item) => item.status === 'PENDENTE' || item.status === 'SINCRONIZANDO')) {
          emitirProgresso({
            estado: 'AGUARDANDO_BACKOFF',
            itemAtualId: null,
            etapaAtiva: null,
            proximoEnvioEm: agora() + LEASE_RENOVACAO_MS,
          });
        }
      }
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
    } catch (erro) {
      if (!controle.signal.aborted)
        emitirProgresso({
          estado: 'SOMENTE_ATENCAO',
          itemAtualId: null,
          etapaAtiva: null,
          proximoEnvioEm: null,
          erroTrava: mensagemDeErro(erro),
        });
    } finally {
      posse = undefined;
      if (controleAtivo === controle) {
        controleAtivo = null;
      }
      rodando = false;
      if (solicitadoDuranteExecucao) {
        solicitadoDuranteExecucao = false;
        void sincronizar();
      }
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
