import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const A = '11111111-1111-4111-8111-111111111111';
const vinculo = 'A'.repeat(43);
const intencaoInicial = { revisao: 0, usuarioId: 7, ativo: true };
interface Registro {
  geracao: string;
  vinculo: string | null;
  encerramento: boolean;
  recentes: number[];
  badge?: number;
  badgeConsultadoEm?: number;
  intencao?: { revisao: number; usuarioId: number | null; ativo: boolean };
  consentimento?: { usuarioId: number | null; ativo: boolean } | null;
  recuperacao?: { usuarioId: number; revisaoIntencao?: number; status: string; atualizadoEm: number; reconciliadoEm?: number; tentarNovamenteEm?: number } | null;
}
interface Marcador { geracao: string; encerramento: boolean }
const clone = <T,>(d: T): T => JSON.parse(JSON.stringify(d));

// O cache guarda JSON, não um stream de rede. O dublê evita depender do
// agendamento de ReadableStream/undici para concluir a leitura do marcador.
class RespostaCacheTeste {
  constructor(private readonly corpo: string) {}
  async json() { return JSON.parse(this.corpo); }
}

function prepararArmazenagens() {
  // Cada caso tem seu próprio armazenamento. Uma operação atrasada do caso
  // anterior não pode ler nem escrever os registros/flags deste caso.
  const dados = {
    registro: {
      geracao: A, vinculo, encerramento: false, recentes: [], intencao: intencaoInicial,
      consentimento: { usuarioId: 7, ativo: true },
    } as Registro,
    marcador: { geracao: A, encerramento: false } as Marcador | null,
    falharIdb: false, falharPutSincrono: false, falharCache: false, falharLeituraCache: false,
    falharAberturaIdb: false, falharTransacaoIdb: false, falharLeituraIdb: false, semController: false,
  };
  let fila: Promise<void> = Promise.resolve();
  const banco = {
    transaction: () => {
      if (dados.falharTransacaoIdb) throw new Error('transação IDB indisponível');
      let abortado = false;
      let novo: Registro | undefined;
      const trx = {
        oncomplete: () => {}, onabort: () => {}, error: new Error('IDB abortado'),
        abort: () => { abortado = true; },
        objectStore: () => ({
          get: () => {
            const req = { result: undefined as Registro | undefined, onsuccess: () => {}, onerror: () => {} };
            // Serialização e leitura no início da transação, não no momento
            // em que get é agendado. Sem timers nem callbacks de outro caso.
            fila = fila.then(() => {
              if (dados.falharLeituraIdb) { req.onerror?.(); return; }
              req.result = clone(dados.registro);
              req.onsuccess();
              if (abortado) trx.onabort();
              else { if (novo) dados.registro = clone(novo); trx.oncomplete(); }
            });
            return req;
          },
          put: (valor: Registro) => {
            if (dados.falharPutSincrono) throw new Error('put síncrono falhou');
            if (dados.falharIdb) abortado = true;
            else novo = clone(valor);
          },
        }),
      };
      return trx;
    },
    close: () => {}, onversionchange: () => {},
  };
  vi.stubGlobal('indexedDB', { open: () => {
    const req = { result: banco, onsuccess: () => {}, onupgradeneeded: () => {}, onerror: () => {}, onblocked: () => {} };
    void Promise.resolve().then(() => dados.falharAberturaIdb ? req.onerror() : req.onsuccess());
    return req;
  } });
  vi.stubGlobal('Response', RespostaCacheTeste);
  vi.stubGlobal('caches', { open: async () => ({
    match: async () => {
      if (dados.falharLeituraCache) throw new Error('cache indisponível');
      return dados.marcador ? new RespostaCacheTeste(JSON.stringify(dados.marcador)) : undefined;
    },
    put: async (_key: string, resposta: RespostaCacheTeste) => {
      if (dados.falharCache) throw new Error('falha na gravação do cache');
      dados.marcador = clone(await resposta.json());
    },
  }) });
  const avisos = vi.fn();
  vi.stubGlobal('navigator', { locks: { request: async (_name: string, _options: unknown, acao: () => Promise<unknown>) => acao() },
    serviceWorker: { controller: dados.semController ? undefined : { postMessage: avisos }, getRegistration: async () => ({ getNotifications: async () => [] }) },
  });
  return { dados, avisos };
}

