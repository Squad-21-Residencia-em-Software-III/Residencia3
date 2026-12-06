import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { manutencoesApi } from '../services/api/manutencoesApi';
import { veiculosApi } from '../services/api/veiculosApi';
import type { Manutencao } from '../types/manutencao';
import type { Veiculo } from '../types/veiculo';
import ManutencoesPage from './ManutencoesPage';

vi.mock('../services/api/manutencoesApi', () => ({
  manutencoesApi: {
    listarTodas: vi.fn(),
    listarPorVeiculo: vi.fn(),
    criar: vi.fn(),
    atualizar: vi.fn(),
    atualizarStatus: vi.fn(),
    excluir: vi.fn(),
  },
}));

vi.mock('../services/api/veiculosApi', () => ({
  veiculosApi: { listar: vi.fn() },
}));

vi.mock('../utils/permissoes', () => ({
  usePermissao: () => ({ pode: () => true, podeNaFrota: () => true }),
}));

vi.mock('../utils/veiculoPermitido', () => ({
  MENSAGEM_VEICULO_NAO_PERMITIDO: 'Veículo não permitido.',
  useVeiculoPermitido: (veiculos: Veiculo[], _pode: unknown, id: string) => ({
    permitidos: veiculos,
    selecaoValida: veiculos.some((veiculo) => String(veiculo.id) === id),
  }),
}));

vi.mock('../components/relatorios/BotaoExportarRelatorio', () => ({
  BotaoExportarRelatorio: () => null,
}));

const veiculo: Veiculo = {
  id: 7,
  placa: 'ABC1D23',
  modelo: 'Veículo de Teste',
  tipo_frota: 'ADMINISTRATIVA',
  capacidade_maxima: 4,
  km_atual: 12000,
  status: 'DISPONIVEL',
};

const manutencao: Manutencao = {
  id: 31,
  veiculo_id: veiculo.id,
  veiculo_placa: veiculo.placa,
  veiculo_modelo: veiculo.modelo,
  tipo_manutencao: 'PREVENTIVA',
  data_manutencao: '2026-12-01',
  descricao: 'Revisão programada',
  custo: 450,
  status: 'AGENDADA',
};

function promessaControlada<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolver, rejeitar) => {
    resolve = resolver;
    reject = rejeitar;
  });
  return { promise, resolve, reject };
}

async function abrirPagina() {
  render(<ManutencoesPage />);
  await screen.findByText('Revisão programada');
}

describe('ManutencoesPage: modais de formulário', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(manutencoesApi.listarTodas).mockResolvedValue([manutencao]);
    vi.mocked(manutencoesApi.criar).mockResolvedValue(manutencao);
    vi.mocked(manutencoesApi.atualizar).mockResolvedValue(manutencao);
    vi.mocked(manutencoesApi.atualizarStatus).mockResolvedValue(manutencao);
    vi.mocked(manutencoesApi.excluir).mockResolvedValue(undefined);
    vi.mocked(veiculosApi.listar).mockResolvedValue([veiculo]);
  });

  it('mantém os formulários abertos com Escape e permite o X quando ocioso', async () => {
    await abrirPagina();
    fireEvent.click(screen.getByRole('button', { name: 'Nova Manutenção' }));

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('heading', { name: 'Nova Manutenção' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));
    expect(screen.queryByRole('heading', { name: 'Nova Manutenção' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('heading', { name: 'Editar Manutenção #31' })).toBeTruthy();
  });

  it('protege a criação durante o envio, evita duplicidade, preserva os dados no erro e permite retry', async () => {
    const primeiraTentativa = promessaControlada<Manutencao>();
    const segundaTentativa = promessaControlada<Manutencao>();
    vi.mocked(manutencoesApi.criar)
      .mockReturnValueOnce(primeiraTentativa.promise)
      .mockReturnValueOnce(segundaTentativa.promise);
    await abrirPagina();
    fireEvent.click(screen.getByRole('button', { name: 'Nova Manutenção' }));
    fireEvent.change(screen.getByLabelText('Veículo *'), { target: { value: String(veiculo.id) } });
    fireEvent.change(screen.getByLabelText(/Custo Estimado/), { target: { value: '450,00' } });
    fireEvent.change(screen.getByLabelText(/Descrição Detalhada/), {
      target: { value: 'Troca de óleo e filtros' },
    });
    const formulario = document.querySelector('form');
    expect(formulario).not.toBeNull();

    act(() => {
      fireEvent.submit(formulario!);
      fireEvent.submit(formulario!);
    });

    expect(manutencoesApi.criar).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Registrando...' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Fechar' })).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('heading', { name: 'Nova Manutenção' })).toBeTruthy();

    primeiraTentativa.reject(new Error('Falha simulada ao registrar'));
    expect(await screen.findByText('Falha simulada ao registrar')).toBeTruthy();
    expect(screen.getByLabelText(/Descrição Detalhada/)).toHaveValue('Troca de óleo e filtros');
    expect(screen.getByLabelText(/Custo Estimado/)).toHaveValue('450,00');
    expect(screen.getByRole('button', { name: 'Registrar Manutenção' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'Registrar Manutenção' }));
    expect(manutencoesApi.criar).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: 'Registrando...' })).toBeDisabled();
    segundaTentativa.resolve(manutencao);
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Nova Manutenção' })).toBeNull(),
    );
    expect(await screen.findByText('Manutenção registrada com sucesso!')).toBeTruthy();
  });

  it('mantém a confirmação de exclusão aberta enquanto a operação estiver em andamento', async () => {
    const exclusao = promessaControlada<void>();
    vi.mocked(manutencoesApi.excluir).mockReturnValueOnce(exclusao.promise);
    await abrirPagina();
    fireEvent.click(screen.getByRole('button', { name: 'Excluir' }));

    const dialogo = screen.getByRole('alertdialog', { name: 'Excluir Registro de Manutenção' });
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Excluir' }));

    expect(manutencoesApi.excluir).toHaveBeenCalledTimes(1);
    expect(within(dialogo).getByRole('button', { name: 'Processando...' })).toBeDisabled();
    expect(within(dialogo).getByRole('button', { name: 'Fechar' })).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(
      screen.getByRole('alertdialog', { name: 'Excluir Registro de Manutenção' }),
    ).toBeTruthy();

    exclusao.resolve();
    await waitFor(() =>
      expect(
        screen.queryByRole('alertdialog', { name: 'Excluir Registro de Manutenção' }),
      ).toBeNull(),
    );
  });
});
