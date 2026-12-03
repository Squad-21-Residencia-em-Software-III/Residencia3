import type { PoliticaMarcoGps } from '../api/marcoGpsApi';
import type { TipoOperacaoViagem } from '../../types/viagem';
import {
  LIMITE_ACOES_OPERACIONAIS,
  LIMITE_BYTES_MIDIA_OFFLINE,
  LIMITE_FOTOS_OFFLINE,
  LIMITE_LOTES_PERCURSO,
  TTL_FILA_OFFLINE_MS,
  chavePoliticaSessao,
  extrairFotoPendente,
  type ItemFilaOffline,
  type MidiaOfflineRegistro,
  type PoliticaSessaoCache,
  type ResumoCotaFilaOffline,
} from './filaOfflineTipos';

const NOME_BANCO = 'fsph-fila-operacional';
const VERSAO_BANCO = 1;
const STORE_ITENS = 'itens';
const STORE_MIDIAS = 'midias_offline';
const STORE_POLITICAS = 'politicas_sessao';

export class ErroFilaOffline extends Error {
  constructor(
    message: string,
    public readonly codigo:
      'DUPLICADO' | 'LIMITE_ACOES' | 'LIMITE_LOTES' | 'LIMITE_MIDIA' | 'ARMAZENAMENTO_INDISPONIVEL',
  ) {
    super(message);
    this.name = 'ErroFilaOffline';
  }
}

let conexaoPromessa: Promise<IDBDatabase> | undefined;
let degradadoEmMemoria = false;

// Fallback em memória caso IndexedDB esteja indisponível (modo privado restrito / quota / ambiente sem IDB)
const memoriaItens = new Map<string, ItemFilaOffline>();
const memoriaMidias = new Map<string, MidiaOfflineRegistro>();
const memoriaPoliticas = new Map<string, PoliticaSessaoCache>();

function idbDisponivel(): boolean {
  return !degradadoEmMemoria && typeof globalThis.indexedDB !== 'undefined';
}

function marcarDegradado(): void {
  degradadoEmMemoria = true;
  conexaoPromessa = undefined;
}

export function filaEmModoMemoria(): boolean {
  return degradadoEmMemoria;
}

/** Apenas para testes: reinicia o estado de conexão e os mapas em memória. */
export function resetarEstadoInternoFilaDbParaTeste(forcarMemoria = false): void {
  conexaoPromessa = undefined;
  degradadoEmMemoria = forcarMemoria;
  memoriaItens.clear();
  memoriaMidias.clear();
  memoriaPoliticas.clear();
}

function abrirBanco(): Promise<IDBDatabase> {
  if (!idbDisponivel()) {
    return Promise.reject(new Error('IndexedDB indisponível'));
  }
  conexaoPromessa ??= new Promise<IDBDatabase>((resolve, reject) => {
    try {
      const req = globalThis.indexedDB.open(NOME_BANCO, VERSAO_BANCO);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_ITENS)) {
          const store = db.createObjectStore(STORE_ITENS, { keyPath: 'id' });
          store.createIndex('contaId', 'contaId', { unique: false });
          store.createIndex('sequencia', 'sequencia', { unique: false });
          store.createIndex('grupoCausal', 'grupoCausal', { unique: false });
          store.createIndex('status', 'status', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_MIDIAS)) {
          const storeMidia = db.createObjectStore(STORE_MIDIAS, { keyPath: 'midiaId' });
          storeMidia.createIndex('contaId', 'contaId', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_POLITICAS)) {
          const storePolitica = db.createObjectStore(STORE_POLITICAS, { keyPath: 'chave' });
          storePolitica.createIndex('contaId', 'contaId', { unique: false });
        }
      };
      req.onsuccess = () => {
        req.result.onversionchange = () => {
          req.result.close();
          conexaoPromessa = undefined;
        };
        resolve(req.result);
      };
      req.onerror = () => reject(req.error ?? new Error('Falha ao abrir IndexedDB'));
      req.onblocked = () => reject(new Error('Armazenamento local bloqueado'));
    } catch (erro) {
      reject(erro);
    }
  }).catch((erro) => {
    marcarDegradado();
    throw erro;
  });
  return conexaoPromessa;
}

