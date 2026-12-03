import type { PoliticaMarcoGps } from '../api/marcoGpsApi';
import type { Perfil } from '../../types/usuario';
import type { TipoOperacaoViagem } from '../../types/viagem';
import {
  LIMITE_ACOES_OPERACIONAIS,
  LIMITE_BYTES_METADADOS_OFFLINE,
  LIMITE_BYTES_MIDIA_OFFLINE,
  LIMITE_FOTOS_OFFLINE,
  LIMITE_LOTES_PERCURSO,
  LIMITE_POLITICAS_SESSAO,
  TTL_FILA_OFFLINE_MS,
  chavePoliticaSessao,
  extrairFotoPendente,
  sanitizarItemExpirado,
  type ContextoContaFila,
  type ItemFilaOffline,
  type MidiaOfflineRegistro,
  type ModoArmazenamentoFila,
  type PoliticaSessaoCache,
  type ResumoCotaFilaOffline,
} from './filaOfflineTipos';

const NOME_BANCO = 'fsph-fila-operacional';
const VERSAO_BANCO = 2;
const STORE_ITENS = 'itens';
const STORE_MIDIAS = 'midias_offline';
const STORE_POLITICAS = 'politicas_sessao';
const STORE_CONTROLE = 'controle_trava';
const CHAVE_LEASE = 'lease_sincronizacao';
const CHAVE_LIMPEZA_PENDENTE = 'limpeza_pendente';
const CHAVE_STORAGE_LIMPEZA = 'fsph.fila.limpeza-pendente';

export type CodigoErroFilaOffline =
  | 'DUPLICADO'
  | 'LIMITE_ACOES'
  | 'LIMITE_LOTES'
  | 'LIMITE_MIDIA'
  | 'COTA_EXCEDIDA'
  | 'ARMAZENAMENTO_INDISPONIVEL'
  | 'FALHA_LIMPEZA'
  | 'ITEM_EM_TRANSMISSAO'
  | 'OPERACAO_INVALIDADA';

export class ErroFilaOffline extends Error {
  constructor(
    message: string,
    public readonly codigo: CodigoErroFilaOffline,
  ) {
    super(message);
    this.name = 'ErroFilaOffline';
  }
}

interface RegistroLease {
  chave: typeof CHAVE_LEASE;
  donoId: string;
  expiraEm: number;
}

interface RegistroLimpezaPendente {
  chave: typeof CHAVE_LIMPEZA_PENDENTE;
  geracaoAlvo: string | null;
  criadoEm: number;
}

let conexaoPromessa: Promise<IDBDatabase> | undefined;
let modoArmazenamento: ModoArmazenamentoFila =
  typeof globalThis.indexedDB === 'undefined' ? 'MEMORIA_TEMPORARIA' : 'INDEXEDDB';
let bancoJaPersistido = false;
let epocaGravacaoLocal = 0;
let limpezaPendenteEmMemoria: { geracaoAlvo: string | null; criadoEm: number } | null = null;

// Fallback em memória usado exclusivamente quando IndexedDB é indisponível desde a inicialização.
const memoriaItens = new Map<string, ItemFilaOffline>();
const memoriaMidias = new Map<string, MidiaOfflineRegistro>();
const memoriaPoliticas = new Map<string, PoliticaSessaoCache>();
let memoriaLease: RegistroLease | null = null;

function ehQuotaError(erro: unknown): boolean {
  if (!erro || typeof erro !== 'object') return false;
  const nome = 'name' in erro ? String((erro as { name?: unknown }).name) : '';
  return nome === 'QuotaExceededError' || nome === 'NS_ERROR_DOM_QUOTA_REACHED';
}

function classificarErroIdb(erro: unknown, acao: string): ErroFilaOffline {
  if (erro instanceof ErroFilaOffline) return erro;
  if (ehQuotaError(erro)) {
    return new ErroFilaOffline(
      'Espaço insuficiente no armazenamento local do dispositivo. Sincronize ou libere espaço antes de salvar novos registros.',
      'COTA_EXCEDIDA',
    );
  }
  modoArmazenamento = 'ERRO_PERSISTENCIA';
  conexaoPromessa = undefined;
  return new ErroFilaOffline(
    `Falha ao ${acao} no armazenamento local protegido.`,
    'ARMAZENAMENTO_INDISPONIVEL',
  );
}

function registrarLimpezaPendenteLocal(geracaoAlvo: string | null): void {
  limpezaPendenteEmMemoria = { geracaoAlvo, criadoEm: Date.now() };
  try {
    localStorage.setItem(CHAVE_STORAGE_LIMPEZA, JSON.stringify(limpezaPendenteEmMemoria));
  } catch {
    /* Mantém indicador em memória se localStorage estiver bloqueado. */
  }
}

