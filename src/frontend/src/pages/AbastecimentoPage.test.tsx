import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
  },
}));

vi.mock('../services/api/veiculosApi', () => ({
  veiculosApi: { listar: vi.fn() },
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
});
