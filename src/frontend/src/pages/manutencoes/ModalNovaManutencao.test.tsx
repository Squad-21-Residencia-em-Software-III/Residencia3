import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { manutencoesApi } from '../../services/api/manutencoesApi';
import { veiculosApi } from '../../services/api/veiculosApi';
import type { Veiculo } from '../../types/veiculo';
import { ModalNovaManutencao } from './ModalNovaManutencao';

vi.mock('../../services/api/veiculosApi', () => ({ veiculosApi: { listar: vi.fn() } }));
vi.mock('../../services/api/manutencoesApi', () => ({ manutencoesApi: { criar: vi.fn() } }));

const veiculoAdm = { id: 1, modelo: 'Spin', placa: 'ABC1D23', tipo_frota: 'ADMINISTRATIVA', status: 'DISPONIVEL' } as Veiculo;
const veiculoSvo = { id: 2, modelo: 'Van', placa: 'DEF4G56', tipo_frota: 'SVO', status: 'DISPONIVEL' } as Veiculo;
const listar = vi.mocked(veiculosApi.listar);
const criar = vi.mocked(manutencoesApi.criar);
const onClose = vi.fn();
const onSalvo = vi.fn();

function desenhar(filtrarVeiculo: (veiculo: Veiculo) => boolean = () => true) {
  return render(
    <ModalNovaManutencao onClose={onClose} onSalvo={onSalvo} filtrarVeiculo={filtrarVeiculo} />,
  );
}

function preencherFormulario(veiculo = '1', status = 'CONCLUIDA') {
  fireEvent.change(screen.getByLabelText('Veículo *'), { target: { value: veiculo } });
  fireEvent.change(screen.getByLabelText('Custo Estimado / Real (R$) *'), { target: { value: '250,50' } });
  fireEvent.change(screen.getByLabelText('Descrição Detalhada do Serviço *'), { target: { value: 'Troca de óleo' } });
  fireEvent.change(screen.getByLabelText('Status Inicial *'), { target: { value: status } });
}

function enviar() {
  fireEvent.submit(screen.getByRole('button', { name: /Registrar Manutenção|Registrando/ }).closest('form')!);
}

describe('ModalNovaManutencao', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listar.mockResolvedValue([veiculoAdm, veiculoSvo]);
    criar.mockResolvedValue({ id: 12 } as Awaited<ReturnType<typeof manutencoesApi.criar>>);
  });

  it('não refaz a consulta de veículos em renderizações não relacionadas mesmo com filtro recriado', async () => {
    const view = desenhar((v) => v.tipo_frota === 'ADMINISTRATIVA');
    await screen.findByRole('option', { name: /ABC1D23/ });
    for (let i = 0; i < 3; i += 1) {
      view.rerender(
        <ModalNovaManutencao onClose={onClose} onSalvo={onSalvo} filtrarVeiculo={(v) => v.tipo_frota === 'ADMINISTRATIVA'} />,
      );
    }
    expect(listar).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('option', { name: /ABC1D23/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /DEF4G56/ })).not.toBeInTheDocument();
  });

  it('recalcula a elegibilidade com o escopo atual e bloqueia submissão do veículo anteriormente selecionado', async () => {
    const view = desenhar((v) => v.tipo_frota === 'ADMINISTRATIVA');
    await screen.findByRole('option', { name: /ABC1D23/ });
    preencherFormulario('1');
    view.rerender(
      <ModalNovaManutencao onClose={onClose} onSalvo={onSalvo} filtrarVeiculo={(v) => v.tipo_frota === 'SVO'} />,
    );

    expect(screen.queryByRole('option', { name: /ABC1D23/ })).not.toBeInTheDocument();
    enviar();
    expect(await screen.findByText('Veículo selecionado não está disponível para esta operação.')).toBeInTheDocument();
    expect(criar).not.toHaveBeenCalled();
  });

  it('não submete enquanto a consulta inicial dos veículos está pendente', async () => {
    let resolver!: (lista: Veiculo[]) => void;
    listar.mockReturnValue(new Promise((resolve) => { resolver = resolve; }));
    desenhar();
    preencherFormulario();
    enviar();
    expect(criar).not.toHaveBeenCalled();
    resolver([veiculoAdm]);
  });

  it('trava duplo envio e mantém a flag de atualização do status do veículo', async () => {
    let resolver!: (manutencao: Awaited<ReturnType<typeof manutencoesApi.criar>>) => void;
    criar.mockReturnValue(new Promise((resolve) => { resolver = resolve; }));
    desenhar();
    await screen.findByRole('option', { name: /ABC1D23/ });
    preencherFormulario('1', 'EM_ANDAMENTO');
    enviar();
    enviar();

    await waitFor(() => expect(criar).toHaveBeenCalledTimes(1));
    expect(criar).toHaveBeenCalledWith(expect.objectContaining({
      veiculo_id: 1,
      status: 'EM_ANDAMENTO',
      atualizar_status_veiculo: true,
    }));
    resolver({ id: 13 } as Awaited<ReturnType<typeof manutencoesApi.criar>>);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('apresenta erros de criação e mantém o modal aberto para correção', async () => {
    criar.mockRejectedValue(new Error('Falha ao registrar manutenção'));
    desenhar();
    await screen.findByRole('option', { name: /ABC1D23/ });
    preencherFormulario();
    enviar();

    expect(await screen.findByText('Falha ao registrar manutenção')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});