function lerLimpezaPendenteLocal(): { geracaoAlvo: string | null; criadoEm: number } | null {
  if (limpezaPendenteEmMemoria) return limpezaPendenteEmMemoria;
  try {
    const bruto = localStorage.getItem(CHAVE_STORAGE_LIMPEZA);
    if (!bruto) return null;
    const parsed = JSON.parse(bruto) as { geracaoAlvo?: string | null; criadoEm?: number };
    if (typeof parsed.criadoEm === 'number') {
      limpezaPendenteEmMemoria = {
        geracaoAlvo: typeof parsed.geracaoAlvo === 'string' ? parsed.geracaoAlvo : null,
        criadoEm: parsed.criadoEm,
      };
      return limpezaPendenteEmMemoria;
    }
  } catch {
    /* Ignora JSON inválido. */
  }
  return null;
}

function limparIndicadorLimpezaPendente(): void {
  limpezaPendenteEmMemoria = null;
  try {
    localStorage.removeItem(CHAVE_STORAGE_LIMPEZA);
  } catch {
    /* Storage indisponível. */
  }
}

export function obterModoArmazenamentoFila(): ModoArmazenamentoFila {
  return modoArmazenamento;
}

export function filaEmModoMemoria(): boolean {
  return modoArmazenamento === 'MEMORIA_TEMPORARIA';
}

export function existeLimpezaPendente(): boolean {
  return lerLimpezaPendenteLocal() !== null;
}

export function obterEpocaGravacaoFila(): number {
  return epocaGravacaoLocal;
}

export function invalidarGravacoesFilaAnteriores(): number {
  epocaGravacaoLocal += 1;
  return epocaGravacaoLocal;
}

/** Apenas para testes: reinicia estado de conexão, flags e mapas em memória. */
export function resetarEstadoInternoFilaDbParaTeste(forcarMemoria = false): void {
  conexaoPromessa = undefined;
  bancoJaPersistido = false;
  epocaGravacaoLocal = 0;
  limpezaPendenteEmMemoria = null;
  limparIndicadorLimpezaPendente();
  modoArmazenamento =
    forcarMemoria || typeof globalThis.indexedDB === 'undefined'
      ? 'MEMORIA_TEMPORARIA'
      : 'INDEXEDDB';
  memoriaItens.clear();
  memoriaMidias.clear();
  memoriaPoliticas.clear();
  memoriaLease = null;
}

function usarMemoria(): boolean {
  return modoArmazenamento === 'MEMORIA_TEMPORARIA';
}

