import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, CHAVE_SESSAO_CONHECIDA, useAuth } from './AuthContext';
import { authApi } from '../services/api/authApi';
import { ApiError, CODIGO_USUARIO_INATIVO, tokenStorage } from '../services/api/http';
import { PERFIS, type Usuario } from '../types/usuario';

vi.mock('../hooks/useVinculoPush', () => ({
  encerrarPushAoSair: vi.fn(),
  useVinculoPush: vi.fn(),
}));

vi.mock('../services/api/authApi', () => ({
  authApi: {
    login: vi.fn(),
    refresh: vi.fn(),
    logout: vi.fn(),
    me: vi.fn(),
    alterarSenha: vi.fn(),
  },
}));

const adminSintetico: Usuario = {
  id: 1,
  nome: 'Admin Sintetico',
  email: 'admin@example.com',
  tipo_usuario: 'ADMINISTRADOR',
  perfil: PERFIS.ADMINISTRADOR,
  ativo: true,
};

function Consumidor() {
  const {
    usuario,
    carregando,
    falhaVerificacaoSessao,
    retentarVerificacaoSessao,
    continuarComoAnonimo,
    logout,
  } = useAuth();
  if (carregando) return <span>Carregando...</span>;
  return (
    <div>
      <span>{usuario ? usuario.nome : 'Deslogado'}</span>
      {falhaVerificacaoSessao && (
        <span data-testid="falha-tipo">{falhaVerificacaoSessao.tipo}</span>
      )}
      {retentarVerificacaoSessao && <button onClick={retentarVerificacaoSessao}>Retentar</button>}
      {continuarComoAnonimo && <button onClick={continuarComoAnonimo}>Continuar anonimo</button>}
      <button onClick={logout}>Sair</button>
    </div>
  );
}

