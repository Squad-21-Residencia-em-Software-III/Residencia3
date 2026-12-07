import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { ModalAbastecimento, paraDataDoCampo, parseDecimal } from './ModalAbastecimento';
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

describe('paraDataDoCampo', () => {
  it.each(['UTC', 'America/Maceio'])('preserva a data civil em %s, sem deslocar por fuso', (fuso) => {
    const fusoOriginal = process.env.TZ;
    process.env.TZ = fuso;
    try {
      expect(paraDataDoCampo('2026-12-07T00:00:00.000Z')).toBe('2026-12-07');
      expect(paraDataDoCampo('2026-02-30')).toBe('');
    } finally {
      if (fusoOriginal === undefined) delete process.env.TZ;
      else process.env.TZ = fusoOriginal;
    }
  });
});
describe('parseDecimal', () => {
  it.each([
    ['45,50', 2, 45.5],
    ['6.193', 3, 6.193],
    ['45.501', 2, Number.NaN],
    ['1e2', 2, Number.NaN],
  ])('valida precisão decimal para %s com até %s casas', (texto, casas, esperado) => {
    const valor = parseDecimal(texto as string, casas as number);
    if (Number.isNaN(esperado)) expect(Number.isNaN(valor)).toBe(true);
    else expect(valor).toBe(esperado);
  });
});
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

  it('bloqueia fechamento e duplicidade, preserva dados no erro e permite nova tentativa', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    let rejeitarPrimeiroEnvio: ((erro: Error) => void) | undefined;
    const onSalvar = vi.fn()
      .mockImplementationOnce(() => new Promise<void>((_resolve, reject) => {
        rejeitarPrimeiroEnvio = reject;
      }))
      .mockResolvedValueOnce(undefined);
    vi.mocked(motoristasApi.buscarMeuPerfil).mockResolvedValue({ id: 5, nome: 'João Motorista' });

    render(<ModalAbastecimento veiculoIdInicial="1" onClose={onClose} onSalvar={onSalvar} />);
    await screen.findByText('João Motorista');
    preencherAbastecimento();

    const salvar = screen.getByRole('button', { name: /Salvar Abastecimento/i });
    await user.click(salvar);
    const fechar = screen.getByRole('button', { name: 'Fechar' });
    expect(fechar).toBeDisabled();
    expect(salvar).toBeDisabled();

    await user.keyboard('{Escape}');
    const fundo = screen.getByRole('dialog').parentElement!;
    await user.click(fundo);
    await user.pointer({ keys: '[TouchA]', target: fundo });
    fireEvent.submit(screen.getByRole('dialog').querySelector('form')!);
    expect(onClose).not.toHaveBeenCalled();
    expect(onSalvar).toHaveBeenCalledOnce();

    await act(async () => rejeitarPrimeiroEnvio?.(new Error('Falha ao salvar')));
    expect(await screen.findByText('Falha ao salvar')).toBeInTheDocument();
    expect(screen.getByLabelText(/Hodômetro/)).toHaveValue(45200);
    expect(screen.getByLabelText(/Litros/)).toHaveValue('45,5');
    expect(screen.getByLabelText(/Valor por Litro/)).toHaveValue('6,19');
    expect(screen.getByLabelText(/Posto de Combustível/)).toHaveValue('Posto Central');
    await user.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Registrar Abastecimento' })).toBeInTheDocument();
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
      posto_combustivel: 'Posto Central',
    }));
  });

  it('bloqueia Escape após erro e permite fechar explicitamente pelo X', async () => {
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


describe('ModalAbastecimento: escopos RBAC por frota', () => {
  const cap = (codigo: string, operacao: 'ADM' | 'SVO', alcance: string) => ({
    codigo, modulo: 'abastecimentos', operacao, alcance, reservada: false,
  });
  const usuarioRbac = (capacidades: ReturnType<typeof cap>[]) => ({
    usuario: { id: 99, nome: 'Operador', perfil: 'PERSONALIZADO' },
    autorizacao: { capacidades, condicionadas: [], operacoes: ['ADM', 'SVO'] },
  });
  const veiculo = (id: number, tipo_frota: 'ADMINISTRATIVA' | 'SVO') => ({
    id, placa: `V-${id}`, modelo: 'Van', tipo_frota, status: 'DISPONIVEL', capacidade_maxima: 4, km_atual: 0,
  });
  const registro = {
    id: 9, veiculo_id: 2, motorista_id: 3, motorista_nome: 'Carlos Original', data_abastecimento: '2026-12-01',
    quilometragem: 1000, litros: 30, valor_total: 180, preco_por_litro: 6, posto_combustivel: 'Posto',
    veiculo_placa: 'V-2', veiculo_tipo_frota: 'SVO' as const,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(veiculosApi.listar).mockResolvedValue([veiculo(1, 'ADMINISTRATIVA'), veiculo(2, 'SVO')] as never);
    vi.mocked(motoristasApi.listar).mockResolvedValue([
      { id: 7, nome: 'Condutor ADM', tipo_motorista: 'FROTA' },
      { id: 8, nome: 'Condutor SVO', tipo_motorista: 'SVO' },
    ] as never);
    vi.mocked(motoristasApi.buscarMeuPerfil).mockResolvedValue({ id: 5, nome: 'Operador' });
  });

  it('classe gerencial em ADM e vinculada em SVO muda o comportamento ao trocar a frota', async () => {
    mockUseAuth.mockReturnValue(usuarioRbac([
      cap('abastecimentos.criar', 'ADM', 'OPERACAO'),
      cap('abastecimentos.criar', 'SVO', 'VINCULADO'),
    ]));
    const onSalvar = vi.fn().mockResolvedValue(undefined);
    render(<ModalAbastecimento veiculoIdInicial="1" onClose={vi.fn()} onSalvar={onSalvar} />);

    const motorista = await screen.findByLabelText(/Motorista \*/);
    await waitFor(() => expect(motorista).toHaveValue('7'));

    fireEvent.change(screen.getByLabelText(/Veículo \*/), { target: { value: '2' } });
    await waitFor(() => expect(screen.queryByLabelText(/Motorista \*/)).not.toBeInTheDocument());

    preencherAbastecimento();
    fireEvent.click(screen.getByRole('button', { name: /Salvar Abastecimento/i }));
    await waitFor(() => expect(onSalvar).toHaveBeenCalledWith(expect.objectContaining({ veiculo_id: 2, motorista_id: 5 })));
  });

  it('edição vinculada reaproveita o registro: sem consultas auxiliares e preserva o condutor original', async () => {
    mockUseAuth.mockReturnValue(usuarioRbac([cap('abastecimentos.editar', 'SVO', 'VINCULADO')]));
    const onSalvar = vi.fn().mockResolvedValue(undefined);
    render(<ModalAbastecimento abastecimento={registro as never} onClose={vi.fn()} onSalvar={onSalvar} />);

    expect(screen.getByText('Carlos Original')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Salvar alterações/i }));
    await waitFor(() => expect(onSalvar).toHaveBeenCalledWith(expect.objectContaining({ veiculo_id: 2, motorista_id: 3 })));
    expect(veiculosApi.listar).not.toHaveBeenCalled();
    expect(motoristasApi.listar).not.toHaveBeenCalled();
    expect(motoristasApi.buscarMeuPerfil).not.toHaveBeenCalled();
  });

  it('edição gerencial segue autorizada mesmo se a lista de motoristas for negada (403)', async () => {
    mockUseAuth.mockReturnValue(usuarioRbac([cap('abastecimentos.editar', 'SVO', 'OPERACAO')]));
    vi.mocked(motoristasApi.listar).mockRejectedValue(new Error('403'));
    const onSalvar = vi.fn().mockResolvedValue(undefined);
    render(<ModalAbastecimento abastecimento={registro as never} onClose={vi.fn()} onSalvar={onSalvar} />);

    fireEvent.click(screen.getByRole('button', { name: /Salvar alterações/i }));
    await waitFor(() => expect(onSalvar).toHaveBeenCalledWith(expect.objectContaining({ motorista_id: 3 })));
    expect(screen.queryByText(/Falha ao carregar/)).not.toBeInTheDocument();
  });

  it('sem a capacidade da operação o formulário bloqueia o envio', async () => {
    mockUseAuth.mockReturnValue(usuarioRbac([cap('abastecimentos.editar', 'ADM', 'OPERACAO')]));
    render(<ModalAbastecimento abastecimento={registro as never} onClose={vi.fn()} onSalvar={vi.fn()} />);
    expect(screen.getByRole('button', { name: /Salvar alterações/i })).toBeDisabled();
  });
});
