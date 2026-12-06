import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { Veiculo } from '../../types/veiculo';

vi.mock('../../services/api/manutencoesApi', () => ({ manutencoesApi: { listarPorVeiculo: vi.fn() } }));
vi.mock('../../services/api/veiculosApi', () => ({ veiculosApi: { listar: vi.fn(async () => []) } }));

import { manutencoesApi } from '../../services/api/manutencoesApi';
import { ModalManutencoesVeiculo } from './ModalManutencoesVeiculo';

// SCRUM-404: falha na carga não pode aparecer como "nenhuma manutenção".
const veiculo = { id: 3, placa: 'ABC1D23', modelo: 'Spin', tipo_frota: 'ADMINISTRATIVA', capacidade_maxima: 4, km_atual: 100, status: 'DISPONIVEL' } as Veiculo;

describe('ModalManutencoesVeiculo', () => {
  it('mostra a falha com retentativa e, ao repetir, a lista', async () => {
    vi.mocked(manutencoesApi.listarPorVeiculo)
      .mockRejectedValueOnce(new Error('Servidor indisponível'))
      .mockResolvedValueOnce([{ id: 1, veiculo_id: 3, tipo_manutencao: 'PREVENTIVA', data_manutencao: '2026-05-01', descricao: 'Troca de óleo', custo: 100, status: 'CONCLUIDA' }]);
    render(<ModalManutencoesVeiculo veiculo={veiculo} onClose={vi.fn()} onManutencaoSalva={vi.fn()} />);

    expect(await screen.findByText(/Não foi possível carregar as manutenções: Servidor indisponível/)).toBeTruthy();
    expect(screen.queryByText('Nenhuma manutenção registrada para este veículo.')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    expect(await screen.findByText('Troca de óleo')).toBeTruthy();
  });
});
