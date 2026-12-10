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
  lerVinculoParaEncerramento: vi.fn(), lerConsentimentoPush: vi.fn(), lerRecuperacaoPush: vi.fn(), prepararEstadoPush: vi.fn(), registrarRecuperacaoPush: vi.fn(),
  lerIntencaoPush: vi.fn(), intencaoPushVigente: vi.fn(),
  registrarVinculo: vi.fn(), salvarConsentimentoPush: vi.fn(), suspenderApresentacao: vi.fn(),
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

function inscricao(endpoint: string, p256dh = 'p256dh', auth = 'auth') {
  return { endpoint, unsubscribe, toJSON: () => ({ endpoint, keys: { p256dh, auth } }) };
}

function definir(alvo: object, nome: string, valor: unknown) {
  Object.defineProperty(alvo, nome, { configurable: true, value: valor });
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  invalidarOperacoesPush();
  vi.mocked(confirmarEncerramento).mockResolvedValue(true);
  estadoPushMock.lerVinculoParaEncerramento.mockResolvedValue('V'.repeat(43));
  estadoPushMock.lerConsentimentoPush.mockResolvedValue({ usuarioId: 1, ativo: true });
  estadoPushMock.lerIntencaoPush.mockResolvedValue({ revisao: 1, usuarioId: 1, ativo: true });
  estadoPushMock.intencaoPushVigente.mockResolvedValue(true);
  estadoPushMock.lerRecuperacaoPush.mockResolvedValue(null);
  estadoPushMock.registrarRecuperacaoPush.mockResolvedValue(true);
  estadoPushMock.prepararEstadoPush.mockResolvedValue({ geracao: 'geracao-teste', vinculo: null, encerramento: false, recentes: [] });
  estadoPushMock.registrarVinculo.mockResolvedValue(true);
  estadoPushMock.salvarConsentimentoPush.mockResolvedValue(true);
  estadoPushMock.suspenderApresentacao.mockResolvedValue(undefined);
  RECURSOS_BACKEND.webPush = true;
  api.chavePublica.mockResolvedValue({ publicKey: 'AQID' });
  api.assinar.mockResolvedValue(undefined);
  api.cancelar.mockResolvedValue(undefined);
  unsubscribe.mockResolvedValue(true);
  getSubscription.mockResolvedValue(inscricao('https://push.exemplo/a'));
  definir(window, 'Notification', { permission: 'granted' });
  definir(window, 'PushManager', class {});
  definir(navigator, 'serviceWorker', { getRegistration: async () => ({ pushManager: { getSubscription } }) });
});

afterEach(() => {
  vi.useRealTimers();
  Object.assign(RECURSOS_BACKEND, recursosOriginais);
  for (const nome of ['Notification', 'PushManager']) delete (window as unknown as Record<string, unknown>)[nome];
  for (const nome of ['serviceWorker', 'locks', 'permissions']) delete (navigator as unknown as Record<string, unknown>)[nome];
});

