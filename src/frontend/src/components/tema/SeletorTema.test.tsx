import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { BrowserRouter, Link } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TemaProvider } from '../../contexts/TemaContext';
import { Modal } from '../ui';
import { SeletorTema } from './SeletorTema';
import { ATRIBUTO_TEMA_ESCURO, chaveTemaDe, salvarTema } from '../../utils/preferenciasTema';

const auth = vi.hoisted(() => ({ usuario: null as { id: number } | null, carregando: false }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

function Tela() {
  return (
    <StrictMode>
      <BrowserRouter>
        <TemaProvider>
          <Modal isOpen title="Preferências" onClose={() => undefined}>
            <input aria-label="Rascunho" />
            <SeletorTema />
            <Link to="/acompanhar">Acompanhar</Link>
          </Modal>
        </TemaProvider>
      </BrowserRouter>
    </StrictMode>
  );
}

const radio = (name: string) => screen.getByRole('radio', { name });
const tema = () => document.documentElement.dataset.theme;
const escolher = (nome: string) => fireEvent.click(radio(nome));

describe('SeletorTema com TemaProvider', () => {
  beforeEach(() => {
    localStorage.clear();
    auth.usuario = null;
    window.history.replaceState(null, '', '/solicitar-svo');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete document.documentElement.dataset.theme;
  });

  it('persiste o visitante após navegação e remontagem, inclusive entre abas', async () => {
    const { unmount } = render(<Tela />);
    expect(radio('Claro')).toBeChecked();
    escolher('Escuro');
    await userEvent.click(screen.getByRole('link', { name: 'Acompanhar' }));
    expect(radio('Escuro')).toBeChecked();
    unmount();
    render(<Tela />);
    expect(radio('Escuro')).toBeChecked();
    act(() => {
      salvarTema(null, 'claro');
      window.dispatchEvent(new StorageEvent('storage', { key: chaveTemaDe(null) }));
    });
    expect(radio('Claro')).toBeChecked();
  });

  it('restaura a conta ao entrar e restaura a preferência pública ao sair', () => {
    salvarTema(null, 'escuro');
    const { rerender } = render(<Tela />);
    expect(radio('Escuro')).toBeChecked();
    auth.usuario = { id: 1 };
    rerender(<Tela />);
    expect(radio('Claro')).toBeChecked();
    escolher('Automático');
    auth.usuario = { id: 2 };
    rerender(<Tela />);
    expect(radio('Claro')).toBeChecked();
    escolher('Escuro');
    auth.usuario = { id: 1 };
    rerender(<Tela />);
    expect(radio('Automático')).toBeChecked();
    auth.usuario = null;
    rerender(<Tela />);
    expect(radio('Escuro')).toBeChecked();
  });

  it('segue o SO no modo automático e preserva escolha explícita, foco e campos no portal', async () => {
    const consulta = Object.assign(new EventTarget(), { matches: false });
    vi.stubGlobal('matchMedia', () => consulta);
    render(<Tela />);
    const dialogo = screen.getByRole('dialog', { name: 'Preferências' });
    expect(dialogo.closest('#root')).toBeNull();
    const campo = screen.getByRole('textbox', { name: 'Rascunho' });
    await userEvent.type(campo, 'Endereço em edição');
    escolher('Automático');
    act(() => {
      consulta.matches = true;
      consulta.dispatchEvent(new Event('change'));
    });
    expect(tema()).toBe(ATRIBUTO_TEMA_ESCURO);
    expect(campo).toHaveFocus();
    expect(campo).toHaveValue('Endereço em edição');
    escolher('Claro');
    act(() => {
      consulta.matches = false;
      consulta.dispatchEvent(new Event('change'));
      consulta.matches = true;
      consulta.dispatchEvent(new Event('change'));
    });
    expect(tema()).toBeUndefined();
    expect(radio('Claro')).toBeChecked();
  });

  it('permite escolher mesmo sem acesso ao armazenamento', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('bloqueado'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('bloqueado'); });
    render(<Tela />);
    escolher('Escuro');
    expect(radio('Escuro')).toBeChecked();
    expect(tema()).toBe(ATRIBUTO_TEMA_ESCURO);
  });
});