function abrirBanco(): Promise<IDBDatabase> {
  if (typeof globalThis.indexedDB === 'undefined') {
    modoArmazenamento = 'MEMORIA_TEMPORARIA';
    return Promise.reject(
      new ErroFilaOffline('IndexedDB indisponível neste navegador.', 'ARMAZENAMENTO_INDISPONIVEL'),
    );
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
        if (!db.objectStoreNames.contains(STORE_CONTROLE)) {
          db.createObjectStore(STORE_CONTROLE, { keyPath: 'chave' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        bancoJaPersistido = true;
        modoArmazenamento = 'INDEXEDDB';
        db.onversionchange = () => {
          db.close();
          conexaoPromessa = undefined;
        };
        resolve(db);
      };
      req.onerror = () => reject(req.error ?? new Error('Falha ao abrir IndexedDB'));
      req.onblocked = () => reject(new Error('Armazenamento local bloqueado por outra aba'));
    } catch (erro) {
      reject(erro);
    }
  }).catch((erro) => {
    conexaoPromessa = undefined;
    // Só cai para memória temporária se o banco NUNCA pôde ser aberto neste processo.
    if (!bancoJaPersistido) {
      modoArmazenamento = 'MEMORIA_TEMPORARIA';
    } else {
      modoArmazenamento = 'ERRO_PERSISTENCIA';
    }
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

function estimarBytesObjeto(valor: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(valor)).length;
  } catch {
    return 0;
  }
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
  politicasExistentes: PoliticaSessaoCache[],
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

  const bytesMetadados =
    estimarBytesObjeto(existentes) +
    estimarBytesObjeto(politicasExistentes) +
    estimarBytesObjeto(novoItem);
  if (bytesMetadados > LIMITE_BYTES_METADADOS_OFFLINE) {
    throw new ErroFilaOffline(
      'Limite de armazenamento de metadados da fila offline atingido. Sincronize as pendências existentes.',
      'COTA_EXCEDIDA',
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

export async function listarItensDaConta(
  contaId: number,
  perfil?: Perfil,
): Promise<ItemFilaOffline[]> {
  const filtrar = (lista: ItemFilaOffline[]) =>
    ordenarItens(
      lista.filter((i) => i.contaId === contaId && (perfil === undefined || i.perfil === perfil)),
    );

  if (usarMemoria()) {
    return filtrar(Array.from(memoriaItens.values()));
  }
  try {
    const db = await abrirBanco();
    const itens = await executarTrx(db, STORE_ITENS, 'readonly', (trx) =>
      lerRequisicao(trx.objectStore(STORE_ITENS).index('contaId').getAll(contaId)),
    );
    return filtrar(itens as ItemFilaOffline[]);
  } catch (erro) {
    if (usarMemoria() && !bancoJaPersistido) {
      return filtrar(Array.from(memoriaItens.values()));
    }
    throw classificarErroIdb(erro, 'ler os registros pendentes');
  }
}

export async function obterCotaDaConta(
  contaId: number,
  perfil?: Perfil,
): Promise<ResumoCotaFilaOffline> {
  const filtrarItens = (lista: ItemFilaOffline[]) =>
    lista.filter((i) => i.contaId === contaId && (perfil === undefined || i.perfil === perfil));
  const filtrarMidias = (lista: MidiaOfflineRegistro[]) =>
    lista.filter(
      (m) =>
        m.contaId === contaId &&
        (perfil === undefined || m.perfil === undefined || m.perfil === perfil),
    );

  if (usarMemoria()) {
    return calcularCota(
      filtrarItens(Array.from(memoriaItens.values())),
      filtrarMidias(Array.from(memoriaMidias.values())),
    );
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
          itens: filtrarItens(listaItens as ItemFilaOffline[]),
          midias: filtrarMidias(listaMidias as MidiaOfflineRegistro[]),
        };
      },
    );
    return calcularCota(itens, midias);
  } catch (erro) {
    if (usarMemoria() && !bancoJaPersistido) {
      return calcularCota(
        filtrarItens(Array.from(memoriaItens.values())),
        filtrarMidias(Array.from(memoriaMidias.values())),
      );
    }
    throw classificarErroIdb(erro, 'consultar a cota');
  }
}

export async function salvarItemNaFila(
  item: ItemFilaOffline,
  arquivoFoto?: { blob: Blob; nomeArquivo: string; mimeType: string },
  epocaEsperada?: number,
): Promise<ItemFilaOffline> {
  if (epocaEsperada !== undefined && epocaEsperada !== epocaGravacaoLocal) {
    throw new ErroFilaOffline(
      'Sessão alterada antes de gravar o registro na fila offline.',
      'OPERACAO_INVALIDADA',
    );
  }
  const fotoMeta = extrairFotoPendente(item);
  const registroMidia: MidiaOfflineRegistro | undefined =
    fotoMeta && arquivoFoto
      ? {
          midiaId: fotoMeta.midiaId,
          contaId: item.contaId,
          perfil: item.perfil,
          geracaoSessao: item.geracaoSessao ?? null,
          blob: arquivoFoto.blob,
          tamanhoBytes: arquivoFoto.blob.size,
          mimeType: arquivoFoto.mimeType,
          nomeArquivo: arquivoFoto.nomeArquivo,
          criadoEm: item.criadoEm,
        }
      : undefined;

  const gravarEmMemoria = () => {
    if (epocaEsperada !== undefined && epocaEsperada !== epocaGravacaoLocal) {
      throw new ErroFilaOffline(
        'Sessão alterada antes de gravar o registro na fila offline.',
        'OPERACAO_INVALIDADA',
      );
    }
    const existentes = Array.from(memoriaItens.values()).filter((i) => i.contaId === item.contaId);
    const midias = Array.from(memoriaMidias.values()).filter((m) => m.contaId === item.contaId);
    const politicas = Array.from(memoriaPoliticas.values()).filter(
      (p) => p.contaId === item.contaId,
    );
    validarCotaAntesDeInserir(existentes, midias, politicas, item, registroMidia?.blob);
    const proximaSeq = existentes.reduce((max, atual) => Math.max(max, atual.sequencia), 0) + 1;
    const salvo: ItemFilaOffline = { ...item, sequencia: proximaSeq };
    memoriaItens.set(salvo.id, salvo);
    if (registroMidia) memoriaMidias.set(registroMidia.midiaId, registroMidia);
    return salvo;
  };

  if (usarMemoria()) {
    return gravarEmMemoria();
  }

  try {
    const db = await abrirBanco();
    return await executarTrx(
      db,
      [STORE_ITENS, STORE_MIDIAS, STORE_POLITICAS],
      'readwrite',
      async (trx) => {
        if (epocaEsperada !== undefined && epocaEsperada !== epocaGravacaoLocal) {
          throw new ErroFilaOffline(
            'Sessão alterada durante a gravação na fila offline.',
            'OPERACAO_INVALIDADA',
          );
        }
        const storeItens = trx.objectStore(STORE_ITENS);
        const storeMidias = trx.objectStore(STORE_MIDIAS);
        const storePoliticas = trx.objectStore(STORE_POLITICAS);
        const [existentes, midias, politicas] = await Promise.all([
          lerRequisicao(storeItens.index('contaId').getAll(item.contaId)),
          lerRequisicao(storeMidias.index('contaId').getAll(item.contaId)),
          lerRequisicao(storePoliticas.index('contaId').getAll(item.contaId)),
        ]);
        const listaExistentes = existentes as ItemFilaOffline[];
        const listaMidias = midias as MidiaOfflineRegistro[];
        const listaPoliticas = politicas as PoliticaSessaoCache[];
        validarCotaAntesDeInserir(
          listaExistentes,
          listaMidias,
          listaPoliticas,
          item,
          registroMidia?.blob,
        );

        const proximaSeq =
          listaExistentes.reduce((max, atual) => Math.max(max, atual.sequencia), 0) + 1;
        const salvo: ItemFilaOffline = { ...item, sequencia: proximaSeq };
        storeItens.put(salvo);
        if (registroMidia) storeMidias.put(registroMidia);
        return salvo;
      },
    );
  } catch (erro) {
    if (erro instanceof ErroFilaOffline) throw erro;
    if (usarMemoria() && !bancoJaPersistido) {
      return gravarEmMemoria();
    }
    throw classificarErroIdb(erro, 'salvar o registro na fila');
  }
}

export async function atualizarItemNaFila(
  item: ItemFilaOffline,
  epocaEsperada?: number,
): Promise<boolean> {
  if (epocaEsperada !== undefined && epocaEsperada !== epocaGravacaoLocal) {
    return false;
  }
  if (usarMemoria()) {
    if (!memoriaItens.has(item.id)) return false;
    memoriaItens.set(item.id, item);
    return true;
  }
  try {
    const db = await abrirBanco();
    return await executarTrx(db, STORE_ITENS, 'readwrite', async (trx) => {
      if (epocaEsperada !== undefined && epocaEsperada !== epocaGravacaoLocal) return false;
      const store = trx.objectStore(STORE_ITENS);
      const existente = await lerRequisicao(store.get(item.id));
      if (!existente) return false;
      store.put(item);
      return true;
    });
  } catch (erro) {
    throw classificarErroIdb(erro, 'atualizar o estado do registro');
  }
}

export async function obterMidiaOffline(
  midiaId: string,
  contaId: number,
  perfil?: Perfil,
): Promise<MidiaOfflineRegistro | null> {
  const valida = (encontrada: MidiaOfflineRegistro | undefined): MidiaOfflineRegistro | null => {
    if (!encontrada || encontrada.contaId !== contaId) return null;
    if (perfil !== undefined && encontrada.perfil !== undefined && encontrada.perfil !== perfil) {
      return null;
    }
    return encontrada;
  };
  if (usarMemoria()) {
    return valida(memoriaMidias.get(midiaId));
  }
  try {
    const db = await abrirBanco();
    const encontrada = (await executarTrx(db, STORE_MIDIAS, 'readonly', (trx) =>
      lerRequisicao(trx.objectStore(STORE_MIDIAS).get(midiaId)),
    )) as MidiaOfflineRegistro | undefined;
    return valida(encontrada);
  } catch (erro) {
    throw classificarErroIdb(erro, 'ler a foto armazenada');
  }
}

export async function removerMidiaOffline(midiaId: string): Promise<void> {
  if (usarMemoria()) {
    memoriaMidias.delete(midiaId);
    return;
  }
  try {
    const db = await abrirBanco();
    await executarTrx(db, STORE_MIDIAS, 'readwrite', (trx) => {
      trx.objectStore(STORE_MIDIAS).delete(midiaId);
    });
    memoriaMidias.delete(midiaId);
  } catch (erro) {
    throw classificarErroIdb(erro, 'remover a foto armazenada');
  }
}

export async function removerItemEMidiaDaFila(id: string, midiaId?: string): Promise<void> {
  if (usarMemoria()) {
    memoriaItens.delete(id);
    if (midiaId) memoriaMidias.delete(midiaId);
    return;
  }
  try {
    const db = await abrirBanco();
    await executarTrx(db, [STORE_ITENS, STORE_MIDIAS], 'readwrite', (trx) => {
      trx.objectStore(STORE_ITENS).delete(id);
      if (midiaId) trx.objectStore(STORE_MIDIAS).delete(midiaId);
    });
    memoriaItens.delete(id);
    if (midiaId) memoriaMidias.delete(midiaId);
  } catch (erro) {
    throw classificarErroIdb(erro, 'remover o registro da fila');
  }
}

/**
 * Descarte atômico verificado diretamente no armazenamento persistido:
 * recusa descartar se o item não pertencer à conta/perfil ou estiver em transmissão (`SINCRONIZANDO`).
 */
export async function descartarItemAtomico(
  id: string,
  contexto: ContextoContaFila,
): Promise<boolean> {
  if (usarMemoria()) {
    const existente = memoriaItens.get(id);
    if (!existente) return false;
    if (existente.contaId !== contexto.contaId || existente.perfil !== contexto.perfil) {
      return false;
    }
    if (existente.status === 'SINCRONIZANDO') {
      throw new ErroFilaOffline(
        'Este registro está sendo enviado ao servidor agora e não pode ser descartado durante a transmissão.',
        'ITEM_EM_TRANSMISSAO',
      );
    }
    const foto = extrairFotoPendente(existente);
    memoriaItens.delete(id);
    if (foto) memoriaMidias.delete(foto.midiaId);
    return true;
  }

  try {
    const db = await abrirBanco();
    return await executarTrx(db, [STORE_ITENS, STORE_MIDIAS], 'readwrite', async (trx) => {
      const storeItens = trx.objectStore(STORE_ITENS);
      const storeMidias = trx.objectStore(STORE_MIDIAS);
      const existente = (await lerRequisicao(storeItens.get(id))) as ItemFilaOffline | undefined;
      if (!existente) return false;
      if (existente.contaId !== contexto.contaId || existente.perfil !== contexto.perfil) {
        return false;
      }
      if (existente.status === 'SINCRONIZANDO') {
        throw new ErroFilaOffline(
          'Este registro está sendo enviado ao servidor agora e não pode ser descartado durante a transmissão.',
          'ITEM_EM_TRANSMISSAO',
        );
      }
      const foto = extrairFotoPendente(existente);
      storeItens.delete(id);
      if (foto) storeMidias.delete(foto.midiaId);
      return true;
    });
  } catch (erro) {
    if (erro instanceof ErroFilaOffline) throw erro;
    throw classificarErroIdb(erro, 'descartar o registro');
  }
}

/**
 * Remove itens, mídias (Blobs) e cache de políticas de forma verificável.
 * Se `contaId` for omitido e `geracaoAlvo` for informada, remove apenas registros daquela
 * geração (evitando que uma purga atrasada apague pendências de uma sessão mais nova).
 */
export async function limparFilaOffline(
  contaId?: number,
  geracaoAlvo?: string | null,
): Promise<void> {
  epocaGravacaoLocal += 1;

  const deveRemover = (reg: { contaId: number; geracaoSessao?: string | null }) => {
    if (contaId !== undefined && reg.contaId !== contaId) return false;
    if (geracaoAlvo && reg.geracaoSessao && reg.geracaoSessao !== geracaoAlvo) return false;
    return true;
  };

  if (usarMemoria()) {
    for (const [k, v] of memoriaItens) if (deveRemover(v)) memoriaItens.delete(k);
    for (const [k, v] of memoriaMidias) if (deveRemover(v)) memoriaMidias.delete(k);
    for (const [k, v] of memoriaPoliticas) if (deveRemover(v)) memoriaPoliticas.delete(k);
    limparIndicadorLimpezaPendente();
    return;
  }

  try {
    const db = await abrirBanco();
    await executarTrx(
      db,
      [STORE_ITENS, STORE_MIDIAS, STORE_POLITICAS, STORE_CONTROLE],
      'readwrite',
      async (trx) => {
        const storeItens = trx.objectStore(STORE_ITENS);
        const storeMidias = trx.objectStore(STORE_MIDIAS);
        const storePoliticas = trx.objectStore(STORE_POLITICAS);
        const storeControle = trx.objectStore(STORE_CONTROLE);

        if (contaId === undefined && !geracaoAlvo) {
          storeItens.clear();
          storeMidias.clear();
          storePoliticas.clear();
          storeControle.delete(CHAVE_LIMPEZA_PENDENTE);
          return;
        }

        const [todosItens, todasMidias, todasPoliticas] = await Promise.all([
          lerRequisicao(storeItens.getAll()),
          lerRequisicao(storeMidias.getAll()),
          lerRequisicao(storePoliticas.getAll()),
        ]);
        for (const item of todosItens as ItemFilaOffline[]) {
          if (deveRemover(item)) storeItens.delete(item.id);
        }
        for (const midia of todasMidias as MidiaOfflineRegistro[]) {
          if (deveRemover(midia)) storeMidias.delete(midia.midiaId);
        }
        for (const pol of todasPoliticas as PoliticaSessaoCache[]) {
          if (deveRemover(pol)) storePoliticas.delete(pol.chave);
        }
        storeControle.delete(CHAVE_LIMPEZA_PENDENTE);
      },
    );
    for (const [k, v] of memoriaItens) if (deveRemover(v)) memoriaItens.delete(k);
    for (const [k, v] of memoriaMidias) if (deveRemover(v)) memoriaMidias.delete(k);
    for (const [k, v] of memoriaPoliticas) if (deveRemover(v)) memoriaPoliticas.delete(k);
    limparIndicadorLimpezaPendente();
  } catch (erro) {
    registrarLimpezaPendenteLocal(geracaoAlvo ?? null);
    if (erro instanceof ErroFilaOffline) throw erro;
    modoArmazenamento = 'ERRO_PERSISTENCIA';
    conexaoPromessa = undefined;
    throw new ErroFilaOffline(
      'Não foi possível confirmar a limpeza do armazenamento local ao encerrar a sessão.',
      'FALHA_LIMPEZA',
    );
  }
}

/**
 * Executa uma limpeza que falhou anteriormente antes de permitir qualquer hidratação ou envio.
 */
export async function executarLimpezaPendenteSeHouver(): Promise<boolean> {
  const pendenteLocal = lerLimpezaPendenteLocal();
  if (pendenteLocal) {
    await limparFilaOffline(undefined, pendenteLocal.geracaoAlvo);
    return true;
  }
  if (usarMemoria()) return false;
  try {
    const db = await abrirBanco();
    const registro = (await executarTrx(db, STORE_CONTROLE, 'readonly', (trx) =>
      lerRequisicao(trx.objectStore(STORE_CONTROLE).get(CHAVE_LIMPEZA_PENDENTE)),
    )) as RegistroLimpezaPendente | undefined;
    if (registro) {
      await limparFilaOffline(undefined, registro.geracaoAlvo);
      return true;
    }
    return false;
  } catch (erro) {
    throw classificarErroIdb(erro, 'verificar pendência de limpeza');
  }
}

/**
 * Remove registros de outras contas/perfis e marca pendências da mesma conta oriundas de
 * geração de sessão anterior para exigirem revalidação canônica antes de retomar.
 */
export async function purgarContasDiferentes(
  contaIdAtiva: number,
  perfilAtivo?: Perfil,
  geracaoSessaoAtiva?: string | null,
): Promise<void> {
  const pertenceAoContexto = (reg: { contaId: number; perfil?: Perfil }) =>
    reg.contaId === contaIdAtiva &&
    (perfilAtivo === undefined || reg.perfil === undefined || reg.perfil === perfilAtivo);

  if (usarMemoria()) {
    for (const [k, v] of memoriaItens) {
      if (!pertenceAoContexto(v)) {
        memoriaItens.delete(k);
      } else if (
        geracaoSessaoAtiva &&
        v.geracaoSessao &&
        v.geracaoSessao !== geracaoSessaoAtiva &&
        !v.requerRevalidacaoSessao
      ) {
        memoriaItens.set(k, { ...v, requerRevalidacaoSessao: true });
      }
    }
    for (const [k, v] of memoriaMidias) if (!pertenceAoContexto(v)) memoriaMidias.delete(k);
    for (const [k, v] of memoriaPoliticas) {
      if (
        !pertenceAoContexto(v) ||
        (geracaoSessaoAtiva && v.geracaoSessao && v.geracaoSessao !== geracaoSessaoAtiva)
      ) {
        memoriaPoliticas.delete(k);
      }
    }
    return;
  }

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
          if (!pertenceAoContexto(item)) {
            storeItens.delete(item.id);
          } else if (
            geracaoSessaoAtiva &&
            item.geracaoSessao &&
            item.geracaoSessao !== geracaoSessaoAtiva &&
            !item.requerRevalidacaoSessao
          ) {
            storeItens.put({ ...item, requerRevalidacaoSessao: true });
          }
        }
        for (const midia of todasMidias as MidiaOfflineRegistro[]) {
          if (!pertenceAoContexto(midia)) storeMidias.delete(midia.midiaId);
        }
        for (const pol of todasPoliticas as PoliticaSessaoCache[]) {
          if (
            !pertenceAoContexto(pol) ||
            (geracaoSessaoAtiva && pol.geracaoSessao && pol.geracaoSessao !== geracaoSessaoAtiva)
          ) {
            storePoliticas.delete(pol.chave);
          }
        }
      },
    );
  } catch (erro) {
    throw classificarErroIdb(erro, 'isolar os dados da conta ativa');
  }
}

