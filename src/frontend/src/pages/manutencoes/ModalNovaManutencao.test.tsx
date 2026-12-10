import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { manutencoesApi } from '../../services/api/manutencoesApi';
import { veiculosApi } from '../../services/api/veiculosApi';
import type { Veiculo } from '../../types/veiculo';
import { ModalNovaManutencao } from './ModalNovaManutencao';

vi.mock('../../services/api/manutencoesApi', () => ({ manutencoesApi: { criar: vi.fn() } }));
vi.mock('../../services/api/veiculosApi', () => ({ veiculosApi: { listar: vi.fn() } }));

function promessaControlada<T>() {
  let resolve!: (valor: T) => void;
  let reject!: (erro: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const veiculos: Veiculo[] = [
  { id: 1, modelo: 'Ducato', placa: 'ABC1D23', tipo_frota: 'ADMINISTRATIVA', status: 'DISPONIVEL' } as Veiculo,
  { id: 2, modelo: 'Van SVO', placa: 'XYZ9Z87', tipo_frota: 'SVO', status: 'DISPONIVEL' } as Veiculo,
];

function abrir(filtrarVeiculo?: (veiculo: Veiculo) => boolean) {
  const onClose = vi.fn();
  const onSalvo = vi.fn();
  const view = render(
    <ModalNovaManutencao onClose={onClose} onSalvo={onSalvo} filtrarVeiculo={filtrarVeiculo} />,
  );
  return { ...view, onClose, onSalvo };
}

function preencherFormulario(veiculoId: string) {
  fireEvent.change(screen.getByLabelText('Veículo *'), { target: { value: veiculoId } });
  fireEvent.change(screen.getByLabelText(/Custo Estimado/), { target: { value: '450,00' } });
  fireEvent.change(screen.getByLabelText(/Descrição Detalhada/), { target: { value: 'Troca de óleo' } });
}

function enviarFormulario() {
  const form = document.querySelector('form');
  if (!form) throw new Error('Formulário não encontrado');
  fireEvent.submit(form);
}

describe('ModalNovaManutencao', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(veiculosApi.listar).mockResolvedValue(veiculos);
    vi.mocked(manutencoesApi.criar).mockResolvedValue({ id: 44 } as any);
  });

  it('carrega a lista uma vez, aplica filtros atualizados e revalida o veículo selecionado', async () => {
    const filtroAdministrativo = (veiculo: Veiculo) => veiculo.tipo_frota === 'ADMINISTRATIVA';
    const filtroSvo = (veiculo: Veiculo) => veiculo.tipo_frota === 'SVO';
    const view = abrir(filtroAdministrativo);

    expect(await screen.findByRole('option', { name: /ABC1D23/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /XYZ9Z87/ })).not.toBeInTheDocument();
    preencherFormulario('1');

    view.rerender(
      <ModalNovaManutencao onClose={view.onClose} onSalvo={view.onSalvo} filtrarVeiculo={filtroSvo} />,
    );
    expect(veiculosApi.listar).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('option', { name: /XYZ9Z87/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /ABC1D23/ })).not.toBeInTheDocument();

    enviarFormulario();
    expect(await screen.findByText('Veículo selecionado não está disponível para esta operação.')).toBeInTheDocument();
    expect(manutencoesApi.criar).not.toHaveBeenCalled();
  });

  it('não envia enquanto a lista de veículos está carregando', async () => {
    const carregamento = promessaControlada<Veiculo[]>();
    vi.mocked(veiculosApi.listar).mockReturnValueOnce(carregamento.promise);
    abrir();
    fireEvent.change(screen.getByLabelText(/Custo Estimado/), { target: { value: '450' } });
    fireEvent.change(screen.getByLabelText(/Descrição Detalhada/), { target: { value: 'Troca de óleo' } });

    enviarFormulario();
    expect(manutencoesApi.criar).not.toHaveBeenCalled();

    await act(async () => carregamento.resolve(veiculos));
    expect(await screen.findByRole('option', { name: /ABC1D23/ })).toBeInTheDocument();
  });

  it('bloqueia envios duplicados e envia a atualização de status do veículo', async () => {
    const salvamento = promessaControlada<any>();
    vi.mocked(manutencoesApi.criar).mockReturnValueOnce(salvamento.promise);
    const { onClose, onSalvo } = abrir();
    await screen.findByRole('option', { name: /ABC1D23/ });
    preencherFormulario('1');
    fireEvent.change(screen.getByLabelText('Status Inicial *'), { target: { value: 'EM_ANDAMENTO' } });

    act(() => {
      enviarFormulario();
      enviarFormulario();
    });

    expect(manutencoesApi.criar).toHaveBeenCalledTimes(1);
    expect(manutencoesApi.criar).toHaveBeenCalledWith(expect.objectContaining({
      veiculo_id: 1,
      custo: 450,
      descricao: 'Troca de óleo',
      status: 'EM_ANDAMENTO',
      atualizar_status_veiculo: true,
    }));
    expect(screen.getByRole('button', { name: 'Registrando...' })).toBeDisabled();

    await act(async () => salvamento.resolve({ id: 44 }));
    expect(onSalvo).toHaveBeenCalledWith({ id: 44 });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('mantém os dados após falha e permite reenviar', async () => {
    vi.mocked(manutencoesApi.criar)
      .mockRejectedValueOnce(new Error('Falha simulada'))
      .mockResolvedValueOnce({ id: 45 } as any);
    abrir();
    await screen.findByRole('option', { name: /ABC1D23/ });
    preencherFormulario('1');

    enviarFormulario();
    expect(await screen.findByText('Falha simulada')).toBeInTheDocument();
    expect(screen.getByLabelText(/Descrição Detalhada/)).toHaveValue('Troca de óleo');
    expect(screen.getByLabelText(/Custo Estimado/)).toHaveValue('450,00');

    enviarFormulario();
    await waitFor(() => expect(manutencoesApi.criar).toHaveBeenCalledTimes(2));
  });
});
