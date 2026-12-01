import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, CHAVE_SESSAO_CONHECIDA, useAuth } from './AuthContext';
import { authApi } from '../services/api/authApi';
import {
  ApiError,
  CODIGO_USUARIO_INATIVO,
  EVENTO_SESSAO_EXPIRADA,
  tokenStorage,
} from '../services/api/http';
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

const motoristaSintetico: Usuario = {
  id: 2,
  nome: 'Motorista Sintetico',
  email: 'motorista@example.com',
  tipo_usuario: 'MOTORISTA',
  perfil: PERFIS.MOTORISTA_SVO,
  ativo: true,
};

function Consumidor({ sufixo = '' }: { sufixo?: string }) {
  const {
    usuario,
    carregando,
    falhaVerificacaoSessao,
    retentarVerificacaoSessao,
    continuarComoAnonimo,
    login,
    logout,
  } = useAuth();
  const id = (base: string) => (sufixo ? `${base}-${sufixo}` : base);

  if (carregando) return <span data-testid={id('estado')}>Carregando...</span>;
  return (
    <div>
      <span data-testid={id('estado')}>{usuario ? usuario.nome : 'Deslogado'}</span>
      {falhaVerificacaoSessao && (
        <span data-testid={id('falha-tipo')}>{falhaVerificacaoSessao.tipo}</span>
      )}
      {retentarVerificacaoSessao && (
        <button onClick={retentarVerificacaoSessao}>Retentar{sufixo}</button>
      )}
      {continuarComoAnonimo && (
        <button onClick={continuarComoAnonimo}>Continuar anonimo{sufixo}</button>
      )}
      <button onClick={() => void login('novo@example.com', 'Senha@123')}>Entrar{sufixo}</button>
      <button onClick={logout}>Sair{sufixo}</button>
    </div>
  );
}

/**
 * Harness determinístico de BroadcastChannel: permite entregar mensagens imediatamente
 * ou retê-las em fila para simular recepção atrasada entre abas concorrentes.
 */
function instalarBarramentoMultiAba(modoInicial: 'imediato' | 'retido' = 'imediato') {
  type Ouvinte = (ev: MessageEvent) => void;
  const instancias = new Set<{ ouvintes: Set<Ouvinte>; fechada: boolean }>();
  const filaRetida: Array<{ origem: unknown; dados: unknown }> = [];
  let modo = modoInicial;

  class CanalControlado {
    ouvintes = new Set<Ouvinte>();
    fechada = false;

    constructor(_nome: string) {
      instancias.add(this);
    }

    addEventListener(tipo: string, cb: Ouvinte) {
      if (tipo === 'message') this.ouvintes.add(cb);
    }

    removeEventListener(tipo: string, cb: Ouvinte) {
      if (tipo === 'message') this.ouvintes.delete(cb);
    }

    postMessage(dados: unknown) {
      if (this.fechada) return;
      if (modo === 'retido') {
        filaRetida.push({ origem: this, dados });
        return;
      }
      entregar(this, dados);
    }

    close() {
      this.fechada = true;
      instancias.delete(this);
    }
  }

  function entregar(origem: unknown, dados: unknown) {
    for (const inst of [...instancias]) {
      if (inst === origem || inst.fechada) continue;
      for (const cb of [...inst.ouvintes]) {
        cb({ data: dados } as MessageEvent);
      }
    }
  }

  vi.stubGlobal('BroadcastChannel', CanalControlado);

  return {
    definirModo(novoModo: 'imediato' | 'retido') {
      modo = novoModo;
    },
    despacharRetidas() {
      while (filaRetida.length > 0) {
        const item = filaRetida.shift()!;
        entregar(item.origem, item.dados);
      }
    },
    injetarMensagemExterna(dados: unknown) {
      entregar(null, dados);
    },
  };
}

