import { vinculoValido } from './logicaPushSw';
import { sincronizarAppBadge } from '../utils/appBadging';
import {
  concluirBarreira, encerramentoPendenteEmMemoria, iniciarBarreira, lerBarreira,
  novoPedidoSuspensao, suspenderBarreira,
} from './barreiraPush';

interface EstadoPush {
  geracao: string;
  vinculo: string | null;
  encerramento: boolean;
  recentes: number[];
  consentimento?: { usuarioId: number | null; ativo: boolean } | null;
  recuperacao?: EstadoRecuperacaoPush | null;
  badge?: number;
  badgeConsultadoEm?: number;
}

export type StatusRecuperacaoPush =
  | 'verificando'
  | 'recuperando'
  | 'aguardando-retry'
  | 'falha'
  | 'requer-interacao'
  | 'bloqueada'
  | 'incompativel'
  | 'ativa'
  | 'inativa';

export interface EstadoRecuperacaoPush {
  usuarioId: number;
  status: StatusRecuperacaoPush;
  atualizadoEm: number;
  reconciliadoEm?: number;
  tentarNovamenteEm?: number;
}

const INICIAL: EstadoPush = { geracao: 'inicial', vinculo: null, encerramento: false, recentes: [], consentimento: null };
const BANCO = 'fsph-push';
const CHAVE = 'dispositivo';
let conexao: Promise<IDBDatabase> | undefined;

function abrir(): Promise<IDBDatabase> {
  conexao ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(BANCO, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(BANCO);
    req.onsuccess = () => {
      req.result.onversionchange = () => {
        req.result.close();
        conexao = undefined;
      };
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('Armazenamento de alertas indisponível'));
  }).catch((erro) => {
    conexao = undefined;
    throw erro;
  });
  return conexao;
}

async function estado(alterar?: (atual: EstadoPush) => EstadoPush): Promise<EstadoPush> {
  const db = await abrir();
  return new Promise((resolve, reject) => {
    const trx = db.transaction(BANCO, alterar ? 'readwrite' : 'readonly');
    const store = trx.objectStore(BANCO);
    const req = store.get(CHAVE);
    let valor = INICIAL;
    trx.oncomplete = () => resolve(valor);
    trx.onabort = () => reject(trx.error ?? new Error('Transação de alertas abortada.'));
    req.onerror = () => reject(req.error ?? new Error('Falha na leitura de alertas.'));
    req.onsuccess = () => {
      try {
        const salvo = req.result as Partial<EstadoPush> | undefined;
        const atual: EstadoPush = salvo ? { ...INICIAL, ...salvo, consentimento: salvo.consentimento ?? null } : INICIAL;
        valor = alterar ? alterar(atual) : atual;
        if (alterar && valor !== atual) store.put(valor, CHAVE);
      } catch (erro) {
        // Uma exceção síncrona no callback (ex.: put/clone/estado da
        // transação) não pode deixar a promessa aguardando indefinidamente.
        try { trx.abort(); } catch { /* A transação pode já estar encerrada. */ }
        reject(erro);
      }
    };
  });
}

/** Serializa os efeitos visíveis e o encerramento em todas as abas e no SW. */
export function comTravaDeApresentacao<T>(acao: () => Promise<T>): Promise<T | undefined> {
  if (!globalThis.indexedDB || !navigator.locks) return Promise.resolve(undefined);
  return navigator.locks.request('fsph-apresentacao-push', { signal: AbortSignal.timeout(3000) }, acao).catch(() => undefined);
}

export async function lerEstadoPush(): Promise<EstadoPush | null> {
  const [atual, barreira] = await Promise.all([estado().catch(() => null), lerBarreira()]);
  if (!atual) return null;
  const encerramento = atual.encerramento || barreira?.encerramento === true || encerramentoPendenteEmMemoria();
  if (!barreira || encerramento || atual.geracao !== barreira.geracao) {
    return { ...atual, vinculo: null, encerramento };
  }
  return atual;
}

/**
 * O consentimento não é uma credencial. Ele registra apenas que esta conta autorizou
 * a inscrição neste contexto do navegador; a titularidade ainda é sempre validada na API.
 */
export async function lerConsentimentoPush() {
  return (await estado()).consentimento ?? null;
}

/** Capturado antes de iniciar a suspensão do logout. Só permite cancelar a geração anterior. */
export async function lerVinculoParaEncerramento(): Promise<string | null> {
  return (await estado()).vinculo;
}

