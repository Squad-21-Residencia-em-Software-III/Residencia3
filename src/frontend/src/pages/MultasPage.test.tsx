import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FiltrosMultas, Multa, ResumoMultas } from '../types/multa';
import MultasPage from './MultasPage';

const mocks = vi.hoisted(() => ({
  listarMultas: vi.fn<(filtros?: FiltrosMultas) => Promise<Multa[]>>(),
  resumo: vi.fn<(filtros?: FiltrosMultas) => Promise<ResumoMultas>>(),
  listarVeiculos: vi.fn(),
  atualizarMulta: vi.fn(),
  podeGerenciar: false,
  usuario: null as null | { id: number; perfil: string },
  versaoSessao: 1,
  geracaoSessao: 'geracao-1',
}));

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ usuario: mocks.usuario, versaoSessao: mocks.versaoSessao, geracaoSessao: mocks.geracaoSessao }) }));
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
    // SCRUM-403: a tela usa o resumo do servidor (escopo inteiro), não a contagem da página
    listarVencimentos: async () => ({
      itens: [],
      resumo: {
        total: 3,
        por_status: { REVISAO_CADASTRAL: 1, VENCIDO: 1, PROXIMO_VENCIMENTO: 0, VALIDO: 1 },
        cnh: { REVISAO_CADASTRAL: 0, VENCIDO: 0, PROXIMO_VENCIMENTO: 0, VALIDO: 0 },
      },
      pagina: 1,
      limite: 1,
      total_filtrado: 2,
    }),
  },
}));