describe('AuthContext em páginas públicas (visitante anônimo)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tokenStorage.clear();
    localStorage.clear();
    vi.mocked(authApi.logout).mockResolvedValue(undefined);
    vi.mocked(authApi.refresh).mockRejectedValue(new Error('sem sessão'));
  });

  afterEach(() => {
    window.history.pushState({}, '', '/');
  });

  it('em /acompanhar não chama /auth/refresh e já aparece como deslogado', () => {
    window.history.pushState({}, '', '/acompanhar');

    render(
      <AuthProvider>
        <Consumidor />
      </AuthProvider>,
    );

    expect(screen.getByText('Deslogado')).toBeInTheDocument();
    expect(authApi.refresh).not.toHaveBeenCalled();
  });

  it('em /solicitar-svo não chama /auth/refresh mesmo em múltiplos acessos anônimos (NAT hospitalar)', () => {
    for (let i = 0; i < 5; i += 1) {
      const { unmount } = render(
        <AuthProvider pathname="/solicitar-svo">
          <Consumidor />
        </AuthProvider>,
      );
      expect(screen.getByText('Deslogado')).toBeInTheDocument();
      unmount();
    }
    expect(authApi.refresh).not.toHaveBeenCalled();
  });

  it('restaura a sessão ao sair de uma página pública por navegação interna', async () => {
    const { rerender } = render(
      <AuthProvider pathname="/acompanhar">
        <Consumidor />
      </AuthProvider>,
    );
    expect(authApi.refresh).not.toHaveBeenCalled();
    rerender(
      <AuthProvider pathname="/inicio">
        <Consumidor />
      </AuthProvider>,
    );
    expect(screen.getByText('Carregando...')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('Deslogado')).toBeInTheDocument());
    expect(authApi.refresh).toHaveBeenCalledTimes(1);
    rerender(
      <AuthProvider pathname="/acompanhar">
        <Consumidor />
      </AuthProvider>,
    );
    expect(authApi.refresh).toHaveBeenCalledTimes(1);
  });

  it('em página comum continua tentando restaurar a sessão', async () => {
    window.history.pushState({}, '', '/inicio');

    render(
      <AuthProvider>
        <Consumidor />
      </AuthProvider>,
    );

    await waitFor(() => expect(screen.getByText('Deslogado')).toBeInTheDocument());
    expect(authApi.refresh).toHaveBeenCalledTimes(1);
  });

  it('em /solicitar-svo com sessão conhecida (F5 / nova aba) faz verificação controlada e restaura o usuário', async () => {
    localStorage.setItem(CHAVE_SESSAO_CONHECIDA, '1');
    vi.mocked(authApi.refresh).mockResolvedValueOnce({
      token: 'token-restaurado',
      tipo: 'Bearer',
      expiraEm: '2h',
      usuario: adminSintetico,
    });

    render(
      <AuthProvider pathname="/solicitar-svo">
        <Consumidor />
      </AuthProvider>,
    );

    expect(screen.getByText('Carregando...')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('Admin Sintetico')).toBeInTheDocument());
    expect(authApi.refresh).toHaveBeenCalledTimes(1);
    expect(tokenStorage.get()).toBe('token-restaurado');
  });

  it('em /acompanhar permanece 100% independente (0 refresh) mesmo quando há sessão conhecida no navegador', () => {
    localStorage.setItem(CHAVE_SESSAO_CONHECIDA, '1');

    render(
      <AuthProvider pathname="/acompanhar">
        <Consumidor />
      </AuthProvider>,
    );

    expect(screen.getByText('Deslogado')).toBeInTheDocument();
    expect(authApi.refresh).not.toHaveBeenCalled();
  });

  it('em /solicitar-svo com sessão conhecida expirada (401) limpa indicador, expõe falha e permite continuar como cidadão', async () => {
    localStorage.setItem(CHAVE_SESSAO_CONHECIDA, '1');
    vi.mocked(authApi.refresh).mockRejectedValueOnce(
      new ApiError('Token inválido ou expirado', 401),
    );

    render(
      <AuthProvider pathname="/solicitar-svo">
        <Consumidor />
      </AuthProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('falha-tipo')).toHaveTextContent('expirada'));
    expect(localStorage.getItem(CHAVE_SESSAO_CONHECIDA)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Continuar anonimo' }));
    expect(screen.queryByTestId('falha-tipo')).not.toBeInTheDocument();
  });

  it('em /solicitar-svo com conta desativada (403 USUARIO_INATIVO) limpa indicador e expõe falha inativa', async () => {
    localStorage.setItem(CHAVE_SESSAO_CONHECIDA, '1');
    vi.mocked(authApi.refresh).mockRejectedValueOnce(
      new ApiError('Usuário inativo.', 403, [], CODIGO_USUARIO_INATIVO),
    );

    render(
      <AuthProvider pathname="/solicitar-svo">
        <Consumidor />
      </AuthProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('falha-tipo')).toHaveTextContent('inativa'));
    expect(localStorage.getItem(CHAVE_SESSAO_CONHECIDA)).toBeNull();
  });

  it('em /solicitar-svo com falha de rede permite retentar a verificação controlada', async () => {
    localStorage.setItem(CHAVE_SESSAO_CONHECIDA, '1');
    vi.mocked(authApi.refresh)
      .mockRejectedValueOnce(new ApiError('Sem conexão', 0))
      .mockResolvedValueOnce({
        token: 'token-ok',
        tipo: 'Bearer',
        expiraEm: '2h',
        usuario: adminSintetico,
      });

    render(
      <AuthProvider pathname="/solicitar-svo">
        <Consumidor />
      </AuthProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('falha-tipo')).toHaveTextContent('rede'));
    fireEvent.click(screen.getByRole('button', { name: 'Retentar' }));
    await waitFor(() => expect(screen.getByText('Admin Sintetico')).toBeInTheDocument());
    expect(authApi.refresh).toHaveBeenCalledTimes(2);
  });

  it('após logout explícito limpa indicador e o próximo acesso a /solicitar-svo não chama /auth/refresh', async () => {
    localStorage.setItem(CHAVE_SESSAO_CONHECIDA, '1');
    vi.mocked(authApi.refresh).mockResolvedValueOnce({
      token: 'token-ativo',
      tipo: 'Bearer',
      expiraEm: '2h',
      usuario: adminSintetico,
    });

    const { unmount } = render(
      <AuthProvider pathname="/solicitar-svo">
        <Consumidor />
      </AuthProvider>,
    );

    await waitFor(() => expect(screen.getByText('Admin Sintetico')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Sair' }));
    expect(localStorage.getItem(CHAVE_SESSAO_CONHECIDA)).toBeNull();
    unmount();

    vi.mocked(authApi.refresh).mockClear();
    render(
      <AuthProvider pathname="/solicitar-svo">
        <Consumidor />
      </AuthProvider>,
    );
    expect(screen.getByText('Deslogado')).toBeInTheDocument();
    expect(authApi.refresh).not.toHaveBeenCalled();
  });
});