export interface ResultadoVarreduraTtl {
  itensExpirados: number;
  midiasRemovidas: number;
  politicasRemovidas: number;
}

/**
 * Varredura global de TTL (24 h) independente da sincronização e de conectividade.
 * Aplica-se a todos os estados (`PENDENTE`, `REQUER_ATENCAO`, `SINCRONIZANDO` vencido, etc.),
 * sanitizando dados sensíveis (coordenadas, justificativas, amostras) e removendo Blobs e
 * políticas vencidas.
 */
export async function varrerExpiracaoFilaOffline(
  agora = Date.now(),
): Promise<ResultadoVarreduraTtl> {
  const resultado: ResultadoVarreduraTtl = {
    itensExpirados: 0,
    midiasRemovidas: 0,
    politicasRemovidas: 0,
  };

  if (usarMemoria()) {
    const midiasAtivas = new Set<string>();
    for (const [id, item] of memoriaItens) {
      const foto = extrairFotoPendente(item);
      if (agora > item.expiraEm) {
        if (item.payload.tipo !== 'EXPIRADO_SANITIZADO' || item.status !== 'EXPIRADO') {
          memoriaItens.set(id, sanitizarItemExpirado(item));
          resultado.itensExpirados += 1;
        }
        if (foto && memoriaMidias.delete(foto.midiaId)) {
          resultado.midiasRemovidas += 1;
        }
      } else if (foto) {
        midiasAtivas.add(foto.midiaId);
      }
    }
    for (const [midiaId, midia] of memoriaMidias) {
      if (!midiasAtivas.has(midiaId) || agora - midia.criadoEm > TTL_FILA_OFFLINE_MS) {
        memoriaMidias.delete(midiaId);
        resultado.midiasRemovidas += 1;
      }
    }
    for (const [chave, pol] of memoriaPoliticas) {
      if (agora - pol.atualizadoEm > TTL_FILA_OFFLINE_MS) {
        memoriaPoliticas.delete(chave);
        resultado.politicasRemovidas += 1;
      }
    }
    return resultado;
  }

  try {
    const db = await abrirBanco();
    return await executarTrx(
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

        const midiasAtivas = new Set<string>();
        const midiasParaRemover = new Set<string>();
        for (const item of todosItens as ItemFilaOffline[]) {
          const foto = extrairFotoPendente(item);
          if (agora > item.expiraEm) {
            if (item.payload.tipo !== 'EXPIRADO_SANITIZADO' || item.status !== 'EXPIRADO') {
              storeItens.put(sanitizarItemExpirado(item));
              resultado.itensExpirados += 1;
            }
            if (foto) midiasParaRemover.add(foto.midiaId);
          } else if (foto) {
            midiasAtivas.add(foto.midiaId);
          }
        }
        for (const midia of todasMidias as MidiaOfflineRegistro[]) {
          if (
            midiasParaRemover.has(midia.midiaId) ||
            !midiasAtivas.has(midia.midiaId) ||
            agora - midia.criadoEm > TTL_FILA_OFFLINE_MS
          ) {
            storeMidias.delete(midia.midiaId);
            resultado.midiasRemovidas += 1;
          }
        }
        for (const pol of todasPoliticas as PoliticaSessaoCache[]) {
          if (agora - pol.atualizadoEm > TTL_FILA_OFFLINE_MS) {
            storePoliticas.delete(pol.chave);
            resultado.politicasRemovidas += 1;
          }
        }
        return resultado;
      },
    );
  } catch (erro) {
    throw classificarErroIdb(erro, 'varrer registros expirados');
  }
}

