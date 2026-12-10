import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RECURSOS_BACKEND } from '../config/recursosBackend';
import { ApiError } from '../services/api/http';
import { notificacoesPushApi } from '../services/api/notificacoesPushApi';
import { marcarEncerramento } from '../utils/encerramentoPush';
import { confirmarEncerramento } from '../sw/estadoPush';
import { invalidarOperacoesPush } from '../utils/operacoesPush';
import { suportaPush } from '../utils/pushNavegador';
import { encerrarPushAoSair, useVinculoPush } from './useVinculoPush';

vi.mock('../services/api/notificacoesPushApi', () => ({
  notificacoesPushApi: { chavePublica: vi.fn(), assinar: vi.fn(), situacao: vi.fn(), cancelar: vi.fn() },
}));
const estadoPushMock = vi.hoisted(() => ({
  lerConsentimentoPush: vi.fn(), prepararEstadoPush: vi.fn(), registrarVinculo: vi.fn(),
  salvarConsentimentoPush: vi.fn(), suspenderApresentacao: vi.fn(),
}));
// Estes testes verificam a orquestração da assinatura; o IndexedDB/CacheStorage
// são verificados separadamente em estadoPush.test.ts e barreiraPush.test.ts.
vi.mock('../sw/estadoPush', async (importOriginal) => ({
  ...await importOriginal<typeof import('../sw/estadoPush')>(),
  confirmarEncerramento: vi.fn(),
  ...estadoPushMock,
}));

const api = vi.mocked(notificacoesPushApi);
const recursosOriginais = { ...RECURSOS_BACKEND };
const unsubscribe = vi.fn();
const getSubscription = vi.fn();

function definir(alvo: object, nome: string, valor: unknown) {
  Object.defineProperty(alvo, nome, { configurable: true, value: valor });
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  invalidarOperacoesPush();
  vi.mocked(confirmarEncerramento).mockResolvedValue(true);
  estadoPushMock.lerConsentimentoPush.mockResolvedValue(null);
  estadoPushMock.prepararEstadoPush.mockResolvedValue({ geracao: 'geracao-teste', vinculo: null, encerramento: false, recentes: [] });
  estadoPushMock.registrarVinculo.mockResolvedValue(true);
  estadoPushMock.salvarConsentimentoPush.mockResolvedValue(true);
  estadoPushMock.suspenderApresentacao.mockResolvedValue(undefined);
  RECURSOS_BACKEND.webPush = true;
  api.chavePublica.mockResolvedValue({ publicKey: 'AQID' });
  api.assinar.mockResolvedValue(undefined);
  api.cancelar.mockResolvedValue(undefined);
  unsubscribe.mockResolvedValue(true);
  getSubscription.mockResolvedValue({ endpoint: 'https://push.exemplo/a', unsubscribe });
  definir(window, 'Notification', { permission: 'granted' });
  definir(window, 'PushManager', class {});
  definir(navigator, 'serviceWorker', { getRegistration: async () => ({ pushManager: { getSubscription } }) });
});

afterEach(() => {
  vi.useRealTimers();
  Object.assign(RECURSOS_BACKEND, recursosOriginais);
  for (const nome of ['Notification', 'PushManager']) delete (window as unknown as Record<string, unknown>)[nome];
  for (const nome of ['serviceWorker', 'locks']) delete (navigator as unknown as Record<string, unknown>)[nome];
});

describe('Assinatura deixada por outra conta', () => {
  it('é encerrada quando outra pessoa entra', async () => {
    api.situacao.mockResolvedValue({ ativa: false });
    renderHook(() => useVinculoPush(2));
    await waitFor(() => expect(unsubscribe).toHaveBeenCalledOnce());
    expect(api.situacao).toHaveBeenCalledExactlyOnceWith('https://push.exemplo/a', expect.any(AbortSignal));
  });

  it('continua quando é da própria conta', async () => {
    api.situacao.mockResolvedValue({ ativa: true });
    renderHook(() => useVinculoPush(1));
    await waitFor(() => expect(api.situacao).toHaveBeenCalledOnce());
    expect(unsubscribe).not.toHaveBeenCalled();
  });

  it('enquanto o servidor não responde, nada muda', async () => {
    api.situacao.mockRejectedValue(new ApiError('Servidor indisponível.', 503));
    renderHook(() => useVinculoPush(1));
    await waitFor(() => expect(api.situacao).toHaveBeenCalledOnce());
    expect(unsubscribe).not.toHaveBeenCalled();
  });

  it('não encerra a assinatura que o usuário acabou de criar', async () => {
    const novo = vi.fn();
    api.situacao.mockImplementation(async () => {
      getSubscription.mockResolvedValue({ endpoint: 'https://push.exemplo/novo', unsubscribe: novo });
      return { ativa: false };
    });
    renderHook(() => useVinculoPush(2));
    await waitFor(() => expect(getSubscription).toHaveBeenCalledTimes(2));
    expect(unsubscribe).not.toHaveBeenCalled();
    expect(novo).not.toHaveBeenCalled();
  });

  it('sem login, não confere a conta; com o interruptor desligado, não faz nada', async () => {
    renderHook(() => useVinculoPush(undefined));
    await Promise.resolve();
    expect(api.situacao).not.toHaveBeenCalled();
    RECURSOS_BACKEND.webPush = false;
    renderHook(() => useVinculoPush(1));
    encerrarPushAoSair('token-a');
    await Promise.resolve();
    expect(getSubscription).not.toHaveBeenCalled();
  });
});

