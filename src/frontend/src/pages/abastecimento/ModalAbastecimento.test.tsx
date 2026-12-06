import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ModalAbastecimento } from './ModalAbastecimento';
import { veiculosApi } from '../../services/api/veiculosApi';
import { motoristasApi } from '../../services/api/motoristasApi';

const mockUseAuth = vi.fn();

function preencherAbastecimento() {
  fireEvent.change(screen.getByLabelText(/Hodômetro/), { target: { value: '45200' } });
  fireEvent.change(screen.getByLabelText(/Litros/), { target: { value: '45,5' } });
  fireEvent.change(screen.getByLabelText(/Valor por Litro/), { target: { value: '6,19' } });
  fireEvent.change(screen.getByLabelText(/Posto de Combustível/), { target: { value: 'Posto Central' } });
}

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

  it('bloqueia Escape e X durante o salvamento e fecha após sucesso', async () => {
    vi.mocked(motoristasApi.buscarMeuPerfil).mockResolvedValue({ id: 5, nome: 'João Motorista' });
    let concluir!: () => void;
    const onSalvar = vi.fn(() => new Promise<void>((resolve) => { concluir = resolve; }));
    const onClose = vi.fn();
    render(<ModalAbastecimento veiculoIdInicial="1" onClose={onClose} onSalvar={onSalvar} />);
    await screen.findByText('João Motorista');
    preencherAbastecimento();

    fireEvent.click(screen.getByRole('button', { name: /Salvar Abastecimento/i }));
    await waitFor(() => expect(onSalvar).toHaveBeenCalledOnce());
    expect(screen.getByRole('button', { name: 'Fechar' })).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => concluir());
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('mantém os dados após erro e Escape, mas permite fechar explicitamente pelo X', async () => {
    vi.mocked(motoristasApi.buscarMeuPerfil).mockResolvedValue({ id: 5, nome: 'João Motorista' });
    const onClose = vi.fn();
    render(<ModalAbastecimento veiculoIdInicial="1" onClose={onClose} onSalvar={vi.fn().mockRejectedValue(new Error('Falha ao salvar'))} />);
    await screen.findByText('João Motorista');
    preencherAbastecimento();
    fireEvent.click(screen.getByRole('button', { name: /Salvar Abastecimento/i }));

    expect(await screen.findByText('Falha ao salvar')).toBeInTheDocument();
    expect(screen.getByLabelText(/Hodômetro/)).toHaveValue(45200);
    expect(screen.getByLabelText(/Posto de Combustível/)).toHaveValue('Posto Central');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Registrar Abastecimento' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});

