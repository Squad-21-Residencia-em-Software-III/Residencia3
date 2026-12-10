import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AcessibilidadeProvider } from '../../contexts/AcessibilidadeContext';
import { chaveDe, PREFERENCIAS_PADRAO, salvarPreferencias } from '../../utils/preferenciasAcessibilidade';
import { SecaoAcessibilidade } from './SecaoAcessibilidade';

const sessao = vi.hoisted(() => ({ usuario: null as { id: number } | null, carregando: false }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => sessao }));

const html = document.documentElement;

function renderizar() {
  return render(
    <AcessibilidadeProvider>
      <SecaoAcessibilidade />
    </AcessibilidadeProvider>,
  );
}

beforeEach(() => {
  sessao.usuario = null;
  sessao.carregando = false;
});

afterEach(() => {
  localStorage.clear();
  html.removeAttribute('style');
  delete html.dataset.contraste;
  delete html.dataset.movimento;
  delete html.dataset.paleta;
});

describe('SecaoAcessibilidade (SCRUM-305 e SCRUM-307)', () => {
  it('agrupa as opções com rótulos que o leitor de tela anuncia', () => {
    renderizar();
    expect(screen.getByRole('region', { name: 'Acessibilidade' })).toBeInTheDocument();
    expect(within(screen.getByRole('radiogroup', { name: 'Tamanho do texto' })).getAllByRole('radio')).toHaveLength(5);
    expect(screen.getByRole('switch', { name: 'Alto contraste' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('switch', { name: 'Reduzir animações' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('combobox', { name: 'Cores para daltonismo' })).toBeInTheDocument();
  });

  it('aplica na hora e salva para a conta', async () => {
    sessao.usuario = { id: 5 };
    const user = userEvent.setup();
    renderizar();

    await user.click(within(screen.getByRole('radiogroup', { name: 'Tamanho do texto' })).getByRole('radio', { name: '150%' }));
    await user.click(screen.getByRole('switch', { name: 'Alto contraste' }));
    await user.click(screen.getByRole('switch', { name: 'Reduzir animações' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Cores para daltonismo' }), 'tritanopia');

    expect(html.style.getPropertyValue('--escala-texto')).toBe('1.5');
    expect(html.dataset).toMatchObject({ contraste: 'alto', movimento: 'reduzido', paleta: 'tritanopia' });
    expect(JSON.parse(localStorage.getItem(chaveDe(5))!).prefs).toEqual({
      escalaTexto: 1.5,
      contraste: 'alto',
      movimento: 'reduzido',
      paleta: 'tritanopia',
    });
    expect(localStorage.getItem(chaveDe(null))).toBeNull();
  });

  it('funciona só com teclado', async () => {
    const user = userEvent.setup();
    renderizar();
    const padrao = within(screen.getByRole('radiogroup', { name: 'Tamanho do texto' })).getByRole('radio', { name: '100%' });
    padrao.focus();
    await user.keyboard('{ArrowRight}');
    expect(within(screen.getByRole('radiogroup', { name: 'Tamanho do texto' })).getByRole('radio', { name: '112,5%' })).toHaveAttribute('aria-checked', 'true');
    expect(html.style.getPropertyValue('--escala-texto')).toBe('1.125');

    const switchContraste = screen.getByRole('switch', { name: 'Alto contraste' });
    switchContraste.focus();
    await user.keyboard(' ');
    expect(switchContraste).toHaveAttribute('aria-checked', 'true');
    expect(html.dataset.contraste).toBe('alto');
  });

  it('restaura tudo ao padrão e avisa o leitor de tela', async () => {
    salvarPreferencias(null, { escalaTexto: 1.25, contraste: 'alto', movimento: 'reduzido', paleta: 'protanopia' });
    const user = userEvent.setup();
    renderizar();

    await user.click(screen.getByRole('button', { name: 'Restaurar padrões' }));

    expect(html.dataset).toMatchObject({ contraste: 'padrao', movimento: 'sistema', paleta: 'padrao' });
    expect(html.style.getPropertyValue('--escala-texto')).toBe('1');
    expect(screen.getByRole('status')).toHaveTextContent('Preferências de acessibilidade restauradas.');
    expect(screen.getByRole('button', { name: 'Restaurar padrões' })).toBeDisabled();
  });

  it('trocar de conta não leva as preferências da conta anterior', async () => {
    salvarPreferencias(1, { ...PREFERENCIAS_PADRAO, paleta: 'deuteranopia' });
    sessao.usuario = { id: 1 };
    const { rerender } = renderizar();
    expect(html.dataset.paleta).toBe('deuteranopia');

    sessao.usuario = { id: 2 };
    await act(async () => {
      rerender(
        <AcessibilidadeProvider>
          <SecaoAcessibilidade />
        </AcessibilidadeProvider>,
      );
    });
    expect(html.dataset.paleta).toBe('padrao');

    sessao.usuario = null;
    await act(async () => {
      rerender(
        <AcessibilidadeProvider>
          <SecaoAcessibilidade />
        </AcessibilidadeProvider>,
      );
    });
    expect(html.dataset.paleta).toBe('padrao');
  });

  it('acompanha a mudança feita em outra aba da mesma conta', async () => {
    renderizar();
    salvarPreferencias(null, { ...PREFERENCIAS_PADRAO, contraste: 'alto' });
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: chaveDe(null) }));
    });
    expect(html.dataset.contraste).toBe('alto');
    expect(screen.getByRole('switch', { name: 'Alto contraste' })).toHaveAttribute('aria-checked', 'true');
  });

  it('restaura as preferências quando outra aba limpa o armazenamento', async () => {
    sessao.usuario = { id: 5 };
    salvarPreferencias(5, { ...PREFERENCIAS_PADRAO, contraste: 'alto' });
    renderizar();
    expect(html.dataset.contraste).toBe('alto');
    localStorage.clear();
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: null, storageArea: localStorage }));
    });
    expect(html.dataset.contraste).toBe('padrao');
  });

  it('mostra um exemplo dos status com as cores escolhidas', () => {
    renderizar();
    const exemplo = screen.getByRole('group', { name: 'Exemplo de status com as cores escolhidas' });
    expect(within(exemplo).getByText('Aprovada')).toBeInTheDocument();
    expect(within(exemplo).getByText('Recusada')).toBeInTheDocument();
  });
});