/** Último estado de recuperação desta conta; pode ser consultado por telas montadas depois do evento. */
export async function lerRecuperacaoPush(usuarioId: number | undefined): Promise<EstadoRecuperacaoPush | null> {
  if (!Number.isSafeInteger(usuarioId) || !usuarioId || usuarioId <= 0) return null;
  const salvo = (await estado()).recuperacao ?? null;
  return salvo?.usuarioId === usuarioId ? salvo : null;
}

/** Persiste apenas estado e horários; nunca token, endpoint ou conteúdo da notificação. */
export async function registrarRecuperacaoPush(
  usuarioId: number,
  status: StatusRecuperacaoPush,
  opcoes: { sinal?: AbortSignal; reconciliado?: boolean; tentarNovamenteEm?: number; manual?: boolean } = {},
): Promise<boolean> {
  const { sinal } = opcoes;
  if (!Number.isSafeInteger(usuarioId) || usuarioId <= 0 || sinal?.aborted) return false;
  try {
    const atualizadoEm = Date.now();
    const salvo = await estado((atual) => {
      if (sinal?.aborted || atual.encerramento) return atual;
      const consentimento = atual.consentimento;
      if (!opcoes.manual && consentimento?.ativo === false &&
          (consentimento.usuarioId === null || consentimento.usuarioId === usuarioId)) {
        return atual;
      }
      if (status === 'ativa' &&
          (consentimento?.usuarioId !== usuarioId || !consentimento.ativo || !atual.vinculo)) return atual;
      return {
        ...atual,
        recuperacao: {
          usuarioId,
          status,
          atualizadoEm,
          ...(opcoes.reconciliado ? { reconciliadoEm: atualizadoEm } : {}),
          ...(opcoes.tentarNovamenteEm ? { tentarNovamenteEm: opcoes.tentarNovamenteEm } : {}),
        },
      };
    });
    return !sinal?.aborted && salvo.recuperacao?.usuarioId === usuarioId && salvo.recuperacao.status === status;
  } catch {
    return false;
  }
}

export async function salvarConsentimentoPush(
  usuarioId: number,
  ativo: boolean,
  geracao?: string,
  sinal?: AbortSignal,
  manual = false,
): Promise<boolean> {
  if (!Number.isSafeInteger(usuarioId) || usuarioId <= 0 || sinal?.aborted) return false;
  return (await comTravaDeApresentacao(async () => {
    const atual = await estado();
    if (sinal?.aborted || atual.encerramento) return false;
    if (ativo && (!geracao || atual.geracao !== geracao || !atual.vinculo)) return false;
    await estado((a) => {
      if (sinal?.aborted || a.encerramento || (ativo && a.geracao !== geracao)) return a;
      if (ativo && !manual && a.consentimento?.ativo === false) return a;
      return ativo
        ? { ...a, consentimento: { usuarioId, ativo } }
        : { ...a, geracao: crypto.randomUUID(), vinculo: null, recuperacao: null, consentimento: { usuarioId, ativo } };
    });
    const final = await estado();
    return !sinal?.aborted && final.consentimento?.usuarioId === usuarioId && final.consentimento.ativo === ativo;
  })) === true;
}

/** Antes da prova autenticada, prepara a geração das duas armazenagens. */
export async function prepararEstadoPush(): Promise<EstadoPush | null> {
  const preparado = await comTravaDeApresentacao(async () => {
    const atual = await estado();
    if (atual.encerramento || encerramentoPendenteEmMemoria()) return null;
    let barreira = await iniciarBarreira();
    if (!barreira && !encerramentoPendenteEmMemoria()) {
      // Uma rotação não manual pode ter falhado. Preparar outra geração antes
      // da prova autenticada, jamais reutilizar um vínculo de geração incerta.
      await suspenderBarreira(novoPedidoSuspensao(false));
      barreira = await lerBarreira();
    }
    if (!barreira || barreira.encerramento || encerramentoPendenteEmMemoria()) return null;
    if (atual.geracao !== barreira.geracao) {
      if (atual.geracao !== 'inicial' && atual.consentimento?.ativo === false) {
        await suspenderBarreira(novoPedidoSuspensao(false));
        barreira = await lerBarreira();
        if (!barreira || barreira.encerramento) return null;
      }
      const geracao = barreira.geracao;
      await estado((a) => a.encerramento ? a : {
        ...INICIAL, geracao, consentimento: a.consentimento ?? atual.consentimento ?? null,
        recuperacao: a.recuperacao,
      });
    }
    const novo = await lerEstadoPush();
    return novo?.geracao === barreira.geracao && !novo.encerramento ? novo : null;
  });
  return preparado ?? null;
}

