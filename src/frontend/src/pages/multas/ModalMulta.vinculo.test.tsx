import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Multa } from '../../types/multa';
import { ApiError } from '../../services/api/http';
import { ModalMulta } from './ModalMulta';

const { buscar, buscarPorId } = vi.hoisted(() => ({ buscar: vi.fn(), buscarPorId: vi.fn() }));
vi.mock('../../services/api/multasApi', () => ({
  multasApi: { candidatosMotorista: buscar, buscarPorId, historicoVinculo: async () => [], fontesConferencia: async () => [] },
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
  beforeEach(() => {
    buscar.mockReset();
    buscarPorId.mockReset();
  });

  it('consulta o instante persistido e invalida a confirmação ao trocar o veículo', async () => {
    const multa: Multa = {
      id: 2, veiculo_id: 1, motorista_id: null, versao_vinculo: 1, valor: 100, pontos: 0,
      data_infracao: '2026-11-15T11:00:30.000Z', status_pagamento: 'PENDENTE',
      precisao_data_infracao: 'INSTANTE',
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

  it('não sugere por data legada sem precisão de horário', async () => {
    const multa: Multa = {
      id: 3, veiculo_id: 1, motorista_id: null, versao_vinculo: 1, valor: 100, pontos: 0,
      data_infracao: '2026-11-15T00:00:00.000Z', status_pagamento: 'PENDENTE',
      precisao_data_infracao: 'LEGADO_DESCONHECIDO',
    };
    render(<ModalMulta multa={multa} onClose={vi.fn()} onSalvar={vi.fn()} />);

    expect(screen.getByLabelText('Data da infração *')).toHaveValue('2026-11-14');
    expect(screen.getByText(/Horário não informado ou não determinável/)).toHaveAttribute('role', 'status');
    expect(buscar).not.toHaveBeenCalled();
  });

  it('começa sem inventar horário e aceita meia-noite informada explicitamente', async () => {
    render(<ModalMulta onClose={vi.fn()} onSalvar={vi.fn()} />);
    const data = screen.getByLabelText('Data da infração *');
    const horario = screen.getByLabelText('Horário (se conhecido)');
    const dia = (data as HTMLInputElement).value;
    expect(dia).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(horario).toHaveValue('');
    fireEvent.change(horario, { target: { value: '00:00' } });
    expect(await screen.findByLabelText('Data e hora da infração *')).toHaveValue(`${dia}T00:00`);
    fireEvent.click(screen.getByRole('button', { name: 'Não sei informar o horário' }));
    expect(screen.getByLabelText('Data da infração *')).toHaveValue(dia);
  });

  it('recupera o estado persistido após falha de comunicação e exige nova decisão', async () => {
    const multa: Multa = {
      id: 4, veiculo_id: 1, motorista_id: null, versao_vinculo: 1, valor: 100, pontos: 0,
      data_infracao: '2026-11-15T11:00:30.000Z', status_pagamento: 'PENDENTE',
      precisao_data_infracao: 'INSTANTE',
    };
    const onDecidirVinculo = vi.fn().mockRejectedValue(new ApiError('conexão interrompida', 0));
    buscar.mockResolvedValue({ candidatos: [], avisos: [] });
    buscarPorId.mockResolvedValue({ ...multa, motorista_id: 5, versao_vinculo: 2 });
    render(<ModalMulta multa={multa} onClose={vi.fn()} onSalvar={vi.fn()} onDecidirVinculo={onDecidirVinculo} />);

    fireEvent.click(screen.getByRole('radio', { name: /Escolher outro motorista/ }));
    await screen.findByRole('option', { name: 'Condutora administrativa' });
    fireEvent.change(screen.getByLabelText('Motorista *'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText(/Motivo da decisão/), { target: { value: 'Conferência humana' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /confirmo esta decisão/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Registrar decisão de vínculo' }));

    await waitFor(() => expect(buscarPorId).toHaveBeenCalledWith(4));
    expect(await screen.findByText(/Estado persistido atualizado/)).toBeInTheDocument();
    expect(onDecidirVinculo).toHaveBeenCalledTimes(1);
  });

  it('não inicia uma segunda releitura enquanto a primeira segue pendente', async () => {
    const multa: Multa = {
      id: 8, veiculo_id: 1, motorista_id: null, versao_vinculo: 1, valor: 100, pontos: 0,
      data_infracao: '2026-11-15T11:00:30.000Z', status_pagamento: 'PENDENTE',
      precisao_data_infracao: 'INSTANTE',
    };
    const onDecidirVinculo = vi.fn().mockRejectedValue(new ApiError('resultado incerto', 500));
    buscar.mockResolvedValue({ candidatos: [], avisos: [] });
    buscarPorId.mockReturnValue(new Promise(() => {}));
    render(<ModalMulta multa={multa} onClose={vi.fn()} onSalvar={vi.fn()} onDecidirVinculo={onDecidirVinculo} />);

    fireEvent.click(screen.getByRole('radio', { name: /Escolher outro motorista/ }));
    fireEvent.change(await screen.findByLabelText('Motorista *'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText(/Motivo da decisão/), { target: { value: 'Conferência humana' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /confirmo esta decisão/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Registrar decisão de vínculo' }));

    const consultar = await screen.findByRole('button', { name: 'Tentar consultar estado salvo novamente' });
    await waitFor(() => expect(buscarPorId).toHaveBeenCalledTimes(1));
    expect(consultar).toBeDisabled();
  });
});