/** Lease transacional em IndexedDB para exclusão mútua entre abas quando Web Locks falha/inexiste. */
export async function adquirirLeaseSincronizacao(
  donoId: string,
  ttlMs = 30_000,
  agora = Date.now(),
): Promise<boolean> {
  if (usarMemoria()) {
    if (memoriaLease && memoriaLease.donoId !== donoId && memoriaLease.expiraEm > agora) {
      return false;
    }
    memoriaLease = { chave: CHAVE_LEASE, donoId, expiraEm: agora + ttlMs };
    return true;
  }
  try {
    const db = await abrirBanco();
    return await executarTrx(db, STORE_CONTROLE, 'readwrite', async (trx) => {
      const store = trx.objectStore(STORE_CONTROLE);
      const atual = (await lerRequisicao(store.get(CHAVE_LEASE))) as RegistroLease | undefined;
      if (atual && atual.donoId !== donoId && atual.expiraEm > agora) {
        return false;
      }
      store.put({ chave: CHAVE_LEASE, donoId, expiraEm: agora + ttlMs } satisfies RegistroLease);
      return true;
    });
  } catch {
    return false;
  }
}

export async function renovarLeaseSincronizacao(
  donoId: string,
  ttlMs = 30_000,
  agora = Date.now(),
): Promise<boolean> {
  if (usarMemoria()) {
    if (!memoriaLease || memoriaLease.donoId !== donoId) return false;
    memoriaLease = { chave: CHAVE_LEASE, donoId, expiraEm: agora + ttlMs };
    return true;
  }
  try {
    const db = await abrirBanco();
    return await executarTrx(db, STORE_CONTROLE, 'readwrite', async (trx) => {
      const store = trx.objectStore(STORE_CONTROLE);
      const atual = (await lerRequisicao(store.get(CHAVE_LEASE))) as RegistroLease | undefined;
      if (!atual || atual.donoId !== donoId) return false;
      store.put({ chave: CHAVE_LEASE, donoId, expiraEm: agora + ttlMs } satisfies RegistroLease);
      return true;
    });
  } catch {
    return false;
  }
}

