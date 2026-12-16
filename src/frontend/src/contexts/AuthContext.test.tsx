import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, CHAVE_SESSAO_CONHECIDA, useAuth } from './AuthContext';
import { authApi } from '../services/api/authApi';
import { CHAVE_TEMA_SESSAO, contaTemaInicial } from '../utils/preferenciasTema';
import { tokenStorage } from '../services/api/http';
import { PERFIS } from '../types/usuario';
import { encerrarPushAoSair, useVinculoPush } from '../hooks/useVinculoPush';

vi.mock('../hooks/useVinculoPush', () => ({
  encerrarPushAoSair: vi.fn(),
  useVinculoPush: vi.fn(),
}));

vi.mock('../services/api/authApi', () => ({
  authApi: {
    login: vi.fn(),
    refresh: vi.fn(),
    autorizacao: vi.fn(),
    logout: vi.fn(),
    me: vi.fn(),
    alterarSenha: vi.fn(),
  },
}));

const mockUsuario = {
  id: 1,
  nome: 'Gestor Teste',
  email: 'gestor@fsph.se.gov.br',
  perfil: PERFIS.GESTOR_FROTA,
  tipo_usuario: 'GESTOR_FROTA' as const,
  ativo: true,
};

function ConsumidorTeste() {
  const { usuario, carregando, logout } = useAuth();
  if (carregando) return <span>Carregando...</span>;
  return (
    <div>
      <span>{usuario ? usuario.nome : 'Deslogado'}</span>
      <button type="button" onClick={logout}>
        Sair
      </button>
    </div>
  );
}

function ConsumidorAutorizacao() {
  const { usuario, autorizacao, carregandoAutorizacao, erroAutorizacao } = useAuth();
  return (
    <div>
      <span data-testid="usuario-auth">{usuario?.nome ?? 'sem usuário'}</span>
      <span data-testid="estado-autorizacao">{carregandoAutorizacao ? 'carregando' : autorizacao ? 'autorizado' : 'indisponível'}</span>
      <span data-testid="erro-autorizacao">{erroAutorizacao ?? ''}</span>
    </div>
  );
}