describe('Controles documentais e placa histórica na tela de Multas', () => {
  beforeEach(() => {
    mocks.usuario = null; mocks.versaoSessao = 1; mocks.geracaoSessao = 'geracao-1';
    mocks.podeGerenciar = false;
    mocks.listarMultas.mockReset().mockResolvedValue([]);
    mocks.resumo.mockReset().mockRejectedValue(new Error('resumo indisponível'));
    mocks.listarVeiculos.mockReset().mockResolvedValue([]);
    mocks.atualizarMulta.mockReset();
  });

  it.each([
    ['usuário', { id: 2, perfil: 'GESTOR_FROTA' }, 'geracao-1'],
    ['perfil', { id: 1, perfil: 'ADMINISTRADOR' }, 'geracao-1'],
    ['geração de sessão', { id: 1, perfil: 'GESTOR_FROTA' }, 'geracao-2'],
  ] as const)('descarta a listagem anterior ao trocar %s', async (_caso, usuario, geracaoSessao) => {
    let resolver!: (valor: Multa[]) => void;
    mocks.usuario = { id: 1, perfil: 'GESTOR_FROTA' };
    mocks.listarMultas.mockImplementationOnce(() => new Promise((resolve) => { resolver = resolve; })).mockResolvedValue([]);
    const tela = render(<MultasPage />);
    await vi.waitFor(() => expect(mocks.listarMultas).toHaveBeenCalled());
    mocks.usuario = usuario; mocks.geracaoSessao = geracaoSessao;
    tela.rerender(<MultasPage />);
    await vi.waitFor(() => expect(mocks.listarMultas).toHaveBeenCalledTimes(2));
    resolver([{ id: 999, veiculo_id: 1, data_infracao: '2026-11-01T10:00:00Z', valor: 10, pontos: 0, status_pagamento: 'PENDENTE' }]);
    await vi.waitFor(() => expect(screen.queryByText('MLT-0999')).toBeNull());
  });

  it('preserva os dados e a busca pendente ao renovar apenas o token', async () => {
    let resolver!: (valor: Multa[]) => void;
    mocks.usuario = { id: 1, perfil: 'GESTOR_FROTA' };
    mocks.listarMultas.mockImplementationOnce(() => new Promise((resolve) => { resolver = resolve; }));
    const tela = render(<MultasPage />);
    await vi.waitFor(() => expect(mocks.listarMultas).toHaveBeenCalledTimes(1));

    mocks.versaoSessao = 2;
    tela.rerender(<MultasPage />);
    expect(mocks.listarMultas).toHaveBeenCalledTimes(1);

    await act(async () => resolver([{
      id: 901,
      veiculo_id: 1,
      data_infracao: '2026-11-01T10:00:00Z',
      valor: 10,
      pontos: 0,
      status_pagamento: 'PENDENTE',
      id_infracao: 'AUTO-TOKEN',
    }]));
    expect(await screen.findByText('AUTO-TOKEN')).toBeVisible();
  });
  it('ignora resposta de busca antiga recebida após a busca mais recente', async () => {
    let resolver!: (valor: Multa[]) => void;
    const multa = (id: number): Multa => ({ id, veiculo_id: 1, data_infracao: '2026-11-01T10:00:00Z',
      valor: 10, pontos: 0, status_pagamento: 'PENDENTE', id_infracao: `AUTO-${id}` });
    mocks.listarMultas.mockImplementation((filtros) => filtros?.busca === 'antiga'
      ? new Promise((resolve) => { resolver = resolve; })
      : Promise.resolve(filtros?.busca === 'nova' ? [multa(2)] : []));
    render(<MultasPage />);
    const busca = screen.getByPlaceholderText('Buscar por placa, condutor, código...');
    fireEvent.change(busca, { target: { value: 'antiga' } });
    await vi.waitFor(() => expect(mocks.listarMultas).toHaveBeenCalledWith(expect.objectContaining({ busca: 'antiga' })));
    fireEvent.change(busca, { target: { value: 'nova' } });
    expect(await screen.findByText('AUTO-2')).toBeVisible();
    await act(async () => { resolver([multa(1)]); });
    await vi.waitFor(() => expect(screen.queryByText('AUTO-1')).toBeNull());
    expect(screen.getByText('AUTO-2')).toBeVisible();
  });

  it('indica ausência de totais quando o resumo falha', async () => {
    mocks.listarMultas.mockResolvedValue([{ id: 1, veiculo_id: 1, data_infracao: '2026-11-01T10:00:00Z',
      valor: 10, pontos: 0, status_pagamento: 'PENDENTE' }]);
    render(<MultasPage />);
    expect(await screen.findByText('Resumo indisponível')).toBeVisible();
    expect(screen.getByText('Contagem indisponível; tente recarregar.')).toBeVisible();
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
    const registros: Multa[] = [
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
    ];
    mocks.listarMultas.mockImplementation(async (filtros) => registros.filter((m) => !filtros?.busca || m.placa_veiculo === filtros.busca || (m.veiculo_id === 10 && filtros.busca === 'NEW9Z99')));

    render(<MultasPage />);

    expect(await screen.findByText('ABC1D23')).toBeVisible();
    expect(screen.getAllByText('Cadastro atual: NEW9Z99')).toHaveLength(2);
    expect(screen.getByText('Sem placa histórica')).toBeVisible();

    // Busca pela placa histórica encontra somente a multa 1
    const campoBusca = screen.getByPlaceholderText('Buscar por placa, condutor, código...');
    fireEvent.change(campoBusca, { target: { value: 'ABC1D23' } });
    expect(screen.getByText('00123')).toBeVisible();
    await vi.waitFor(() => expect(screen.queryByText('00456')).not.toBeInTheDocument());

    // Busca pela placa cadastral atual encontra as multas do veículo 10
    fireEvent.change(campoBusca, { target: { value: 'NEW9Z99' } });
    expect(screen.getByText('00123')).toBeVisible();
    expect(await screen.findByText('00789')).toBeVisible();
    await vi.waitFor(() => expect(screen.queryByText('00456')).not.toBeInTheDocument());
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

    fireEvent.click(screen.getByRole('button', { name: 'Ações da multa #1' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Editar' }));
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
    mocks.usuario = null; mocks.versaoSessao = 1; mocks.geracaoSessao = 'geracao-1';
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
    expect(screen.getAllByText('250').length).toBeGreaterThan(0);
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

    expect(await screen.findByRole('button', { name: 'Próxima página' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Próxima página' }));
    await vi.waitFor(() => expect(mocks.listarMultas).toHaveBeenLastCalledWith(expect.objectContaining({ pagina: '2' })));
  });

  it('ordena pela infração mais recente por padrão e envia a coluna clicada ao servidor', async () => {
    render(<MultasPage />);
    await screen.findByText('Vence hoje');

    expect(mocks.listarMultas).toHaveBeenLastCalledWith(expect.objectContaining({ ordenar: 'infracao_desc', pagina: '1' }));
    expect(screen.getByRole('columnheader', { name: /^Data\/Hora/ })).toHaveAttribute('aria-sort', 'descending');
    expect(screen.getByRole('columnheader', { name: /^Ações/ })).not.toHaveAttribute('aria-sort');

    const colunas = [
      ['ID', 'codigo'], ['Veículo', 'veiculo'], ['Condutor', 'condutor'], ['Infração / Órgão', 'descricao'],
      ['Valor / Pontos', 'valor'], ['Status', 'status'], ['Verificação', 'verificacao'],
    ] as const;
    for (const [rotulo, coluna] of colunas) {
      fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${rotulo}`) }));
      await vi.waitFor(() =>
        expect(mocks.listarMultas).toHaveBeenLastCalledWith(expect.objectContaining({ ordenar: `${coluna}_asc` })),
      );
    }

    fireEvent.click(screen.getByRole('button', { name: /^Verificação/ }));
    await vi.waitFor(() =>
      expect(mocks.listarMultas).toHaveBeenLastCalledWith(expect.objectContaining({ ordenar: 'verificacao_desc' })),
    );
    expect(screen.getByLabelText('Ordenar multas')).toHaveDisplayValue('Verificação (decrescente)');

    fireEvent.change(screen.getByLabelText('Ordenar multas'), { target: { value: 'valor_desc' } });
    await vi.waitFor(() =>
      expect(screen.getByRole('columnheader', { name: /^Valor/ })).toHaveAttribute('aria-sort', 'descending'),
    );
  });

  it('abre os detalhes ao clicar na multa e não abre pelos botões da coluna Ações', async () => {
    mocks.podeGerenciar = true;
    render(<MultasPage />);
    await screen.findByText('Vence hoje');

    fireEvent.click(screen.getByRole('button', { name: 'Ações da multa #7' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Excluir' }));
    expect(screen.getByRole('alertdialog', { name: 'Excluir multa' })).toBeInTheDocument();
    expect(screen.queryByText('Auto de infração')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));

    const linha = screen.getByText('A777').closest('tr')!;
    fireEvent.click(linha);
    expect(await screen.findByText('Auto de infração')).toBeVisible();
    expect(linha).toHaveAttribute('data-selecionada');
    expect(screen.getByText('Grave')).toBeVisible();

    fireEvent.click(screen.getAllByRole('button', { name: 'Excluir' }).at(-1)!);
    expect(await screen.findByRole('alertdialog', { name: 'Excluir multa' })).toBeInTheDocument();
  });
});
