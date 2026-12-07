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
let conexaoAtiva: IDBDatabase | undefined;
let modoArmazenamento: ModoArmazenamentoFila =
  typeof globalThis.indexedDB === 'undefined' ? 'MEMORIA_TEMPORARIA' : 'INDEXEDDB';
let bancoJaPersistido = false;
let epocaGravacaoLocal = 0;
let limpezaPendenteEmMemoria: { geracaoAlvo: string | null; criadoEm: number } | null = null;

// Fallback em memória usado exclusivamente quando IndexedDB é indisponível desde a inicialização.
const memoriaItens = new Map<string, ItemFilaOffline>();
const memoriaMidias = new Map<string, MidiaOfflineRegistro>();
const memoriaPoliticas = new Map<string, PoliticaSessaoCache>();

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
  conexaoAtiva?.close();
  conexaoAtiva = undefined;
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
  conexaoAtiva?.close();
  conexaoAtiva = undefined;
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
}

function usarMemoria(): boolean {
  return modoArmazenamento === 'MEMORIA_TEMPORARIA';
}

function abrirBanco(): Promise<IDBDatabase> {
  if (typeof globalThis.indexedDB === 'undefined') {
    modoArmazenamento = 'MEMORIA_TEMPORARIA';
    return Promise.reject(
      new ErroFilaOffline('Armazenamento offline indisponível neste navegador.', 'ARMAZENAMENTO_INDISPONIVEL'),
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
        conexaoAtiva = db;
        bancoJaPersistido = true;
        modoArmazenamento = 'INDEXEDDB';
        db.onversionchange = () => {
          db.close();
          conexaoAtiva = undefined;
          conexaoPromessa = undefined;
        };
        resolve(db);
      };
      req.onerror = () => reject(req.error ?? new Error('Falha ao acessar o armazenamento offline'));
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
    req.onerror = () => reject(req.error ?? new Error('Falha na operação de armazenamento offline'));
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
    if (item.reservaGpsAte !== undefined) continue;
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

function selarAntecedentes(
  item: ItemFilaOffline,
  existentes: ItemFilaOffline[],
  gravar: (item: ItemFilaOffline) => void,
) {
  if (item.tipo === 'LOTE_PERCURSO_GPS') return;
  const grupos = [item.grupoCausal, ...(item.gruposAntecedentes ?? [])];
  for (const anterior of existentes) {
    if (
      anterior.perfil === item.perfil &&
      anterior.loteAbertoAte &&
      grupos.includes(anterior.grupoCausal)
    ) {
      gravar({ ...anterior, loteAbertoAte: undefined });
    }
  }
}

export async function selarLoteAberto(id: string, autorizado: () => boolean): Promise<boolean> {
  const atualizar = (
    item: ItemFilaOffline | undefined,
    gravar: (novo: ItemFilaOffline) => void,
  ) => {
    if (
      !autorizado() ||
      item?.payload.tipo !== 'LOTE_PERCURSO_GPS' ||
      !item.loteAbertoAte ||
      item.expiraEm <= Date.now() ||
      item.status !== 'PENDENTE'
    )
      return false;
    gravar({ ...item, loteAbertoAte: undefined });
    return true;
  };
  if (usarMemoria()) return atualizar(memoriaItens.get(id), (novo) => memoriaItens.set(id, novo));
  const db = await abrirBanco();
  return executarTrx(db, STORE_ITENS, 'readwrite', async (trx) => {
    const store = trx.objectStore(STORE_ITENS);
    const item = (await lerRequisicao(store.get(id))) as ItemFilaOffline | undefined;
    return atualizar(item, (novo) => store.put(novo));
  });
}

const PRAZO_RESERVA_GPS_MS = 30_000;

function lacunaPorFalhaGps(item: ItemFilaOffline): ItemFilaOffline {
  const mensagem = 'Parte do percurso não foi gravada. Revise a lacuna antes de prosseguir.';
  return {
    ...sanitizarItemExpirado(item, mensagem),
    resumo: 'Falha ao guardar percurso',
    status: 'REQUER_ATENCAO',
    ultimoErro: { codigo: 'GPS_NAO_PERSISTIDO', mensagem },
  };
}

type EscritaGps<T> = (
  itens: ItemFilaOffline[],
  politicas: PoliticaSessaoCache[],
  gravar: (item: ItemFilaOffline) => void,
  remover: (id: string) => void,
) => T;

async function escreverGps<T>(contaId: number, acao: EscritaGps<T>): Promise<T> {
  if (usarMemoria()) {
    return acao(
      Array.from(memoriaItens.values()).filter((item) => item.contaId === contaId),
      Array.from(memoriaPoliticas.values()).filter((politica) => politica.contaId === contaId),
      (item) => memoriaItens.set(item.id, item),
      (id) => memoriaItens.delete(id),
    );
  }
  const db = conexaoAtiva ?? (await abrirBanco());
  return executarTrx(db, [STORE_ITENS, STORE_POLITICAS], 'readwrite', async (trx) => {
    const store = trx.objectStore(STORE_ITENS);
    const [itens, politicas] = await Promise.all([
      lerRequisicao(store.index('contaId').getAll(contaId)) as Promise<ItemFilaOffline[]>,
      lerRequisicao(trx.objectStore(STORE_POLITICAS).index('contaId').getAll(contaId)) as Promise<
        PoliticaSessaoCache[]
      >,
    ]);
    return acao(
      itens,
      politicas,
      (item) => store.put(item),
      (id) => store.delete(id),
    );
  });
}

function sequenciaGps(itens: ItemFilaOffline[]): number {
  return itens.reduce((max, item) => Math.max(max, item.sequencia), 0) + 1;
}

export function reservarGravacaoGps(item: ItemFilaOffline, autorizado: () => boolean) {
  const prazo = Date.now() + PRAZO_RESERVA_GPS_MS;
  return escreverGps(item.contaId, (itens, politicas, gravar) => {
    if (!autorizado()) return false;
    const lacuna = { ...lacunaPorFalhaGps(item), sequencia: sequenciaGps(itens) };
    const reserva: ItemFilaOffline = {
      ...lacuna,
      resumo: 'Amostra GPS aguardando gravação',
      status: 'PENDENTE',
      reservaGpsAte: prazo,
      proximoEnvioEm: prazo,
      ultimoErro: null,
    };
    if (
      itens.filter((anterior) => anterior.reservaGpsAte !== undefined).length >=
        LIMITE_LOTES_PERCURSO ||
      estimarBytesObjeto(itens) + estimarBytesObjeto(politicas) + estimarBytesObjeto(reserva) >
        LIMITE_BYTES_METADADOS_OFFLINE
    ) {
      if (
        !itens.some(
          (anterior) =>
            anterior.perfil === item.perfil &&
            anterior.grupoCausal === item.grupoCausal &&
            anterior.ultimoErro?.codigo === 'GPS_NAO_PERSISTIDO',
        )
      )
        gravar(lacuna);
      return false;
    }
    gravar(reserva);
    return true;
  });
}

export function concluirGravacaoGps(
  item: ItemFilaOffline,
  loteAbertoId: string | undefined,
  autorizado: () => boolean,
  limite: number,
): Promise<string | undefined> {
  return escreverGps(item.contaId, (itens, politicas, gravar, remover) => {
    const reserva = itens.find((anterior) => anterior.id === item.id);
    const agora = Date.now();
    if (
      !autorizado() ||
      !reserva ||
      reserva.status !== 'PENDENTE' ||
      reserva.perfil !== item.perfil ||
      reserva.grupoCausal !== item.grupoCausal ||
      reserva.reservaGpsAte === undefined ||
      (reserva.geracaoSessao ?? null) !== (item.geracaoSessao ?? null) ||
      item.payload.tipo !== 'LOTE_PERCURSO_GPS'
    )
      return;
    if (reserva.reservaGpsAte <= agora || reserva.expiraEm <= agora) {
      gravar(
        reserva.expiraEm <= agora ? sanitizarItemExpirado(reserva) : lacunaPorFalhaGps(reserva),
      );
      return;
    }

    const grupo = ordenarItens(itens).filter(
      (anterior) =>
        anterior.perfil === item.perfil &&
        (anterior.grupoCausal === item.grupoCausal ||
          anterior.gruposAntecedentes?.includes(item.grupoCausal)),
    );
    const anterior = grupo.filter((registro) => registro.sequencia < reserva.sequencia).at(-1);
    const posterior = grupo.some(
      (registro) => registro.tipo !== 'LOTE_PERCURSO_GPS' && registro.sequencia > reserva.sequencia,
    );
    const lote = item.payload.dados.lote;
    let loteGravado = {
      ...item,
      sequencia: reserva.sequencia,
      loteAbertoAte: posterior ? undefined : item.loteAbertoAte,
    };
    if (
      anterior &&
      anterior.id === loteAbertoId &&
      anterior.status === 'PENDENTE' &&
      anterior.loteAbertoAte &&
      anterior.loteAbertoAte > agora &&
      anterior.expiraEm > agora &&
      anterior.payload.tipo === 'LOTE_PERCURSO_GPS'
    ) {
      const existente = anterior.payload.dados.lote;
      if (
        existente.geracao === lote.geracao &&
        existente.sessao === lote.sessao &&
        existente.amostras.length < limite
      ) {
        const amostras = [...existente.amostras, ...lote.amostras];
        loteGravado = {
          ...anterior,
          loteAbertoAte:
            !posterior && amostras.length < limite ? anterior.loteAbertoAte : undefined,
          payload: { tipo: 'LOTE_PERCURSO_GPS', dados: { lote: { ...existente, amostras } } },
        };
      }
    }
    try {
      validarCotaAntesDeInserir(
        itens.filter((registro) => registro.id !== reserva.id && registro.id !== loteGravado.id),
        [],
        politicas,
        loteGravado,
      );
    } catch {
      const perdaAnterior = grupo.some(
        (registro) =>
          registro.sequencia < reserva.sequencia &&
          registro.grupoCausal === reserva.grupoCausal &&
          registro.geracaoSessao === reserva.geracaoSessao &&
          registro.ultimoErro?.codigo === 'GPS_NAO_PERSISTIDO',
      );
      if (perdaAnterior) remover(reserva.id);
      else gravar(lacunaPorFalhaGps(reserva));
      return;
    }
    gravar(loteGravado);
    if (loteGravado.id !== reserva.id) remover(reserva.id);
    return loteGravado.loteAbertoAte ? loteGravado.id : '';
  });
}

export async function registrarFalhaPersistenciaGps(
  item: ItemFilaOffline,
  autorizado: () => boolean,
) {
  return escreverGps(item.contaId, (itens, _, gravar) => {
    if (!autorizado()) return;
    const reserva = itens.find((anterior) => anterior.id === item.id);
    if (reserva?.reservaGpsAte !== undefined && reserva.geracaoSessao === item.geracaoSessao) {
      gravar(lacunaPorFalhaGps(reserva));
    } else if (
      !reserva &&
      !itens.some(
        (anterior) =>
          anterior.perfil === item.perfil &&
          anterior.grupoCausal === item.grupoCausal &&
          anterior.ultimoErro?.codigo === 'GPS_NAO_PERSISTIDO',
      )
    ) {
      gravar({ ...lacunaPorFalhaGps(item), sequencia: sequenciaGps(itens) });
    }
  });
}

export async function salvarItemNaFila(
  item: ItemFilaOffline,
  arquivoFoto?: { blob: Blob; nomeArquivo: string; mimeType: string },
  epocaEsperada?: number,
  sessaoVigente?: () => boolean,
): Promise<ItemFilaOffline> {
  if (
    sessaoVigente?.() === false ||
    (epocaEsperada !== undefined && epocaEsperada !== epocaGravacaoLocal)
  ) {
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
    if (
      sessaoVigente?.() === false ||
      (epocaEsperada !== undefined && epocaEsperada !== epocaGravacaoLocal)
    ) {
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
    if (memoriaItens.has(salvo.id))
      throw new ErroFilaOffline('Esta intenção já está registrada.', 'OPERACAO_INVALIDADA');
    selarAntecedentes(item, existentes, (anterior) => memoriaItens.set(anterior.id, anterior));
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
        if (
          sessaoVigente?.() === false ||
          (epocaEsperada !== undefined && epocaEsperada !== epocaGravacaoLocal)
        ) {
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
        if (
          sessaoVigente?.() === false ||
          (epocaEsperada !== undefined && epocaEsperada !== epocaGravacaoLocal)
        ) {
          throw new ErroFilaOffline('Sessão alterada durante a gravação.', 'OPERACAO_INVALIDADA');
        }
        selarAntecedentes(item, listaExistentes, (anterior) => storeItens.put(anterior));
        storeItens.add(salvo);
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

export interface PosseFila {
  donoId: string;
  agora: () => number;
}

async function possuiLease(trx: IDBTransaction, posse: PosseFila): Promise<boolean> {
  const atual = (await lerRequisicao(trx.objectStore(STORE_CONTROLE).get(CHAVE_LEASE))) as
    RegistroLease | undefined;
  return atual?.donoId === posse.donoId && atual.expiraEm > posse.agora();
}

export async function atualizarItemNaFila(
  item: ItemFilaOffline,
  epocaEsperada?: number,
  posse?: PosseFila,
  agora = Date.now(),
  autorizado = () => true,
): Promise<boolean> {
  const podeAtualizar = (atual: ItemFilaOffline | undefined) =>
    atual &&
    atual.status !== 'EXPIRADO' &&
    autorizado() &&
    (epocaEsperada === undefined || epocaEsperada === epocaGravacaoLocal);
  if (usarMemoria()) {
    const atual = memoriaItens.get(item.id);
    if (posse || !podeAtualizar(atual) || !atual) return false;
    if (agora >= atual.expiraEm) {
      const foto = extrairFotoPendente(atual);
      if (foto) memoriaMidias.delete(foto.midiaId);
      memoriaItens.set(atual.id, sanitizarItemExpirado(atual));
      return false;
    }
    memoriaItens.set(item.id, item);
    return true;
  }
  try {
    const db = await abrirBanco();
    return await executarTrx(
      db,
      [STORE_ITENS, STORE_MIDIAS, STORE_CONTROLE],
      'readwrite',
      async (trx) => {
        const store = trx.objectStore(STORE_ITENS);
        const atual = (await lerRequisicao(store.get(item.id))) as ItemFilaOffline | undefined;
        if (posse && !(await possuiLease(trx, posse))) return false;
        if (!podeAtualizar(atual) || !atual) return false;
        if ((posse?.agora() ?? agora) >= atual.expiraEm) {
          const foto = extrairFotoPendente(atual);
          if (foto) trx.objectStore(STORE_MIDIAS).delete(foto.midiaId);
          store.put(sanitizarItemExpirado(atual));
          return false;
        }
        store.put(item);
        return true;
      },
    );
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

export async function removerItemEMidiaDaFila(
  id: string,
  midiaId?: string,
  epocaEsperada?: number,
  posse?: PosseFila,
  agora = Date.now(),
  autorizado = () => true,
): Promise<boolean> {
  const podeRemover = (item?: ItemFilaOffline) =>
    item &&
    item.status !== 'EXPIRADO' &&
    autorizado() &&
    item.expiraEm > (posse?.agora() ?? agora) &&
    (epocaEsperada === undefined || epocaEsperada === epocaGravacaoLocal);
  if (usarMemoria()) {
    if (posse || !podeRemover(memoriaItens.get(id))) return false;
    memoriaItens.delete(id);
    if (midiaId) memoriaMidias.delete(midiaId);
    return true;
  }
  try {
    const db = await abrirBanco();
    return await executarTrx(
      db,
      [STORE_ITENS, STORE_MIDIAS, STORE_CONTROLE],
      'readwrite',
      async (trx) => {
        const itens = trx.objectStore(STORE_ITENS);
        const atual = (await lerRequisicao(itens.get(id))) as ItemFilaOffline | undefined;
        if (posse && !(await possuiLease(trx, posse))) return false;
        if (!podeRemover(atual)) return false;
        itens.delete(id);
        if (midiaId) trx.objectStore(STORE_MIDIAS).delete(midiaId);
        return true;
      },
    );
  } catch (erro) {
    throw classificarErroIdb(erro, 'remover o registro sincronizado');
  }
}

export interface ControleDescarte {
  epoca: number;
  posse?: PosseFila;
  signal: AbortSignal;
  sessaoValida: () => boolean;
  somenteExpirado?: boolean;
}

export async function descartarItemAtomico(
  id: string,
  contexto: ContextoContaFila,
  controle: ControleDescarte,
): Promise<boolean> {
  const autorizado = () =>
    !controle.signal.aborted && controle.epoca === epocaGravacaoLocal && controle.sessaoValida();
  const pertence = (registro: Pick<ItemFilaOffline, 'contaId' | 'perfil' | 'geracaoSessao'>) =>
    registro.contaId === contexto.contaId &&
    registro.perfil === contexto.perfil &&
    (registro.geracaoSessao ?? null) === (contexto.geracaoSessao ?? null);
  const alteracoes = (anterior: ItemFilaOffline, itens: ItemFilaOffline[]) => {
    const grupos = new Set([anterior.grupoCausal, ...(anterior.gruposAntecedentes ?? [])]);
    const dependentes: ItemFilaOffline[] = [];
    for (const item of ordenarItens(itens)) {
      if (!pertence(item) || item.sequencia <= anterior.sequencia) continue;
      const chaves = [item.grupoCausal, ...(item.gruposAntecedentes ?? [])];
      if (!chaves.some((grupo) => grupos.has(grupo))) continue;
      chaves.forEach((grupo) => grupos.add(grupo));
      if (item.status === 'EXPIRADO') continue;
      if (item.status === 'SINCRONIZANDO')
        throw new ErroFilaOffline(
          'Um registro dependente está sendo transmitido.',
          'ITEM_EM_TRANSMISSAO',
        );
      dependentes.push({
        ...item,
        status: 'REQUER_ATENCAO',
        proximoEnvioEm: null,
        loteAbertoAte: undefined,
        reservaGpsAte: undefined,
        ultimoErro: {
          codigo: 'ANTECEDENTE_DESCARTADO',
          mensagem:
            'Um registro anterior foi descartado. Revise a operação no servidor antes de registrá-la novamente.',
        },
      });
    }
    return dependentes;
  };
  const elegivel = (item: ItemFilaOffline | undefined): item is ItemFilaOffline => {
    if (!autorizado() || !item || !pertence(item)) return false;
    if (controle.somenteExpirado && item.status !== 'EXPIRADO') return false;
    if (item.status === 'SINCRONIZANDO' || item.reservaGpsAte !== undefined) {
      throw new ErroFilaOffline(
        'Aguarde a gravação ou transmissão deste registro.',
        'ITEM_EM_TRANSMISSAO',
      );
    }
    return true;
  };
  const validarFoto = (midia: MidiaOfflineRegistro | undefined) =>
    !midia || (midia.perfil !== undefined && pertence({ ...midia, perfil: midia.perfil }));

  if (!autorizado()) return false;
  if (usarMemoria()) {
    const existente = memoriaItens.get(id);
    if (controle.posse || !elegivel(existente)) return false;
    const foto = extrairFotoPendente(existente);
    if (foto && !validarFoto(memoriaMidias.get(foto.midiaId))) return false;
    for (const item of alteracoes(existente, Array.from(memoriaItens.values())))
      memoriaItens.set(item.id, item);
    memoriaItens.delete(id);
    if (foto) memoriaMidias.delete(foto.midiaId);
    return true;
  }

  try {
    const db = await abrirBanco();
    return await executarTrx(
      db,
      [STORE_ITENS, STORE_MIDIAS, STORE_CONTROLE],
      'readwrite',
      async (trx) => {
        if (!autorizado()) return false;
        const cancelar = () => {
          try {
            trx.abort();
          } catch {
            // A transação já foi encerrada.
          }
        };
        const desinscrever = () => controle.signal.removeEventListener('abort', cancelar);
        controle.signal.addEventListener('abort', cancelar, { once: true });
        trx.addEventListener('complete', desinscrever, { once: true });
        trx.addEventListener('abort', desinscrever, { once: true });
        const storeItens = trx.objectStore(STORE_ITENS);
        const storeMidias = trx.objectStore(STORE_MIDIAS);
        const existente = (await lerRequisicao(storeItens.get(id))) as ItemFilaOffline | undefined;
        if (!elegivel(existente)) return false;
        const foto = extrairFotoPendente(existente);
        const itens = (await lerRequisicao(
          storeItens.index('contaId').getAll(contexto.contaId),
        )) as ItemFilaOffline[];
        const midia = foto
          ? ((await lerRequisicao(storeMidias.get(foto.midiaId))) as
              MidiaOfflineRegistro | undefined)
          : undefined;
        if (!validarFoto(midia)) return false;
        const dependentes = alteracoes(existente, itens);
        if (!controle.posse || !(await possuiLease(trx, controle.posse)) || !autorizado())
          return false;
        for (const item of dependentes) storeItens.put(item);
        storeItens.delete(id);
        if (foto) storeMidias.delete(foto.midiaId);
        return true;
      },
    );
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
    conexaoAtiva?.close();
    conexaoAtiva = undefined;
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
  autorizado = () => true,
): Promise<void> {
  const pertenceAoContexto = (reg: { contaId: number; perfil?: Perfil }) =>
    reg.contaId === contaIdAtiva &&
    (perfilAtivo === undefined || reg.perfil === undefined || reg.perfil === perfilAtivo);

  if (!autorizado()) return;
  if (usarMemoria()) {
    for (const [k, v] of memoriaItens) {
      if (!pertenceAoContexto(v)) {
        memoriaItens.delete(k);
      } else if (geracaoSessaoAtiva && v.geracaoSessao !== geracaoSessaoAtiva) {
        memoriaItens.set(k, {
          ...(v.reservaGpsAte !== undefined ? lacunaPorFalhaGps(v) : v),
          geracaoSessao: geracaoSessaoAtiva,
          requerRevalidacaoSessao: true,
        });
      }
    }
    for (const [k, v] of memoriaMidias) {
      if (!pertenceAoContexto(v)) memoriaMidias.delete(k);
      else if (geracaoSessaoAtiva && v.geracaoSessao !== geracaoSessaoAtiva)
        memoriaMidias.set(k, { ...v, geracaoSessao: geracaoSessaoAtiva });
    }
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
        if (!autorizado()) return;
        for (const item of todosItens as ItemFilaOffline[]) {
          if (!pertenceAoContexto(item)) {
            storeItens.delete(item.id);
          } else if (geracaoSessaoAtiva && item.geracaoSessao !== geracaoSessaoAtiva) {
            storeItens.put({
              ...(item.reservaGpsAte !== undefined ? lacunaPorFalhaGps(item) : item),
              geracaoSessao: geracaoSessaoAtiva,
              requerRevalidacaoSessao: true,
            });
          }
        }
        for (const midia of todasMidias as MidiaOfflineRegistro[]) {
          if (!pertenceAoContexto(midia)) storeMidias.delete(midia.midiaId);
          else if (geracaoSessaoAtiva && midia.geracaoSessao !== geracaoSessaoAtiva)
            storeMidias.put({ ...midia, geracaoSessao: geracaoSessaoAtiva });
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
      if (agora >= item.expiraEm) {
        if (item.payload.tipo !== 'EXPIRADO_SANITIZADO' || item.status !== 'EXPIRADO') {
          memoriaItens.set(id, sanitizarItemExpirado(item));
          resultado.itensExpirados += 1;
        }
        if (foto && memoriaMidias.delete(foto.midiaId)) {
          resultado.midiasRemovidas += 1;
        }
      } else if (item.reservaGpsAte !== undefined && agora >= item.reservaGpsAte) {
        memoriaItens.set(id, lacunaPorFalhaGps(item));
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
          if (agora >= item.expiraEm) {
            if (item.payload.tipo !== 'EXPIRADO_SANITIZADO' || item.status !== 'EXPIRADO') {
              storeItens.put(sanitizarItemExpirado(item));
              resultado.itensExpirados += 1;
            }
            if (foto) midiasParaRemover.add(foto.midiaId);
          } else if (item.reservaGpsAte !== undefined && agora >= item.reservaGpsAte) {
            storeItens.put(lacunaPorFalhaGps(item));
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
  if (usarMemoria()) throw new Error('Armazenamento offline indisponível para coordenar as abas.');
  const db = await abrirBanco();
  return executarTrx(db, STORE_CONTROLE, 'readwrite', async (trx) => {
    const store = trx.objectStore(STORE_CONTROLE);
    const atual = (await lerRequisicao(store.get(CHAVE_LEASE))) as RegistroLease | undefined;
    if (atual && atual.expiraEm > agora) return false;
    store.put({ chave: CHAVE_LEASE, donoId, expiraEm: agora + ttlMs } satisfies RegistroLease);
    return true;
  });
}

export async function renovarLeaseSincronizacao(
  donoId: string,
  ttlMs = 30_000,
  agora = Date.now,
): Promise<boolean> {
  if (usarMemoria()) return false;
  const db = await abrirBanco();
  return executarTrx(db, STORE_CONTROLE, 'readwrite', async (trx) => {
    if (!(await possuiLease(trx, { donoId, agora }))) return false;
    trx.objectStore(STORE_CONTROLE).put({
      chave: CHAVE_LEASE,
      donoId,
      expiraEm: agora() + ttlMs,
    } satisfies RegistroLease);
    return true;
  });
}

export async function liberarLeaseSincronizacao(donoId: string): Promise<void> {
  if (usarMemoria()) return;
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
  opcoes?: {
    perfil?: Perfil;
    geracaoSessao?: string | null;
    epocaEsperada?: number;
    autorizado?: () => boolean;
  },
): Promise<void> {
  if (opcoes?.autorizado?.() === false) return;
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
      if (opcoes?.autorizado?.() !== false) store.put(entrada);
    });
  } catch (erro) {
    // Política em cache é auxiliar; não corrompe a fila, mas não troca silenciosamente para mapa vazio.
    if (ehQuotaError(erro)) {
      throw classificarErroIdb(erro, 'salvar configurações offline');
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
