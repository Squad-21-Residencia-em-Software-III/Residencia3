import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RECURSOS_BACKEND } from '../config/recursosBackend';
import { AcessibilidadeProvider } from '../contexts/AcessibilidadeContext';
import { TemaProvider } from '../contexts/TemaContext';
import { carregarTema, salvarTema } from '../utils/preferenciasTema';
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
      <TemaProvider>
        <AcessibilidadeProvider>
          <LoginPage />
        </AcessibilidadeProvider>
      </TemaProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.theme;
});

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

  it('mantém a identidade escura única do login mesmo ao alternar o tema entre claro, escuro e automático sem alterar contas', () => {
    salvarTema(42, 'claro');
    renderizar();

    // Sem preferência de visitante: abre na identidade escura original
    expect(document.documentElement.dataset.theme).toBe('dark-graphite-blue');
    expect(screen.getByRole('main')).toHaveClass('bg-[#0b1228]');
    // Alto contraste atua no login escuro, por classe e marcador consumidos em acessibilidade.css
    expect(screen.getByRole('main')).toHaveClass('login-escuro');
    expect(document.querySelector('[data-login-card]')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Acessibilidade' }));
    fireEvent.click(screen.getByRole('radio', { name: /Claro/ }));
    expect(carregarTema(42)).toBe('claro');
    expect(carregarTema(null)).toBe('claro');

    fireEvent.click(screen.getByRole('radio', { name: /Automático/ }));
    expect(carregarTema(null)).toBe('sistema');

    fireEvent.click(screen.getByRole('radio', { name: /Claro/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));

    expect(document.documentElement.dataset.theme).toBeUndefined();
    // Mesmo com tema claro ativo, a tela de login permanece na identidade escura única
    expect(screen.getByRole('main')).toHaveClass('login-escuro', 'bg-[#0b1228]');
    expect(screen.getAllByRole('img', { name: /FSPH/ }).length).toBeGreaterThan(0);
  });
});
