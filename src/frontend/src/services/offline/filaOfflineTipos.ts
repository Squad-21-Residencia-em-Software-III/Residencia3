import type { FaseOdometro } from '../../types/evidenciaOdometro';
import type { Perfil } from '../../types/usuario';
import type { TipoOperacaoViagem, Viagem } from '../../types/viagem';
import type { EntradaMarcoGps, PoliticaMarcoGps } from '../api/marcoGpsApi';
import type { DecisaoParada } from '../api/paradasAdministrativasApi';
import type { LotePercursoGps } from '../api/percursoGpsApi';

export const TTL_FILA_OFFLINE_MS = 24 * 60 * 60 * 1000;
export const LIMITE_ACOES_OPERACIONAIS = 50;
export const LIMITE_LOTES_PERCURSO = 50;
export const LIMITE_POLITICAS_SESSAO = 100;
export const LIMITE_FOTOS_OFFLINE = 5;
export const LIMITE_BYTES_MIDIA_OFFLINE = 25 * 1024 * 1024;
export const LIMITE_BYTES_METADADOS_OFFLINE = 5 * 1024 * 1024;
export const FOLGA_EXPIRACAO_EVIDENCIA_MS = 30 * 1000;
export const MAX_REENVIOS_FOTO_EXPIRADA = 2;

export type ModoArmazenamentoFila = 'INDEXEDDB' | 'MEMORIA_TEMPORARIA' | 'ERRO_PERSISTENCIA';

export interface ContextoContaFila {
  contaId: number;
  perfil: Perfil;
  geracaoSessao?: string | null;
}

export type TipoItemFilaOffline =
  | 'INICIAR_VIAGEM'
  | 'CHEGADA_LOCAL_SVO'
  | 'DECIDIR_PARADA_ADM'
  | 'FINALIZAR_VIAGEM'
  | 'FINALIZAR_DESLOCAMENTO_SVO'
  | 'LOTE_PERCURSO_GPS';

export type StatusItemFilaOffline = 'PENDENTE' | 'SINCRONIZANDO' | 'REQUER_ATENCAO' | 'EXPIRADO';

export type EstadoMotorFilaOffline =
  | 'OCIOSO'
  | 'OFFLINE'
  | 'SINCRONIZANDO'
  | 'AGUARDANDO_BACKOFF'
  | 'PAUSADO_SESSAO'
  | 'SOMENTE_ATENCAO';

export type EtapaSyncAtiva = 'UPLOAD_FOTO' | 'ENVIO_OPERACIONAL' | null;

export interface ErroItemFilaOffline {
  status?: number;
  codigo?: string;
  mensagem: string;
}

/**
 * Metadados de foto do odômetro aguardando envio (Passo 1) ou já enviada em STAGING (Passo 2).
 * O binário (`Blob`) fica isolado no object store `midias_offline` referenciado por `midiaId`.
 */
export interface FotoOdometroNaFila {
  midiaId: string;
  fase: FaseOdometro;
  viagemReferenciaId: number;
  tipoOperacao: TipoOperacaoViagem;
  nomeArquivo: string;
  mimeType: string;
  tamanhoBytes: number;
  chaveIdempotenciaFoto: string;
  evidenciaIdObtido: string | null;
  evidenciaExpiraEm: string | null;
  tentativasReenvioFoto: number;
}

export interface RegistroReferenciaOffline {
  deslocamentoId?: number | null;
  versaoOperacao?: number | null;
  id: number;
  tipo_operacao: TipoOperacaoViagem;
  solicitacao_id: number;
  veiculo_id: number;
  motorista_id: number;
  status: Viagem['status'];
}

export interface PayloadIniciarViagemOffline {
  viagem: RegistroReferenciaOffline;
  kmInicial: number;
  evidenciaId?: string;
  marcoGps?: EntradaMarcoGps;
  fotoPendente?: FotoOdometroNaFila;
}

export interface PayloadChegadaLocalSvoOffline {
  viagem: RegistroReferenciaOffline;
  marcoGps?: EntradaMarcoGps;
}