function executarTrx<T>(
  db: IDBDatabase,
  stores: string | string[],
  modo: IDBTransactionMode,
  acao: (trx: IDBTransaction) => Promise<T> | T,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const trx = db.transaction(stores, modo);
    let resultado!: T;
    let falhou = false;

    trx.oncomplete = () => {
      if (!falhou) resolve(resultado);
    };
    trx.onabort = () => {
      if (!falhou) {
        falhou = true;
        reject(trx.error ?? new Error('Transação abortada'));
      }
    };
    trx.onerror = () => {
      if (!falhou) {
        falhou = true;
        reject(trx.error ?? new Error('Erro na transação'));
      }
    };

    Promise.resolve()
      .then(() => acao(trx))
      .then((valor) => {
        resultado = valor;
      })
      .catch((erro) => {
        falhou = true;
        try {
          trx.abort();
        } catch {
          /* A transação pode já estar encerrada. */
        }
        reject(erro);
      });
  });
}

function lerRequisicao<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Falha na operação IndexedDB'));
  });
}

function ordenarItens(lista: ItemFilaOffline[]): ItemFilaOffline[] {
  return [...lista].sort((a, b) => a.sequencia - b.sequencia || a.criadoEm - b.criadoEm);
}

function calcularCota(
  itens: ItemFilaOffline[],
  midias: Pick<MidiaOfflineRegistro, 'tamanhoBytes'>[],
): ResumoCotaFilaOffline {
  let acoesOperacionais = 0;
  let lotesPercurso = 0;
  for (const item of itens) {
    if (item.tipo === 'LOTE_PERCURSO_GPS') lotesPercurso += 1;
    else acoesOperacionais += 1;
  }
  const bytesMidia = midias.reduce((acc, m) => acc + m.tamanhoBytes, 0);
  return {
    acoesOperacionais,
    limiteAcoes: LIMITE_ACOES_OPERACIONAIS,
    lotesPercurso,
    limiteLotes: LIMITE_LOTES_PERCURSO,
    fotos: midias.length,
    limiteFotos: LIMITE_FOTOS_OFFLINE,
    bytesMidia,
    limiteBytesMidia: LIMITE_BYTES_MIDIA_OFFLINE,
  };
}

function validarCotaAntesDeInserir(
  existentes: ItemFilaOffline[],
  midiasExistentes: Pick<MidiaOfflineRegistro, 'tamanhoBytes'>[],
  novoItem: ItemFilaOffline,
  blobMidia?: Blob,
): void {
  const jaExisteAtivo = existentes.some(
    (item) =>
      item.chaveDeduplicacao === novoItem.chaveDeduplicacao &&
      item.status !== 'EXPIRADO' &&
      item.tipo !== 'LOTE_PERCURSO_GPS',
  );
  if (jaExisteAtivo) {
    throw new ErroFilaOffline(
      'Este marco operacional já está salvo na fila offline aguardando sincronização.',
      'DUPLICADO',
    );
  }

  const cota = calcularCota(existentes, midiasExistentes);
  if (novoItem.tipo === 'LOTE_PERCURSO_GPS') {
    if (cota.lotesPercurso >= LIMITE_LOTES_PERCURSO) {
      throw new ErroFilaOffline(
        `Limite de ${LIMITE_LOTES_PERCURSO} lotes de percurso na fila offline atingido.`,
        'LIMITE_LOTES',
      );
    }
  } else if (cota.acoesOperacionais >= LIMITE_ACOES_OPERACIONAIS) {
    throw new ErroFilaOffline(
      `Limite de ${LIMITE_ACOES_OPERACIONAIS} registros operacionais na fila offline atingido. Sincronize antes de adicionar novos itens.`,
      'LIMITE_ACOES',
    );
  }

  if (blobMidia) {
    if (cota.fotos >= LIMITE_FOTOS_OFFLINE) {
      throw new ErroFilaOffline(
        `Limite de ${LIMITE_FOTOS_OFFLINE} fotos na fila offline atingido. Sincronize as pendências existentes antes de adicionar novas fotos.`,
        'LIMITE_MIDIA',
      );
    }
    if (cota.bytesMidia + blobMidia.size > LIMITE_BYTES_MIDIA_OFFLINE) {
      const limiteMb = Math.round(LIMITE_BYTES_MIDIA_OFFLINE / (1024 * 1024));
      throw new ErroFilaOffline(
        `Limite de armazenamento de fotos offline (${limiteMb} MB) atingido. Sincronize as pendências existentes para liberar espaço.`,
        'LIMITE_MIDIA',
      );
    }
  }
}

