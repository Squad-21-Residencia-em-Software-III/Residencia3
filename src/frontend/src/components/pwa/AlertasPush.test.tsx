import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RECURSOS_BACKEND } from '../../config/recursosBackend';
import { useAssinaturaPush } from '../../hooks/useAssinaturaPush';
import { useVinculoPush } from '../../hooks/useVinculoPush';
import { ApiError, tokenStorage } from '../../services/api/http';
import { notificacoesPushApi } from '../../services/api/notificacoesPushApi';
import { marcarEncerramento } from '../../utils/encerramentoPush';
import { invalidarOperacoesPush } from '../../utils/operacoesPush';
import {
  lerConsentimentoPush,
  lerEstadoPush,
  lerIntencaoPush,
  prepararEstadoPush,
  registrarIntencaoPush,
  registrarRecuperacaoPush,
  registrarVinculo,
} from '../../sw/estadoPush';
import { MemoryRouter } from 'react-router-dom';
import { TemaProvider } from '../../contexts/TemaContext';
import { ModalPreferenciasPwa } from './ModalPreferenciasPwa';
import { instalarArmazenamentoPushTeste, criarTravasPushTeste, VINCULO_TESTE } from '../../sw/fixturesPush';

vi.mock('../../services/api/notificacoesPushApi', () => ({
  notificacoesPushApi: {
    chavePublica: vi.fn(),
    assinar: vi.fn(),
    cancelar: vi.fn(),
    situacao: vi.fn(),
    preferencias: vi.fn(),
    salvarPreferencia: vi.fn(),
  },
}));

const sessao = vi.hoisted(() => ({ id: 1 }));
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ usuario: { id: sessao.id } }),
  useAuthOpcional: () => ({ usuario: { id: sessao.id } }),
}));

const api = vi.mocked(notificacoesPushApi);
const recursosOriginais = { ...RECURSOS_BACKEND };

interface AssinaturaFalsa {
  endpoint: string;
  toJSON: () => unknown;
  unsubscribe: ReturnType<typeof vi.fn>;
}

/** Navegador de mentira: guarda a permissão e a assinatura, como o `PushManager` faria. */
const navegador = {
  permissao: 'default' as NotificationPermission,
  resposta: 'granted' as NotificationPermission,
  assinatura: null as AssinaturaFalsa | null,
  pedirPermissao: vi.fn(),
  assinar: vi.fn(),
};

function novaAssinatura(endpoint: string): AssinaturaFalsa {
  const assinatura: AssinaturaFalsa = {
    endpoint,
    toJSON: () => ({ endpoint, expirationTime: null, keys: { p256dh: 'chave-p256dh', auth: 'chave-auth' } }),
    unsubscribe: vi.fn(async () => {
      if (navegador.assinatura === assinatura) navegador.assinatura = null;
      return true;
    }),
  };
  return assinatura;
}

function definir(alvo: object, nome: string, valor: unknown) {
  Object.defineProperty(alvo, nome, { configurable: true, value: valor });
}

const travas: string[] = [];

function prepararNavegador() {
  travas.length = 0;
  instalarArmazenamentoPushTeste();
  definir(navigator, 'locks', criarTravasPushTeste((nome) => travas.push(nome)));
  navegador.permissao = 'default';
  navegador.resposta = 'granted';
  navegador.assinatura = null;
  navegador.pedirPermissao = vi.fn(async () => (navegador.permissao = navegador.resposta));
  navegador.assinar = vi.fn(async () => (navegador.assinatura = novaAssinatura('https://push.exemplo/novo')));
  const registro = {
    pushManager: { getSubscription: async () => navegador.assinatura, subscribe: navegador.assinar },
  };
  definir(window, 'Notification', {
    get permission() { return navegador.permissao; },
    requestPermission: () => navegador.pedirPermissao(),
  });
  definir(window, 'PushManager', class {});
  definir(navigator, 'serviceWorker', {
    ready: Promise.resolve(registro),
    getRegistration: async () => registro,
  });
  definir(navigator, 'onLine', true);
}

function semPush() {
  for (const nome of ['Notification', 'PushManager']) delete (window as unknown as Record<string, unknown>)[nome];
  delete (navigator as unknown as Record<string, unknown>).serviceWorker;
}

/** Aparelho já assinado e com a permissão concedida. */
function jaAssinado() {
  navegador.permissao = 'granted';
  return (navegador.assinatura = novaAssinatura('https://push.exemplo/atual'));
}

async function aparelhoAutorizado(usuarioId = sessao.id) {
  const assinatura = jaAssinado();
  await autorizarAssinaturaPush(usuarioId);
  return assinatura;
}

async function autorizarAssinaturaPush(usuarioId = 1) {
  const intencao = (await registrarIntencaoPush(usuarioId, true)).identidade;
  const estado = await prepararEstadoPush(intencao);
  const confirmado = await registrarVinculo(
    usuarioId, estado?.geracao, VINCULO_TESTE, new AbortController().signal, intencao, true,
  );
  if (!confirmado) throw new Error('Fixture de consentimento Push não foi confirmada.');
  return { intencao, estado };
}

