import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  abastecimentosApi,
  type PaginaAbastecimentos,
} from '../services/api/abastecimentosApi';
import { veiculosApi } from '../services/api/veiculosApi';
import { tokenStorage } from '../services/api/http';
import type { Abastecimento } from '../types/abastecimento';
import type { Veiculo } from '../types/veiculo';
import AbastecimentoPage from './AbastecimentoPage';

vi.mock('../services/api/abastecimentosApi', () => ({
  abastecimentosApi: {
    listarPaginado: vi.fn(),
    criar: vi.fn(),
    atualizar: vi.fn(),
    excluir: vi.fn(),
  },
}));

vi.mock('../services/api/veiculosApi', () => ({
  veiculosApi: { listar: vi.fn() },
}));

const sessao = vi.hoisted(() => ({ perfil: 'ADMINISTRADOR' }));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ usuario: { id: 1, nome: 'Usuário', perfil: sessao.perfil } }),
}));

vi.mock('../utils/permissoes', () => ({
  usePermissao: () => ({ pode: () => true, podeNaFrota: () => true }),
}));

vi.mock('../components/relatorios/BotaoExportarRelatorio', () => ({
  BotaoExportarRelatorio: () => null,
}));

vi.mock('./abastecimento/ModalAbastecimento', () => ({
  ModalAbastecimento: ({
    onSalvar,
    onClose,
  }: {
    onSalvar: (dados: unknown) => Promise<void>;
    onClose: () => void;
  }) => (
    <div role="dialog" aria-label="Novo Abastecimento">
      <button
        type="button"
        onClick={() =>
          void onSalvar({
            veiculo_id: 7,
            motorista_id: 3,
            data_abastecimento: '2026-06-10',
            quilometragem: 15000,
            litros: 40,
            valor_total: 250,
            posto_combustivel: 'Posto Novo',
          }).then(onClose)
        }
      >
        Confirmar cadastro mock
      </button>
    </div>
  ),
}));

const veiculo: Veiculo = {
  id: 7,
  placa: 'ABC1D23',
  modelo: 'Sprinter ADM',
  tipo_frota: 'ADMINISTRATIVA',
  capacidade_maxima: 4,
  km_atual: 12000,
  status: 'DISPONIVEL',
};

const abastecimentoBase: Abastecimento = {
  id: 101,
  veiculo_id: 7,
  motorista_id: 3,
  data_abastecimento: '2026-06-01',
  quilometragem: 12000,
  litros: 40,
  valor_total: 250,
  posto_combustivel: 'Posto Central',
  veiculo_placa: 'ABC1D23',
  veiculo_modelo: 'Sprinter ADM',
  veiculo_tipo_frota: 'ADMINISTRATIVA',
  motorista_nome: 'Carlos Silva',
};

function criarPagina(
  dados: Abastecimento[],
  pagina: number,
  total: number,
  gastoTotal = 7500000,
): PaginaAbastecimentos {
  return {
    dados,
    paginacao: {
      pagina,
      limite: 20,
      total,
      totalPaginas: Math.ceil(total / 20),
    },
    resumo: {
      total_registros: total,
      gasto_total: gastoTotal,
      volume_total_litros: 1200000,
      custo_medio_litro: 6.25,
      media_consumo_kml: 10.2,
      veiculos_com_consumo: 50,
      eficiencia_por_veiculo: [{ veiculo_id: 7, placa: 'ABC1D23', consumo_kml: 10.2 }],
      distribuicao_por_frota: {
        administrativa: { gasto: gastoTotal, percentual: 100 },
        svo: { gasto: 0, percentual: 0 },
      },
    },
  };
}