export async function listarItensDaConta(contaId: number): Promise<ItemFilaOffline[]> {
  if (!idbDisponivel()) {
    return ordenarItens(Array.from(memoriaItens.values()).filter((i) => i.contaId === contaId));
  }
  try {
    const db = await abrirBanco();
    const itens = await executarTrx(db, STORE_ITENS, 'readonly', (trx) =>
      lerRequisicao(trx.objectStore(STORE_ITENS).index('contaId').getAll(contaId)),
    );
    return ordenarItens(itens as ItemFilaOffline[]);
  } catch {
    marcarDegradado();
    return ordenarItens(Array.from(memoriaItens.values()).filter((i) => i.contaId === contaId));
  }
}

export async function obterCotaDaConta(contaId: number): Promise<ResumoCotaFilaOffline> {
  if (!idbDisponivel()) {
    const itens = Array.from(memoriaItens.values()).filter((i) => i.contaId === contaId);
    const midias = Array.from(memoriaMidias.values()).filter((m) => m.contaId === contaId);
    return calcularCota(itens, midias);
  }
  try {
    const db = await abrirBanco();
    const { itens, midias } = await executarTrx(
      db,
      [STORE_ITENS, STORE_MIDIAS],
      'readonly',
      async (trx) => {
        const [listaItens, listaMidias] = await Promise.all([
          lerRequisicao(trx.objectStore(STORE_ITENS).index('contaId').getAll(contaId)),
          lerRequisicao(trx.objectStore(STORE_MIDIAS).index('contaId').getAll(contaId)),
        ]);
        return {
          itens: listaItens as ItemFilaOffline[],
          midias: listaMidias as MidiaOfflineRegistro[],
        };
      },
    );
    return calcularCota(itens, midias);
  } catch {
    marcarDegradado();
    const itens = Array.from(memoriaItens.values()).filter((i) => i.contaId === contaId);
    const midias = Array.from(memoriaMidias.values()).filter((m) => m.contaId === contaId);
    return calcularCota(itens, midias);
  }
}

export async function salvarItemNaFila(
  item: ItemFilaOffline,
  arquivoFoto?: { blob: Blob; nomeArquivo: string; mimeType: string },
): Promise<ItemFilaOffline> {
  const fotoMeta = extrairFotoPendente(item);
  const registroMidia: MidiaOfflineRegistro | undefined =
    fotoMeta && arquivoFoto
      ? {
          midiaId: fotoMeta.midiaId,
          contaId: item.contaId,
          blob: arquivoFoto.blob,
          tamanhoBytes: arquivoFoto.blob.size,
          mimeType: arquivoFoto.mimeType,
          nomeArquivo: arquivoFoto.nomeArquivo,
          criadoEm: item.criadoEm,
        }
      : undefined;

  const gravarEmMemoria = () => {
    const existentes = Array.from(memoriaItens.values()).filter((i) => i.contaId === item.contaId);
    const midias = Array.from(memoriaMidias.values()).filter((m) => m.contaId === item.contaId);
    validarCotaAntesDeInserir(existentes, midias, item, registroMidia?.blob);
    const proximaSeq = existentes.reduce((max, atual) => Math.max(max, atual.sequencia), 0) + 1;
    const salvo: ItemFilaOffline = { ...item, sequencia: proximaSeq };
    memoriaItens.set(salvo.id, salvo);
    if (registroMidia) memoriaMidias.set(registroMidia.midiaId, registroMidia);
    return salvo;
  };

  if (!idbDisponivel()) {
    return gravarEmMemoria();
  }

  try {
    const db = await abrirBanco();
    return await executarTrx(db, [STORE_ITENS, STORE_MIDIAS], 'readwrite', async (trx) => {
      const storeItens = trx.objectStore(STORE_ITENS);
      const storeMidias = trx.objectStore(STORE_MIDIAS);
      const [existentes, midias] = await Promise.all([
        lerRequisicao(storeItens.index('contaId').getAll(item.contaId)),
        lerRequisicao(storeMidias.index('contaId').getAll(item.contaId)),
      ]);
      const listaExistentes = existentes as ItemFilaOffline[];
      const listaMidias = midias as MidiaOfflineRegistro[];
      validarCotaAntesDeInserir(listaExistentes, listaMidias, item, registroMidia?.blob);

      const proximaSeq =
        listaExistentes.reduce((max, atual) => Math.max(max, atual.sequencia), 0) + 1;
      const salvo: ItemFilaOffline = { ...item, sequencia: proximaSeq };
      storeItens.put(salvo);
      if (registroMidia) storeMidias.put(registroMidia);
      return salvo;
    });
  } catch (erro) {
    if (erro instanceof ErroFilaOffline) throw erro;
    marcarDegradado();
    return gravarEmMemoria();
  }
}

