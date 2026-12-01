import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FiltrosMultas, Multa, ResumoMultas } from '../types/multa';
import MultasPage from './MultasPage';

const mocks = vi.hoisted(() => ({
  listarMultas: vi.fn<(filtros?: FiltrosMultas) => Promise<Multa[]>>(),
  resumo: vi.fn<(filtros?: FiltrosMultas) => Promise<ResumoMultas>>(),
  listarVeiculos: vi.fn(),
  atualizarMulta: vi.fn(),
  podeGerenciar: false,
}));

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ usuario: null }) }));
vi.mock('../utils/permissoes', () => ({
  usePermissao: () => ({
    pode: () => mocks.podeGerenciar,
    podeNaFrota: () => mocks.podeGerenciar,
  }),
}));
vi.mock('../services/api/multasApi', () => ({
  multasApi: {
    listar: (filtros?: FiltrosMultas) => mocks.listarMultas(filtros),
    resumo: (filtros?: FiltrosMultas) => mocks.resumo(filtros),
    atualizar: (...args: unknown[]) => mocks.atualizarMulta(...args),
    fontesConferencia: async () => [],
    conferencias: async () => [],
  },
}));
vi.mock('../services/api/veiculosApi', () => ({
  veiculosApi: { listar: () => mocks.listarVeiculos() },
}));
vi.mock('../services/api/motoristasApi', () => ({ motoristasApi: { listar: async () => [] } }));
vi.mock('../services/api/documentosApi', () => ({
  documentosApi: {
    listarVencimentos: async () => [
      { status_vencimento: 'REVISAO_CADASTRAL', data_vencimento: null, dias_para_vencimento: null },
      { status_vencimento: 'VENCIDO', data_vencimento: '2001-01-01', dias_para_vencimento: -365 },
      { status_vencimento: 'VALIDO', data_vencimento: '2099-01-01', dias_para_vencimento: 365 },
    ],
  },
}));

