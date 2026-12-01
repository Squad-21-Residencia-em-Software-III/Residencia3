import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Multa } from '../types/multa';
import MultasPage from './MultasPage';

const mocks = vi.hoisted(() => ({
  listarMultas: vi.fn<() => Promise<Multa[]>>(),
  listarVeiculos: vi.fn(),
  atualizarMulta: vi.fn(),
  podeGerenciar: false,
}));

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ usuario: null }) }));
vi.mock('../utils/permissoes', () => ({
  usePermissao: () => ({
    pode: () => mocks.podeGerenciar,
    podeNaFrota: () => mocks.podeGerenciar,
  }),
}));
vi.mock('../services/api/multasApi', () => ({
  multasApi: {
    listar: () => mocks.listarMultas(),
    atualizar: (...args: unknown[]) => mocks.atualizarMulta(...args),
  },
}));
vi.mock('../services/api/veiculosApi', () => ({
  veiculosApi: { listar: () => mocks.listarVeiculos() },
}));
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

describe('Controles documentais e placa histórica na tela de Multas', () => {
  beforeEach(() => {
    mocks.podeGerenciar = false;
    mocks.listarMultas.mockReset().mockResolvedValue([]);
    mocks.listarVeiculos.mockReset().mockResolvedValue([]);
    mocks.atualizarMulta.mockReset();
  });

  it('mostra a revisão cadastral sem somá-la aos alertas de vencimento', async () => {
    render(<MultasPage />);

    expect(await screen.findByText('1 documento(s) com validade que precisa ser conferida.')).toBeVisible();
    expect(screen.getByText(/1 documento\(s\) vencido\(s\) e 0 com vencimento próximo/)).toBeVisible();
  });

  it('exibe e busca pela placa histórica distinguindo cadastro atual, legado de migração e ausência', async () => {
    mocks.listarVeiculos.mockResolvedValue([
      { id: 10, placa: 'NEW9Z99', modelo: 'Fiat Mobi', tipo_frota: 'ADMINISTRATIVA', status: 'DISPONIVEL', capacidade_maxima: 4 },
      { id: 11, placa: 'LEG1A22', modelo: 'Onix', tipo_frota: 'ADMINISTRATIVA', status: 'DISPONIVEL', capacidade_maxima: 4 },
    ]);
    mocks.listarMultas.mockResolvedValue([
      {
        id: 1,
        veiculo_id: 10,
        placa_veiculo: 'ABC1D23',
        placa_veiculo_origem: 'CADASTRO',
        orgao_autuador: 'DETRAN-SE',
        id_infracao: '00123',
        data_infracao: '2026-11-10T13:00:00.000Z',
        status_pagamento: 'PENDENTE',
        valor: 195.23,
        pontos: 5,
      },
      {
        id: 2,
        veiculo_id: 11,
        placa_veiculo: 'LEG1A22',
        placa_veiculo_origem: 'BACKFILL_LEGADO',
        orgao_autuador: 'SMTT',
        id_infracao: '00456',
        data_infracao: '2026-10-05T13:00:00.000Z',
        status_pagamento: 'PAGO',
        valor: 130.16,
        pontos: 4,
      },
      {
        id: 3,
        veiculo_id: 10,
        placa_veiculo: null,
        placa_veiculo_origem: null,
        orgao_autuador: 'PRF',
        id_infracao: '00789',
        data_infracao: '2026-09-01T13:00:00.000Z',
        status_pagamento: 'PENDENTE',
        valor: 293.47,
        pontos: 7,
      },
    ]);

    render(<MultasPage />);

    expect(await screen.findByText('ABC1D23')).toBeVisible();
    expect(screen.getAllByText('Cadastro atual: NEW9Z99')).toHaveLength(2);
    expect(screen.getByText('Placa do cadastro na migração (legado)')).toBeVisible();
    expect(screen.getByText('Sem placa histórica')).toBeVisible();

    // Busca pela placa histórica encontra somente a multa 1
    const campoBusca = screen.getByPlaceholderText('Buscar por placa, condutor, código...');
    fireEvent.change(campoBusca, { target: { value: 'ABC1D23' } });
    expect(screen.getByText('00123')).toBeVisible();
    expect(screen.queryByText('00456')).not.toBeInTheDocument();

    // Busca pela placa cadastral atual encontra as multas do veículo 10
    fireEvent.change(campoBusca, { target: { value: 'NEW9Z99' } });
    expect(screen.getByText('00123')).toBeVisible();
    expect(screen.getByText('00789')).toBeVisible();
    expect(screen.queryByText('00456')).not.toBeInTheDocument();
  });

  it('mostra a placa histórica no modal de edição e não envia placa_veiculo no PUT', async () => {
    mocks.podeGerenciar = true;
    mocks.listarVeiculos.mockResolvedValue([
      { id: 10, placa: 'NEW9Z99', modelo: 'Fiat Mobi', tipo_frota: 'ADMINISTRATIVA', status: 'DISPONIVEL', capacidade_maxima: 4 },
    ]);
    mocks.listarMultas.mockResolvedValue([
      {
        id: 1,
        veiculo_id: 10,
        placa_veiculo: 'ABC1D23',
        placa_veiculo_origem: 'CADASTRO',
        orgao_autuador: 'DETRAN-SE',
        id_infracao: '00123',
        data_infracao: '2026-11-10T13:00:00.000Z',
        status_pagamento: 'PENDENTE',
        valor: 195.23,
        pontos: 5,
      },
    ]);
    mocks.atualizarMulta.mockResolvedValue({
      id: 1,
      veiculo_id: 10,
      placa_veiculo: 'ABC1D23',
      placa_veiculo_origem: 'CADASTRO',
      status_pagamento: 'PAGO',
    });

    render(<MultasPage />);
    expect(await screen.findByText('ABC1D23')).toBeVisible();

    fireEvent.click(screen.getByTitle('Editar multa'));
    expect(
      await screen.findByText(
        /Placa histórica da multa: ABC1D23\. Permanece inalterada enquanto o veículo não mudar\. Placa cadastral atual: NEW9Z99\./
      )
    ).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Salvar alterações' }));
    await vi.waitFor(() => expect(mocks.atualizarMulta).toHaveBeenCalledTimes(1));

    const [, payload] = mocks.atualizarMulta.mock.calls[0];
    expect(payload).not.toHaveProperty('placa_veiculo');
    expect(payload).not.toHaveProperty('placa_veiculo_origem');
    expect(payload.veiculo_id).toBe(10);
  });
});