export async function atualizarItemNaFila(item: ItemFilaOffline): Promise<void> {
  if (!idbDisponivel()) {
    if (memoriaItens.has(item.id)) memoriaItens.set(item.id, item);
    return;
  }
  try {
    const db = await abrirBanco();
    await executarTrx(db, STORE_ITENS, 'readwrite', async (trx) => {
      const store = trx.objectStore(STORE_ITENS);
      const existente = await lerRequisicao(store.get(item.id));
      if (existente) store.put(item);
    });
  } catch {
    marcarDegradado();
    if (memoriaItens.has(item.id)) memoriaItens.set(item.id, item);
  }
}

export async function obterMidiaOffline(
  midiaId: string,
  contaId: number,
): Promise<MidiaOfflineRegistro | null> {
  if (!idbDisponivel()) {
    const encontrada = memoriaMidias.get(midiaId);
    return encontrada && encontrada.contaId === contaId ? encontrada : null;
  }
  try {
    const db = await abrirBanco();
    const encontrada = (await executarTrx(db, STORE_MIDIAS, 'readonly', (trx) =>
      lerRequisicao(trx.objectStore(STORE_MIDIAS).get(midiaId)),
    )) as MidiaOfflineRegistro | undefined;
    return encontrada && encontrada.contaId === contaId ? encontrada : null;
  } catch {
    marcarDegradado();
    const encontrada = memoriaMidias.get(midiaId);
    return encontrada && encontrada.contaId === contaId ? encontrada : null;
  }
}

export async function removerMidiaOffline(midiaId: string): Promise<void> {
  memoriaMidias.delete(midiaId);
  if (!idbDisponivel()) return;
  try {
    const db = await abrirBanco();
    await executarTrx(db, STORE_MIDIAS, 'readwrite', (trx) => {
      trx.objectStore(STORE_MIDIAS).delete(midiaId);
    });
  } catch {
    marcarDegradado();
  }
}

export async function removerItemEMidiaDaFila(id: string, midiaId?: string): Promise<void> {
  memoriaItens.delete(id);
  if (midiaId) memoriaMidias.delete(midiaId);
  if (!idbDisponivel()) return;
  try {
    const db = await abrirBanco();
    await executarTrx(db, [STORE_ITENS, STORE_MIDIAS], 'readwrite', (trx) => {
      trx.objectStore(STORE_ITENS).delete(id);
      if (midiaId) trx.objectStore(STORE_MIDIAS).delete(midiaId);
    });
  } catch {
    marcarDegradado();
  }
}

/**
 * Remove itens, mídias (Blobs) e cache de políticas.
 * Se `contaId` for omitido, limpa 100% do armazenamento local (logout ou troca de conta).
 */
export async function limparFilaOffline(contaId?: number): Promise<void> {
  if (contaId === undefined) {
    memoriaItens.clear();
    memoriaMidias.clear();
    memoriaPoliticas.clear();
  } else {
    for (const [k, v] of memoriaItens) if (v.contaId === contaId) memoriaItens.delete(k);
    for (const [k, v] of memoriaMidias) if (v.contaId === contaId) memoriaMidias.delete(k);
    for (const [k, v] of memoriaPoliticas) if (v.contaId === contaId) memoriaPoliticas.delete(k);
  }

  if (!idbDisponivel()) return;
  try {
    const db = await abrirBanco();
    await executarTrx(
      db,
      [STORE_ITENS, STORE_MIDIAS, STORE_POLITICAS],
      'readwrite',
      async (trx) => {
        const storeItens = trx.objectStore(STORE_ITENS);
        const storeMidias = trx.objectStore(STORE_MIDIAS);
        const storePoliticas = trx.objectStore(STORE_POLITICAS);

        if (contaId === undefined) {
          storeItens.clear();
          storeMidias.clear();
          storePoliticas.clear();
          return;
        }

        const [chavesItens, chavesMidias, chavesPoliticas] = await Promise.all([
          lerRequisicao(storeItens.index('contaId').getAllKeys(contaId)),
          lerRequisicao(storeMidias.index('contaId').getAllKeys(contaId)),
          lerRequisicao(storePoliticas.index('contaId').getAllKeys(contaId)),
        ]);
        for (const k of chavesItens) storeItens.delete(k);
        for (const k of chavesMidias) storeMidias.delete(k);
        for (const k of chavesPoliticas) storePoliticas.delete(k);
      },
    );
  } catch {
    marcarDegradado();
  }
}