describe('Recuperação da assinatura perdida', () => {
  it('recria a assinatura só para a conta que havia autorizado este aparelho', async () => {
    const assinaturaNova = {
      endpoint: 'https://push.exemplo/recuperada',
      toJSON: () => ({ endpoint: 'https://push.exemplo/recuperada', keys: { p256dh: 'p256dh', auth: 'auth' } }),
      unsubscribe: vi.fn().mockResolvedValue(true),
    };
    const assinarNoNavegador = vi.fn().mockResolvedValue(assinaturaNova);
    const registro = { pushManager: { getSubscription, subscribe: assinarNoNavegador } };
    definir(navigator, 'locks', { request: async (_nome: string, opcaoOuAcao: unknown, acao?: () => Promise<unknown>) => {
      return (typeof opcaoOuAcao === 'function' ? opcaoOuAcao : acao as () => Promise<unknown>)();
    } });
    getSubscription.mockResolvedValue(null);
    definir(navigator, 'serviceWorker', { getRegistration: async () => registro, ready: Promise.resolve(registro) });
    expect(suportaPush()).toBe(true);
    estadoPushMock.lerConsentimentoPush.mockResolvedValue({ usuarioId: 1, ativo: true });
    api.situacao.mockResolvedValue({ ativa: true, vinculo: 'V'.repeat(43) });

    renderHook(() => useVinculoPush(1));
    await waitFor(() => expect(api.assinar).toHaveBeenCalledOnce());

    expect(assinarNoNavegador).toHaveBeenCalledOnce();
    expect(api.assinar).toHaveBeenCalledExactlyOnceWith(
      { endpoint: assinaturaNova.endpoint, keys: { p256dh: 'p256dh', auth: 'auth' } }, expect.any(AbortSignal),
    );
    expect(estadoPushMock.registrarVinculo).toHaveBeenCalledWith('geracao-teste', 'V'.repeat(43), expect.any(AbortSignal));
    expect(estadoPushMock.salvarConsentimentoPush).toHaveBeenCalledWith(1, true, 'geracao-teste', expect.any(AbortSignal));
  });

  it.each([
    [{ usuarioId: null, ativo: false }, 1],
    [{ usuarioId: 1, ativo: true }, 2],
  ])('não reutiliza consentimento de outro escopo (%j)', async (consentimento, usuarioId) => {
    getSubscription.mockResolvedValue(null);
    estadoPushMock.lerConsentimentoPush.mockResolvedValue(consentimento);
    renderHook(() => useVinculoPush(usuarioId));
    await waitFor(() => expect(estadoPushMock.lerConsentimentoPush).toHaveBeenCalled());
    expect(api.chavePublica).not.toHaveBeenCalled();
    expect(api.assinar).not.toHaveBeenCalled();
  });

  it('informa a aba quando uma tentativa de recuperação falha antes de criar a assinatura', async () => {
    definir(navigator, 'locks', { request: async (_nome: string, opcaoOuAcao: unknown, acao?: () => Promise<unknown>) => {
      return (typeof opcaoOuAcao === 'function' ? opcaoOuAcao : acao as () => Promise<unknown>)();
    } });
    getSubscription.mockResolvedValue(null);
    estadoPushMock.lerConsentimentoPush.mockResolvedValue({ usuarioId: 1, ativo: true });
    api.chavePublica.mockRejectedValue(new ApiError('Servidor indisponível.', 503));
    expect(suportaPush()).toBe(true);
    const recebeu = vi.fn();
    window.addEventListener('fsph-push-change', recebeu);

    const { unmount } = renderHook(() => useVinculoPush(1));
    await waitFor(() => expect(recebeu).toHaveBeenCalledWith(
      expect.objectContaining({ detail: 'recuperacao-falhou' }),
    ));

    unmount();
    window.removeEventListener('fsph-push-change', recebeu);
  });
});

