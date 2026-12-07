import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Veiculo } from '../../types/veiculo';

vi.mock('../../utils/permissoes', () => ({ usePermissao: () => ({ pode: () => true, podeVerDetalhesDaFrota: () => true }) }));
vi.mock('../../config/recursosBackend', () => ({ recursoAtivo: () => false }));
vi.mock('../../services/api/multasApi', () => ({ multasApi: { listar: vi.fn(async () => []) } }));
vi.mock('../../services/api/abastecimentosApi', () => ({ abastecimentosApi: { listarPorVeiculo: vi.fn(async () => []) } }));
vi.mock('../../services/api/manutencoesApi', () => ({
  manutencoesApi: {
    // Ordem da API: do mais recente para o mais antigo
    listarPorVeiculo: vi.fn(async () => [5, 4, 3, 2, 1].map((n) => ({
      id: n, veiculo_id: 3, tipo_manutencao: 'PREVENTIVA', data_manutencao: `2026-0${n}-01`, descricao: `Serviço ${n}`, custo: 10, status: 'CONCLUIDA',
    }))),
  },
}));

import { DrawerDetalhesVeiculo } from './DrawerDetalhesVeiculo';

// SCRUM-404: "Últimas manutenções" mostra as mais recentes, não as mais antigas.
const veiculo = { id: 3, placa: 'ABC1D23', modelo: 'Spin', tipo_frota: 'ADMINISTRATIVA', capacidade_maxima: 4, km_atual: 100, status: 'DISPONIVEL' } as Veiculo;

describe('DrawerDetalhesVeiculo — últimas manutenções', () => {
  it('lista as três mais recentes, da mais nova para a mais antiga', async () => {
    render(<MemoryRouter><DrawerDetalhesVeiculo veiculo={veiculo} onClose={vi.fn()} /></MemoryRouter>);
    await screen.findByText('Serviço 5');
    const textos = screen.getAllByText(/^Serviço \d$/).map((e) => e.textContent);
    expect(textos).toEqual(['Serviço 5', 'Serviço 4', 'Serviço 3']);
    expect(screen.queryByText('Serviço 1')).toBeNull();
    expect(within(document.body).getByText(/Ver todas na aba de manutenções \(5\)/)).toBeTruthy();
  });
});