/** Remove registros de contas diferentes da conta atualmente autenticada (isolamento estrito). */
export async function purgarContasDiferentes(contaIdAtiva: number): Promise<void> {
  for (const [k, v] of memoriaItens) if (v.contaId !== contaIdAtiva) memoriaItens.delete(k);
  for (const [k, v] of memoriaMidias) if (v.contaId !== contaIdAtiva) memoriaMidias.delete(k);
  for (const [k, v] of memoriaPoliticas) if (v.contaId !== contaIdAtiva) memoriaPoliticas.delete(k);

  if (!idbDisponivel()) return;
  try {
    const db = await abrirBanco();
    await executarTrx(
      db,
      [STORE_ITENS, STORE_MIDIAS, STORE_POLITICAS],
      'readwrite',
      async (trx) => {
        const storeItens = trx.objectStore(STORE_ITENS);
        const storeMidias = trx.objectStore(STORE_MIDIAS);
        const storePoliticas = trx.objectStore(STORE_POLITICAS);

        const [todosItens, todasMidias, todasPoliticas] = await Promise.all([
          lerRequisicao(storeItens.getAll()),
          lerRequisicao(storeMidias.getAll()),
          lerRequisicao(storePoliticas.getAll()),
        ]);
        for (const item of todosItens as ItemFilaOffline[]) {
          if (item.contaId !== contaIdAtiva) storeItens.delete(item.id);
        }
        for (const midia of todasMidias as MidiaOfflineRegistro[]) {
          if (midia.contaId !== contaIdAtiva) storeMidias.delete(midia.midiaId);
        }
        for (const pol of todasPoliticas as PoliticaSessaoCache[]) {
          if (pol.contaId !== contaIdAtiva) storePoliticas.delete(pol.chave);
        }
      },
    );
  } catch {
    marcarDegradado();
  }
}

export async function salvarPoliticaSessaoCache(
  contaId: number,
  operacao: TipoOperacaoViagem,
  registroId: number,
  politica: PoliticaMarcoGps,
): Promise<void> {
  const entrada: PoliticaSessaoCache = {
    chave: chavePoliticaSessao(contaId, operacao, registroId),
    contaId,
    operacao,
    registroId,
    politica,
    atualizadoEm: Date.now(),
  };
  memoriaPoliticas.set(entrada.chave, entrada);
  if (!idbDisponivel()) return;
  try {
    const db = await abrirBanco();
    await executarTrx(db, STORE_POLITICAS, 'readwrite', (trx) => {
      trx.objectStore(STORE_POLITICAS).put(entrada);
    });
  } catch {
    marcarDegradado();
  }
}

export async function lerPoliticaSessaoCache(
  contaId: number,
  operacao: TipoOperacaoViagem,
  registroId: number,
  agora = Date.now(),
): Promise<PoliticaMarcoGps | null> {
  const chave = chavePoliticaSessao(contaId, operacao, registroId);
  const validar = (entrada: PoliticaSessaoCache | undefined): PoliticaMarcoGps | null => {
    if (!entrada || entrada.contaId !== contaId) return null;
    if (agora - entrada.atualizadoEm > TTL_FILA_OFFLINE_MS) return null;
    return entrada.politica;
  };

  if (!idbDisponivel()) {
    return validar(memoriaPoliticas.get(chave));
  }
  try {
    const db = await abrirBanco();
    const entrada = (await executarTrx(db, STORE_POLITICAS, 'readonly', (trx) =>
      lerRequisicao(trx.objectStore(STORE_POLITICAS).get(chave)),
    )) as PoliticaSessaoCache | undefined;
    return validar(entrada);
  } catch {
    marcarDegradado();
    return validar(memoriaPoliticas.get(chave));
  }
}
