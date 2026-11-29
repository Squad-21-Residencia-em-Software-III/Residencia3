import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import MultasPage from './MultasPage';

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ usuario: null }) }));
vi.mock('../utils/permissoes', () => ({
  usePermissao: () => ({ pode: () => false, podeNaFrota: () => false }),
}));
vi.mock('../services/api/multasApi', () => ({ multasApi: { listar: async () => [] } }));
vi.mock('../services/api/veiculosApi', () => ({ veiculosApi: { listar: async () => [] } }));
vi.mock('../services/api/motoristasApi', () => ({ motoristasApi: { listar: async () => [] } }));
vi.mock('../services/api/documentosApi', () => ({
  documentosApi: {
    listarVencimentos: async () => [
      { status_vencimento: 'REVISAO_CADASTRAL', data_vencimento: null, dias_para_vencimento: null },
      { status_vencimento: 'VENCIDO', data_vencimento: '2001-01-01', dias_para_vencimento: -365 },
      { status_vencimento: 'VALIDO', data_vencimento: '2099-01-01', dias_para_vencimento: 365 },
    ],
  },
}));

describe('Controles documentais na tela de Multas', () => {
  it('mostra a revisão cadastral sem somá-la aos alertas de vencimento', async () => {
    render(<MultasPage />);

    expect(await screen.findByText('1 documento(s) com validade que precisa ser conferida.')).toBeVisible();
    expect(screen.getByText(/1 documento\(s\) vencido\(s\) e 0 com vencimento em até 30/)).toBeVisible();
  });
});