describe('Conferência que falhou', () => {
  const passar = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const falhar = () => api.situacao.mockRejectedValueOnce(new ApiError('Sem conexão.', 0));
  const reaparecer = (estado: string) => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(estado as DocumentVisibilityState);
    document.dispatchEvent(new Event('visibilitychange'));
  };

  beforeEach(() => {
    vi.useFakeTimers();
    api.situacao.mockResolvedValue({ ativa: false });
  });

  it.each([
    ['a conexão volta', () => window.dispatchEvent(new Event('online'))],
    ['a tela reaparece', () => reaparecer('visible')],
  ])('é refeita quando %s, e encerra a assinatura da outra conta', async (_, evento) => {
    falhar();
    renderHook(() => useVinculoPush(2));
    await passar();
    expect(unsubscribe).not.toHaveBeenCalled();
    evento();
    await passar();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('é refeita sozinha, com espera crescente, até o servidor responder', async () => {
    falhar();
    falhar();
    renderHook(() => useVinculoPush(2));
    await passar();
    await passar(4_999);
    expect(api.situacao).toHaveBeenCalledTimes(1);
    await passar(1);
    expect(api.situacao).toHaveBeenCalledTimes(2);
    await passar(9_999);
    expect(api.situacao).toHaveBeenCalledTimes(2);
    await passar(1);
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('a espera não passa de 5 minutos', async () => {
    api.situacao.mockRejectedValue(new ApiError('Sem conexão.', 0));
    renderHook(() => useVinculoPush(2));
    await passar(3_600_000);
    const antes = api.situacao.mock.calls.length;
    await passar(300_000);
    expect(api.situacao.mock.calls.length).toBe(antes + 1);
  });

  it('depois de resolvida, não consulta mais', async () => {
    api.situacao.mockResolvedValue({ ativa: true });
    renderHook(() => useVinculoPush(1));
    await passar();
    window.dispatchEvent(new Event('online'));
    reaparecer('visible');
    await passar(3_600_000);
    expect(api.situacao).toHaveBeenCalledOnce();
  });

  it('com a tela escondida, espera ela reaparecer', async () => {
    falhar();
    renderHook(() => useVinculoPush(2));
    await passar();
    reaparecer('hidden');
    await passar();
    expect(api.situacao).toHaveBeenCalledOnce();
  });

  it.each([
    ['responde false', () => unsubscribe.mockResolvedValueOnce(false)],
    ['dá erro', () => unsubscribe.mockRejectedValueOnce(new Error('falhou'))],
  ])('também é refeita se o navegador %s ao encerrar', async (_, falha) => {
    falha();
    renderHook(() => useVinculoPush(2));
    await passar();
    expect(unsubscribe).toHaveBeenCalledOnce();
    await passar(5_000);
    expect(unsubscribe).toHaveBeenCalledTimes(2);
  });

  it('para quando a sessão acaba ou a conta muda', async () => {
    api.situacao.mockRejectedValue(new ApiError('Sem conexão.', 0));
    const { rerender, unmount } = renderHook(({ id }) => useVinculoPush(id), { initialProps: { id: 2 } });
    await passar();
    api.situacao.mockClear();
    api.situacao.mockResolvedValue({ ativa: true });
    rerender({ id: 3 });
    await passar(3_600_000);
    expect(api.situacao).toHaveBeenCalledOnce();

    unmount();
    window.dispatchEvent(new Event('online'));
    await passar(3_600_000);
    expect(api.situacao).toHaveBeenCalledOnce();
  });

  it('encerramento marcado vem antes e é refeito até conseguir, mesmo sem login', async () => {
    unsubscribe.mockResolvedValueOnce(false);
    marcarEncerramento();
    renderHook(() => useVinculoPush(undefined));
    await passar();
    expect(localStorage).toHaveLength(1);
    await passar(5_000);
    expect(unsubscribe).toHaveBeenCalledTimes(2);
    expect(localStorage).toHaveLength(0);
    expect(api.situacao).not.toHaveBeenCalled();
  });

  it('mantém a marca até confirmar o encerramento persistente, mesmo após unsubscribe', async () => {
    vi.mocked(confirmarEncerramento).mockResolvedValueOnce(false);
    marcarEncerramento();
    renderHook(() => useVinculoPush(undefined));
    await passar();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(localStorage).toHaveLength(1);
    getSubscription.mockResolvedValue(null);
    await passar(5_000);
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(localStorage).toHaveLength(0);
  });
});

describe('Sair da conta', () => {
  it('encerra os alertas neste aparelho', async () => {
    encerrarPushAoSair('token-a');
    await waitFor(() => expect(unsubscribe).toHaveBeenCalledOnce());
    expect(api.cancelar).toHaveBeenCalledExactlyOnceWith(
      'https://push.exemplo/a', { token: 'token-a', signal: expect.any(AbortSignal) },
    );
  });

  it('sem token, encerra só no aparelho', async () => {
    encerrarPushAoSair(null);
    await waitFor(() => expect(unsubscribe).toHaveBeenCalledOnce());
    expect(api.cancelar).not.toHaveBeenCalled();
  });

  it('não falha sem suporte a push', () => {
    delete (navigator as unknown as Record<string, unknown>).serviceWorker;
    expect(() => encerrarPushAoSair('token-a')).not.toThrow();
  });
});

