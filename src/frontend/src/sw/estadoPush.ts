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
  intencao?: IdentidadeIntencaoPush;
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
  revisaoIntencao?: number;
  status: StatusRecuperacaoPush;
  atualizadoEm: number;
  reconciliadoEm?: number;
  tentarNovamenteEm?: number;
}

/** Revisão aceita no IndexedDB. Não usa relógio nem contador local por aba. */
export interface IdentidadeIntencaoPush {
  revisao: number;
  usuarioId: number | null;
  ativo: boolean;
}

export interface IntencaoPushRegistrada {
  identidade: IdentidadeIntencaoPush;
  vinculoAnterior: string | null;
  geracaoAnterior: string;
}

const INICIAL: EstadoPush = {
  geracao: 'inicial', vinculo: null, encerramento: false, recentes: [], consentimento: null,
  intencao: { revisao: 0, usuarioId: null, ativo: false },
};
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
        const consentimento = salvo?.consentimento ?? null;
        // Registros anteriores à revisão de intenção mantêm apenas consentimento já
        // persistido. A ausência de consentimento nunca vira autorização automática.
        const intencao = salvo?.intencao ?? (consentimento?.ativo
          ? { revisao: 0, usuarioId: consentimento.usuarioId, ativo: true }
          : INICIAL.intencao);
        const atual: EstadoPush = salvo
          ? { ...INICIAL, ...salvo, consentimento, intencao }
          : INICIAL;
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
  const autorizacaoVigente = atual.consentimento?.ativo === true && atual.intencao?.ativo === true &&
    atual.intencao.usuarioId === atual.consentimento.usuarioId;
  if (!barreira || encerramento || !autorizacaoVigente || atual.geracao !== barreira.geracao) {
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

export async function lerIntencaoPush(): Promise<IdentidadeIntencaoPush> {
  return (await estado()).intencao ?? INICIAL.intencao!;
}

export async function intencaoPushVigente(esperada: IdentidadeIntencaoPush): Promise<boolean> {
  const atual = await lerIntencaoPush();
  return mesmaIntencao(atual, esperada);
}

function mesmaIntencao(a: IdentidadeIntencaoPush | undefined, b: IdentidadeIntencaoPush): boolean {
  return a?.revisao === b.revisao && a.usuarioId === b.usuarioId && a.ativo === b.ativo;
}

function proximaIntencao(atual: IdentidadeIntencaoPush | undefined, usuarioId: number | null, ativo: boolean): IdentidadeIntencaoPush {
  const revisao = atual?.revisao ?? 0;
  if (!Number.isSafeInteger(revisao) || revisao >= Number.MAX_SAFE_INTEGER) {
    throw new Error('Não foi possível registrar uma nova intenção para os alertas.');
  }
  return { revisao: revisao + 1, usuarioId, ativo };
}

/** Aceita uma intenção explícita e a serializa com as outras abas na transação IndexedDB. */
export async function registrarIntencaoPush(usuarioId: number | null, ativo: boolean): Promise<IntencaoPushRegistrada> {
  if ((ativo && (!Number.isSafeInteger(usuarioId) || !usuarioId || usuarioId <= 0)) ||
      (usuarioId !== null && (!Number.isSafeInteger(usuarioId) || usuarioId <= 0))) {
    throw new Error('Conta inválida para registrar a intenção dos alertas.');
  }
  let vinculoAnterior: string | null = null;
  let geracaoAnterior = 'inicial';
  let salvo: EstadoPush;
  try {
    salvo = await estado((atual) => {
      vinculoAnterior = atual.vinculo;
      geracaoAnterior = atual.geracao;
      const identidade = proximaIntencao(atual.intencao, usuarioId, ativo);
      if (ativo) return { ...atual, intencao: identidade };
      return {
        ...atual,
        intencao: identidade,
        geracao: crypto.randomUUID(),
        vinculo: null,
        recuperacao: null,
        consentimento: { usuarioId, ativo: false },
      };
    });
  } catch (erro) {
    // O opt-out ainda tenta invalidar a barreira independente. A recusa não é
    // reportada como persistida se o registro autoritativo do IndexedDB falhou.
    if (!ativo) await suspenderBarreira(novoPedidoSuspensao(false), false, true);
    throw erro;
  }
  return { identidade: salvo.intencao!, vinculoAnterior, geracaoAnterior };
}

/** Capturado antes de iniciar a suspensão do logout. Só permite cancelar a geração anterior. */
export async function lerVinculoParaEncerramento(): Promise<string | null> {
  return (await estado()).vinculo;
}

/** Último estado de recuperação desta conta; pode ser consultado por telas montadas depois do evento. */
export async function lerRecuperacaoPush(usuarioId: number | undefined): Promise<EstadoRecuperacaoPush | null> {
  if (!Number.isSafeInteger(usuarioId) || !usuarioId || usuarioId <= 0) return null;
  const atual = await estado();
  const salvo = atual.recuperacao ?? null;
  return salvo?.usuarioId === usuarioId && salvo.revisaoIntencao === atual.intencao?.revisao ? salvo : null;
}

/** Persiste apenas estado e horários; nunca token, endpoint ou conteúdo da notificação. */
export async function registrarRecuperacaoPush(
  usuarioId: number,
  status: StatusRecuperacaoPush,
  opcoes: {
    sinal?: AbortSignal;
    intencao?: IdentidadeIntencaoPush;
    tentativaExplicita?: boolean;
    reconciliado?: boolean;
    tentarNovamenteEm?: number;
  } = {},
): Promise<boolean> {
  const { sinal } = opcoes;
  const intencao = opcoes.intencao;
  if (!Number.isSafeInteger(usuarioId) || usuarioId <= 0 || !intencao || sinal?.aborted ||
      !intencao.ativo || intencao.usuarioId !== usuarioId) return false;
  try {
    const atualizadoEm = Date.now();
    const salvo = await estado((atual) => {
      if (sinal?.aborted || atual.encerramento || !mesmaIntencao(atual.intencao, intencao)) return atual;
      const consentimento = atual.consentimento;
      const consentimentoValido = consentimento?.ativo === true && consentimento.usuarioId === usuarioId;
      if (!consentimentoValido && !opcoes.tentativaExplicita) {
        return atual;
      }
      if (status === 'ativa' &&
          (consentimento?.usuarioId !== usuarioId || !consentimento.ativo || !atual.vinculo)) return atual;
      return {
        ...atual,
        recuperacao: {
          usuarioId,
          revisaoIntencao: intencao.revisao,
          status,
          atualizadoEm,
          ...(opcoes.reconciliado ? { reconciliadoEm: atualizadoEm } : {}),
          ...(opcoes.tentarNovamenteEm ? { tentarNovamenteEm: opcoes.tentarNovamenteEm } : {}),
        },
      };
    });
    return !sinal?.aborted && mesmaIntencao(salvo.intencao, intencao) &&
      salvo.recuperacao?.usuarioId === usuarioId && salvo.recuperacao.revisaoIntencao === intencao.revisao &&
      salvo.recuperacao.status === status;
  } catch {
    return false;
  }
}

export async function salvarConsentimentoPush(
  usuarioId: number,
  ativo: boolean,
  geracao?: string,
  sinal?: AbortSignal,
  intencao?: IdentidadeIntencaoPush,
  permitirNovoConsentimento = false,
): Promise<boolean> {
  if (!Number.isSafeInteger(usuarioId) || usuarioId <= 0 || sinal?.aborted) return false;
  if (!ativo) {
    await registrarIntencaoPush(usuarioId, false);
    return !sinal?.aborted;
  }
  if (!intencao || !intencao.ativo || intencao.usuarioId !== usuarioId) return false;
  return (await comTravaDeApresentacao(async () => {
    const barreira = await lerBarreira();
    if (!geracao || barreira?.geracao !== geracao || barreira.encerramento) return false;
    let salvo = false;
    const final = await estado((a) => {
      if (sinal?.aborted || a.encerramento || a.geracao !== geracao || !a.vinculo ||
          !mesmaIntencao(a.intencao, intencao)) return a;
      const jaConsentiu = a.consentimento?.usuarioId === usuarioId && a.consentimento.ativo;
      if (!jaConsentiu && !permitirNovoConsentimento) return a;
      salvo = true;
      return { ...a, consentimento: { usuarioId, ativo: true } };
    });
    return salvo && !sinal?.aborted && mesmaIntencao(final.intencao, intencao) &&
      final.consentimento?.usuarioId === usuarioId && final.consentimento.ativo;
  })) === true;
}

/** Antes da prova autenticada, prepara a geração das duas armazenagens. */
export async function prepararEstadoPush(intencaoEsperada?: IdentidadeIntencaoPush): Promise<EstadoPush | null> {
  const preparado = await comTravaDeApresentacao(async () => {
    const atual = await estado();
    if (atual.encerramento || encerramentoPendenteEmMemoria()) return null;
    const intencao = intencaoEsperada ?? atual.intencao!;
    if (!mesmaIntencao(atual.intencao, intencao)) return null;
    if (atual.consentimento?.ativo === false && !intencao.ativo) return null;
    let barreira = await iniciarBarreira();
    if (!barreira && !encerramentoPendenteEmMemoria()) {
      // Uma rotação não manual pode ter falhado. Preparar outra geração antes
      // da prova autenticada, jamais reutilizar um vínculo de geração incerta.
      await suspenderBarreira(novoPedidoSuspensao(false));
      barreira = await lerBarreira();
    }
    if (!barreira || barreira.encerramento || encerramentoPendenteEmMemoria()) return null;
    if (atual.geracao !== barreira.geracao) {
      const geracao = barreira.geracao;
      let aplicado = false;
      await estado((a) => {
        if (a.encerramento || !mesmaIntencao(a.intencao, intencao) ||
            (a.consentimento?.ativo === false && !intencao.ativo)) return a;
        aplicado = true;
        return {
          ...INICIAL, geracao, intencao: a.intencao, consentimento: a.consentimento ?? atual.consentimento ?? null,
          recuperacao: a.recuperacao,
        };
      });
      if (!aplicado) return null;
    }
    const novo = await lerEstadoPush();
    return novo?.geracao === barreira.geracao && !novo.encerramento && mesmaIntencao(novo.intencao, intencao) ? novo : null;
  });
  return preparado ?? null;
}

/** Confirma vínculo e autorização em uma única gravação protegida pela intenção atual. */
export async function registrarVinculo(
  usuarioId: number,
  geracao: string | undefined,
  vinculo: unknown,
  sinal: AbortSignal,
  intencao: IdentidadeIntencaoPush,
  permitirNovoConsentimento = false,
): Promise<boolean> {
  if (!Number.isSafeInteger(usuarioId) || usuarioId <= 0 || !geracao || !vinculoValido(vinculo) ||
      sinal.aborted || !intencao.ativo || intencao.usuarioId !== usuarioId) return false;
  return (await comTravaDeApresentacao(async () => {
    const barreira = await lerBarreira();
    if (barreira?.geracao !== geracao || barreira.encerramento || sinal.aborted) return false;
    let confirmado = false;
    await estado((atual) => {
      if (atual.geracao !== geracao || atual.encerramento || sinal.aborted ||
          !mesmaIntencao(atual.intencao, intencao)) return atual;
      const consentimentoAtual = atual.consentimento?.usuarioId === usuarioId && atual.consentimento.ativo;
      if (!consentimentoAtual && !permitirNovoConsentimento) return atual;
      confirmado = true;
      const mesmoVinculo = atual.geracao === geracao && atual.vinculo === vinculo && consentimentoAtual;
      return {
        ...atual,
        vinculo,
        consentimento: { usuarioId, ativo: true },
        ...(mesmoVinculo ? {} : { recentes: [], badge: undefined, badgeConsultadoEm: undefined }),
      };
    });
    if (!confirmado) return false;
    const atual = await lerEstadoPush();
    return !sinal.aborted && mesmaIntencao(atual?.intencao, intencao) &&
      atual?.consentimento?.usuarioId === usuarioId && atual.consentimento.ativo &&
      atual?.geracao === geracao && atual.vinculo === vinculo && !atual.encerramento;
  })) === true;
}

export async function suspenderApresentacao(encerramento: boolean, intencaoEsperada?: IdentidadeIntencaoPush): Promise<boolean> {
  if (!encerramento) {
    if (!intencaoEsperada) return false;
    const pedido = novoPedidoSuspensao(false);
    const suspender = async () => {
      let aplicado = false;
      let falhaIndexedDb = false;
      try {
        await estado((atual) => {
          if (!mesmaIntencao(atual.intencao, intencaoEsperada)) return atual;
          aplicado = true;
          return {
            ...INICIAL,
            geracao: pedido.geracao,
            intencao: atual.intencao,
            encerramento: atual.encerramento,
            consentimento: atual.consentimento ?? null,
            recuperacao: atual.recuperacao ?? null,
          };
        });
      } catch {
        falhaIndexedDb = true;
      }
      if (!aplicado && !falhaIndexedDb) return false;
      // A barreira e o estado local mudam sob a mesma trava usada para preparar
      // ou confirmar um vínculo, para uma suspensão antiga não chegar por último.
      const cacheSuspenso = await suspenderBarreira(pedido, false, falhaIndexedDb);
      if (!aplicado) return false;
      if (!cacheSuspenso) return false;
      const atual = await lerEstadoPush();
      if (atual?.vinculo && !atual.encerramento && atual.geracao !== pedido.geracao) return true;
      await sincronizarAppBadge(0);
      if ('serviceWorker' in navigator) {
        const registro = await navigator.serviceWorker.getRegistration();
        (await registro?.getNotifications())?.forEach((aviso) => aviso.close());
      }
      return true;
    };
    if (navigator.locks && globalThis.indexedDB) {
      const resultado = await comTravaDeApresentacao(suspender);
      if (resultado === undefined) {
        // Falha/timeout da trava ainda invalida o vínculo no IndexedDB; a
        // divergência com CacheStorage mantém a apresentação bloqueada.
        await estado((atual) => !mesmaIntencao(atual.intencao, intencaoEsperada)
          ? atual
          : {
            ...INICIAL,
            geracao: pedido.geracao,
            intencao: atual.intencao,
            encerramento: atual.encerramento,
            consentimento: atual.consentimento ?? null,
            recuperacao: atual.recuperacao ?? null,
          }).catch(() => undefined);
        await suspenderBarreira(pedido, false, true);
      }
      return resultado === true;
    } else {
      return (await suspender()) === true;
    }
  }

  const pedido = novoPedidoSuspensao(encerramento);
  // O logout é explícito e invalida tudo já no início.
  if (encerramento && 'serviceWorker' in navigator) {
    try { navigator.serviceWorker.controller?.postMessage(pedido); } catch { /* Persistências independentes abaixo. */ }
  }
  let aplicado = false;
  try {
    await estado((atual) => {
      aplicado = true;
      return {
        ...INICIAL,
        geracao: pedido.geracao,
        intencao: encerramento ? proximaIntencao(atual.intencao, null, false) : atual.intencao,
        encerramento: encerramento || atual.encerramento,
        consentimento: encerramento ? { usuarioId: null, ativo: false } : atual.consentimento ?? null,
        recuperacao: encerramento ? null : atual.recuperacao ?? null,
      };
    });
  } catch {
    // O pedido de logout ainda invalida o cache; falha no IDB nunca autoriza apresentação.
  }
  if (!aplicado) {
    await suspenderBarreira(pedido, false, true);
    return false;
  }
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
  await Promise.allSettled([marcador, limpar()]);
  return true;
}

export async function confirmarEncerramento(): Promise<boolean> {
  // Chamado dentro do lock da assinatura, depois de remover a assinatura antiga.
  return (await comTravaDeApresentacao(async () => {
    let barreira = await lerBarreira() ?? await iniciarBarreira();
    if (!barreira) {
      // A remoção da assinatura já ocorreu. Repetir a marca antes de liberar.
      await suspenderBarreira(novoPedidoSuspensao(true));
      barreira = await lerBarreira();
    }
    if (!barreira) return false;
    const geracao = crypto.randomUUID();
    await estado((atual) => ({
      ...INICIAL,
      geracao,
      intencao: atual.intencao,
      consentimento: atual.consentimento?.ativo
        ? { ...atual.consentimento, ativo: false }
        : atual.consentimento ?? { usuarioId: null, ativo: false },
    }));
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
