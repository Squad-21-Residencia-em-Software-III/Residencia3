import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import VeiculosPage from './VeiculosPage';
import { veiculosApi } from '../services/api/veiculosApi';

vi.mock('../services/api/veiculosApi', () => ({
  veiculosApi: {
    listar: vi.fn(),
    criar: vi.fn(),
    atualizar: vi.fn(),
  },
}));

vi.mock('../services/api/abastecimentosApi', () => ({
  abastecimentosApi: {
    criar: vi.fn(),
    listarPorVeiculo: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock('../services/api/multasApi', () => ({
  multasApi: {
    criar: vi.fn(),
    listar: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock('../services/api/manutencoesApi', () => ({
  manutencoesApi: {
    listarPorVeiculo: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock('../services/api/motoristasApi', () => ({
  motoristasApi: {
    listar: vi.fn().mockResolvedValue([]),
    buscarMeuPerfil: vi.fn().mockResolvedValue(null),
  },
}));

const sessao = vi.hoisted(() => ({ perfil: 'GESTOR_FROTA' }));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    usuario: { id: 1, nome: 'Gestor', perfil: sessao.perfil },
    temPerfil: (...perfis: string[]) => perfis.includes(sessao.perfil),
  }),
}));

describe('VeiculosPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessao.perfil = 'GESTOR_FROTA';
    vi.mocked(veiculosApi.listar).mockResolvedValue([
      {
        id: 1,
        placa: 'BRA2E19',
        modelo: 'Ambulância UTI Móvel',
        tipo_frota: 'ADMINISTRATIVA',
        status: 'DISPONIVEL',
        capacidade_maxima: 5,
        km_atual: 45000,
      },
    ]);
  });

  it('deve listar veículos na tabela e exibir os cartões de status', async () => {
    render(
      <MemoryRouter>
        <VeiculosPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('BRA2E19')).toBeInTheDocument();
      expect(screen.getByText('Ambulância UTI Móvel')).toBeInTheDocument();
    });

    expect(screen.getByText(/Total na Frota/i)).toBeInTheDocument();
    expect(screen.getByText(/Disponíveis/i)).toBeInTheDocument();
  });

  it('restaura a busca e o status de cada frota sem cruzar os filtros', async () => {
    sessao.perfil = 'ADMINISTRADOR';
    const user = userEvent.setup();
    const busca = () => screen.getByPlaceholderText('Buscar por placa, modelo ou marca...');
    const status = () => screen.getByLabelText('Filtrar por status do veículo');
    render(<MemoryRouter><VeiculosPage /></MemoryRouter>);
    await screen.findByText('BRA2E19');

    await user.type(busca(), 'BRA2E19');
    await user.selectOptions(status(), 'DISPONIVEL');
    await user.click(screen.getByRole('tab', { name: 'SVO' }));
    expect(busca()).toHaveValue('');
    expect(status()).toHaveValue('TODOS');
    await user.type(busca(), 'Ducato');
    await user.selectOptions(status(), 'MANUTENCAO');

    await user.click(screen.getByRole('tab', { name: 'Administrativo' }));
    expect(busca()).toHaveValue('BRA2E19');
    expect(status()).toHaveValue('DISPONIVEL');
    await user.click(screen.getByRole('tab', { name: 'SVO' }));
    expect(busca()).toHaveValue('Ducato');
    expect(status()).toHaveValue('MANUTENCAO');
  });
  it('Solicitante vê só modelo, capacidade e frota, sem placa, km nem ações', async () => {
    sessao.perfil = 'SOLICITANTE';
    // A API devolve a lista reduzida para o Solicitante
    vi.mocked(veiculosApi.listar).mockResolvedValue([
      { id: 3, modelo: 'Fiat Doblò', capacidade_maxima: 7, tipo_frota: 'ADMINISTRATIVA' } as never,
    ]);

    render(
      <MemoryRouter>
        <VeiculosPage />
      </MemoryRouter>
    );

    expect(await screen.findByText('Fiat Doblò')).toBeInTheDocument();
    expect(screen.getByText('Veículos disponíveis')).toBeInTheDocument();
    expect(screen.getByText('7 lugares')).toBeInTheDocument();
    expect(screen.getByText('Administrativa')).toBeInTheDocument();
    expect(screen.queryByText(/Total na Frota/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: /Placa/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: /Km/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Novo Veículo/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Editar' })).not.toBeInTheDocument();
  });

  const duasFrotas = () =>
    vi.mocked(veiculosApi.listar).mockResolvedValue([
      { id: 1, placa: 'BRA2E19', modelo: 'Van Administrativa', tipo_frota: 'ADMINISTRATIVA', status: 'DISPONIVEL', capacidade_maxima: 5, km_atual: 1000 },
      { id: 2, placa: 'SVO1A23', modelo: 'Rabecão', tipo_frota: 'SVO', status: 'DISPONIVEL', capacidade_maxima: 4, km_atual: 2000 },
    ]);

  it('Gestor SVO abre na aba SVO, edita e cadastra só na frota SVO', async () => {
    sessao.perfil = 'GESTOR_SVO';
    duasFrotas();

    render(
      <MemoryRouter>
        <VeiculosPage />
      </MemoryRouter>
    );

    // A aba do próprio perfil vem primeiro e já aberta; a outra frota não se mistura
    expect(screen.getByRole('tab', { name: /SVO/ })).toHaveAttribute('aria-selected', 'true');
    const linhaSvo = (await screen.findByText('Rabecão')).closest('tr')!;
    expect(screen.queryByText('Van Administrativa')).not.toBeInTheDocument();
    expect(within(linhaSvo).getByRole('button', { name: 'Editar' })).toBeInTheDocument();
    expect(within(linhaSvo).getByText('2.000 km')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /Corpos/ })).toBeInTheDocument();

    // No cadastro, a frota fica fixa em SVO
    await userEvent.click(screen.getByRole('button', { name: /Novo Veículo/i }));
    const frota = await screen.findByLabelText(/Tipo de Frota/i);
    expect(frota).toHaveValue('SVO');
    expect(frota).toBeDisabled();
  });

  it('Gestor SVO na aba Administrativo vê só a consulta básica, sem km nem cadastro', async () => {
    sessao.perfil = 'GESTOR_SVO';
    duasFrotas();

    render(
      <MemoryRouter initialEntries={['/veiculos?aba=administrativo']}>
        <VeiculosPage />
      </MemoryRouter>
    );

    const linhaAdm = (await screen.findByText('Van Administrativa')).closest('tr')!;
    expect(screen.queryByText('Rabecão')).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: /Km/ })).not.toBeInTheDocument();
    expect(within(linhaAdm).queryByText(/1.000 km/)).not.toBeInTheDocument();
    expect(within(linhaAdm).queryByRole('button', { name: 'Editar' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Novo Veículo/i })).not.toBeInTheDocument();
  });

  it('Gestor de Frota permanece na frota administrativa mesmo com link SVO', async () => {
    sessao.perfil = 'GESTOR_FROTA';
    duasFrotas();

    render(
      <MemoryRouter initialEntries={['/veiculos?aba=svo']}>
        <VeiculosPage />
      </MemoryRouter>
    );

    // Abre no Administrativo, com km e edição
    const linhaAdm = (await screen.findByText('Van Administrativa')).closest('tr')!;
    expect(within(linhaAdm).getByText('1.000 km')).toBeInTheDocument();
    expect(within(linhaAdm).getByRole('button', { name: 'Editar' })).toBeInTheDocument();
    expect(screen.queryByText('Rabecão')).not.toBeInTheDocument();

    // No cadastro, a frota fica fixa na administrativa
    await userEvent.click(screen.getByRole('button', { name: /Novo Veículo/i }));
    const frota = await screen.findByLabelText(/Tipo de Frota/i);
    expect(frota).toHaveValue('ADMINISTRATIVA');
    expect(frota).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Fechar' }));

    // A URL proibida não libera a aba ou o conteúdo da frota SVO.
    expect(screen.queryByRole('tab', { name: /SVO/ })).not.toBeInTheDocument();
    expect(screen.queryByText('Rabecão')).not.toBeInTheDocument();
  });
});