describe('AuthContext em páginas públicas e coordenação multi-aba (SCRUM-272)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tokenStorage.clear();
    localStorage.clear();
    vi.mocked(authApi.logout).mockResolvedValue(undefined);
    vi.mocked(authApi.refresh).mockRejectedValue(new ApiError('Token inválido', 401));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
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

  it('em página comum continua tentando restaurar a sessão e não grava indicador quando falha', async () => {
    window.history.pushState({}, '', '/inicio');

    render(
      <AuthProvider>
        <Consumidor />
      </AuthProvider>,
    );

    await waitFor(() => expect(screen.getByText('Deslogado')).toBeInTheDocument());
    expect(authApi.refresh).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(CHAVE_SESSAO_CONHECIDA)).toBeNull();
  });

  it('Item 2: sessão restaurada em rota interna (/inicio) sem indicador prévio registra geração opaca e nova aba em /solicitar-svo verifica a sessão', async () => {
    expect(localStorage.getItem(CHAVE_SESSAO_CONHECIDA)).toBeNull();
    vi.mocked(authApi.refresh).mockResolvedValue({
      token: 'token-cookie-preexistente',
      tipo: 'Bearer',
      expiraEm: '2h',
      usuario: adminSintetico,
    });

    // Aba 1: abre /inicio com cookie válido legado (sem indicador prévio no localStorage)
    const abaInterna = render(
      <AuthProvider pathname="/inicio">
        <Consumidor sufixo="1" />
      </AuthProvider>,
    );

    await waitFor(() =>
      expect(screen.getByTestId('estado-1')).toHaveTextContent('Admin Sintetico'),
    );
    const geracaoGravada = localStorage.getItem(CHAVE_SESSAO_CONHECIDA);
    expect(geracaoGravada).toMatch(/^g_/);
    expect(JSON.stringify(localStorage)).not.toContain('token-cookie-preexistente');
    expect(JSON.stringify(localStorage)).not.toContain(adminSintetico.email);
    abaInterna.unmount();

    // Simula nova aba / F5 em /solicitar-svo: RAM limpa, apenas indicador opaco + cookie recuperável
    tokenStorage.clear();
    vi.mocked(authApi.refresh).mockClear();

    render(
      <AuthProvider pathname="/solicitar-svo">
        <Consumidor sufixo="2" />
      </AuthProvider>,
    );

    expect(screen.getByTestId('estado-2')).toHaveTextContent('Carregando...');
    await waitFor(() =>
      expect(screen.getByTestId('estado-2')).toHaveTextContent('Admin Sintetico'),
    );
    expect(authApi.refresh).toHaveBeenCalledTimes(1);
    expect(tokenStorage.get()).toBe('token-cookie-preexistente');
  });

  it('Item 2: refresh atrasado cuja resposta chega após logout explícito não reativa indicador nem usuário', async () => {
    let resolverRefresh!: (v: Awaited<ReturnType<typeof authApi.refresh>>) => void;
    vi.mocked(authApi.refresh).mockReturnValueOnce(
      new Promise((resolve) => {
        resolverRefresh = resolve;
      }),
    );

    render(
      <AuthProvider pathname="/inicio">
        <Consumidor />
      </AuthProvider>,
    );

    expect(screen.getByText('Carregando...')).toBeInTheDocument();

    // Logout explícito disparado enquanto o refresh inicial ainda estava pendente
    // (ex.: outra ação limpou a sessão)
    act(() => {
      window.dispatchEvent(new Event(EVENTO_SESSAO_EXPIRADA));
    });
    expect(screen.getByText('Deslogado')).toBeInTheDocument();

    await act(async () => {
      resolverRefresh({
        token: 'token-atrasado',
        tipo: 'Bearer',
        expiraEm: '2h',
        usuario: adminSintetico,
      });
    });

    expect(screen.getByText('Deslogado')).toBeInTheDocument();
    expect(localStorage.getItem(CHAVE_SESSAO_CONHECIDA)).toBeNull();
    expect(tokenStorage.get()).toBeNull();
  });

  it('Item 3: novo login na Aba A + entrega atrasada de BroadcastChannel na Aba B não apaga indicador da Aba A; Aba C reconhece a sessão', async () => {
    const barramento = instalarBarramentoMultiAba('imediato');

    vi.mocked(authApi.refresh).mockResolvedValue({
      token: 'token-antigo',
      tipo: 'Bearer',
      expiraEm: '2h',
      usuario: motoristaSintetico,
    });

    // Abas A e B iniciam autenticadas na geração antiga
    const abaA = render(
      <AuthProvider pathname="/inicio">
        <Consumidor sufixo="A" />
      </AuthProvider>,
    );
    const abaB = render(
      <AuthProvider pathname="/inicio">
        <Consumidor sufixo="B" />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('estado-A')).toHaveTextContent('Motorista Sintetico');
      expect(screen.getByTestId('estado-B')).toHaveTextContent('Motorista Sintetico');
    });
    const geracaoAntiga = localStorage.getItem(CHAVE_SESSAO_CONHECIDA);
    expect(geracaoAntiga).toMatch(/^g_/);

    // Segura mensagens do BroadcastChannel para simular entrega atrasada à Aba B
    barramento.definirModo('retido');
    vi.mocked(authApi.login).mockResolvedValueOnce({
      token: 'token-novo-admin',
      tipo: 'Bearer',
      expiraEm: '2h',
      usuario: adminSintetico,
    });

    // Aba A realiza novo login como Admin
    fireEvent.click(screen.getByRole('button', { name: 'EntrarA' }));
    await waitFor(() =>
      expect(screen.getByTestId('estado-A')).toHaveTextContent('Admin Sintetico'),
    );

    const geracaoNova = localStorage.getItem(CHAVE_SESSAO_CONHECIDA);
    expect(geracaoNova).toMatch(/^g_/);
    expect(geracaoNova).not.toBe(geracaoAntiga);

    // Agora a mensagem atrasada chega à Aba B DEPOIS que a Aba A já gravou geracaoNova
    act(() => {
      barramento.despacharRetidas();
    });

    // Aba B perde sua sessão local antiga, mas Aba A e o indicador compartilhado permanecem intactos!
    expect(screen.getByTestId('estado-B')).toHaveTextContent('Deslogado');
    expect(screen.getByTestId('estado-A')).toHaveTextContent('Admin Sintetico');
    expect(localStorage.getItem(CHAVE_SESSAO_CONHECIDA)).toBe(geracaoNova);

    abaA.unmount();
    abaB.unmount();

    // Aba C abre diretamente /solicitar-svo sem token em memória: encontra geracaoNova e verifica!
    tokenStorage.clear();
    vi.mocked(authApi.refresh).mockClear();
    vi.mocked(authApi.refresh).mockResolvedValueOnce({
      token: 'token-aba-c',
      tipo: 'Bearer',
      expiraEm: '2h',
      usuario: adminSintetico,
    });

    render(
      <AuthProvider pathname="/solicitar-svo">
        <Consumidor sufixo="C" />
      </AuthProvider>,
    );

    expect(screen.getByTestId('estado-C')).toHaveTextContent('Carregando...');
    await waitFor(() =>
      expect(screen.getByTestId('estado-C')).toHaveTextContent('Admin Sintetico'),
    );
    expect(authApi.refresh).toHaveBeenCalledTimes(1);
  });

  it('Item 3: mensagem/erro de geração antiga recebido após novo login não apaga o indicador novo nem encerra a nova conta', async () => {
    const barramento = instalarBarramentoMultiAba('imediato');

    vi.mocked(authApi.login).mockResolvedValueOnce({
      token: 'token-geracao-nova',
      tipo: 'Bearer',
      expiraEm: '2h',
      usuario: adminSintetico,
    });

    render(
      <AuthProvider pathname="/solicitar-svo">
        <Consumidor sufixo="A" />
      </AuthProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'EntrarA' }));
    await waitFor(() =>
      expect(screen.getByTestId('estado-A')).toHaveTextContent('Admin Sintetico'),
    );
    const geracaoNova = localStorage.getItem(CHAVE_SESSAO_CONHECIDA);
    expect(geracaoNova).toMatch(/^g_/);

    // Mensagem LOGOUT atrasada pertencente a uma geração anterior ("g_antiga_obsoleta")
    act(() => {
      barramento.injetarMensagemExterna({ tipo: 'LOGOUT', geracao: 'g_antiga_obsoleta' });
    });

    expect(screen.getByTestId('estado-A')).toHaveTextContent('Admin Sintetico');
    expect(localStorage.getItem(CHAVE_SESSAO_CONHECIDA)).toBe(geracaoNova);
    expect(tokenStorage.get()).toBe('token-geracao-nova');
  });

  it('Item 3: continuarComoAnonimo é escolha local da aba e não apaga indicador pertencente a outra sessão vigente', async () => {
    localStorage.setItem(CHAVE_SESSAO_CONHECIDA, 'g_sessao_outra_aba_ativa');
    vi.mocked(authApi.refresh).mockRejectedValueOnce(new ApiError('Falha transitória', 0));

    render(
      <AuthProvider pathname="/solicitar-svo">
        <Consumidor />
      </AuthProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('falha-tipo')).toHaveTextContent('rede'));

    fireEvent.click(screen.getByRole('button', { name: 'Continuar anonimo' }));

    expect(screen.queryByTestId('falha-tipo')).not.toBeInTheDocument();
    expect(screen.getByTestId('estado')).toHaveTextContent('Deslogado');
    expect(tokenStorage.get()).toBeNull();
    // O indicador compartilhado da outra aba permanece preservado
    expect(localStorage.getItem(CHAVE_SESSAO_CONHECIDA)).toBe('g_sessao_outra_aba_ativa');
    expect(authApi.refresh).toHaveBeenCalledTimes(1);
  });

  it('em /acompanhar permanece 100% independente (0 refresh) mesmo quando há sessão conhecida no navegador', () => {
    localStorage.setItem(CHAVE_SESSAO_CONHECIDA, 'g_ativa');

    render(
      <AuthProvider pathname="/acompanhar">
        <Consumidor />
      </AuthProvider>,
    );

    expect(screen.getByText('Deslogado')).toBeInTheDocument();
    expect(authApi.refresh).not.toHaveBeenCalled();
  });

  it('em /solicitar-svo com sessão conhecida expirada (401) limpa apenas aquela geração e expõe falha', async () => {
    localStorage.setItem(CHAVE_SESSAO_CONHECIDA, 'g_expirada');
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
  });

  it('em /solicitar-svo com conta desativada (403 USUARIO_INATIVO) limpa indicador da geração e expõe falha inativa', async () => {
    localStorage.setItem(CHAVE_SESSAO_CONHECIDA, 'g_inativa');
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
    localStorage.setItem(CHAVE_SESSAO_CONHECIDA, 'g_rede');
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

  it('após logout explícito da geração atual limpa indicador e o próximo acesso a /solicitar-svo faz 0 refresh', async () => {
    localStorage.setItem(CHAVE_SESSAO_CONHECIDA, 'g_atual');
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

  it('degrada com segurança sem BroadcastChannel, Web Locks ou localStorage (sem refresh em massa para anônimos)', () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Bloqueado', 'SecurityError');
    });

    render(
      <AuthProvider pathname="/solicitar-svo">
        <Consumidor />
      </AuthProvider>,
    );

    expect(screen.getByText('Deslogado')).toBeInTheDocument();
    expect(authApi.refresh).not.toHaveBeenCalled();

    getItemSpy.mockRestore();
  });
});
