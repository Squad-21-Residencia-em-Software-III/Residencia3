import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RECURSOS_BACKEND } from '../config/recursosBackend';
import { AcessibilidadeProvider } from '../contexts/AcessibilidadeContext';
import LoginPage from './LoginPage';

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    login: vi.fn(),
    usuario: null,
    carregando: false,
    logout: vi.fn(),
    temPerfil: () => false,
  }),
}));

const originais = {
  portalSvo: RECURSOS_BACKEND.portalSvo,
  acompanhamentoExterno: RECURSOS_BACKEND.acompanhamentoExterno,
};

afterEach(() => {
  RECURSOS_BACKEND.portalSvo = originais.portalSvo;
  RECURSOS_BACKEND.acompanhamentoExterno = originais.acompanhamentoExterno;
});

function renderizar() {
  return render(
    <MemoryRouter initialEntries={['/login']}>
      <AcessibilidadeProvider>
        <LoginPage />
      </AcessibilidadeProvider>
    </MemoryRouter>,
  );
}

describe('LoginPage — atalhos públicos SVO', () => {
  it('exibe os atalhos públicos para solicitar e acompanhar SVO sem exigir autenticação', () => {
    renderizar();

    const solicitar = screen.getByRole('link', { name: 'Solicitar coleta SVO' });
    const acompanhar = screen.getByRole('link', { name: 'Acompanhar solicitação SVO' });
    expect(solicitar).toHaveAttribute('href', '/solicitar-svo');
    expect(acompanhar).toHaveAttribute('href', '/acompanhar');
  });

  it('oculta a seção pública quando ambas as flags estiverem desligadas', () => {
    RECURSOS_BACKEND.portalSvo = false;
    RECURSOS_BACKEND.acompanhamentoExterno = false;
    renderizar();

    expect(screen.queryByRole('navigation', { name: 'Acesso público SVO' })).not.toBeInTheDocument();
  });
});
