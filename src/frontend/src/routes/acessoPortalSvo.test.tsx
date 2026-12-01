import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuth, type FalhaVerificacaoSessao } from '../contexts/AuthContext';
import { authApi, type UsuarioComCapacidades } from '../services/api/authApi';
import { ApiError } from '../services/api/http';
import { PERFIS, type Perfil, type Usuario } from '../types/usuario';
import { RotaPortalSvo } from './guards';

vi.mock('../contexts/AuthContext', () => ({
  useAuth: vi.fn(),
}));

vi.mock('../services/api/authApi', () => ({
  authApi: {
    me: vi.fn(),
  },
}));

const logoutMock = vi.fn();
const retentarMock = vi.fn();
const continuarAnonimoMock = vi.fn();

function usuarioDe(perfil: Perfil, overrides: Partial<Usuario> = {}): Usuario {
  return {
    id: 10,
    nome: `Pessoa ${perfil}`,
    email: `${perfil.toLowerCase()}@example.com`,
    tipo_usuario:
      perfil === PERFIS.MOTORISTA_FROTA || perfil === PERFIS.MOTORISTA_SVO ? 'MOTORISTA' : perfil,
    perfil,
    ativo: true,
    ...overrides,
  };
}

function configurarSessao(
  usuario: Usuario | null,
  opcoes: {
    versaoSessao?: number;
    carregando?: boolean;
    falhaVerificacaoSessao?: FalhaVerificacaoSessao | null;
  } = {},
) {
  vi.mocked(useAuth).mockReturnValue({
    usuario,
    versaoSessao: opcoes.versaoSessao ?? 1,
    carregando: opcoes.carregando ?? false,
    falhaVerificacaoSessao: opcoes.falhaVerificacaoSessao ?? null,
    retentarVerificacaoSessao: retentarMock,
    continuarComoAnonimo: continuarAnonimoMock,
    login: vi.fn(),
    logout: logoutMock,
    temPerfil: (...perfis) => Boolean(usuario && perfis.includes(usuario.perfil)),
  });
}

