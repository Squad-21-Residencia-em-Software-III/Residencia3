import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuth } from '../contexts/AuthContext';
import { PERFIS, type Perfil, type Usuario } from '../types/usuario';
import { RotaPortalSvo } from './guards';

vi.mock('../contexts/AuthContext', () => ({
  useAuth: vi.fn(),
}));

const logoutMock = vi.fn();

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

function configurarSessao(usuario: Usuario | null) {
  vi.mocked(useAuth).mockReturnValue({
    usuario,
    versaoSessao: 1,
    carregando: false,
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
      </Routes>
    </MemoryRouter>,
  );
}

describe('SCRUM-272: RotaPortalSvo — matriz de 7 perfis, anônimo, sessão expirada e troca de conta', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('visitante anônimo acessa /solicitar-svo direto sem faixa de modo cidadão nem orientação interna', () => {
    configurarSessao(null);
    renderizarPortal('/solicitar-svo');

    expect(screen.getByText('FORMULARIO_PUBLICO_SVO')).toBeInTheDocument();
    expect(screen.queryByText(/modo cidadão/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/utilize o fluxo interno/i)).not.toBeInTheDocument();
  });

  it.each([PERFIS.ADMINISTRADOR, PERFIS.GESTOR_SVO])(
    'perfil %s com acesso SVO interno vê orientação estruturada e navega para /solicitacoes?aba=svo',
    async (perfil) => {
      const user = userEvent.setup();
      configurarSessao(usuarioDe(perfil));
      renderizarPortal('/solicitar-svo');

      expect(screen.getByRole('heading', { name: /utilize o fluxo interno do svo/i })).toBeInTheDocument();
      expect(screen.queryByText('FORMULARIO_PUBLICO_SVO')).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: /ir para solicitações svo/i }));
      expect(screen.getByText('SOLICITACOES_INTERNAS')).toBeInTheDocument();
    },
  );

  it('ADMINISTRADOR/GESTOR_SVO pode clicar em "Sair da conta" e, após encerrar sessão, acessa o formulário como anônimo', async () => {
    const user = userEvent.setup();
    configurarSessao(usuarioDe(PERFIS.GESTOR_SVO));
    const { rerender } = renderizarPortal('/solicitar-svo');

    await user.click(screen.getByRole('button', { name: /sair da conta/i }));
    expect(logoutMock).toHaveBeenCalledTimes(1);

    // Simula estado após logout / sessão expirada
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
      configurarSessao(usuarioDe(perfil));
      renderizarPortal('/solicitar-svo');

      expect(screen.getByText('FORMULARIO_PUBLICO_SVO')).toBeInTheDocument();
      expect(screen.getByText('Modo cidadão')).toBeInTheDocument();

      await user.click(screen.getByRole('link', { name: /voltar ao sistema/i }));
      expect(screen.getByText('PAINEL_INICIO')).toBeInTheDocument();
    },
  );

  it('troca de conta de MOTORISTA_SVO para ADMINISTRADOR reavalia a guarda imediatamente', () => {
    configurarSessao(usuarioDe(PERFIS.MOTORISTA_SVO));
    const { rerender } = renderizarPortal('/solicitar-svo');
    expect(screen.getByText('FORMULARIO_PUBLICO_SVO')).toBeInTheDocument();

    configurarSessao(usuarioDe(PERFIS.ADMINISTRADOR));
    rerender(
      <MemoryRouter initialEntries={['/solicitar-svo']}>
        <Routes>
          <Route element={<RotaPortalSvo />}>
            <Route path="/solicitar-svo" element={<div>FORMULARIO_PUBLICO_SVO</div>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { name: /utilize o fluxo interno do svo/i })).toBeInTheDocument();
    expect(screen.queryByText('FORMULARIO_PUBLICO_SVO')).not.toBeInTheDocument();
  });

  it('/acompanhar permanece independente da sessão para qualquer perfil e anônimo', () => {
    for (const usuario of [null, usuarioDe(PERFIS.ADMINISTRADOR), usuarioDe(PERFIS.MOTORISTA_SVO)]) {
      configurarSessao(usuario);
      const { unmount } = renderizarPortal('/acompanhar');
      expect(screen.getByText('TELA_ACOMPANHAR_PUBLICO')).toBeInTheDocument();
      unmount();
    }
  });
});