function promessaControlada<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('AbastecimentoPage: paginação, filtros e indicadores no servidor', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    sessao.perfil = 'ADMINISTRADOR';
    vi.mocked(veiculosApi.listar).mockResolvedValue([veiculo]);
    vi.mocked(abastecimentosApi.listarPaginado).mockResolvedValue(
      criarPagina([abastecimentoBase], 1, 28000),
    );
    vi.mocked(abastecimentosApi.criar).mockResolvedValue({ ...abastecimentoBase, id: 202 });
  });

  it('carrega apenas a primeira página e exibe indicadores globais (>25k) independentes da página selecionada', async () => {
    const itemPagina2: Abastecimento = {
      ...abastecimentoBase,
      id: 102,
      posto_combustivel: 'Posto Página 2',
    };
    vi.mocked(abastecimentosApi.listarPaginado)
      .mockResolvedValueOnce(criarPagina([abastecimentoBase], 1, 28000, 7500000))
      .mockResolvedValueOnce(criarPagina([itemPagina2], 2, 28000, 7500000));

    render(<AbastecimentoPage />);
    expect(await screen.findByText('Posto Central')).toBeTruthy();
    expect(screen.getByText('28.000 registros')).toBeTruthy();
    expect(screen.getByText('10,2 km/L')).toBeTruthy();

    // Avança para a página 2
    fireEvent.click(screen.getByRole('button', { name: 'Próxima página' }));
    expect(await screen.findByText('Posto Página 2')).toBeTruthy();
    expect(abastecimentosApi.listarPaginado).toHaveBeenLastCalledWith(
      expect.objectContaining({ pagina: 2, limite: 20 }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    // Resumo global permanece consistente na página 2
    expect(screen.getByText('28.000 registros')).toBeTruthy();
    expect(screen.getByText('10,2 km/L')).toBeTruthy();
  });

  it('envia filtros de veículo e período ao backend, reinicia página e descarta respostas obsoletas', async () => {
    render(<AbastecimentoPage />);
    expect(await screen.findByText('Posto Central')).toBeTruthy();

    fireEvent.click(screen.getByTitle('Alternar filtros'));

    const lenta = promessaControlada<PaginaAbastecimentos>();
    const rapida = promessaControlada<PaginaAbastecimentos>();
    vi.mocked(abastecimentosApi.listarPaginado)
      .mockReturnValueOnce(lenta.promise)
      .mockReturnValueOnce(rapida.promise);

    fireEvent.change(screen.getByLabelText('Filtrar por Veículo'), {
      target: { value: '7' },
    });
    fireEvent.change(screen.getByLabelText('Data inicial'), {
      target: { value: '2026-06-01' },
    });

    rapida.resolve(
      criarPagina(
        [{ ...abastecimentoBase, id: 301, posto_combustivel: 'Posto Filtrado Atual' }],
        1,
        1,
        250,
      ),
    );
    expect(await screen.findByText('Posto Filtrado Atual')).toBeTruthy();

    // Resposta antiga chega depois e é descartada
    lenta.resolve(
      criarPagina(
        [{ ...abastecimentoBase, id: 300, posto_combustivel: 'Posto Obsoleto' }],
        1,
        1,
        999,
      ),
    );
    await waitFor(() => {
      expect(screen.queryByText('Posto Obsoleto')).toBeNull();
      expect(screen.getByText('Posto Filtrado Atual')).toBeTruthy();
    });

    expect(abastecimentosApi.listarPaginado).toHaveBeenLastCalledWith(
      expect.objectContaining({
        pagina: 1,
        limite: 20,
        veiculo_id: 7,
        data_inicio: '2026-06-01',
      }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('atualiza os dados preservando filtros após cadastrar novo abastecimento', async () => {
    render(<AbastecimentoPage />);
    expect(await screen.findByText('Posto Central')).toBeTruthy();

    fireEvent.click(screen.getByTitle('Alternar filtros'));
    fireEvent.change(screen.getByLabelText('Filtrar por Veículo'), {
      target: { value: '7' },
    });
    await waitFor(() =>
      expect(abastecimentosApi.listarPaginado).toHaveBeenCalledWith(
        expect.objectContaining({ veiculo_id: 7 }),
        expect.anything(),
      ),
    );

    const chamadasAntes = vi.mocked(abastecimentosApi.listarPaginado).mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: /Novo Abastecimento/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar cadastro mock' }));

    await waitFor(() =>
      expect(vi.mocked(abastecimentosApi.listarPaginado).mock.calls.length).toBeGreaterThan(
        chamadasAntes,
      ),
    );
    expect(abastecimentosApi.listarPaginado).toHaveBeenLastCalledWith(
      expect.objectContaining({ veiculo_id: 7 }),
      expect.anything(),
    );
  });

  it('exibe erro real com retentativa e limpa estado ao trocar de sessão', async () => {
    vi.mocked(abastecimentosApi.listarPaginado)
      .mockRejectedValueOnce(new Error('Falha 503'))
      .mockResolvedValueOnce(criarPagina([abastecimentoBase], 1, 1, 250))
      .mockResolvedValueOnce(criarPagina([], 1, 0, 0));

    render(<AbastecimentoPage />);
    expect(await screen.findByText(/Falha na comunicação com o servidor: Falha 503/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    expect(await screen.findByText('Posto Central')).toBeTruthy();

    act(() => {
      tokenStorage.clear();
    });
    expect(await screen.findByText('Nenhum abastecimento encontrado.')).toBeTruthy();
  });

  describe('motorista (SCRUM-404: a API exige o veículo)', () => {
    it('consulta já com o veículo vinculado e não oferece "Todos os Veículos"', async () => {
      sessao.perfil = 'MOTORISTA_FROTA';
      render(<AbastecimentoPage />);

      await waitFor(() =>
        expect(abastecimentosApi.listarPaginado).toHaveBeenCalledWith(
          expect.objectContaining({ veiculo_id: veiculo.id }),
          expect.anything(),
        ),
      );
      expect(abastecimentosApi.listarPaginado).not.toHaveBeenCalledWith(
        expect.objectContaining({ veiculo_id: undefined }),
        expect.anything(),
      );
      expect(screen.queryByRole('option', { name: 'Todos os Veículos' })).not.toBeInTheDocument();
      expect(screen.queryByText(/Falha na comunicação/)).not.toBeInTheDocument();
    });

    it('sem veículo vinculado, avisa sem chamar a API', async () => {
      sessao.perfil = 'MOTORISTA_SVO';
      vi.mocked(veiculosApi.listar).mockResolvedValue([]);
      render(<AbastecimentoPage />);

      expect(await screen.findByText(/Nenhum veículo vinculado a você/)).toBeInTheDocument();
      expect(abastecimentosApi.listarPaginado).not.toHaveBeenCalled();
    });
  });

  describe('ordenação no servidor', () => {
    it('abre com os mais recentes primeiro e reenvia a ordem ao clicar no cabeçalho', async () => {
      render(<AbastecimentoPage />);
      await waitFor(() =>
        expect(abastecimentosApi.listarPaginado).toHaveBeenLastCalledWith(
          expect.objectContaining({ ordenar: 'data', direcao: 'desc', pagina: 1 }),
          expect.anything(),
        ),
      );
      expect(screen.getByRole('columnheader', { name: /^Data/ })).toHaveAttribute('aria-sort', 'descending');

      fireEvent.click(screen.getByRole('button', { name: /Valor Total/ }));
      await waitFor(() =>
        expect(abastecimentosApi.listarPaginado).toHaveBeenLastCalledWith(
          expect.objectContaining({ ordenar: 'valor_total', direcao: 'asc', pagina: 1 }),
          expect.anything(),
        ),
      );
      fireEvent.click(screen.getByRole('button', { name: /Valor Total/ }));
      await waitFor(() =>
        expect(abastecimentosApi.listarPaginado).toHaveBeenLastCalledWith(
          expect.objectContaining({ ordenar: 'valor_total', direcao: 'desc' }),
          expect.anything(),
        ),
      );
    });

    it.each([
      [/^Código/, 'codigo'],
      [/^Veículo/, 'veiculo'],
      [/^Condutor/, 'condutor'],
      [/^Volume \(L\)/, 'litros'],
      [/^Posto/, 'posto'],
    ])('o cabeçalho %s ordena por %s', async (nome, coluna) => {
      render(<AbastecimentoPage />);
      await screen.findByText('Posto Central');
      fireEvent.click(screen.getByRole('button', { name: nome }));
      await waitFor(() =>
        expect(abastecimentosApi.listarPaginado).toHaveBeenLastCalledWith(
          expect.objectContaining({ ordenar: coluna, direcao: 'asc' }),
          expect.anything(),
        ),
      );
    });
  });

  describe('painel de detalhes, edição e exclusão', () => {
    it('abre os detalhes pelo teclado no botão acessível da linha', async () => {
      const user = userEvent.setup();
      render(<AbastecimentoPage />);

      const abrir = await screen.findByRole('button', {
        name: 'Ver detalhes do abastecimento ABS-0101',
      });
      abrir.focus();
      await user.keyboard('{Enter}');

      expect(await screen.findByRole('dialog')).toBeInTheDocument();
      expect(screen.getByRole('dialog')).toHaveTextContent('Carlos Silva');
    });
    it('clicar na linha abre os detalhes; sem permissão não há Editar nem Excluir', async () => {
      render(<AbastecimentoPage />);
      fireEvent.click(await screen.findByText('Posto Central'));

      const painel = await screen.findByRole('dialog');
      expect(within(painel).getByText('ABS-0101')).toBeInTheDocument();
      expect(within(painel).getByText('Carlos Silva')).toBeInTheDocument();
      expect(within(painel).queryByRole('button', { name: /Editar/ })).not.toBeInTheDocument();
      expect(within(painel).queryByRole('button', { name: /Excluir/ })).not.toBeInTheDocument();
    });

    it('com permissão, exclui com motivo depois de confirmar', async () => {
      vi.mocked(abastecimentosApi.listarPaginado).mockResolvedValue(
        criarPagina([{ ...abastecimentoBase, pode_alterar: true }], 1, 1),
      );
      vi.mocked(abastecimentosApi.excluir).mockResolvedValue({
        id: 101, excluido: true, excluido_em: '2026-12-07T10:00:00Z', excluido_por: 1,
      });
      render(<AbastecimentoPage />);
      fireEvent.click(await screen.findByText('Posto Central'));
      const painel = await screen.findByRole('dialog');

      fireEvent.click(within(painel).getByRole('button', { name: /Excluir/ }));
      fireEvent.click(within(painel).getByRole('button', { name: 'Confirmar exclusão' }));
      expect(await within(painel).findByText(/pelo menos 5 caracteres/)).toBeInTheDocument();
      expect(abastecimentosApi.excluir).not.toHaveBeenCalled();

      fireEvent.change(within(painel).getByLabelText(/Motivo da exclusão/), {
        target: { value: 'Lançado em duplicidade' },
      });
      fireEvent.click(within(painel).getByRole('button', { name: 'Confirmar exclusão' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Excluir abastecimento' }));

      await waitFor(() => expect(abastecimentosApi.excluir).toHaveBeenCalledWith(101, 'Lançado em duplicidade'));
      expect(await screen.findByText(/ABS-0101 excluído/)).toBeInTheDocument();
    });

    it('com permissão, Editar abre o formulário e salva pelo PATCH', async () => {
      vi.mocked(abastecimentosApi.listarPaginado).mockResolvedValue(
        criarPagina([{ ...abastecimentoBase, pode_alterar: true }], 1, 1),
      );
      vi.mocked(abastecimentosApi.atualizar).mockResolvedValue(abastecimentoBase);
      render(<AbastecimentoPage />);
      fireEvent.click(await screen.findByText('Posto Central'));
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /Editar/ }));

      // O formulário (simulado) envia os dados; a página manda só o que é editável
      fireEvent.click(await screen.findByRole('button', { name: 'Confirmar cadastro mock' }));
      await waitFor(() =>
        expect(abastecimentosApi.atualizar).toHaveBeenCalledWith(101, {
          data_abastecimento: '2026-06-10',
          quilometragem: 15000,
          posto_combustivel: 'Posto Novo',
        }),
      );
      expect(abastecimentosApi.criar).not.toHaveBeenCalled();
    });
  });
});