let ambiente: ReturnType<typeof prepararArmazenagens>;
let aba: typeof import('./estadoPush');
let worker: typeof import('./estadoPush');
beforeEach(async () => {
  vi.useRealTimers();
  ambiente = prepararArmazenagens();
  // Carrega os dois contextos antes de começar a medir o teste. O segundo
  // tem memória independente, como um SW reiniciado, e compartilha só o disco.
  vi.resetModules();
  aba = await import('./estadoPush');
  vi.resetModules();
  worker = await import('./estadoPush');
});
afterEach(() => vi.unstubAllGlobals());

describe('estado Push exige duas gerações coerentes', () => {
  it('falha de gravação IndexedDB não permite apresentar vínculo antigo após reinício', async () => {
    const { dados, avisos } = ambiente;
    expect((await aba.lerEstadoPush())?.vinculo).toBe(vinculo);
    dados.falharIdb = true;
    const sair = aba.suspenderApresentacao(true);
    expect(avisos).toHaveBeenCalledOnce();
    await sair;
    expect(dados.registro.vinculo).toBe(vinculo);
    expect(dados.marcador?.geracao).not.toBe(A);
    expect((await worker.lerEstadoPush())?.vinculo).toBeNull();
    expect((await worker.lerEstadoPush())?.encerramento).toBe(true);
    expect(await worker.registrarVinculo(7, A, vinculo, new AbortController().signal, intencaoInicial)).toBe(false);
  });
  it('falha do CacheStorage não impede invalidação no IndexedDB', async () => {
    const { dados } = ambiente;
    expect((await aba.lerEstadoPush())?.vinculo).toBe(vinculo);
    dados.falharCache = true;
    await aba.suspenderApresentacao(true);
    expect(dados.registro.vinculo).toBeNull();
    expect(dados.marcador?.geracao).toBe(A);
    expect((await aba.lerEstadoPush())?.encerramento).toBe(true);
    expect((await worker.lerEstadoPush())?.vinculo).toBeNull();
    expect((await worker.lerEstadoPush())?.encerramento).toBe(true);
    expect(await worker.registrarVinculo(7, A, vinculo, new AbortController().signal, intencaoInicial)).toBe(false);
  });
  it('cache ausente ou ilegível não é autorização de apresentação', async () => {
    const { dados } = ambiente;
    dados.falharLeituraCache = true;
    expect((await aba.lerEstadoPush())?.vinculo).toBeNull();
    dados.falharLeituraCache = false;
    dados.marcador = null;
    expect((await aba.lerEstadoPush())?.vinculo).toBeNull();
    const intencao = await aba.lerIntencaoPush();
    const novo = await aba.prepararEstadoPush(intencao);
    expect(novo?.geracao).not.toBe(A);
    expect(await aba.registrarVinculo(7, A, vinculo, new AbortController().signal, intencao)).toBe(false);
    expect(await aba.registrarVinculo(7, novo?.geracao, 'B'.repeat(43), new AbortController().signal, intencao)).toBe(true);
  });
  it('revalida geração após encerramento confirmado e rejeita resposta atrasada', async () => {
    await aba.lerEstadoPush();
    await aba.suspenderApresentacao(true);
    expect(await aba.prepararEstadoPush()).toBeNull();
    expect(await aba.confirmarEncerramento()).toBe(true);
    expect(await aba.registrarVinculo(7, A, vinculo, new AbortController().signal, intencaoInicial)).toBe(false);
    const novaIntencao = (await aba.registrarIntencaoPush(7, true)).identidade;
    const estadoNovo = await aba.prepararEstadoPush(novaIntencao);
    expect(estadoNovo?.geracao).not.toBe(A);
    expect(await aba.registrarVinculo(7, estadoNovo?.geracao, 'B'.repeat(43), new AbortController().signal, novaIntencao, true)).toBe(true);
    expect((await aba.lerEstadoPush())?.vinculo).toBe('B'.repeat(43));
  });
  it('preserva o consentimento ao rotacionar a geração e registra a recusa explícita', async () => {
    const intencao = await aba.lerIntencaoPush();
    const atual = await aba.prepararEstadoPush(intencao);
    expect(await aba.registrarVinculo(7, atual?.geracao, vinculo, new AbortController().signal, intencao)).toBe(true);
    await aba.suspenderApresentacao(false, intencao);
    expect(await aba.lerConsentimentoPush()).toEqual({ usuarioId: 7, ativo: true });

    const nova = await aba.prepararEstadoPush(intencao);
    expect(nova?.geracao).not.toBe(atual?.geracao);
    expect(await aba.lerConsentimentoPush()).toEqual({ usuarioId: 7, ativo: true });
    expect(await aba.salvarConsentimentoPush(7, false)).toBe(true);
    expect(await aba.lerConsentimentoPush()).toEqual({ usuarioId: 7, ativo: false });
  });
  it('logout grava opt-out global e não o converte em consentimento de outra conta', async () => {
    await aba.suspenderApresentacao(true);
    expect(await aba.lerConsentimentoPush()).toEqual({ usuarioId: null, ativo: false });
    expect(await aba.confirmarEncerramento()).toBe(true);
    expect(await aba.lerConsentimentoPush()).toEqual({ usuarioId: null, ativo: false });
  });
  it('mantém o último estado de recuperação consultável entre abas e filtra por conta', async () => {
    const intencao = await aba.lerIntencaoPush();
    expect(await aba.registrarRecuperacaoPush(7, 'recuperando', { intencao })).toBe(true);
    expect(await worker.lerRecuperacaoPush(7)).toMatchObject({ usuarioId: 7, status: 'recuperando' });
    expect(await worker.lerRecuperacaoPush(8)).toBeNull();
    expect(await worker.registrarRecuperacaoPush(7, 'aguardando-retry', { intencao, tentarNovamenteEm: Date.now() + 5_000 })).toBe(true);
    expect(await aba.lerRecuperacaoPush(7)).toMatchObject({ usuarioId: 7, status: 'aguardando-retry' });
  });
  it('preserva o progresso consultável ao invalidar vínculo durante uma ativação', async () => {
    const intencao = await aba.lerIntencaoPush();
    expect(await aba.registrarRecuperacaoPush(7, 'recuperando', { intencao })).toBe(true);
    await aba.suspenderApresentacao(false, intencao);
    expect(await worker.lerRecuperacaoPush(7)).toMatchObject({ usuarioId: 7, status: 'recuperando' });
  });
  it('não registra sucesso sem vínculo e consentimento válidos, nem reativa após opt-out', async () => {
    let intencao = await aba.lerIntencaoPush();
    await aba.suspenderApresentacao(false, intencao);
    expect(await aba.registrarRecuperacaoPush(7, 'ativa', { intencao, reconciliado: true })).toBe(false);
    const estado = await aba.prepararEstadoPush(intencao);
    expect(await aba.registrarVinculo(7, estado?.geracao, vinculo, new AbortController().signal, intencao)).toBe(true);
    expect(await aba.registrarRecuperacaoPush(7, 'ativa', { intencao, reconciliado: true })).toBe(true);
    await aba.registrarIntencaoPush(7, false);
    expect(await aba.registrarRecuperacaoPush(7, 'recuperando', { intencao })).toBe(false);
    intencao = (await aba.registrarIntencaoPush(7, true)).identidade;
    expect(await aba.registrarRecuperacaoPush(7, 'recuperando', { intencao, tentativaExplicita: true })).toBe(true);
  });
  it('ignora o resultado de recuperação de uma sessão já invalidada', async () => {
    const sinal = new AbortController();
    sinal.abort();
    expect(await aba.registrarRecuperacaoPush(7, 'falha', { sinal: sinal.signal, intencao: intencaoInicial })).toBe(false);
    expect(await aba.lerRecuperacaoPush(7)).toBeNull();
  });
  it('intenção posterior invalida gravações antigas e uma nova ativação pode vencer o opt-out', async () => {
    const antiga = (await aba.registrarIntencaoPush(7, true)).identidade;
    const recusa = (await worker.registrarIntencaoPush(7, false)).identidade;
    expect(recusa.revisao).toBeGreaterThan(antiga.revisao);
    expect(await aba.registrarRecuperacaoPush(7, 'recuperando', { intencao: antiga, tentativaExplicita: true })).toBe(false);
    expect(await worker.registrarVinculo(7, A, vinculo, new AbortController().signal, antiga, true)).toBe(false);
    expect((await worker.lerEstadoPush())?.vinculo).toBeNull();
    expect(await worker.lerConsentimentoPush()).toEqual({ usuarioId: 7, ativo: false });

    const nova = (await worker.registrarIntencaoPush(7, true)).identidade;
    const preparado = await worker.prepararEstadoPush(nova);
    expect(await worker.registrarVinculo(7, preparado?.geracao, 'B'.repeat(43), new AbortController().signal, nova, true)).toBe(true);
    expect((await aba.lerEstadoPush())?.vinculo).toBe('B'.repeat(43));
    expect(await aba.lerConsentimentoPush()).toEqual({ usuarioId: 7, ativo: true });
    await aba.suspenderApresentacao(false, recusa);
    expect((await worker.lerEstadoPush())?.vinculo).toBe('B'.repeat(43));
  });
  it('não transforma registro legado sem consentimento em autorização', async () => {
    const legado = ambiente.dados.registro as Partial<Registro>;
    delete legado.consentimento;
    delete legado.intencao;
    expect((await aba.lerEstadoPush())?.vinculo).toBeNull();
    expect(await worker.lerConsentimentoPush()).toBeNull();
    expect(await worker.lerIntencaoPush()).toMatchObject({ usuarioId: null, ativo: false });
  });
  it('put síncrono que lança não impede a suspensão persistida no cache', async () => {
    const { dados } = ambiente;
    expect((await aba.lerEstadoPush())?.vinculo).toBe(vinculo);
    dados.falharPutSincrono = true;
    await aba.suspenderApresentacao(true);
    expect(dados.registro.vinculo).toBe(vinculo);
    expect(dados.marcador?.encerramento).toBe(true);
    expect((await worker.lerEstadoPush())?.vinculo).toBeNull();
    expect(await worker.registrarVinculo(7, A, vinculo, new AbortController().signal, intencaoInicial)).toBe(false);
  });
  it('falha das duas gravações mantém o bloqueio no contexto que recebeu a suspensão', async () => {
    const { dados } = ambiente;
    expect((await aba.lerEstadoPush())?.vinculo).toBe(vinculo);
    dados.falharIdb = true;
    dados.falharCache = true;
    await aba.suspenderApresentacao(true);
    expect(dados.registro.vinculo).toBe(vinculo);
    expect(dados.marcador?.geracao).toBe(A);
    expect((await aba.lerEstadoPush())?.vinculo).toBeNull();
    expect((await aba.lerEstadoPush())?.encerramento).toBe(true);
    expect(await aba.registrarVinculo(7, A, vinculo, new AbortController().signal, intencaoInicial)).toBe(false);
  });
  it('reconfirmação idempotente preserva deduplicação e badge', async () => {
    const { dados } = ambiente;
    dados.registro.recentes = [4, 8, 15];
    dados.registro.badge = 3;
    dados.registro.badgeConsultadoEm = 12345;
    expect(await aba.registrarVinculo(7, A, vinculo, new AbortController().signal, intencaoInicial)).toBe(true);
    expect(dados.registro).toMatchObject({ recentes: [4, 8, 15], badge: 3, badgeConsultadoEm: 12345 });
  });
  it('mudança de conta invalida deduplicação e badge anteriores', async () => {
    const { dados } = ambiente;
    dados.registro.recentes = [4]; dados.registro.badge = 1; dados.registro.badgeConsultadoEm = 12345;
    const intencao = (await aba.registrarIntencaoPush(8, true)).identidade;
    expect(await aba.registrarVinculo(8, A, vinculo, new AbortController().signal, intencao, true)).toBe(true);
    expect(dados.registro.recentes).toEqual([]);
    expect(dados.registro.badge).toBeUndefined();
    expect(dados.registro.badgeConsultadoEm).toBeUndefined();
  });
  it('mudança efetiva de vínculo invalida deduplicação e badge anteriores', async () => {
    const { dados } = ambiente;
    dados.registro.recentes = [4]; dados.registro.badge = 1; dados.registro.badgeConsultadoEm = 12345;
    expect(await aba.registrarVinculo(7, A, 'B'.repeat(43), new AbortController().signal, intencaoInicial)).toBe(true);
    expect(dados.registro.recentes).toEqual([]);
    expect(dados.registro.badge).toBeUndefined();
    expect(dados.registro.badgeConsultadoEm).toBeUndefined();
  });
  it.each(['falharAberturaIdb', 'falharTransacaoIdb', 'falharLeituraIdb'] as const)(
    '%s não impede tentativa independente no CacheStorage e não confirma opt-out', async (falha) => {
      const { dados } = ambiente;
      if (falha === 'falharAberturaIdb') {
        vi.resetModules();
        aba = await import('./estadoPush');
        const barreira = await import('./barreiraPush');
        await barreira.lerBarreira();
      } else await aba.lerEstadoPush();
      dados[falha] = true;
      expect(await aba.suspenderApresentacao(false, intencaoInicial)).toBe(false);
      expect(dados.marcador?.geracao).not.toBe(A);
      expect(dados.registro.vinculo).toBe(vinculo);
    },
  );
  it('ausência de controller não impede as barreiras de suspensão', async () => {
    const { dados, avisos } = ambiente;
    dados.semController = true;
    Object.defineProperty(navigator.serviceWorker, 'controller', { value: undefined, configurable: true });
    expect(await aba.suspenderApresentacao(true)).toBe(true);
    expect(avisos).not.toHaveBeenCalled();
    expect(dados.marcador?.encerramento).toBe(true);
    expect(dados.registro.consentimento).toEqual({ usuarioId: null, ativo: false });
  });
  it('opt-out com IndexedDB indisponível suspende a barreira, mas não confirma a recusa', async () => {
    const { dados } = ambiente;
    await aba.lerEstadoPush();
    dados.falharTransacaoIdb = true;
    await expect(aba.registrarIntencaoPush(7, false)).rejects.toThrow();
    expect(dados.marcador?.geracao).not.toBe(A);
    expect(dados.registro.consentimento).toEqual({ usuarioId: 7, ativo: true });
  });
  it('uma suspensão com geração anterior não sobrescreve a barreira de ativação nova', async () => {
    const { novoPedidoSuspensao, suspenderBarreira } = await import('./barreiraPush');
    await aba.lerEstadoPush();
    const antiga = novoPedidoSuspensao(false);
    await suspenderBarreira(novoPedidoSuspensao(false));
    const nova = await aba.registrarIntencaoPush(7, true);
    const estadoNovo = await aba.prepararEstadoPush(nova.identidade);
    expect(estadoNovo).not.toBeNull();
    const geracaoNova = ambiente.dados.marcador?.geracao;
    expect(await suspenderBarreira(antiga, false, true)).toBe(false);
    expect(ambiente.dados.marcador?.geracao).toBe(geracaoNova);
  });
});