describe('Controles documentais e placa histórica na tela de Multas', () => {
  beforeEach(() => {
    mocks.podeGerenciar = false;
    mocks.listarMultas.mockReset().mockResolvedValue([]);
    mocks.resumo.mockReset().mockRejectedValue(new Error('resumo indisponível'));
    mocks.listarVeiculos.mockReset().mockResolvedValue([]);
    mocks.atualizarMulta.mockReset();
  });

  it('mostra a revisão cadastral sem somá-la aos alertas de vencimento', async () => {
    render(<MultasPage />);

    expect(await screen.findByText('1 documento(s) com validade que precisa ser conferida.')).toBeVisible();
    expect(screen.getByText(/1 documento\(s\) vencido\(s\) e 0 com vencimento próximo/)).toBeVisible();
  });

  it('exibe e busca pela placa histórica distinguindo cadastro atual, legado de migração e ausência', async () => {
    mocks.listarVeiculos.mockResolvedValue([
      { id: 10, placa: 'NEW9Z99', modelo: 'Fiat Mobi', tipo_frota: 'ADMINISTRATIVA', status: 'DISPONIVEL', capacidade_maxima: 4 },
      { id: 11, placa: 'LEG1A22', modelo: 'Onix', tipo_frota: 'ADMINISTRATIVA', status: 'DISPONIVEL', capacidade_maxima: 4 },
    ]);
    mocks.listarMultas.mockResolvedValue([
      {
        id: 1,
        veiculo_id: 10,
        placa_veiculo: 'ABC1D23',
        placa_veiculo_origem: 'CADASTRO',
        orgao_autuador: 'DETRAN-SE',
        id_infracao: '00123',
        data_infracao: '2026-11-10T13:00:00.000Z',
        status_pagamento: 'PENDENTE',
        valor: 195.23,
        pontos: 5,
      },
      {
        id: 2,
        veiculo_id: 11,
        placa_veiculo: 'LEG1A22',
        placa_veiculo_origem: 'BACKFILL_LEGADO',
        orgao_autuador: 'SMTT',
        id_infracao: '00456',
        data_infracao: '2026-10-05T13:00:00.000Z',
        status_pagamento: 'PAGO',
        valor: 130.16,
        pontos: 4,
      },
      {
        id: 3,
        veiculo_id: 10,
        placa_veiculo: null,
        placa_veiculo_origem: null,
        orgao_autuador: 'PRF',
        id_infracao: '00789',
        data_infracao: '2026-09-01T13:00:00.000Z',
        status_pagamento: 'PENDENTE',
        valor: 293.47,
        pontos: 7,
      },
    ]);

    render(<MultasPage />);

    expect(await screen.findByText('ABC1D23')).toBeVisible();
    expect(screen.getAllByText('Cadastro atual: NEW9Z99')).toHaveLength(2);
    expect(screen.getByText('Placa do cadastro na migração (legado)')).toBeVisible();
    expect(screen.getByText('Sem placa histórica')).toBeVisible();

    // Busca pela placa histórica encontra somente a multa 1
    const campoBusca = screen.getByPlaceholderText('Buscar por placa, condutor, código...');
    fireEvent.change(campoBusca, { target: { value: 'ABC1D23' } });
    expect(screen.getByText('00123')).toBeVisible();
    expect(screen.queryByText('00456')).not.toBeInTheDocument();

    // Busca pela placa cadastral atual encontra as multas do veículo 10
    fireEvent.change(campoBusca, { target: { value: 'NEW9Z99' } });
    expect(screen.getByText('00123')).toBeVisible();
    expect(screen.getByText('00789')).toBeVisible();
    expect(screen.queryByText('00456')).not.toBeInTheDocument();
  });

  it('mostra a placa histórica no modal de edição e não envia placa_veiculo no PUT', async () => {
    mocks.podeGerenciar = true;
    mocks.listarVeiculos.mockResolvedValue([
      { id: 10, placa: 'NEW9Z99', modelo: 'Fiat Mobi', tipo_frota: 'ADMINISTRATIVA', status: 'DISPONIVEL', capacidade_maxima: 4 },
    ]);
    mocks.listarMultas.mockResolvedValue([
      {
        id: 1,
        veiculo_id: 10,
        placa_veiculo: 'ABC1D23',
        placa_veiculo_origem: 'CADASTRO',
        orgao_autuador: 'DETRAN-SE',
        id_infracao: '00123',
        data_infracao: '2026-11-10T13:00:00.000Z',
        status_pagamento: 'PENDENTE',
        valor: 195.23,
        pontos: 5,
      },
    ]);
    mocks.atualizarMulta.mockResolvedValue({
      id: 1,
      veiculo_id: 10,
      placa_veiculo: 'ABC1D23',
      placa_veiculo_origem: 'CADASTRO',
      status_pagamento: 'PAGO',
    });

    render(<MultasPage />);
    expect(await screen.findByText('ABC1D23')).toBeVisible();

    fireEvent.click(screen.getByTitle('Editar multa'));
    expect(
      await screen.findByText(
        /Placa histórica da multa: ABC1D23\. Permanece inalterada enquanto o veículo não mudar\. Placa cadastral atual: NEW9Z99\./
      )
    ).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Salvar alterações' }));
    await vi.waitFor(() => expect(mocks.atualizarMulta).toHaveBeenCalledTimes(1));

    const [, payload] = mocks.atualizarMulta.mock.calls[0];
    expect(payload).not.toHaveProperty('placa_veiculo');
    expect(payload).not.toHaveProperty('placa_veiculo_origem');
    expect(payload.veiculo_id).toBe(10);
  });
});

const resumoBase = (extra: Partial<ResumoMultas> = {}): ResumoMultas => ({
  data_referencia: '2026-11-25',
  fuso: 'America/Sao_Paulo',
  dias_vencimento_proximo: 7,
  limite_listagem: 200,
  total: 250,
  total_filtrado: 250,
  pendentes: 120,
  valor_pendente: 1000.5,
  sem_condutor: 9,
  por_situacao_vencimento: { VENCIDA: 4, VENCE_HOJE: 1, PROXIMA: 2, NO_PRAZO: 3, SEM_VENCIMENTO: 110, ENCERRADA: 130 },
  por_situacao_verificacao: {
    NAO_VERIFICADA: 240, CONFERIDA_MANUALMENTE: 5, CONFERIDA_COM_DIVERGENCIA: 1,
    INCONCLUSIVA: 3, IDENTIFICACAO_ALTERADA: 1, CONFIRMADA_INTEGRACAO: 0,
  },
  por_origem_verificacao: { REGISTRO_INTERNO: 240, CONFERENCIA_MANUAL: 10, INTEGRACAO: 0 },
  ...extra,
});

