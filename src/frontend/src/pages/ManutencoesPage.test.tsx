import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { manutencoesApi } from '../services/api/manutencoesApi';
import { veiculosApi } from '../services/api/veiculosApi';
import type { Manutencao } from '../types/manutencao';
import type { Veiculo } from '../types/veiculo';
import ManutencoesPage from './ManutencoesPage';

const authMocks = vi.hoisted(() => ({
  usuario: { id: 1, perfil: 'GESTOR_FROTA' },
  geracaoSessao: 'sessao-teste-1',
}));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => authMocks,
}));
vi.mock('../services/api/manutencoesApi', () => ({
  manutencoesApi: {
    listarPaginado: vi.fn(),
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

const paginaPadrao = (
  dados: Manutencao[] = [manutencao],
  total = dados.length,
  pagina = 1,
  resumo = {
    total_registros: total,
    custo_total: 450,
    custo_medio: 450,
    por_status: { agendada: 1, em_andamento: 0, concluida: 0 },
    por_tipo: { preventiva: 1, corretiva: 0 },
  },
) => ({
  dados,
  paginacao: { pagina, limite: 10, total, totalPaginas: Math.ceil(total / 10) },
  resumo,
});

describe('ManutencoesPage: modais de formulário, paginação e filtros no servidor', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(manutencoesApi.listarPaginado).mockResolvedValue(paginaPadrao());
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

    fireEvent.click(screen.getByRole('button', { name: 'Ações da manutenção #31' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Editar' }));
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
    fireEvent.click(screen.getByRole('button', { name: 'Ações da manutenção #31' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Excluir' }));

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

  it('envia filtros ao backend, pagina no servidor, preserva resumo global e descarta respostas obsoletas', async () => {
    const resumoGlobal = {
      total_registros: 30000,
      custo_total: 1250000,
      custo_medio: 41.67,
      por_status: { agendada: 10000, em_andamento: 15, concluida: 19985 },
      por_tipo: { preventiva: 20000, corretiva: 10000 },
    };

    vi.mocked(manutencoesApi.listarPaginado).mockResolvedValueOnce(
      paginaPadrao([manutencao], 30000, 1, resumoGlobal),
    );

    await abrirPagina();

    // Indicadores refletem o conjunto global (30.000), não apenas a página atual (1 item)
    expect(screen.getByText('30000 ordens registradas')).toBeTruthy();

    // Abre filtros e aplica filtro de tipo + status + período
    fireEvent.click(screen.getByTitle('Alternar filtros'));

    const respostaLenta = promessaControlada<ReturnType<typeof paginaPadrao>>();
    const respostaRapida = promessaControlada<ReturnType<typeof paginaPadrao>>();
    vi.mocked(manutencoesApi.listarPaginado)
      .mockReturnValueOnce(respostaLenta.promise)
      .mockReturnValueOnce(respostaRapida.promise);

    fireEvent.change(screen.getByLabelText('Filtrar por Tipo'), {
      target: { value: 'CORRETIVA' },
    });
    fireEvent.change(screen.getByLabelText('Filtrar por Status'), {
      target: { value: 'CONCLUIDA' },
    });

    const manutencaoMaisRecente: Manutencao = {
      ...manutencao,
      id: 99,
      tipo_manutencao: 'CORRETIVA',
      status: 'CONCLUIDA',
      descricao: 'Reparo recente filtrado',
    };
    const manutencaoObsoleta: Manutencao = {
      ...manutencao,
      id: 88,
      descricao: 'Resposta antiga obsoleta',
    };

    // Resposta mais recente chega primeiro; resposta antiga chega depois e deve ser descartada
    respostaRapida.resolve(paginaPadrao([manutencaoMaisRecente], 1, 1));
    expect(await screen.findByText('Reparo recente filtrado')).toBeTruthy();

    respostaLenta.resolve(paginaPadrao([manutencaoObsoleta], 1, 1));
    await waitFor(() => {
      expect(screen.queryByText('Resposta antiga obsoleta')).toBeNull();
      expect(screen.getByText('Reparo recente filtrado')).toBeTruthy();
    });

    expect(manutencoesApi.listarPaginado).toHaveBeenLastCalledWith(
      expect.objectContaining({
        pagina: 1,
        limite: 10,
        tipo_manutencao: 'CORRETIVA',
        status: 'CONCLUIDA',
      }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('exibe erro explícito e permite tentar novamente sem mostrar lista vazia falsa', async () => {
    vi.mocked(manutencoesApi.listarPaginado)
      .mockRejectedValueOnce(new Error('Serviço indisponível'))
      .mockResolvedValueOnce(paginaPadrao([manutencao], 1, 1));

    render(<ManutencoesPage />);
    expect(
      await screen.findByText(/Falha na comunicação com o servidor: Serviço indisponível/),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    expect(await screen.findByText('Revisão programada')).toBeTruthy();
  });

  it('ordena por data mais recente por padrão e envia a coluna clicada ao servidor', async () => {
    await abrirPagina();

    expect(manutencoesApi.listarPaginado).toHaveBeenLastCalledWith(
      expect.objectContaining({ pagina: 1, ordenar: 'data', direcao: 'desc' }),
      expect.anything(),
    );
    expect(screen.getByRole('columnheader', { name: /^Data/ }).getAttribute('aria-sort')).toBe(
      'descending',
    );
    expect(screen.getByRole('columnheader', { name: /^Ações/ }).getAttribute('aria-sort')).toBeNull();

    const colunas = [
      ['ID', 'codigo'],
      ['Veículo', 'veiculo'],
      ['Tipo', 'tipo'],
      ['Descrição & Oficina', 'descricao'],
      ['Custo', 'custo'],
      ['Status', 'status'],
    ] as const;
    for (const [rotulo, coluna] of colunas) {
      fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${rotulo}`) }));
      await waitFor(() =>
        expect(manutencoesApi.listarPaginado).toHaveBeenLastCalledWith(
          expect.objectContaining({ ordenar: coluna, direcao: 'asc' }),
          expect.anything(),
        ),
      );
    }

    fireEvent.click(screen.getByRole('button', { name: /^Status/ }));
    await waitFor(() =>
      expect(manutencoesApi.listarPaginado).toHaveBeenLastCalledWith(
        expect.objectContaining({ ordenar: 'status', direcao: 'desc' }),
        expect.anything(),
      ),
    );
    expect(screen.getByRole('columnheader', { name: /^Status/ }).getAttribute('aria-sort')).toBe(
      'descending',
    );
  });

  it('abre os detalhes ao clicar na linha e não abre ao usar os botões da coluna Ações', async () => {
    await abrirPagina();

    fireEvent.click(screen.getByRole('button', { name: 'Ações da manutenção #31' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Editar' }));
    expect(screen.queryByText(/Descrição do serviço/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));

    const linha = screen.getByText('Revisão programada').closest('tr')!;
    fireEvent.click(linha);
    expect(await screen.findByText(/Descrição do serviço/i)).toBeTruthy();
    expect(linha.hasAttribute('data-selecionada')).toBe(true);

    const editarNoPainel = screen.getAllByRole('button', { name: 'Editar' }).at(-1)!;
    fireEvent.click(editarNoPainel);
    expect(await screen.findByRole('heading', { name: 'Editar Manutenção #31' })).toBeTruthy();
  });
});