export async function liberarLeaseSincronizacao(donoId: string): Promise<void> {
  if (usarMemoria()) {
    if (memoriaLease?.donoId === donoId) memoriaLease = null;
    return;
  }
  try {
    const db = await abrirBanco();
    await executarTrx(db, STORE_CONTROLE, 'readwrite', async (trx) => {
      const store = trx.objectStore(STORE_CONTROLE);
      const atual = (await lerRequisicao(store.get(CHAVE_LEASE))) as RegistroLease | undefined;
      if (atual?.donoId === donoId) store.delete(CHAVE_LEASE);
    });
  } catch {
    /* Lease expirará automaticamente pelo TTL. */
  }
}

export async function salvarPoliticaSessaoCache(
  contaId: number,
  operacao: TipoOperacaoViagem,
  registroId: number,
  politica: PoliticaMarcoGps,
  opcoes?: { perfil?: Perfil; geracaoSessao?: string | null; epocaEsperada?: number },
): Promise<void> {
  if (opcoes?.epocaEsperada !== undefined && opcoes.epocaEsperada !== epocaGravacaoLocal) {
    return;
  }
  const entrada: PoliticaSessaoCache = {
    chave: chavePoliticaSessao(contaId, operacao, registroId, opcoes?.perfil),
    contaId,
    perfil: opcoes?.perfil,
    geracaoSessao: opcoes?.geracaoSessao ?? null,
    operacao,
    registroId,
    politica,
    atualizadoEm: Date.now(),
  };

  if (usarMemoria()) {
    if (memoriaPoliticas.size >= LIMITE_POLITICAS_SESSAO && !memoriaPoliticas.has(entrada.chave)) {
      const maisAntiga = Array.from(memoriaPoliticas.values()).sort(
        (a, b) => a.atualizadoEm - b.atualizadoEm,
      )[0];
      if (maisAntiga) memoriaPoliticas.delete(maisAntiga.chave);
    }
    memoriaPoliticas.set(entrada.chave, entrada);
    return;
  }

  try {
    const db = await abrirBanco();
    await executarTrx(db, STORE_POLITICAS, 'readwrite', async (trx) => {
      if (opcoes?.epocaEsperada !== undefined && opcoes.epocaEsperada !== epocaGravacaoLocal)
        return;
      const store = trx.objectStore(STORE_POLITICAS);
      const existentes = (await lerRequisicao(
        store.index('contaId').getAll(contaId),
      )) as PoliticaSessaoCache[];
      if (
        existentes.length >= LIMITE_POLITICAS_SESSAO &&
        !existentes.some((p) => p.chave === entrada.chave)
      ) {
        const maisAntiga = [...existentes].sort((a, b) => a.atualizadoEm - b.atualizadoEm)[0];
        if (maisAntiga) store.delete(maisAntiga.chave);
      }
      store.put(entrada);
    });
  } catch (erro) {
    // Política em cache é auxiliar; não corrompe a fila, mas não troca silenciosamente para mapa vazio.
    if (ehQuotaError(erro)) {
      throw classificarErroIdb(erro, 'salvar cache de política');
    }
  }
}