describe('Acompanhamento de vencimentos e verificação na tela de Multas', () => {
  beforeEach(() => {
    mocks.podeGerenciar = false;
    mocks.listarVeiculos.mockReset().mockResolvedValue([]);
    mocks.listarMultas.mockReset().mockResolvedValue([
      {
        id: 7,
        veiculo_id: 10,
        placa_veiculo: 'ABC1D23',
        orgao_autuador: 'DER/MG',
        id_infracao: 'A777',
        data_infracao: '2026-11-10T13:00:00.000Z',
        data_vencimento: '2026-11-25',
        status_pagamento: 'PENDENTE',
        valor: 195.23,
        pontos: 5,
        situacao_vencimento: 'VENCE_HOJE',
        verificacao: {
          situacao: 'INCONCLUSIVA',
          origem: 'CONFERENCIA_MANUAL',
          versao_identificacao: 1,
          ultima_conferencia: {
            id: 3, fonte: 'DER_MG', canal: 'MANUAL', resultado: 'FONTE_INDISPONIVEL', situacao_fonte: null,
            consultado_em: '2026-11-24T13:00:00.000Z', versao_identificacao: 1,
          },
        },
      },
    ]);
    mocks.resumo.mockReset().mockResolvedValue(resumoBase());
  });

  it('mostra vencimento e verificação com rótulos próprios e indicadores do escopo completo', async () => {
    render(<MultasPage />);

    expect(await screen.findByText('Vence hoje')).toBeVisible();
    expect(screen.getByText('Conferência inconclusiva')).toBeVisible();
    expect(screen.getByText(/Fonte indisponível em 24\/11\/2026/)).toBeVisible();
    expect(screen.getByText('250')).toBeVisible();
    expect(screen.getByText('Dia de referência 25/11/2026')).toBeVisible();
  });

  it('envia os filtros de vencimento, verificação, origem e ordenação para a API', async () => {
    render(<MultasPage />);
    await screen.findByText('Vence hoje');

    fireEvent.change(screen.getByLabelText('Filtrar por vencimento'), { target: { value: 'VENCIDA' } });
    fireEvent.change(screen.getByLabelText('Filtrar por verificação'), { target: { value: 'IDENTIFICACAO_ALTERADA' } });
    fireEvent.change(screen.getByLabelText('Filtrar por origem da informação'), { target: { value: 'REGISTRO_INTERNO' } });
    fireEvent.change(screen.getByLabelText('Ordenar multas'), { target: { value: 'vencimento_asc' } });
    fireEvent.change(screen.getByLabelText('Infração a partir de'), { target: { value: '2026-11-01' } });

    await vi.waitFor(() =>
      expect(mocks.listarMultas).toHaveBeenLastCalledWith(expect.objectContaining({
        situacao_vencimento: 'VENCIDA',
        situacao_verificacao: 'IDENTIFICACAO_ALTERADA',
        origem_verificacao: 'REGISTRO_INTERNO',
        ordenar: 'vencimento_asc',
        de: '2026-11-01',
      })),
    );
    expect(mocks.resumo).toHaveBeenLastCalledWith(mocks.listarMultas.mock.lastCall![0]);
    expect(screen.getByRole('option', { name: 'Sem vencimento (legado) (110)' })).toBeInTheDocument();
  });

  it('avisa quando a listagem foi limitada em vez de apresentar contagem parcial como total', async () => {
    mocks.resumo.mockResolvedValue(resumoBase({ total_filtrado: 320 }));
    render(<MultasPage />);

    expect(await screen.findByText(/A consulta encontrou 320 multas; são exibidas as 1 primeiras/)).toBeVisible();
    expect(screen.getByText('1 exibidos de 320 (limite de 200)')).toBeVisible();
  });
});