describe('AuthContext: cold start via silent refresh e logout', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tokenStorage.clear();
    localStorage.clear();
    vi.mocked(authApi.logout).mockResolvedValue(undefined);
    vi.mocked(authApi.autorizacao).mockResolvedValue({
      modo: 'EFETIVO', versao_autorizacao: 1,
      classe: { id: 1, nome: 'Teste', codigo_legado: null, versao_permissoes: 1, protegida: false },
      operacoes: ['GLOBAL'], associado_svo: false, capacidades: [], condicionadas: [],
    });
  });

  it('restaura a sessão em memória via authApi.refresh no cold start', async () => {
    vi.mocked(authApi.refresh).mockResolvedValueOnce({
      token: 'novo-token-ram',
      tipo: 'Bearer',
      expiraEm: '2h',
      usuario: mockUsuario,
    });

    render(
      <AuthProvider>
        <ConsumidorTeste />
      </AuthProvider>,
    );

    expect(screen.getByText('Carregando...')).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText('Gestor Teste')).toBeInTheDocument();
    });

    expect(tokenStorage.get()).toBe('novo-token-ram');
    expect(Object.keys(localStorage).sort()).toEqual([CHAVE_SESSAO_CONHECIDA, CHAVE_TEMA_SESSAO].sort());
    expect(contaTemaInicial()).toBe(mockUsuario.id);
    expect(localStorage.getItem(CHAVE_SESSAO_CONHECIDA)).toMatch(/^g_/);
    expect(JSON.stringify(localStorage)).not.toContain('novo-token-ram');
    expect(JSON.stringify(localStorage)).not.toContain(mockUsuario.email);
  });

  it('mantém deslogado e limpa RAM se authApi.refresh falhar no cold start', async () => {
    tokenStorage.set('lixo-previo');
    vi.mocked(authApi.refresh).mockRejectedValueOnce(new Error('401'));

    render(
      <AuthProvider>
        <ConsumidorTeste />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Deslogado')).toBeInTheDocument();
    });

    expect(tokenStorage.get()).toBeNull();
  });

  it('mantém a autorização efetiva negada quando o endpoint falha no AuthProvider real', async () => {
    vi.mocked(authApi.refresh).mockResolvedValueOnce({
      token: 'token-efemero', tipo: 'Bearer', expiraEm: '2h', usuario: mockUsuario,
    });
    vi.mocked(authApi.autorizacao).mockRejectedValueOnce(new Error('Autorização indisponível'));

    render(<AuthProvider><ConsumidorAutorizacao /></AuthProvider>);

    await waitFor(() => expect(screen.getByTestId('usuario-auth')).toHaveTextContent('Gestor Teste'));
    await waitFor(() => expect(screen.getByTestId('estado-autorizacao')).toHaveTextContent('indisponível'));
    expect(screen.getByTestId('erro-autorizacao')).toHaveTextContent('Não foi possível verificar suas permissões');
  });

  it('limpa a sessão mesmo quando a suspensão do Push permanece bloqueada', async () => {
    vi.mocked(authApi.refresh).mockResolvedValueOnce({
      token: 'token-local',
      tipo: 'Bearer',
      expiraEm: '2h',
      usuario: mockUsuario,
    });
    vi.mocked(encerrarPushAoSair).mockReturnValueOnce(new Promise(() => {}));
    render(
      <AuthProvider>
        <ConsumidorTeste />
      </AuthProvider>,
    );
    await screen.findByText(mockUsuario.nome);
    await userEvent.click(screen.getByRole('button', { name: 'Sair' }));
    expect(screen.getByText('Deslogado')).toBeInTheDocument();
    expect(tokenStorage.get()).toBeNull();
  });

  it('limpa a RAM, chama authApi.logout e notifica outras abas ao deslogar', async () => {
    const postMessageSpy = vi.fn();
    const closeSpy = vi.fn();

    class MockBroadcastChannel {
      postMessage = postMessageSpy;
      addEventListener = vi.fn();
      removeEventListener = vi.fn();
      close = closeSpy;
    }

    vi.stubGlobal('BroadcastChannel', MockBroadcastChannel);

    vi.mocked(authApi.refresh).mockResolvedValueOnce({
      token: 'token-ativo',
      tipo: 'Bearer',
      expiraEm: '2h',
      usuario: mockUsuario,
    });

    render(
      <AuthProvider>
        <ConsumidorTeste />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Gestor Teste')).toBeInTheDocument();
    });

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Sair' }));

    expect(screen.getByText('Deslogado')).toBeInTheDocument();
    expect(tokenStorage.get()).toBeNull();
    expect(authApi.logout).toHaveBeenCalledTimes(1);
    expect(useVinculoPush).toHaveBeenCalledWith(mockUsuario.id, expect.any(Number));
    expect(encerrarPushAoSair).toHaveBeenCalledExactlyOnceWith('token-ativo');
    expect(postMessageSpy).toHaveBeenCalledWith({
      tipo: 'LOGOUT',
      geracao: expect.stringMatching(/^g_/),
    });

    vi.unstubAllGlobals();
  });

  it('não restaura a conta depois de sair offline e fechar o aplicativo', async () => {
    vi.mocked(authApi.refresh).mockResolvedValue({
      token: 'token-anterior',
      tipo: 'Bearer',
      expiraEm: '2h',
      usuario: mockUsuario,
    });
    vi.mocked(authApi.logout).mockRejectedValue(new Error('Sem rede'));
    const app = () => (
      <AuthProvider>
        <ConsumidorTeste />
      </AuthProvider>
    );
    const primeira = render(app());
    await screen.findByText('Gestor Teste');
    await userEvent.click(screen.getByRole('button', { name: 'Sair' }));
    await screen.findByText('Deslogado');
    primeira.unmount();

    render(app());
    await screen.findByText('Deslogado');
    expect(authApi.refresh).toHaveBeenCalledTimes(1);
    vi.mocked(authApi.logout).mockResolvedValue(undefined);
    act(() => window.dispatchEvent(new Event('online')));
    await waitFor(() => expect(localStorage.length).toBe(0));
    expect(tokenStorage.get()).toBeNull();
  });

  it('encerra a sessão local ao receber mensagem LOGOUT de outra aba', async () => {
    let listenerRegistrado: ((evento: MessageEvent<{ tipo?: string }>) => void) | null = null;

    class MockBroadcastChannel {
      postMessage = vi.fn();
      addEventListener = (_tipo: string, cb: (evento: MessageEvent<{ tipo?: string }>) => void) => {
        listenerRegistrado = cb;
      };
      removeEventListener = vi.fn();
      close = vi.fn();
    }

    vi.stubGlobal('BroadcastChannel', MockBroadcastChannel);

    vi.mocked(authApi.refresh).mockResolvedValueOnce({
      token: 'token-ativo',
      tipo: 'Bearer',
      expiraEm: '2h',
      usuario: mockUsuario,
    });

    render(
      <AuthProvider>
        <ConsumidorTeste />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Gestor Teste')).toBeInTheDocument();
    });

    act(() => {
      listenerRegistrado?.({ data: { tipo: 'LOGOUT' } } as MessageEvent<{ tipo?: string }>);
    });

    expect(screen.getByText('Deslogado')).toBeInTheDocument();
    expect(tokenStorage.get()).toBeNull();

    vi.unstubAllGlobals();
  });
});
