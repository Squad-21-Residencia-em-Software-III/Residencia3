import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { ModalAbastecimento } from './ModalAbastecimento';
import { veiculosApi } from '../../services/api/veiculosApi';
import { motoristasApi } from '../../services/api/motoristasApi';

const mockUseAuth = vi.fn();

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
}));

vi.mock('../../services/api/veiculosApi', () => ({
  veiculosApi: {
    listar: vi.fn(),
  },
}));

vi.mock('../../services/api/motoristasApi', () => ({
  motoristasApi: {
    listar: vi.fn(),
    buscarMeuPerfil: vi.fn(),
  },
}));

describe('ModalAbastecimento', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseAuth.mockReturnValue({
      usuario: { id: 99, nome: 'João Motorista', perfil: 'MOTORISTA_FROTA' },
      temPerfil: (p: string) => p === 'MOTORISTA_FROTA',
    });

    vi.mocked(veiculosApi.listar).mockResolvedValue([
      {
        id: 1,
        placa: 'ABC-1234',
        modelo: 'Van Ambulância',
        tipo_frota: 'ADMINISTRATIVA',
        status: 'DISPONIVEL',
        capacidade_maxima: 5,
        km_atual: 40000,
      },
    ]);
  });

  it('deve associar o motorista real quando buscarMeuPerfil retorna com sucesso', async () => {
    vi.mocked(motoristasApi.buscarMeuPerfil).mockResolvedValue({
      id: 5, nome: 'João Motorista', });

    render(<ModalAbastecimento onClose={vi.fn()} onSalvar={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('João Motorista')).toBeInTheDocument();
    });

    const submitBtn = screen.getByRole('button', { name: /Salvar Abastecimento/i });
    expect(submitBtn).not.toBeDisabled();
    expect(
      screen.queryByText(/Seu usuário não possui um registro de motorista ativo vinculado no sistema/i)
    ).not.toBeInTheDocument();
  });

  it('deve exibir mensagem de bloqueio e desabilitar envio se buscarMeuPerfil falhar ou não encontrar registro', async () => {
    vi.mocked(motoristasApi.buscarMeuPerfil).mockRejectedValue(new Error('Perfil de motorista não encontrado'));

    render(<ModalAbastecimento onClose={vi.fn()} onSalvar={vi.fn()} />);

    await waitFor(() => {
      expect(
        screen.getByText(
          /Seu usuário não possui um registro de motorista ativo vinculado no sistema. O cadastro de abastecimento está bloqueado./i
        )
      ).toBeInTheDocument();
    });

    const submitBtn = screen.getByRole('button', { name: /Salvar Abastecimento/i });
    expect(submitBtn).toBeDisabled();
  });

  it('bloqueia fechamento e duplicidade durante o registro, preserva dados no erro e permite nova tentativa', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    let rejeitarPrimeiroEnvio: ((erro: Error) => void) | undefined;
    const onSalvar = vi.fn()
      .mockImplementationOnce(() => new Promise<void>((_resolve, reject) => {
        rejeitarPrimeiroEnvio = reject;
      }))
      .mockResolvedValueOnce(undefined);
    vi.mocked(motoristasApi.buscarMeuPerfil).mockResolvedValue({ id: 5, nome: 'João Motorista' });

    render(<ModalAbastecimento onClose={onClose} onSalvar={onSalvar} />);
    await waitFor(() => expect(screen.getByText('João Motorista')).toBeInTheDocument());
    await user.selectOptions(screen.getByLabelText(/Veículo/), '1');
    await user.type(screen.getByLabelText(/Hodômetro/), '45200');
    await user.type(screen.getByLabelText(/Litros/), '45,5');
    await user.type(screen.getByLabelText(/Valor por Litro/), '6,19');
    await user.type(screen.getByLabelText(/Posto de Combustível/), 'Posto BR');

    const salvar = screen.getByRole('button', { name: /Salvar Abastecimento/i });
    await user.click(salvar);
    const fechar = screen.getByRole('button', { name: 'Fechar' });
    expect(fechar).toBeDisabled();
    expect(salvar).toBeDisabled();

    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('dialog').parentElement!);
    fireEvent.submit(screen.getByRole('dialog').querySelector('form')!);
    expect(onClose).not.toHaveBeenCalled();
    expect(onSalvar).toHaveBeenCalledOnce();

    await act(async () => rejeitarPrimeiroEnvio?.(new Error('Falha temporária.')));
    expect(await screen.findByText('Falha temporária.')).toBeInTheDocument();
    expect(screen.getByLabelText(/Hodômetro/)).toHaveValue(45200);
    expect(screen.getByLabelText(/Litros/)).toHaveValue('45,5');
    expect(screen.getByLabelText(/Valor por Litro/)).toHaveValue('6,19');
    expect(screen.getByLabelText(/Posto de Combustível/)).toHaveValue('Posto BR');
    expect(fechar).toBeEnabled();
    expect(salvar).toBeEnabled();

    await user.click(salvar);
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(onSalvar).toHaveBeenCalledTimes(2);
    expect(onSalvar).toHaveBeenLastCalledWith(expect.objectContaining({
      veiculo_id: 1,
      motorista_id: 5,
      quilometragem: 45200,
      litros: 45.5,
      valor_total: 281.65,
      posto_combustivel: 'Posto BR',
    }));
  });
});