const tela = () => (
  <MemoryRouter>
    <TemaProvider><ModalPreferenciasPwa isOpen onClose={vi.fn()} /></TemaProvider>
  </MemoryRouter>
);
const abrir = () => {
  const resultado = render(tela());
  fireEvent.click(screen.getByRole('tab', { name: 'Dispositivo & Permissões' }));
  return resultado;
};
const ligar = () => screen.findByRole('button', { name: 'Ligar alertas' });
const desligar = () => screen.findByRole('button', { name: 'Desligar neste aparelho' });

beforeEach(() => {
  vi.clearAllMocks();
  invalidarOperacoesPush();
  sessao.id = 1;
  tokenStorage.set('token-1');
  RECURSOS_BACKEND.webPush = true;
  prepararNavegador();
  api.chavePublica.mockResolvedValue({ publicKey: 'AQID_-8' });
  api.assinar.mockResolvedValue(undefined);
  api.cancelar.mockResolvedValue(undefined);
  api.situacao.mockResolvedValue({ ativa: true, vinculo: VINCULO_TESTE, chavesCorrespondem: true });
  api.preferencias.mockResolvedValue({
    categorias: [
      { codigo: 'VIAGENS', titulo: 'Viagens', descricao: 'Agendamento e mudanças.', push: true },
      { codigo: 'ODOMETRO', titulo: 'Odômetro', push: false },
    ],
  });
  api.salvarPreferencia.mockImplementation(async (codigo, push) => ({ codigo, titulo: codigo, push }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  Object.assign(RECURSOS_BACKEND, recursosOriginais);
  semPush();
  for (const nome of ['onLine', 'locks']) delete (navigator as unknown as Record<string, unknown>)[nome];
  tokenStorage.clear();
  localStorage.clear();
});

describe('Opt-out durante recuperação', () => {
  it('interrompe retry sem assinatura local e ignora anúncio antigo de sucesso', async () => {
    navegador.permissao = 'granted';
    const { intencao } = await autorizarAssinaturaPush();
    await registrarRecuperacaoPush(1, 'aguardando-retry', { intencao });
    abrir();
    await userEvent.click(await desligar());
    await waitFor(async () => expect(await lerConsentimentoPush()).toEqual({ usuarioId: 1, ativo: false }));
    window.dispatchEvent(new CustomEvent('fsph-push-change', { detail: 'estado-recuperacao' }));
    await waitFor(() => expect(screen.getByText('Desligados')).toBeInTheDocument());
    expect(api.assinar).not.toHaveBeenCalled();
    expect(api.salvarPreferencia).not.toHaveBeenCalled();
  });

  it('impede que um status atrasado restaure o consentimento após desligar', async () => {
    jaAssinado();
    await autorizarAssinaturaPush();
    let confirmar!: () => void;
    api.situacao.mockReturnValueOnce(new Promise((resolve) => {
      confirmar = () => resolve({ ativa: true, vinculo: VINCULO_TESTE, chavesCorrespondem: true });
    }));
    abrir();
    await waitFor(() => expect(api.situacao).toHaveBeenCalledOnce());
    await userEvent.click(await desligar());
    await waitFor(async () => expect(await lerConsentimentoPush()).toEqual({ usuarioId: 1, ativo: false }));
    await act(async () => confirmar());
    expect(await ligar()).toBeInTheDocument();
    expect(screen.queryByText('Ligados')).not.toBeInTheDocument();
  });

  it('reproduz a corrida entre ativação antiga e opt-out em outra aba', async () => {
    jaAssinado();
    await autorizarAssinaturaPush();

    const opcoes = {
      usuarioId: 1, online: true, permissao: 'granted' as const, solicitarPermissao: async () => 'granted' as const,
    };
    const abaA = renderHook(() => useAssinaturaPush(opcoes));
    const abaB = renderHook(() => useAssinaturaPush(opcoes));
    await waitFor(() => expect(api.situacao).toHaveBeenCalledTimes(2));

    let liberarStatus!: () => void;
    api.situacao.mockClear();
    api.situacao.mockReturnValueOnce(new Promise((resolve) => {
      liberarStatus = () => resolve({ ativa: true, vinculo: VINCULO_TESTE, chavesCorrespondem: true });
    }));

    let ativacao!: Promise<void>;
    act(() => { ativacao = abaA.result.current.ligar(); });
    await waitFor(() => expect(api.situacao).toHaveBeenCalledOnce());

    let desativacao!: Promise<void>;
    act(() => { desativacao = abaB.result.current.desligar(); });
    await waitFor(async () => expect(await lerConsentimentoPush()).toEqual({ usuarioId: 1, ativo: false }));

    await act(async () => liberarStatus());
    await act(async () => { await Promise.all([ativacao, desativacao]); });

    expect(await lerConsentimentoPush()).toEqual({ usuarioId: 1, ativo: false });
    expect((await lerEstadoPush())?.vinculo).toBeNull();
    await waitFor(() => expect(abaA.result.current.situacao).not.toBe('ativa'));
  });

  it('opt-out aceito durante o pedido de permissão invalida a ativação antes de qualquer chamada à API', async () => {
    let liberarPermissao!: (estado: 'granted') => void;
    const solicitarPermissao = vi.fn(() => new Promise<'granted'>((resolve) => { liberarPermissao = resolve; }));
    const opcoes = { usuarioId: 1, online: true, permissao: 'prompt' as const, solicitarPermissao };
    const abaA = renderHook(() => useAssinaturaPush(opcoes));
    const abaB = renderHook(() => useAssinaturaPush({ ...opcoes, solicitarPermissao: async () => 'granted' as const }));

    let ativacao!: Promise<void>;
    act(() => { ativacao = abaA.result.current.ligar(); });
    expect(solicitarPermissao).toHaveBeenCalledOnce();
    await waitFor(async () => expect(await lerIntencaoPush()).toMatchObject({ usuarioId: 1, ativo: true }));

    let desativacao!: Promise<void>;
    act(() => { desativacao = abaB.result.current.desligar(); });
    await waitFor(async () => expect(await lerConsentimentoPush()).toEqual({ usuarioId: 1, ativo: false }));
    await act(async () => liberarPermissao('granted'));
    await act(async () => { await Promise.all([ativacao, desativacao]); });

    expect(await lerConsentimentoPush()).toEqual({ usuarioId: 1, ativo: false });
    expect(api.situacao).not.toHaveBeenCalled();
    expect(api.assinar).not.toHaveBeenCalled();
    expect(navegador.assinar).not.toHaveBeenCalled();
  });

  it('encerra uma recuperação automática que conclui subscribe depois do opt-out', async () => {
    navegador.permissao = 'granted';
    await autorizarAssinaturaPush();
    let liberarSubscribe!: () => void;
    api.assinar.mockReturnValueOnce(new Promise<void>((resolve) => { liberarSubscribe = resolve; }));

    renderHook(() => useVinculoPush(1));
    await waitFor(() => expect(api.assinar).toHaveBeenCalledOnce());
    abrir();
    await userEvent.click(await desligar());
    await waitFor(async () => expect(await lerConsentimentoPush()).toEqual({ usuarioId: 1, ativo: false }));

    await act(async () => liberarSubscribe());
    await waitFor(() => expect(navegador.assinatura).toBeNull());
    await waitFor(() => expect(api.cancelar).toHaveBeenCalledWith(
      'https://push.exemplo/novo', expect.objectContaining({ token: 'token-1', vinculo: VINCULO_TESTE }),
    ));
    expect((await lerEstadoPush())?.vinculo).toBeNull();
    expect(await lerConsentimentoPush()).toEqual({ usuarioId: 1, ativo: false });
  });

  it('permite uma nova ativação explícita depois do opt-out', async () => {
    jaAssinado();
    await autorizarAssinaturaPush();
    abrir();

    await userEvent.click(await desligar());
    await waitFor(async () => expect(await lerConsentimentoPush()).toEqual({ usuarioId: 1, ativo: false }));
    await waitFor(() => expect(navegador.assinatura).toBeNull());

    await userEvent.click(await ligar());
    await waitFor(async () => expect(await lerConsentimentoPush()).toEqual({ usuarioId: 1, ativo: true }));
    expect((await lerEstadoPush())?.vinculo).toBe(VINCULO_TESTE);
    expect(screen.getByText('Ligados')).toBeInTheDocument();
  });

  it('um sucesso persistido não ativa a interface quando a assinatura sumiu', async () => {
    navegador.permissao = 'granted';
    const { intencao } = await autorizarAssinaturaPush();
    await registrarRecuperacaoPush(1, 'ativa', { intencao });
    abrir();
    await act(async () => {
      window.dispatchEvent(new CustomEvent('fsph-push-change', { detail: 'estado-recuperacao' }));
    });
    expect(await ligar()).toBeEnabled();
    expect(screen.queryByText('Ligados')).not.toBeInTheDocument();
  });
});

describe('Expiração da recuperação', () => {
  it('oferece ação manual após 30 segundos sem receber outro evento', async () => {
    navegador.permissao = 'granted';
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    try {
      const { intencao } = await autorizarAssinaturaPush();
      await registrarRecuperacaoPush(1, 'recuperando', { intencao });
      abrir();
      await act(async () => undefined);
      await act(async () => { await vi.advanceTimersByTimeAsync(29_999); });
      expect(screen.getByText('Verificando este aparelho...')).toBeInTheDocument();
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(screen.getByRole('button', { name: 'Ligar alertas' })).toBeEnabled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Interruptor', () => {
  it('desligado, as preferências ficam como antes e a API de push não é chamada', () => {
    RECURSOS_BACKEND.webPush = false;
    abrir();
    expect(screen.queryByText('Alertas neste aparelho')).not.toBeInTheDocument();
    expect(screen.getByText('Notificações')).toBeInTheDocument();
    expect(api.preferencias).not.toHaveBeenCalled();
  });

  it('ligado, não repete o pedido antigo de notificações', async () => {
    abrir();
    await ligar();
    expect(screen.queryByText('Notificações')).not.toBeInTheDocument();
    expect(screen.getByText('Localização (GPS)')).toBeInTheDocument();
  });
});

describe('Ligar e desligar neste aparelho', () => {
  it('só pede a permissão depois do toque e registra a assinatura', async () => {
    abrir();
    const botao = await ligar();
    expect(navegador.pedirPermissao).not.toHaveBeenCalled();

    await userEvent.click(botao);
    expect(await desligar()).toBeInTheDocument();
    expect(navegador.pedirPermissao).toHaveBeenCalledOnce();
    expect(navegador.assinar).toHaveBeenCalledExactlyOnceWith({
      userVisibleOnly: true,
      applicationServerKey: Uint8Array.from([1, 2, 3, 255, 239]),
    });
    expect(api.assinar).toHaveBeenCalledExactlyOnceWith(
      { endpoint: 'https://push.exemplo/novo', keys: { p256dh: 'chave-p256dh', auth: 'chave-auth' } },
      expect.any(AbortSignal), null,
    );
    expect(await lerConsentimentoPush()).toEqual({ usuarioId: 1, ativo: true });
    expect(screen.getByText('Ligados')).toBeInTheDocument();
  });

  it('pede a permissão no próprio toque, antes de qualquer consulta', async () => {
    abrir();
    const botao = await ligar();
    fireEvent.click(botao);
    expect(navegador.pedirPermissao).toHaveBeenCalledOnce();
    expect(api.chavePublica).not.toHaveBeenCalled();
    await desligar();
  });

  it('toque duplo não assina duas vezes', async () => {
    abrir();
    const botao = await ligar();
    fireEvent.click(botao);
    fireEvent.click(botao);
    await desligar();
    expect(navegador.pedirPermissao).toHaveBeenCalledOnce();
    expect(api.assinar).toHaveBeenCalledOnce();
  });

  it('negada, explica como permitir e não pede de novo', async () => {
    navegador.resposta = 'denied';
    abrir();
    await userEvent.click(await ligar());
    expect(await screen.findByText(/O navegador está bloqueando os alertas/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ligar alertas' })).not.toBeInTheDocument();
    expect(navegador.assinar).not.toHaveBeenCalled();
    expect(navegador.pedirPermissao).toHaveBeenCalledOnce();
  });

  it('já bloqueada ao abrir, nem oferece o botão', async () => {
    navegador.permissao = 'denied';
    abrir();
    expect(await screen.findByText('Bloqueados')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ligar alertas' })).not.toBeInTheDocument();
  });

  it('não apresenta a assinatura quando o servidor antigo não confirma as chaves', async () => {
    await aparelhoAutorizado();
    api.situacao.mockResolvedValueOnce({ ativa: true, vinculo: VINCULO_TESTE });
    abrir();
    expect(await screen.findByText(/Atualize o backend antes de ativar o frontend/)).toBeInTheDocument();
    expect(screen.getByText('Desligados')).toBeInTheDocument();
    expect((await lerEstadoPush())?.vinculo).toBeNull();
    expect(api.assinar).not.toHaveBeenCalled();
    expect(api.cancelar).not.toHaveBeenCalled();
  });

  it('pedido fechado sem resposta: avisa e deixa tentar de novo', async () => {
    navegador.resposta = 'default';
    abrir();
    await userEvent.click(await ligar());
    expect(await screen.findByText(/pedido do navegador foi fechado/)).toBeInTheDocument();
    expect(api.chavePublica).not.toHaveBeenCalled();

    navegador.resposta = 'granted';
    await userEvent.click(await ligar());
    expect(await desligar()).toBeInTheDocument();
    expect(screen.queryByText(/pedido do navegador foi fechado/)).not.toBeInTheDocument();
  });

  it('se o servidor recusar (ex.: limite de aparelhos), desfaz no navegador e mostra o motivo', async () => {
    api.assinar.mockRejectedValueOnce(new ApiError('Você já tem 5 aparelhos com alertas.', 409));
    abrir();
    await userEvent.click(await ligar());
    expect(await screen.findByText('Você já tem 5 aparelhos com alertas.')).toBeInTheDocument();
    expect(navegador.assinatura).toBeNull();
    expect(screen.getByText('Desligados')).toBeInTheDocument();
  });

  it('se a chave pública falhar, não assina nada', async () => {
    api.chavePublica.mockRejectedValueOnce(new ApiError('Alertas indisponíveis.', 503));
    abrir();
    await userEvent.click(await ligar());
    expect(await screen.findByText('Alertas indisponíveis.')).toBeInTheDocument();
    expect(navegador.assinar).not.toHaveBeenCalled();
  });

  it('desliga no servidor e no navegador', async () => {
    const assinatura = await aparelhoAutorizado();
    abrir();
    await userEvent.click(await desligar());
    expect(await ligar()).toBeInTheDocument();
    await waitFor(() => expect(api.cancelar).toHaveBeenCalledOnce());
    expect(api.cancelar).toHaveBeenCalledExactlyOnceWith(
      'https://push.exemplo/atual', { token: 'token-1', vinculo: VINCULO_TESTE, signal: expect.any(AbortSignal) },
    );
    expect(assinatura.unsubscribe).toHaveBeenCalledOnce();
    expect(await lerConsentimentoPush()).toEqual({ usuarioId: 1, ativo: false });
  });

  it('desliga no aparelho mesmo se o servidor falhar', async () => {
    const assinatura = await aparelhoAutorizado();
    api.cancelar.mockRejectedValueOnce(new ApiError('Servidor indisponível.', 503));
    abrir();
    await userEvent.click(await desligar());
    expect(await ligar()).toBeInTheDocument();
    expect(assinatura.unsubscribe).toHaveBeenCalledOnce();
  });

  it('persiste a recusa e explica que a limpeza remota não foi confirmada', async () => {
    const assinatura = await aparelhoAutorizado();
    assinatura.unsubscribe.mockRejectedValueOnce(new Error('falhou'));
    api.cancelar.mockRejectedValueOnce(new ApiError('Servidor indisponível.', 503));
    abrir();
    await userEvent.click(await desligar());
    expect(await screen.findByText(/O encerramento no servidor não foi confirmado/)).toBeInTheDocument();
    expect(await lerConsentimentoPush()).toEqual({ usuarioId: 1, ativo: false });
  });
});

describe('Navegador que não confirma o encerramento', () => {
  it('suspende a apresentação mesmo se a assinatura continuar no navegador', async () => {
    const assinatura = await aparelhoAutorizado();
    assinatura.unsubscribe.mockResolvedValue(false);
    api.cancelar.mockRejectedValueOnce(new ApiError('Servidor indisponível.', 503));
    abrir();
    await userEvent.click(await desligar());
    expect(await screen.findByText(/O encerramento no servidor não foi confirmado/)).toBeInTheDocument();
    expect(await lerConsentimentoPush()).toEqual({ usuarioId: 1, ativo: false });
    expect(screen.queryByText('Ligados')).not.toBeInTheDocument();
  });

  it('se o servidor cancelou, fica desligado', async () => {
    (await aparelhoAutorizado()).unsubscribe.mockResolvedValue(false);
    abrir();
    await userEvent.click(await desligar());
    expect(await ligar()).toBeInTheDocument();
  });

  it('se a assinatura já não existe mais, fica desligado mesmo sem o servidor', async () => {
    (await aparelhoAutorizado()).unsubscribe.mockImplementation(async () => {
      navegador.assinatura = null;
      return false;
    });
    api.cancelar.mockRejectedValueOnce(new ApiError('Servidor indisponível.', 503));
    abrir();
    await userEvent.click(await desligar());
    expect(await ligar()).toBeInTheDocument();
  });

  it('não reaproveita a assinatura de outra conta que não pôde ser encerrada', async () => {
    jaAssinado().unsubscribe.mockResolvedValue(false);
    api.situacao.mockResolvedValue({ ativa: false });
    abrir();
    await userEvent.click(await ligar());
    expect(await screen.findByText(/Não foi possível encerrar a assinatura anterior/)).toBeInTheDocument();
    expect(navegador.assinar).not.toHaveBeenCalled();
    expect(api.assinar).not.toHaveBeenCalled();
  });
});

/** Cada `render` é uma aba: o estado de cada uma é próprio, e o navegador e a trava são os mesmos. */
describe('Operações ao mesmo tempo', () => {
  // Todas usam a mesma trava, que o navegador compartilha entre as abas
  afterEach(() => {
    expect(travas).toContain('fsph-push');
    expect([...new Set(travas)].every((nome) => ['fsph-push', 'fsph-apresentacao-push', 'fsph-push-barreira-v1'].includes(nome))).toBe(true);
  });

  const abrirAba = () => {
    const { unmount } = render(tela(), { container: document.body.appendChild(document.createElement('div')) });
    const dialogs = screen.getAllByRole('dialog', { name: 'Preferências do Aplicativo' });
    const dialog = dialogs.at(-1)!;
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Dispositivo & Permissões' }));
    return { aba: within(dialog), unmount };
  };

  it('ligar nas duas cria uma assinatura só', async () => {
    const { aba: a } = abrirAba();
    const { aba: b } = abrirAba();
    const botaoA = await a.findByRole('button', { name: 'Ligar alertas', hidden: true });
    const botaoB = await b.findByRole('button', { name: 'Ligar alertas', hidden: true });
    fireEvent.click(botaoA);
    fireEvent.click(botaoB);
    expect(await a.findByText('Ligados')).toBeInTheDocument();
    expect(await b.findByText('Ligados')).toBeInTheDocument();
    expect(navegador.assinar).toHaveBeenCalledOnce();
    expect(api.assinar).toHaveBeenCalledOnce();
    expect(navegador.assinatura?.unsubscribe).not.toHaveBeenCalled();
  });

  it('desligar em uma não remove a assinatura que a outra acabou de criar', async () => {
    const antiga = await aparelhoAutorizado();
    const { aba: a } = abrirAba();
    const botaoA = await a.findByRole('button', { name: 'Desligar neste aparelho', hidden: true });
    api.situacao.mockResolvedValueOnce({ ativa: false });
    const { aba: b } = abrirAba();
    const botaoB = await b.findByRole('button', { name: 'Ligar alertas', hidden: true });

    let cancelar: () => void = () => undefined;
    api.cancelar.mockReturnValueOnce(new Promise<void>((resolve) => { cancelar = resolve; }));
    fireEvent.click(botaoA);
    await waitFor(() => expect(api.cancelar).toHaveBeenCalledOnce());
    fireEvent.click(botaoB);
    await act(async () => undefined);
    expect(navegador.assinar).not.toHaveBeenCalled();

    await act(async () => cancelar());
    await waitFor(() => expect(api.assinar).toHaveBeenCalledOnce());
    expect(await b.findByText('Ligados')).toBeInTheDocument();
    expect(antiga.unsubscribe).toHaveBeenCalledOnce();
    expect(navegador.assinatura?.endpoint).toBe('https://push.exemplo/novo');
    expect(navegador.assinatura?.unsubscribe).not.toHaveBeenCalled();
    expect(api.cancelar).toHaveBeenCalledExactlyOnceWith('https://push.exemplo/atual', expect.anything());
  });

  it('a conferência do login não encerra uma ativação pela metade', async () => {
    let registrada = false;
    let registrar: () => void = () => undefined;
    api.assinar.mockReturnValueOnce(new Promise<void>((resolve) => {
      registrar = () => { registrada = true; resolve(); };
    }));
    api.situacao.mockImplementation(async () => ({
      ativa: registrada,
      ...(registrada ? { vinculo: VINCULO_TESTE, chavesCorrespondem: true } : {}),
    }));
    const { aba } = abrirAba();
    fireEvent.click(await aba.findByRole('button', { name: 'Ligar alertas', hidden: true }));
    await waitFor(() => expect(api.assinar).toHaveBeenCalledOnce());

    renderHook(() => useVinculoPush(1));
    await act(async () => undefined);
    expect(api.situacao).not.toHaveBeenCalled();
    await act(async () => registrar());
    await waitFor(() => expect(api.situacao).toHaveBeenCalled());
    expect(navegador.assinatura?.unsubscribe).not.toHaveBeenCalled();
    expect(await aba.findByText('Ligados')).toBeInTheDocument();
  });

  it('fechar e reabrir a janela no meio da ativação mostra o resultado final', async () => {
    let registrar: () => void = () => undefined;
    api.assinar.mockReturnValueOnce(new Promise<void>((resolve) => { registrar = resolve; }));
    const { aba, unmount } = abrirAba();
    fireEvent.click(await aba.findByRole('button', { name: 'Ligar alertas', hidden: true }));
    await waitFor(() => expect(api.assinar).toHaveBeenCalledOnce());
    unmount();

    const { aba: reaberta } = abrirAba();
    expect(reaberta.getByText('Verificando este aparelho...')).toBeInTheDocument();
    await act(async () => registrar());
    expect(await reaberta.findByText('Ligados')).toBeInTheDocument();
    expect(navegador.assinar).toHaveBeenCalledOnce();
  });
});

describe('Navegador sem Web Locks', () => {
  beforeEach(() => { delete (navigator as unknown as Record<string, unknown>).locks; });

  it('não oferece ligar e explica', async () => {
    navegador.permissao = 'granted';
    abrir();
    expect(await screen.findByText(/Este navegador não recebe alertas/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ligar alertas' })).not.toBeInTheDocument();
    expect(await screen.findByLabelText(/Viagens/)).toBeEnabled();
  });

  it('ainda encerra o que ficou marcado', async () => {
    const antiga = jaAssinado();
    marcarEncerramento();
    renderHook(() => useVinculoPush(1));
    await waitFor(() => expect(antiga.unsubscribe).toHaveBeenCalledOnce());
    expect(navegador.assinatura).toBeNull();
  });
});

describe('Encerramento que ficou marcado ao sair', () => {
  it('é cumprido antes de mostrar a situação, mesmo que o servidor ainda diga que vale', async () => {
    const antiga = await aparelhoAutorizado();
    marcarEncerramento();
    abrir();
    expect(await ligar()).toBeInTheDocument();
    expect(antiga.unsubscribe).toHaveBeenCalledOnce();
    expect(api.situacao).not.toHaveBeenCalled();
    expect(localStorage).toHaveLength(0);
  });

  it.each([
    ['responde false', async () => false],
    ['dá erro', async () => { throw new Error('texto do navegador'); }],
  ])('se o navegador %s, avisa e deixa tentar de novo', async (_, falha) => {
    const antiga = await aparelhoAutorizado();
    antiga.unsubscribe.mockImplementationOnce(falha);
    marcarEncerramento();
    abrir();
    expect(await screen.findByText(/Não foi possível encerrar os alertas anteriores/)).toBeInTheDocument();
    expect(localStorage).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    expect(await ligar()).toBeInTheDocument();
    expect(localStorage).toHaveLength(0);
  });

  it('não atinge a assinatura ligada depois', async () => {
    jaAssinado();
    marcarEncerramento();
    abrir();
    await userEvent.click(await ligar());
    await desligar();
    renderHook(() => useVinculoPush(1));
    await act(async () => undefined);
    expect(navegador.assinatura?.endpoint).toBe('https://push.exemplo/novo');
    expect(navegador.assinatura?.unsubscribe).not.toHaveBeenCalled();
  });

  it('marcado com a tela aberta, também vem antes de ligar', async () => {
    navegador.permissao = 'granted';
    abrir();
    const botao = await ligar();
    const deOutraConta = jaAssinado();
    deOutraConta.unsubscribe.mockResolvedValueOnce(false);
    marcarEncerramento();
    await userEvent.click(botao);
    expect(await screen.findByText(/Não foi possível encerrar os alertas anteriores/)).toBeInTheDocument();
    expect(api.assinar).not.toHaveBeenCalled();
  });

  it('funciona com o armazenamento do navegador bloqueado', async () => {
    const bloqueio = () => { throw new Error('bloqueado'); };
    const espioes = (['getItem', 'setItem', 'removeItem'] as const).map((m) => vi.spyOn(Storage.prototype, m).mockImplementation(bloqueio));
    const antiga = jaAssinado();
    marcarEncerramento();
    renderHook(() => useVinculoPush(1));
    await waitFor(() => expect(antiga.unsubscribe).toHaveBeenCalledOnce());
    espioes.forEach((e) => e.mockRestore());
  });
});

describe('Estado do aparelho', () => {
  it('ligou em outra aba: esta acompanha', async () => {
    const canais: { onmessage?: () => void }[] = [];
    vi.stubGlobal('BroadcastChannel', class {
      onmessage?: () => void;
      constructor() { canais.push(this); }
      postMessage() { canais.filter((c) => c !== this).forEach((c) => c.onmessage?.()); }
      close() { canais.splice(canais.indexOf(this), 1); }
    });
    abrir();
    const dialogs = screen.getAllByRole('dialog', { name: 'Preferências do Aplicativo' });
    render(tela());
    const todosDialogs = screen.getAllByRole('dialog', { name: 'Preferências do Aplicativo' });
    const segundo = todosDialogs.find((d) => !dialogs.includes(d))!;
    fireEvent.click(within(segundo).getByRole('tab', { name: 'Dispositivo & Permissões' }));
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Ligar alertas', hidden: true })).toHaveLength(2));
    const botoes = screen.getAllByRole('button', { name: 'Ligar alertas', hidden: true });
    expect(botoes).toHaveLength(2);
    navegador.permissao = 'granted';
    fireEvent(window, new Event('focus'));
    fireEvent.click(screen.getByRole('button', { name: 'Ligar alertas' }));
    await waitFor(() => expect(screen.getAllByText('Ligados')).toHaveLength(2));
    vi.unstubAllGlobals();
  });

  it('permissão concedida sem assinatura: aparece desligado', async () => {
    navegador.permissao = 'granted';
    abrir();
    expect(await screen.findByText('Desligados')).toBeInTheDocument();
    expect(api.situacao).not.toHaveBeenCalled();
  });

  it('lê falha de recuperação persistida ao montar e oferece ação manual sem ficar verificando', async () => {
    navegador.permissao = 'granted';
    const { intencao } = await autorizarAssinaturaPush();
    expect(await registrarRecuperacaoPush(1, 'falha', { intencao })).toBe(true);

    abrir();

    expect(await screen.findByText(/A assinatura ainda não foi recuperada/)).toBeInTheDocument();
    expect(await ligar()).toBeEnabled();
    expect(screen.queryByText('Verificando este aparelho...')).not.toBeInTheDocument();
    expect(api.situacao).not.toHaveBeenCalled();
  });

  it('assinatura de outra conta: aparece desligado e, ao ligar, cria uma nova', async () => {
    const antiga = jaAssinado();
    api.situacao.mockImplementation(async (endpoint) => ({
      ativa: endpoint === 'https://push.exemplo/novo' && api.assinar.mock.calls.length > 0,
      ...(endpoint === 'https://push.exemplo/novo' && api.assinar.mock.calls.length > 0
        ? { vinculo: VINCULO_TESTE, chavesCorrespondem: true }
        : {}),
    }));
    abrir();
    await userEvent.click(await ligar());
    await desligar();
    expect(antiga.unsubscribe).toHaveBeenCalledOnce();
    expect(api.assinar).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ endpoint: 'https://push.exemplo/novo' }), expect.any(AbortSignal), null,
    );
  });

  it('não conseguiu conferir: avisa e permite tentar de novo', async () => {
    await aparelhoAutorizado();
    api.situacao.mockRejectedValueOnce(new ApiError('Servidor indisponível.', 503));
    abrir();
    await userEvent.click(await screen.findByRole('button', { name: 'Tentar novamente' }));
    expect(await desligar()).toBeInTheDocument();
    expect(screen.queryByText('Servidor indisponível.')).not.toBeInTheDocument();
  });

  it('permissão revogada nas configurações: a tela acompanha ao voltar', async () => {
    await aparelhoAutorizado();
    abrir();
    await desligar();
    navegador.permissao = 'denied';
    navegador.assinatura = null;
    fireEvent(window, new Event('focus'));
    expect(await screen.findByText('Bloqueados')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Desligar neste aparelho' })).toBeEnabled();
  });

  it('navegador sem suporte: explica e mantém as categorias', async () => {
    semPush();
    abrir();
    expect(await screen.findByText(/Este navegador não recebe alertas/)).toBeInTheDocument();
    expect(await screen.findByLabelText(/Viagens/)).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Ligar alertas' })).not.toBeInTheDocument();
  });

  it('iPhone fora do aplicativo instalado: orienta a instalar', async () => {
    semPush();
    const agente = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)');
    abrir();
    expect(await screen.findByText(/só funcionam com o aplicativo instalado/)).toBeInTheDocument();
    agente.mockRestore();
  });

  it('sem conexão: não consulta nada e volta sozinho quando conectar', async () => {
    await aparelhoAutorizado();
    definir(navigator, 'onLine', false);
    abrir();
    expect(screen.getByText(/Sem conexão. Você pode desligar/)).toBeInTheDocument();
    expect(api.situacao).not.toHaveBeenCalled();
    expect(api.preferencias).not.toHaveBeenCalled();

    definir(navigator, 'onLine', true);
    fireEvent(window, new Event('online'));
    expect(await desligar()).toBeEnabled();
    expect(await screen.findByLabelText(/Viagens/)).toBeEnabled();
  });

  it('permite desligar localmente sem rede e bloqueia alterações de categorias', async () => {
    await aparelhoAutorizado();
    abrir();
    const botao = await desligar();
    const categoria = await screen.findByLabelText(/Viagens/);
    fireEvent(window, new Event('offline'));
    expect(botao).toBeEnabled();
    expect(categoria).toBeDisabled();
  });
});

describe('Troca de conta', () => {
  it('confere de novo e não mostra as categorias da conta anterior', async () => {
    await aparelhoAutorizado();
    const { rerender } = abrir();
    await desligar();
    await screen.findByLabelText(/Viagens/);

    sessao.id = 2;
    api.situacao.mockResolvedValue({ ativa: false });
    api.preferencias.mockResolvedValue({ categorias: [{ codigo: 'SVO', titulo: 'Coletas SVO', push: true }] });
    rerender(tela());
    expect(await screen.findByLabelText('Coletas SVO')).toBeChecked();
    expect(screen.queryByLabelText(/Viagens/)).not.toBeInTheDocument();
    expect(await ligar()).toBeInTheDocument();
  });

  it('conta trocada durante a ativação não deixa o aparelho assinado', async () => {
    let concluir: () => void = () => undefined;
    api.assinar.mockReturnValueOnce(new Promise<void>((resolve) => { concluir = resolve; }));
    const { rerender } = abrir();
    await userEvent.click(await ligar());
    await waitFor(() => expect(api.assinar).toHaveBeenCalledOnce());

    sessao.id = 2;
    rerender(tela());
    await act(async () => concluir());
    expect(await ligar()).toBeInTheDocument();
    expect(navegador.assinatura).toBeNull();
    expect(screen.queryByText(/A conta mudou/)).not.toBeInTheDocument();
  });
});

describe('Categorias', () => {
  it('mostra as que a API devolve e salva a mudança', async () => {
    abrir();
    const odometro = await screen.findByLabelText('Odômetro');
    expect(screen.getByLabelText(/Viagens/)).toBeChecked();
    expect(odometro).not.toBeChecked();
    await userEvent.click(odometro);
    expect(api.salvarPreferencia).toHaveBeenCalledExactlyOnceWith('ODOMETRO', true);
    await waitFor(() => expect(odometro).toBeEnabled());
    expect(odometro).toBeChecked();
  });

  it('se não salvar, volta ao valor anterior e mostra o erro', async () => {
    api.salvarPreferencia.mockRejectedValueOnce(new ApiError('Não foi possível salvar.', 500));
    abrir();
    const viagens = await screen.findByLabelText(/Viagens/);
    await userEvent.click(viagens);
    expect(await screen.findByText('Não foi possível salvar.')).toBeInTheDocument();
    expect(viagens).toBeChecked();
  });

  it('mudar uma categoria não trava nem desfaz a outra', async () => {
    let falhar: (e: Error) => void = () => undefined;
    api.salvarPreferencia.mockReturnValueOnce(new Promise((_, rejeitar) => { falhar = rejeitar; }));
    abrir();
    const viagens = await screen.findByLabelText(/Viagens/);
    const odometro = screen.getByLabelText('Odômetro');
    await userEvent.click(viagens);
    expect(viagens).toBeDisabled();
    await userEvent.click(odometro);
    await waitFor(() => expect(odometro).toBeEnabled());
    await act(async () => falhar(new ApiError('Não foi possível salvar.', 500)));
    expect(viagens).toBeChecked();
    expect(odometro).toBeChecked();
  });

  it('erro ao carregar permite tentar de novo, sem atrapalhar os alertas', async () => {
    api.preferencias.mockRejectedValueOnce(new ApiError('Servidor indisponível.', 503));
    abrir();
    expect(await ligar()).toBeEnabled();
    await userEvent.click(await screen.findByRole('button', { name: 'Carregar categorias de novo' }));
    expect(await screen.findByLabelText(/Viagens/)).toBeInTheDocument();
  });

  it('perfil sem categorias', async () => {
    api.preferencias.mockResolvedValue({ categorias: [] });
    abrir();
    expect(await screen.findByText(/Nenhuma categoria disponível/)).toBeInTheDocument();
  });
});