export async function registrarVinculo(geracao: string | undefined, vinculo: unknown, sinal: AbortSignal): Promise<boolean> {
  if (!geracao || !vinculoValido(vinculo) || sinal.aborted) return false;
  return (await comTravaDeApresentacao(async () => {
    const barreira = await lerBarreira();
    if (barreira?.geracao !== geracao || barreira.encerramento || sinal.aborted) return false;
    await estado((atual) => atual.geracao === geracao && !atual.encerramento && !sinal.aborted && atual.vinculo !== vinculo
      ? { ...atual, vinculo, recentes: [], badge: undefined, badgeConsultadoEm: undefined }
      : atual);
    const atual = await lerEstadoPush();
    return !sinal.aborted && atual?.geracao === geracao && atual.vinculo === vinculo && !atual.encerramento;
  })) === true;
}

export async function suspenderApresentacao(encerramento: boolean) {
  const pedido = novoPedidoSuspensao(encerramento);
  // Entrega ao SW antes de depender de qualquer operação assíncrona da aba.
  if ('serviceWorker' in navigator) {
    try { navigator.serviceWorker.controller?.postMessage(pedido); } catch { /* Persistências independentes abaixo. */ }
  }
  const invalidar = estado((atual) => ({
    ...INICIAL,
    geracao: pedido.geracao,
    encerramento: encerramento || atual.encerramento,
    consentimento: encerramento ? { usuarioId: null, ativo: false } : atual.consentimento ?? null,
    recuperacao: encerramento ? null : atual.recuperacao ?? null,
  }));
  const marcador = suspenderBarreira(pedido);
  const limpar = () => comTravaDeApresentacao(async () => {
    const atual = await lerEstadoPush();
    if (atual?.vinculo && !atual.encerramento && atual.geracao !== pedido.geracao) return;
    await sincronizarAppBadge(0);
    if ('serviceWorker' in navigator) {
      const registro = await navigator.serviceWorker.getRegistration();
      (await registro?.getNotifications())?.forEach((aviso) => aviso.close());
    }
  });
  // Nenhuma falha de uma persistência impede a outra ou a limpeza visual.
  await Promise.allSettled([invalidar, marcador, limpar()]);
}

export async function confirmarEncerramento(): Promise<boolean> {
  // Chamado dentro do lock da assinatura, depois de remover a assinatura antiga.
  return (await comTravaDeApresentacao(async () => {
    const consentimento = (await estado().catch(() => null))?.consentimento ?? { usuarioId: null, ativo: false };
    let barreira = await lerBarreira() ?? await iniciarBarreira();
    if (!barreira) {
      // A remoção da assinatura já ocorreu. Repetir a marca antes de liberar.
      await suspenderBarreira(novoPedidoSuspensao(true));
      barreira = await lerBarreira();
    }
    if (!barreira) return false;
    const geracao = crypto.randomUUID();
    await estado(() => ({ ...INICIAL, geracao, consentimento: consentimento.ativo ? { ...consentimento, ativo: false } : consentimento }));
    if (!(await concluirBarreira(barreira.geracao, geracao))) return false;
    const atual = await lerEstadoPush();
    return atual?.geracao === geracao && !atual.encerramento && atual.vinculo === null;
  })) === true;
}

export function resetarBadgePush() {
  return estado((atual) => atual.badge === undefined ? atual : { ...atual, badge: undefined });
}

export function registrarRecebimento(geracao: string, id: number) {
  return estado((atual) => atual.geracao === geracao
    ? { ...atual, recentes: [...atual.recentes.slice(-127), id], badge: undefined }
    : atual);
}

export async function atualizarBadgeDoVinculo(
  anterior: EstadoPush, elegiveis: number, valido: () => boolean, iniciadoEm: number,
) {
  if (!Number.isSafeInteger(elegiveis) || elegiveis < 0) return;
  await comTravaDeApresentacao(async () => {
    const atual = await lerEstadoPush();
    if (!atual || atual.encerramento || !valido() || atual.geracao !== anterior.geracao || !atual.vinculo ||
        atual.vinculo !== anterior.vinculo || atual.recentes.at(-1) !== anterior.recentes.at(-1) ||
        iniciadoEm <= (atual.badgeConsultadoEm ?? 0)) return;
    if (atual.badge !== elegiveis) await sincronizarAppBadge(elegiveis);
    await estado((a) => a.geracao === atual.geracao && a.vinculo === atual.vinculo
      ? { ...a, badge: elegiveis, badgeConsultadoEm: iniciadoEm }
      : a);
  });
}