export interface PayloadDecidirParadaAdmOffline {
  viagemId: number;
  solicitacaoId: number;
  motoristaId?: number;
  veiculoId?: number;
  paradaId: number;
  numeroParada: number;
  versaoRoteiro: number;
  chaveIdempotencia: string;
  decisao: DecisaoParada;
}

export interface PayloadFinalizarViagemOffline {
  viagem: RegistroReferenciaOffline;
  kmFinal: number;
  evidenciaId?: string;
  marcoGps?: EntradaMarcoGps;
  fotoPendente?: FotoOdometroNaFila;
  somenteOrdem?: boolean;
}

export interface PayloadFinalizarDeslocamentoSvoOffline {
  deslocamentoId: number;
  ordemReferenciaId: number;
  versao?: number;
  viagem: RegistroReferenciaOffline;
  kmFinal: number;
  evidenciaId?: string;
  marcoGps?: EntradaMarcoGps;
  fotoPendente?: FotoOdometroNaFila;
}

export interface PayloadLotePercursoOffline {
  lote: LotePercursoGps;
}

export interface PayloadExpiradoSanitizado {
  tipoOriginal: TipoItemFilaOffline;
  motivo: string;
}

export type PayloadItemFilaOffline =
  | { tipo: 'INICIAR_VIAGEM'; dados: PayloadIniciarViagemOffline }
  | { tipo: 'CHEGADA_LOCAL_SVO'; dados: PayloadChegadaLocalSvoOffline }
  | { tipo: 'DECIDIR_PARADA_ADM'; dados: PayloadDecidirParadaAdmOffline }
  | { tipo: 'FINALIZAR_VIAGEM'; dados: PayloadFinalizarViagemOffline }
  | { tipo: 'FINALIZAR_DESLOCAMENTO_SVO'; dados: PayloadFinalizarDeslocamentoSvoOffline }
  | { tipo: 'LOTE_PERCURSO_GPS'; dados: PayloadLotePercursoOffline }
  | { tipo: 'EXPIRADO_SANITIZADO'; dados: PayloadExpiradoSanitizado };

export interface ItemFilaOffline {
  /** Chave UUID idempotente (igual a `marco_gps.chave`, `chaveIdempotencia` ou `chaveLote`). */
  id: string;
  /** Ordem monotônica para garantia causal determinística. */
  sequencia: number;
  contaId: number;
  perfil: Perfil;
  /** Geração opaca da sessão em que o item foi criado (nunca token nem credencial). */
  geracaoSessao?: string | null;
  /** Agrupa ações causalmente dependentes (mesma viagem ou deslocamento). */
  grupoCausal: string;
  gruposAntecedentes?: string[];
  loteAbertoAte?: number;
  reservaGpsAte?: number;
  /** Chave de deduplicação para evitar enfileirar duas vezes o mesmo marco operacional. */
  chaveDeduplicacao: string;
  tipo: TipoItemFilaOffline;
  resumo: string;
  payload: PayloadItemFilaOffline;
  /** Horário real declarado da ocorrência em ISO-8601. */
  ocorridoEm: string;
  criadoEm: number;
  expiraEm: number;
  status: StatusItemFilaOffline;
  tentativas: number;
  proximoEnvioEm: number | null;
  ultimoErro: ErroItemFilaOffline | null;
  /** True quando houve tentativa de transmissão cujo resultado no servidor ficou incerto. */
  jaTransmitidoComIncerteza?: boolean;
  /** True quando a conta reautenticou em nova sessão e precisa revalidar antes de retomar. */
  requerRevalidacaoSessao?: boolean;
}

export interface MidiaOfflineRegistro {
  midiaId: string;
  contaId: number;
  perfil?: Perfil;
  geracaoSessao?: string | null;
  blob: Blob;
  tamanhoBytes: number;
  mimeType: string;
  nomeArquivo: string;
  criadoEm: number;
}