describe('Assinatura deixada por outra conta', () => {
  it('é encerrada quando outra pessoa entra', async () => {
    api.situacao.mockResolvedValue({ ativa: false });
    renderHook(() => useVinculoPush(2));
    await waitFor(() => expect(unsubscribe).toHaveBeenCalledOnce());
    expect(api.situacao).toHaveBeenCalledExactlyOnceWith('https://push.exemplo/a', expect.any(AbortSignal), { p256dh: 'p256dh', auth: 'auth' });
  });

  it('continua quando é da própria conta', async () => {
    api.situacao.mockResolvedValue({ ativa: true, vinculo: 'V'.repeat(43), chavesCorrespondem: true });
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
    api.situacao.mockImplementation(async (_endpoint, _signal) => {
      if (api.situacao.mock.calls.length === 1) {
        getSubscription.mockResolvedValue({ ...inscricao('https://push.exemplo/novo'), unsubscribe: novo });
        return { ativa: false };
      }
      return { ativa: true, vinculo: 'V'.repeat(43), chavesCorrespondem: true };
    });
    renderHook(() => useVinculoPush(2));
    await waitFor(() => expect(api.situacao).toHaveBeenCalledTimes(2));
    expect(api.situacao.mock.calls.map(([endpoint]) => endpoint)).toEqual([
      'https://push.exemplo/a', 'https://push.exemplo/novo',
    ]);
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

describe('Chaves sob o mesmo endpoint', () => {
  it.each([{ p256dh: 'nova', auth: 'auth' }, { p256dh: 'p256dh', auth: 'nova' }])(
    'renova apenas as chaves divergentes: %j', async (keys) => {
      const endpoint = 'https://push.exemplo/a';
      getSubscription.mockResolvedValue(inscricao(endpoint, keys.p256dh, keys.auth));
      estadoPushMock.lerConsentimentoPush.mockResolvedValue({ usuarioId: 1, ativo: true });
      api.situacao.mockResolvedValueOnce({ ativa: true, vinculo: 'A'.repeat(43), chavesCorrespondem: false });
      api.situacao.mockResolvedValueOnce({ ativa: true, vinculo: 'B'.repeat(43), chavesCorrespondem: true });
      renderHook(() => useVinculoPush(1));
      await waitFor(() => expect(estadoPushMock.registrarVinculo).toHaveBeenCalledWith(
        1, 'geracao-teste', 'B'.repeat(43), expect.any(AbortSignal), expect.objectContaining({ usuarioId: 1, ativo: true }),
      ));
      expect(api.assinar).toHaveBeenCalledExactlyOnceWith({ endpoint, keys }, expect.any(AbortSignal), 'A'.repeat(43));
      expect(unsubscribe).not.toHaveBeenCalled();
    },
  );

  it('não renova uma assinatura com chaves já confirmadas', async () => {
    api.situacao.mockResolvedValue({ ativa: true, vinculo: 'A'.repeat(43), chavesCorrespondem: true });
    renderHook(() => useVinculoPush(1));
    await waitFor(() => expect(estadoPushMock.registrarVinculo).toHaveBeenCalled());
    expect(api.assinar).not.toHaveBeenCalled();
  });

  it('não usa vínculo ativo sem confirmação das chaves nem cancela no servidor antigo', async () => {
    api.situacao.mockResolvedValue({ ativa: true, vinculo: 'A'.repeat(43) });
    renderHook(() => useVinculoPush(1));
    await waitFor(() => expect(estadoPushMock.registrarRecuperacaoPush).toHaveBeenCalledWith(
      1, 'falha', expect.objectContaining({ intencao: expect.objectContaining({ usuarioId: 1, ativo: true }) }),
    ));
    expect(estadoPushMock.registrarVinculo).not.toHaveBeenCalled();
    expect(api.assinar).not.toHaveBeenCalled();
    expect(api.cancelar).not.toHaveBeenCalled();
    expect(unsubscribe).not.toHaveBeenCalled();
  });
});

describe('Recuperação da assinatura perdida', () => {
  it('recria a assinatura só para a conta que havia autorizado este aparelho', async () => {
    const assinaturaNova = {
      endpoint: 'https://push.exemplo/recuperada',
      toJSON: () => ({ endpoint: 'https://push.exemplo/recuperada', keys: { p256dh: 'p256dh', auth: 'auth' } }),
      unsubscribe: vi.fn().mockResolvedValue(true),
    };
    const assinarNoNavegador = vi.fn().mockImplementation(async () => {
      getSubscription.mockResolvedValue(assinaturaNova);
      return assinaturaNova;
    });
    const registro = { pushManager: { getSubscription, subscribe: assinarNoNavegador } };
    definir(navigator, 'locks', { request: async (_nome: string, opcaoOuAcao: unknown, acao?: () => Promise<unknown>) => {
      return (typeof opcaoOuAcao === 'function' ? opcaoOuAcao : acao as () => Promise<unknown>)();
    } });
    getSubscription.mockResolvedValue(null);
    definir(navigator, 'serviceWorker', { getRegistration: async () => registro, ready: Promise.resolve(registro) });
    expect(suportaPush()).toBe(true);
    estadoPushMock.lerConsentimentoPush.mockResolvedValue({ usuarioId: 1, ativo: true });
    api.situacao.mockResolvedValue({ ativa: true, vinculo: 'V'.repeat(43), chavesCorrespondem: true });

    renderHook(() => useVinculoPush(1));
    await waitFor(() => expect(api.assinar).toHaveBeenCalledOnce());

    expect(assinarNoNavegador).toHaveBeenCalledOnce();
    expect(api.assinar).toHaveBeenCalledExactlyOnceWith(
      { endpoint: assinaturaNova.endpoint, keys: { p256dh: 'p256dh', auth: 'auth' } }, expect.any(AbortSignal), null,
    );
    expect(estadoPushMock.registrarVinculo).toHaveBeenCalledWith(
      1, 'geracao-teste', 'V'.repeat(43), expect.any(AbortSignal), expect.objectContaining({ usuarioId: 1, ativo: true }),
    );
    expect(estadoPushMock.salvarConsentimentoPush).not.toHaveBeenCalled();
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
      expect.objectContaining({ detail: 'estado-recuperacao' }),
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

  it('limita eventos comuns e revalida depois do intervalo mínimo', async () => {
    api.situacao.mockResolvedValue({ ativa: true, vinculo: 'V'.repeat(43), chavesCorrespondem: true });
    renderHook(() => useVinculoPush(1));
    await passar();
    window.dispatchEvent(new Event('online'));
    reaparecer('visible');
    window.dispatchEvent(new Event('focus'));
    await passar();
    expect(api.situacao).toHaveBeenCalledOnce();

    await passar(59_999);
    window.dispatchEvent(new Event('focus'));
    await passar();
    expect(api.situacao).toHaveBeenCalledOnce();

    await passar(1);
    window.dispatchEvent(new Event('focus'));
    await passar();
    expect(api.situacao).toHaveBeenCalledTimes(2);
  });

  it('revalida imediatamente quando o navegador anuncia pushsubscriptionchange, com assinatura presente', async () => {
    api.situacao.mockResolvedValue({ ativa: true, vinculo: 'V'.repeat(43), chavesCorrespondem: true });
    const serviceWorker = new EventTarget() as EventTarget & { getRegistration: () => Promise<unknown> };
    serviceWorker.getRegistration = async () => ({ pushManager: { getSubscription } });
    definir(navigator, 'serviceWorker', serviceWorker);
    renderHook(() => useVinculoPush(1));
    await passar();
    expect(api.situacao).toHaveBeenCalledOnce();

    serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'PUSH_SUBSCRIPTION_CHANGED' } }));
    await passar();
    expect(api.situacao).toHaveBeenCalledTimes(2);
  });

  it('revalida quando a permissão de notificações muda nas configurações do navegador', async () => {
    api.situacao.mockResolvedValue({ ativa: true, vinculo: 'V'.repeat(43), chavesCorrespondem: true });
    const permissao = new EventTarget() as PermissionStatus;
    definir(navigator, 'permissions', { query: vi.fn().mockResolvedValue(permissao) });
    renderHook(() => useVinculoPush(1));
    await passar();
    await act(async () => { await Promise.resolve(); });
    expect(api.situacao).toHaveBeenCalledOnce();

    permissao.dispatchEvent(new Event('change'));
    await passar();
    expect(api.situacao).toHaveBeenCalledTimes(2);
  });

  it('coalesce eventos simultâneos e executa uma nova conferência para alteração durante a consulta', async () => {
    let concluir!: (valor: { ativa: boolean; vinculo?: string; chavesCorrespondem?: boolean }) => void;
    const pendente = new Promise<{ ativa: boolean; vinculo?: string; chavesCorrespondem?: boolean }>((resolve) => { concluir = resolve; });
    api.situacao.mockReturnValueOnce(pendente).mockResolvedValue({ ativa: true, vinculo: 'B'.repeat(43), chavesCorrespondem: true });
    const serviceWorker = new EventTarget() as EventTarget & { getRegistration: () => Promise<unknown> };
    serviceWorker.getRegistration = async () => ({ pushManager: { getSubscription } });
    definir(navigator, 'serviceWorker', serviceWorker);
    renderHook(() => useVinculoPush(1));
    await passar();
    expect(api.situacao).toHaveBeenCalledOnce();

    act(() => {
      serviceWorker.dispatchEvent(new Event('controllerchange'));
      serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'PUSH_SUBSCRIPTION_CHANGED' } }));
      window.dispatchEvent(new Event('online'));
    });
    getSubscription.mockResolvedValue({ ...inscricao('https://push.exemplo/renovada'), unsubscribe: vi.fn() });
    expect(api.situacao).toHaveBeenCalledOnce();
    await act(async () => { concluir({ ativa: true, vinculo: 'A'.repeat(43), chavesCorrespondem: true }); });
    await passar();
    await passar();
    expect(api.situacao).toHaveBeenCalledTimes(2);
    expect(api.situacao.mock.calls[1][0]).toBe('https://push.exemplo/renovada');
    expect(estadoPushMock.registrarVinculo).toHaveBeenCalledWith(
      1, 'geracao-teste', 'B'.repeat(43), expect.any(AbortSignal), expect.objectContaining({ usuarioId: 1, ativo: true }),
    );
    expect(estadoPushMock.registrarVinculo).not.toHaveBeenCalledWith(
      1, 'geracao-teste', 'A'.repeat(43), expect.any(AbortSignal), expect.anything(),
    );
  });

  it('reinicia com a versão de sessão atual do mesmo usuário e descarta a resposta anterior', async () => {
    let concluirAntiga!: (valor: { ativa: boolean; vinculo?: string; chavesCorrespondem?: boolean }) => void;
    const antiga = new Promise<{ ativa: boolean; vinculo?: string; chavesCorrespondem?: boolean }>((resolve) => { concluirAntiga = resolve; });
    api.situacao.mockReturnValueOnce(antiga).mockResolvedValueOnce({ ativa: true, vinculo: 'C'.repeat(43), chavesCorrespondem: true });
    const { rerender } = renderHook(({ versao }) => useVinculoPush(1, versao), { initialProps: { versao: 1 } });
    await passar();
    expect(api.situacao).toHaveBeenCalledOnce();
    const sinalAntigo = api.situacao.mock.calls[0][1] as AbortSignal;

    rerender({ versao: 2 });
    await passar();
    await passar();
    expect(api.situacao).toHaveBeenCalledTimes(2);
    expect(sinalAntigo.aborted).toBe(true);
    await act(async () => { concluirAntiga({ ativa: true, vinculo: 'D'.repeat(43), chavesCorrespondem: true }); });
    await passar();
    expect(estadoPushMock.registrarVinculo).toHaveBeenCalledWith(
      1, 'geracao-teste', 'C'.repeat(43), expect.any(AbortSignal), expect.objectContaining({ usuarioId: 1, ativo: true }),
    );
    expect(estadoPushMock.registrarVinculo).not.toHaveBeenCalledWith(
      1, 'geracao-teste', 'D'.repeat(43), expect.any(AbortSignal), expect.anything(),
    );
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
    api.situacao.mockResolvedValue({ ativa: true, vinculo: 'V'.repeat(43), chavesCorrespondem: true });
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
      'https://push.exemplo/a', { token: 'token-a', signal: expect.any(AbortSignal), vinculo: 'V'.repeat(43) },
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