function renderizarPortal(rotaInicial = '/solicitar-svo') {
  return render(
    <MemoryRouter initialEntries={[rotaInicial]}>
      <Routes>
        <Route element={<RotaPortalSvo />}>
          <Route path="/solicitar-svo" element={<div>FORMULARIO_PUBLICO_SVO</div>} />
        </Route>
        <Route path="/acompanhar" element={<div>TELA_ACOMPANHAR_PUBLICO</div>} />
        <Route path="/solicitacoes" element={<div>SOLICITACOES_INTERNAS</div>} />
        <Route path="/inicio" element={<div>PAINEL_INICIO</div>} />
        <Route path="/login" element={<div>TELA_LOGIN</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('SCRUM-272: RotaPortalSvo — capacidade efetiva do servidor, sessão conhecida e 7 perfis', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('visitante anônimo acessa /solicitar-svo direto sem consultar /auth/me nem exibir faixas', () => {
    configurarSessao(null);
    renderizarPortal('/solicitar-svo');

    expect(screen.getByText('FORMULARIO_PUBLICO_SVO')).toBeInTheDocument();
    expect(authApi.me).not.toHaveBeenCalled();
    expect(screen.queryByText(/modo cidadão/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/utilize o fluxo interno/i)).not.toBeInTheDocument();
  });

  it('aguarda verificação enquanto sessão conhecida está carregando (não libera envio anônimo prematuro)', () => {
    configurarSessao(null, { carregando: true });
    renderizarPortal('/solicitar-svo');

    expect(screen.getByText(/verificando sessão/i)).toBeInTheDocument();
    expect(screen.queryByText('FORMULARIO_PUBLICO_SVO')).not.toBeInTheDocument();
    expect(authApi.me).not.toHaveBeenCalled();
  });

  it('comunica falha de verificação de sessão conhecida e permite decisão explícita do usuário', async () => {
    const user = userEvent.setup();
    configurarSessao(null, {
      falhaVerificacaoSessao: {
        tipo: 'rede',
        mensagem: 'Não foi possível verificar sua sessão no momento.',
      },
    });
    renderizarPortal('/solicitar-svo');

    expect(screen.getByText(/sessão anterior indisponível/i)).toBeInTheDocument();
    expect(screen.queryByText('FORMULARIO_PUBLICO_SVO')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /tentar novamente/i }));
    expect(retentarMock).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: /continuar como cidadão/i }));
    expect(continuarAnonimoMock).toHaveBeenCalledTimes(1);
  });

  it.each([PERFIS.ADMINISTRADOR, PERFIS.GESTOR_SVO])(
    'perfil %s com capacidade efetiva no servidor vê orientação estruturada e navega para /solicitacoes?aba=svo',
    async (perfil) => {
      const user = userEvent.setup();
      const usuario = usuarioDe(perfil);
      configurarSessao(usuario);
      vi.mocked(authApi.me).mockResolvedValueOnce({ ...usuario, pode_registrar_svo_interno: true });

      renderizarPortal('/solicitar-svo');

      expect(
        await screen.findByRole('heading', { name: /utilize o fluxo interno do svo/i }),
      ).toBeInTheDocument();
      expect(screen.queryByText('FORMULARIO_PUBLICO_SVO')).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: /ir para solicitações svo/i }));
      expect(screen.getByText('SOLICITACOES_INTERNAS')).toBeInTheDocument();
    },
  );

  it('GESTOR_SVO sem associação à unidade SVO (pode_registrar_svo_interno: false) acessa modo cidadão sem sair da conta', async () => {
    const gestorSemUnidade = usuarioDe(PERFIS.GESTOR_SVO, { id: 22 });
    configurarSessao(gestorSemUnidade);
    vi.mocked(authApi.me).mockResolvedValueOnce({
      ...gestorSemUnidade,
      pode_registrar_svo_interno: false,
    });

    renderizarPortal('/solicitar-svo');

    expect(await screen.findByText('FORMULARIO_PUBLICO_SVO')).toBeInTheDocument();
    expect(screen.getByText('Modo cidadão')).toBeInTheDocument();
    expect(screen.queryByText(/utilize o fluxo interno/i)).not.toBeInTheDocument();
  });

  it('reflete revogação de associação do GESTOR_SVO durante a sessão mediante revalidação', async () => {
    const gestor = usuarioDe(PERFIS.GESTOR_SVO, { id: 23 });
    configurarSessao(gestor, { versaoSessao: 1 });
    vi.mocked(authApi.me).mockResolvedValueOnce({ ...gestor, pode_registrar_svo_interno: true });

    const { rerender } = renderizarPortal('/solicitar-svo');
    expect(
      await screen.findByRole('heading', { name: /utilize o fluxo interno do svo/i }),
    ).toBeInTheDocument();

    configurarSessao(gestor, { versaoSessao: 2 });
    vi.mocked(authApi.me).mockResolvedValueOnce({ ...gestor, pode_registrar_svo_interno: false });

    rerender(
      <MemoryRouter initialEntries={['/solicitar-svo']}>
        <Routes>
          <Route element={<RotaPortalSvo />}>
            <Route path="/solicitar-svo" element={<div>FORMULARIO_PUBLICO_SVO</div>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText('FORMULARIO_PUBLICO_SVO')).toBeInTheDocument();
    expect(screen.getByText('Modo cidadão')).toBeInTheDocument();
  });

  it('ADMINISTRADOR/GESTOR_SVO pode clicar em "Sair da conta" e acessar o formulário como anônimo', async () => {
    const user = userEvent.setup();
    const gestor = usuarioDe(PERFIS.GESTOR_SVO);
    configurarSessao(gestor);
    vi.mocked(authApi.me).mockResolvedValueOnce({ ...gestor, pode_registrar_svo_interno: true });
    const { rerender } = renderizarPortal('/solicitar-svo');

    await user.click(await screen.findByRole('button', { name: /sair da conta/i }));
    expect(logoutMock).toHaveBeenCalledTimes(1);

    configurarSessao(null);
    act(() => {
      rerender(
        <MemoryRouter initialEntries={['/solicitar-svo']}>
          <Routes>
            <Route element={<RotaPortalSvo />}>
              <Route path="/solicitar-svo" element={<div>FORMULARIO_PUBLICO_SVO</div>} />
            </Route>
          </Routes>
        </MemoryRouter>,
      );
    });

    expect(screen.getByText('FORMULARIO_PUBLICO_SVO')).toBeInTheDocument();
  });

  it.each([
    PERFIS.MOTORISTA_FROTA,
    PERFIS.MOTORISTA_SVO,
    PERFIS.INTEGRANTE_SVO,
    PERFIS.SOLICITANTE,
    PERFIS.GESTOR_FROTA,
  ])(
    'perfil %s sem permissão SVO interna acessa /solicitar-svo em modo cidadão com atalho para /inicio',
    async (perfil) => {
      const user = userEvent.setup();
      const usuario = usuarioDe(perfil);
      configurarSessao(usuario);
      vi.mocked(authApi.me).mockResolvedValueOnce({
        ...usuario,
        pode_registrar_svo_interno: false,
      });

      renderizarPortal('/solicitar-svo');

      expect(await screen.findByText('FORMULARIO_PUBLICO_SVO')).toBeInTheDocument();
      expect(screen.getByText('Modo cidadão')).toBeInTheDocument();

      await user.click(screen.getByRole('link', { name: /voltar ao sistema/i }));
      expect(screen.getByText('PAINEL_INICIO')).toBeInTheDocument();
    },
  );

  it('exibe erro recuperável quando falha a consulta de capacidade no servidor e permite retentar', async () => {
    const user = userEvent.setup();
    const gestor = usuarioDe(PERFIS.GESTOR_SVO);
    configurarSessao(gestor);
    vi.mocked(authApi.me)
      .mockRejectedValueOnce(new ApiError('Servidor indisponível', 503))
      .mockResolvedValueOnce({ ...gestor, pode_registrar_svo_interno: true });

    renderizarPortal('/solicitar-svo');

    expect(await screen.findByText(/não foi possível verificar seu acesso/i)).toBeInTheDocument();
    expect(screen.queryByText('FORMULARIO_PUBLICO_SVO')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /tentar novamente/i }));
    expect(
      await screen.findByRole('heading', { name: /utilize o fluxo interno do svo/i }),
    ).toBeInTheDocument();
  });

  it('resposta atrasada de conta anterior não sobrescreve orientação da nova conta após troca', async () => {
    let resolverAntiga!: (v: UsuarioComCapacidades) => void;
    const promessaAntiga = new Promise<UsuarioComCapacidades>((resolve) => {
      resolverAntiga = resolve;
    });

    const motorista = usuarioDe(PERFIS.MOTORISTA_SVO, { id: 10 });
    const admin = usuarioDe(PERFIS.ADMINISTRADOR, { id: 1 });

    configurarSessao(motorista, { versaoSessao: 1 });
    vi.mocked(authApi.me).mockReturnValueOnce(promessaAntiga);

    const { rerender } = renderizarPortal('/solicitar-svo');
    expect(screen.getByText(/verificando acesso/i)).toBeInTheDocument();

    // Troca de conta antes da resposta anterior voltar
    configurarSessao(admin, { versaoSessao: 2 });
    vi.mocked(authApi.me).mockResolvedValueOnce({ ...admin, pode_registrar_svo_interno: true });

    rerender(
      <MemoryRouter initialEntries={['/solicitar-svo']}>
        <Routes>
          <Route element={<RotaPortalSvo />}>
            <Route path="/solicitar-svo" element={<div>FORMULARIO_PUBLICO_SVO</div>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole('heading', { name: /utilize o fluxo interno do svo/i }),
    ).toBeInTheDocument();

    // Resposta antiga atrasada resolve como "false", mas deve ser ignorada
    await act(async () => {
      resolverAntiga({ ...motorista, pode_registrar_svo_interno: false });
      await promessaAntiga;
    });

    expect(
      screen.getByRole('heading', { name: /utilize o fluxo interno do svo/i }),
    ).toBeInTheDocument();
    expect(screen.queryByText('FORMULARIO_PUBLICO_SVO')).not.toBeInTheDocument();
  });

  it('/acompanhar permanece independente da sessão para qualquer perfil e anônimo', () => {
    for (const usuario of [
      null,
      usuarioDe(PERFIS.ADMINISTRADOR),
      usuarioDe(PERFIS.MOTORISTA_SVO),
    ]) {
      configurarSessao(usuario);
      const { unmount } = renderizarPortal('/acompanhar');
      expect(screen.getByText('TELA_ACOMPANHAR_PUBLICO')).toBeInTheDocument();
      unmount();
    }
  });
});