export interface PoliticaSessaoCache {
  chave: string;
  contaId: number;
  perfil?: Perfil;
  geracaoSessao?: string | null;
  operacao: TipoOperacaoViagem;
  registroId: number;
  politica: PoliticaMarcoGps;
  atualizadoEm: number;
}

export interface ResumoCotaFilaOffline {
  acoesOperacionais: number;
  limiteAcoes: number;
  lotesPercurso: number;
  limiteLotes: number;
  fotos: number;
  limiteFotos: number;
  bytesMidia: number;
  limiteBytesMidia: number;
}

export interface EventoItemSincronizado {
  id: string;
  tipo: TipoItemFilaOffline;
  grupoCausal: string;
  contaId: number;
}

export function grupoCausalDaViagem(
  operacao: TipoOperacaoViagem,
  viagemId: number,
  deslocamentoId?: number | null,
): string {
  if (operacao === 'SVO') {
    if (typeof deslocamentoId === 'number' && deslocamentoId > 0) {
      return `SVO:DESLOCAMENTO:${deslocamentoId}`;
    }
    return `SVO:ORDEM:${viagemId}`;
  }
  return `ADMINISTRATIVA:${viagemId}`;
}

export function chavePoliticaSessao(
  contaId: number,
  operacao: TipoOperacaoViagem,
  registroId: number,
  perfil?: Perfil,
): string {
  return perfil
    ? `${contaId}:${perfil}:${operacao}:${registroId}`
    : `${contaId}:${operacao}:${registroId}`;
}

export function sanitizarItemExpirado(
  item: ItemFilaOffline,
  mensagem = 'Janela de 24 horas vencida. Os dados sensíveis foram descartados automaticamente; registre novamente se ainda for necessário.',
): ItemFilaOffline {
  return {
    ...item,
    status: 'EXPIRADO',
    loteAbertoAte: undefined,
    reservaGpsAte: undefined,
    proximoEnvioEm: null,
    payload: {
      tipo: 'EXPIRADO_SANITIZADO',
      dados: { tipoOriginal: item.tipo, motivo: mensagem },
    },
    ultimoErro: {
      codigo: 'TTL_24H_EXPIRADO',
      mensagem,
    },
  };
}

export function extrairFotoPendente(item: ItemFilaOffline): FotoOdometroNaFila | undefined {
  switch (item.payload.tipo) {
    case 'INICIAR_VIAGEM':
    case 'FINALIZAR_VIAGEM':
    case 'FINALIZAR_DESLOCAMENTO_SVO':
      return item.payload.dados.fotoPendente;
    default:
      return undefined;
  }
}

export function atualizarFotoPendenteNoItem(
  item: ItemFilaOffline,
  fotoAtualizada: FotoOdometroNaFila | undefined,
): ItemFilaOffline {
  switch (item.payload.tipo) {
    case 'INICIAR_VIAGEM':
      return {
        ...item,
        payload: {
          tipo: 'INICIAR_VIAGEM',
          dados: { ...item.payload.dados, fotoPendente: fotoAtualizada },
        },
      };
    case 'FINALIZAR_VIAGEM':
      return {
        ...item,
        payload: {
          tipo: 'FINALIZAR_VIAGEM',
          dados: { ...item.payload.dados, fotoPendente: fotoAtualizada },
        },
      };
    case 'FINALIZAR_DESLOCAMENTO_SVO':
      return {
        ...item,
        payload: {
          tipo: 'FINALIZAR_DESLOCAMENTO_SVO',
          dados: { ...item.payload.dados, fotoPendente: fotoAtualizada },
        },
      };
    default:
      return item;
  }
}

export function calcularBackoffMs(tentativas: number, retryAfterSegundos?: number): number {
  const exponencial = Math.min(60_000, 2_000 * 2 ** Math.min(Math.max(0, tentativas - 1), 5));
  const servidor =
    typeof retryAfterSegundos === 'number' &&
    Number.isFinite(retryAfterSegundos) &&
    retryAfterSegundos > 0
      ? retryAfterSegundos * 1000
      : 0;
  return Math.max(exponencial, servidor);
}

export function gerarUuidFila(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
