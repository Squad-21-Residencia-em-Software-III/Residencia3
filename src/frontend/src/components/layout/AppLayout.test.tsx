import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { AuthProvider } from '../../contexts/AuthContext';
import { TemaProvider } from '../../contexts/TemaContext';
import { AppLayout } from './AppLayout';

function renderizar(rota = '/') {
  return render(
    <MemoryRouter initialEntries={[rota]}>
      <AuthProvider pathname="/acompanhar">
        <TemaProvider>
          <AppLayout navItems={[]} title="Início">
            <p>conteúdo</p>
          </AppLayout>
        </TemaProvider>
      </AuthProvider>
    </MemoryRouter>,
  );
}

describe('AppLayout - cabeçalho', () => {
  it('exibe sino de notificações e engrenagem de preferências como controles independentes', () => {
    renderizar();
    expect(screen.getByRole('button', { name: 'Notificações' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /menu do usuário e preferências/i }),
    ).toBeInTheDocument();
  });

  it('a engrenagem abre o modal de preferências sem abrir o dropdown do sino', async () => {
    const user = userEvent.setup();
    renderizar();
    await user.click(screen.getByRole('button', { name: /menu do usuário e preferências/i }));
    await user.click(screen.getByRole('menuitem', { name: /preferências do aplicativo/i }));

    expect(screen.getByText('Preferências do Aplicativo')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Automático' })).toBeInTheDocument();
    expect(screen.queryByText(/não tem notificações/i)).not.toBeInTheDocument();
  });

  it('o sino abre o dropdown sem abrir o modal de preferências', async () => {
    const user = userEvent.setup();
    renderizar();
    await user.click(screen.getByRole('button', { name: 'Notificações' }));

    expect(screen.getByText(/não tem notificações/i)).toBeInTheDocument();
    expect(screen.queryByText('Preferências do Aplicativo')).not.toBeInTheDocument();
  });

  it('devolve foco ao único sino após Escape sem abrir preferências', async () => {
    const user = userEvent.setup();
    renderizar();
    const sinos = screen.getAllByRole('button', { name: 'Notificações' });
    expect(sinos).toHaveLength(1);
    const sino = sinos[0];
    sino.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByText(/não tem notificações/i)).toBeInTheDocument();
    expect(screen.queryByText('Preferências do Aplicativo')).not.toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(screen.queryByText(/não tem notificações/i)).not.toBeInTheDocument();
    expect(sino).toHaveFocus();
    expect(screen.getByRole('link', { name: 'Sobre Nós' })).toBeInTheDocument();
  });

  it('mostra "Sobre Nós" só na home, convivendo com sino e engrenagem', () => {
    const { unmount } = renderizar('/');
    expect(screen.getByRole('link', { name: 'Sobre Nós' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Notificações' })).toBeInTheDocument();
    unmount();

    renderizar('/veiculos');
    expect(screen.queryByRole('link', { name: 'Sobre Nós' })).not.toBeInTheDocument();
  });
});