export async function lerPoliticaSessaoCache(
  contaId: number,
  operacao: TipoOperacaoViagem,
  registroId: number,
  agora = Date.now(),
  opcoes?: { perfil?: Perfil; geracaoSessao?: string | null },
): Promise<PoliticaMarcoGps | null> {
  const chave = chavePoliticaSessao(contaId, operacao, registroId, opcoes?.perfil);
  const validar = (entrada: PoliticaSessaoCache | undefined): PoliticaMarcoGps | null => {
    if (!entrada || entrada.contaId !== contaId) return null;
    if (opcoes?.perfil && entrada.perfil && entrada.perfil !== opcoes.perfil) return null;
    if (
      opcoes?.geracaoSessao &&
      entrada.geracaoSessao &&
      entrada.geracaoSessao !== opcoes.geracaoSessao
    ) {
      return null;
    }
    if (agora - entrada.atualizadoEm > TTL_FILA_OFFLINE_MS) return null;
    return entrada.politica;
  };

  if (usarMemoria()) {
    const entrada = memoriaPoliticas.get(chave);
    const valida = validar(entrada);
    if (!valida && entrada && agora - entrada.atualizadoEm > TTL_FILA_OFFLINE_MS) {
      memoriaPoliticas.delete(chave);
    }
    return valida;
  }

  try {
    const db = await abrirBanco();
    const entrada = (await executarTrx(db, STORE_POLITICAS, 'readonly', (trx) =>
      lerRequisicao(trx.objectStore(STORE_POLITICAS).get(chave)),
    )) as PoliticaSessaoCache | undefined;
    const valida = validar(entrada);
    if (!valida && entrada && agora - entrada.atualizadoEm > TTL_FILA_OFFLINE_MS) {
      void executarTrx(db, STORE_POLITICAS, 'readwrite', (trx) => {
        trx.objectStore(STORE_POLITICAS).delete(chave);
      }).catch(() => undefined);
    }
    return valida;
  } catch {
    return null;
  }
}
