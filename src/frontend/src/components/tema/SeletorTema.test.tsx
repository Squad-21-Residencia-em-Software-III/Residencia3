import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { SeletorTema } from './SeletorTema';
import { ATRIBUTO_TEMA_ESCURO } from '../../utils/preferenciasTema';

describe('SeletorTema', () => {
  beforeEach(() => {
    localStorage.clear();
    delete document.documentElement.dataset.theme;
    document.documentElement.style.colorScheme = '';
  });

  it('permite alternar entre claro, escuro e automático aplicando imediatamente no documento', () => {
    render(<SeletorTema />);

    const radioEscuro = screen.getByRole('radio', { name: /Escuro/i });
    const radioClaro = screen.getByRole('radio', { name: /Claro/i });
    const radioAuto = screen.getByRole('radio', { name: /Automático/i });

    expect(radioClaro).toBeChecked();

    fireEvent.click(radioEscuro);
    expect(radioEscuro).toBeChecked();
    expect(document.documentElement.dataset.theme).toBe(ATRIBUTO_TEMA_ESCURO);

    fireEvent.click(radioAuto);
    expect(radioAuto).toBeChecked();

    fireEvent.click(radioClaro);
    expect(radioClaro).toBeChecked();
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });
});