describe('VeiculosPage: ordenação da tabela', () => {
  const veiculo = (id: number, placa: string, modelo: string, status: string, km: number, capacidade: number) => ({
    id,
    placa,
    modelo,
    tipo_frota: 'ADMINISTRATIVA' as const,
    status: status as 'DISPONIVEL',
    capacidade_maxima: capacidade,
    km_atual: km,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    sessao.perfil = 'GESTOR_FROTA';
    vi.mocked(veiculosApi.listar).mockResolvedValue([
      veiculo(1, 'CCC3C33', 'Spin', 'EM_USO', 30000, 7),
      veiculo(2, 'BBB2B22', 'Ducato', 'MANUTENCAO', 10000, 15),
      veiculo(3, 'DDD4D44', 'Onix', 'DISPONIVEL', 20000, 5),
      veiculo(4, 'AAA1A11', 'Gol', 'DISPONIVEL', 5000, 5),
      veiculo(5, 'EEE5E55', 'Hilux', 'RESERVADO', 40000, 5),
    ]);
  });

  const placasNaOrdem = () =>
    screen
      .getAllByRole('row')
      .slice(1)
      .map((linha) => linha.textContent?.match(/[A-Z]{3}\d[A-Z]\d{2}/)?.[0]);

  function abrir() {
    render(<MemoryRouter><VeiculosPage /></MemoryRouter>);
  }

  it('abre ordenada por status, com os disponíveis primeiro', async () => {
    abrir();
    await screen.findByText('Spin');
    expect(placasNaOrdem()).toEqual(['AAA1A11', 'DDD4D44', 'EEE5E55', 'CCC3C33', 'BBB2B22']);
    expect(screen.getByRole('columnheader', { name: /^Status/ })).toHaveAttribute('aria-sort', 'ascending');
  });

  it('alterna crescente e decrescente ao clicar no cabeçalho, sem ordenar Ações', async () => {
    const user = userEvent.setup();
    abrir();
    await screen.findByText('Spin');

    const km = screen.getByRole('button', { name: /Km Atual/ });
    await user.click(km);
    expect(placasNaOrdem()).toEqual(['AAA1A11', 'BBB2B22', 'DDD4D44', 'CCC3C33', 'EEE5E55']);
    await user.click(km);
    expect(placasNaOrdem()).toEqual(['EEE5E55', 'CCC3C33', 'DDD4D44', 'BBB2B22', 'AAA1A11']);

    await user.click(screen.getByRole('button', { name: /^Modelo/ }));
    expect(placasNaOrdem()).toEqual(['BBB2B22', 'AAA1A11', 'EEE5E55', 'DDD4D44', 'CCC3C33']);

    // Empate na capacidade: pela placa
    await user.click(screen.getByRole('button', { name: /Passageiros/ }));
    expect(placasNaOrdem()).toEqual(['AAA1A11', 'DDD4D44', 'EEE5E55', 'CCC3C33', 'BBB2B22']);

    await user.click(screen.getByRole('button', { name: /^Placa/ }));
    expect(placasNaOrdem()).toEqual(['AAA1A11', 'BBB2B22', 'CCC3C33', 'DDD4D44', 'EEE5E55']);

    expect(screen.getByRole('columnheader', { name: 'Ações' })).not.toHaveAttribute('aria-sort');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
