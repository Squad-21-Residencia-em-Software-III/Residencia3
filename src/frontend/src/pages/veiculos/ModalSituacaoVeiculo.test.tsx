import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../services/api/veiculosApi', () => ({
  veiculosApi: { inativar: vi.fn(), reativar: vi.fn() },
}));
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ usuario: { id: 1, perfil: 'GESTOR_FROTA' }, carregando: false }),
}));

vi.mock('./SecaoDocumentosVeiculo', () => ({ SecaoDocumentosVeiculo: () => null }));

import { veiculosApi } from '../../services/api/veiculosApi';
import { ApiError } from '../../services/api/http';
import type { Veiculo } from '../../types/veiculo';
import { ModalSituacaoVeiculo } from './ModalSituacaoVeiculo';
import { DrawerDetalhesVeiculo } from './DrawerDetalhesVeiculo';

// SCRUM-407: inativar/reativar com motivo; pendências do servidor listadas para o gestor.
const veiculo = (p: Partial<Veiculo> = {}): Veiculo => ({
  id: 3, placa: 'ABC1D23', modelo: 'Fiat Mobi', tipo_frota: 'ADMINISTRATIVA', capacidade_maxima: 4,
  lotacao_cabine: null, km_atual: 1000, status: 'DISPONIVEL', ...p,
} as Veiculo);

beforeEach(() => vi.clearAllMocks());

const motivo = () => screen.getByLabelText(/Motivo/);

describe('ModalSituacaoVeiculo', () => {
  it('inativa com o motivo e devolve o veículo atualizado', async () => {
    vi.mocked(veiculosApi.inativar).mockResolvedValue(veiculo({ status: 'INATIVO' }));
    const onConcluido = vi.fn();
    render(<ModalSituacaoVeiculo veiculo={veiculo()} onClose={vi.fn()} onConcluido={onConcluido} />);
    expect(screen.getByRole('alertdialog', { name: 'Inativar veículo ABC1D23' })).toBeTruthy();
    fireEvent.change(motivo(), { target: { value: '  Baixa por sinistro ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Inativar veículo' }));
    await waitFor(() => expect(onConcluido).toHaveBeenCalledWith(expect.objectContaining({ status: 'INATIVO' })));
    expect(veiculosApi.inativar).toHaveBeenCalledWith(3, 'Baixa por sinistro');
  });

  it('motivo curto não chama a API', async () => {
    render(<ModalSituacaoVeiculo veiculo={veiculo()} onClose={vi.fn()} onConcluido={vi.fn()} />);
    fireEvent.change(motivo(), { target: { value: 'abc' } });
    fireEvent.click(screen.getByRole('button', { name: 'Inativar veículo' }));
    expect(await screen.findByText(/pelo menos 5 caracteres/)).toBeTruthy();
    expect(veiculosApi.inativar).not.toHaveBeenCalled();
  });

  it('lista as pendências devolvidas no 409 e mantém o modal aberto', async () => {
    vi.mocked(veiculosApi.inativar).mockRejectedValue(new ApiError('tem pendências', 409, [], 'VEICULO_COM_PENDENCIAS', {
      pendencias: [
        { tipo: 'VIAGEM_ADMINISTRATIVA', id: 12, status: 'AGENDADA' },
        { tipo: 'ORDEM_SVO', id: 4, status: 'EM_DESLOCAMENTO' },
      ],
    }));
    const onConcluido = vi.fn();
    render(<ModalSituacaoVeiculo veiculo={veiculo()} onClose={vi.fn()} onConcluido={onConcluido} />);
    fireEvent.change(motivo(), { target: { value: 'Baixa por sinistro' } });
    fireEvent.click(screen.getByRole('button', { name: 'Inativar veículo' }));
    expect(await screen.findByText('Viagem administrativa #12 (agendada)')).toBeTruthy();
    expect(screen.getByText('Ordem SVO #4 (em deslocamento)')).toBeTruthy();
    expect(onConcluido).not.toHaveBeenCalled();
    expect((motivo() as HTMLTextAreaElement).value).toBe('Baixa por sinistro');
  });

  it('outros erros mostram a mensagem do servidor', async () => {
    vi.mocked(veiculosApi.inativar).mockRejectedValue(new ApiError('Você não tem permissão para alterar veículo nessa frota', 403));
    render(<ModalSituacaoVeiculo veiculo={veiculo()} onClose={vi.fn()} onConcluido={vi.fn()} />);
    fireEvent.change(motivo(), { target: { value: 'Baixa por sinistro' } });
    fireEvent.click(screen.getByRole('button', { name: 'Inativar veículo' }));
    expect(await screen.findByText(/não tem permissão/)).toBeTruthy();
  });

  it('veículo inativo abre a reativação', async () => {
    vi.mocked(veiculosApi.reativar).mockResolvedValue(veiculo({ status: 'MANUTENCAO' }));
    const onConcluido = vi.fn();
    render(<ModalSituacaoVeiculo veiculo={veiculo({ status: 'INATIVO' })} onClose={vi.fn()} onConcluido={onConcluido} />);
    expect(screen.getByRole('dialog', { name: 'Reativar veículo ABC1D23' })).toBeTruthy();
    fireEvent.change(motivo(), { target: { value: 'Retorno do reparo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reativar veículo' }));
    await waitFor(() => expect(veiculosApi.reativar).toHaveBeenCalledWith(3, 'Retorno do reparo'));
    expect(veiculosApi.inativar).not.toHaveBeenCalled();
  });
});

describe('DrawerDetalhesVeiculo: situação do veículo', () => {
  const abrir = (v: Veiculo, onAlterarSituacao?: (v: Veiculo) => void) =>
    render(<MemoryRouter><DrawerDetalhesVeiculo veiculo={v} onClose={vi.fn()} onAlterarSituacao={onAlterarSituacao} /></MemoryRouter>);

  it('mostra Inativar para quem gerencia a frota', () => {
    const onAlterar = vi.fn();
    abrir(veiculo(), onAlterar);
    fireEvent.click(screen.getByRole('button', { name: /Inativar Veículo/ }));
    expect(onAlterar).toHaveBeenCalledWith(expect.objectContaining({ id: 3 }));
  });

  it('veículo inativo: aviso, selo Inativo e botão Reativar', () => {
    abrir(veiculo({ status: 'INATIVO' }), vi.fn());
    expect(screen.getByText(/Veículo inativo: fora de circulação/)).toBeTruthy();
    expect(screen.getByText(/Manutenções continuam/)).toBeTruthy();
    expect(screen.getByText('Inativo')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Reativar Veículo/ })).toBeTruthy();
  });

  it('sem a ação (outra frota ou sem permissão) não há botão', () => {
    abrir(veiculo());
    expect(screen.queryByRole('button', { name: /Inativar Veículo/ })).toBeNull();
  });
});
