import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Multa } from '../../types/multa';
import { ModalMulta } from './ModalMulta';

const { buscar } = vi.hoisted(() => ({ buscar: vi.fn() }));
vi.mock('../../services/api/multasApi', () => ({
  multasApi: { candidatosMotorista: buscar, historicoVinculo: async () => [], fontesConferencia: async () => [] },
}));
vi.mock('../../services/api/veiculosApi', () => ({ veiculosApi: { listar: async () => [
  { id: 1, tipo_frota: 'ADMINISTRATIVA', placa: 'AAA1A11', modelo: 'ADM' },
  { id: 2, tipo_frota: 'SVO', placa: 'AAA1A12', modelo: 'SVO' },
] } }));
vi.mock('../../services/api/motoristasApi', () => ({ motoristasApi: { listar: async () => [
  { id: 5, tipo_motorista: 'FROTA', nome: 'Condutora administrativa' },
  { id: 6, tipo_motorista: 'SVO', nome: 'Condutor SVO' },
] } }));

describe('ModalMulta e decisão de vínculo', () => {
  it('consulta o instante persistido e invalida a confirmação ao trocar o veículo', async () => {
    const multa: Multa = {
      id: 2, veiculo_id: 1, motorista_id: null, versao_vinculo: 1, valor: 100, pontos: 0,
      data_infracao: '2026-11-15T11:00:30.000Z', status_pagamento: 'PENDENTE',
    };
    const onDecidirVinculo = vi.fn();
    buscar.mockResolvedValue({ candidatos: [], avisos: [] });
    render(<ModalMulta multa={multa} onClose={vi.fn()} onSalvar={vi.fn()} onDecidirVinculo={onDecidirVinculo} />);
    await waitFor(() => expect(buscar).toHaveBeenCalledWith(1, multa.data_infracao, expect.any(AbortSignal)));

    fireEvent.click(screen.getByRole('radio', { name: /Escolher outro motorista/ }));
    expect(screen.getByRole('option', { name: 'Condutora administrativa' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Condutor SVO' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Motorista *'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText(/Motivo da decisão/), { target: { value: 'Conferência operacional' } });
    const confirmar = screen.getByRole('checkbox', { name: /confirmo esta decisão/ });
    const registrar = screen.getByRole('button', { name: 'Registrar decisão de vínculo' });
    expect(registrar).toBeDisabled();
    fireEvent.click(confirmar);
    expect(registrar).toBeEnabled();

    fireEvent.change(screen.getByLabelText('Veículo *'), { target: { value: '2' } });
    expect(registrar).toBeDisabled();
    fireEvent.click(registrar);
    expect(onDecidirVinculo).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('radio', { name: /Escolher outro motorista/ }));
    expect(screen.getByRole('option', { name: 'Condutor SVO' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Condutora administrativa' })).toBeNull();
    expect(buscar).toHaveBeenCalledTimes(1);
  });
});
