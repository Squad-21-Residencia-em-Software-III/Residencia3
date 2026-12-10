import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import HomePage from './HomePage';
import { dashboardApi } from '../services/api/dashboardApi';
import { solicitacoesApi } from '../services/api/solicitacoesApi';
import { useAuth } from '../contexts/AuthContext';
import { PERFIS } from '../types/usuario';
import type { Perfil, Usuario } from '../types/usuario';
import type { SolicitacaoViagem } from '../types/solicitacao';
import { abastecimentosApi } from '../services/api/abastecimentosApi';
import { multasApi } from '../services/api/multasApi';
import { manutencoesApi } from '../services/api/manutencoesApi';

vi.mock('../contexts/AuthContext', () => ({ useAuth: vi.fn() }));

function logarComo(perfil: Perfil, id = 1) {
  vi.mocked(useAuth).mockReturnValue({
    usuario: { id, nome: 'Ana Paula Lima', email: 'ana@exemplo.com', perfil } as Usuario,
    versaoSessao: 1,
    carregando: false,
    login: vi.fn(),
    logout: vi.fn(),
    temPerfil: (...perfis: Perfil[]) => perfis.includes(perfil),
  });
}

vi.mock('../services/api/dashboardApi', () => ({
  dashboardApi: {
    consultar: vi.fn(),
  },
}));

vi.mock('../services/api/solicitacoesApi', () => ({
  solicitacoesApi: {
    listar: vi.fn(),
    criar: vi.fn(),
  },
}));

vi.mock('../services/api/abastecimentosApi', () => ({ abastecimentosApi: { criar: vi.fn() } }));
vi.mock('../services/api/multasApi', () => ({ multasApi: { criar: vi.fn() } }));
vi.mock('../services/api/manutencoesApi', () => ({ manutencoesApi: { criar: vi.fn() } }));

vi.mock('./solicitacoes/ModalNovaSolicitacao', () => ({
  ModalNovaSolicitacao: ({ onClose, onSalvar }: any) => (
    <div role="dialog" aria-label="Nova Solicitação">
      <button onClick={() => void onSalvar({}).then(onClose)}>Salvar solicitação</button>
      <button onClick={onClose}>Fechar solicitação</button>
    </div>
  ),
}));
vi.mock('./abastecimento/ModalAbastecimento', () => ({
  ModalAbastecimento: ({ onClose, onSalvar }: any) => (
    <div role="dialog" aria-label="Registrar Abastecimento">
      <button onClick={() => void onSalvar({}).then(onClose)}>Salvar abastecimento</button>
      <button onClick={onClose}>Fechar abastecimento</button>
    </div>
  ),
}));
vi.mock('./multas/ModalMulta', () => ({
  ModalMulta: ({ onClose, onSalvar }: any) => (
    <div role="dialog" aria-label="Registrar Multa">
      <button onClick={() => void onSalvar({}).then(onClose)}>Salvar multa</button>
      <button onClick={onClose}>Fechar multa</button>
    </div>
  ),
}));
vi.mock('./manutencoes/ModalNovaManutencao', () => ({
  ModalNovaManutencao: ({ onClose, onSalvo }: any) => (
    <div role="dialog" aria-label="Registrar Manutenção">
      <button onClick={() => void manutencoesApi.criar({} as any).then((criada) => { onSalvo(criada); onClose(); })}>Salvar manutenção</button>
      <button onClick={onClose}>Fechar manutenção</button>
    </div>
  ),
}));

function aprovada(id: number, nome: string) {
  return {
    id,
    solicitante_id: 2,
    solicitante_nome: nome,
    origem: 'Sede',
    destino: `Unidade ${id}`,
    finalidade: 'Visita técnica',
    data_saida_desejada: '2026-12-10T09:00:00Z',
    status: 'APROVADA',
  } as any;
}

function mockFila(pendentes: any[], aprovadas: any[]) {
  vi.mocked(solicitacoesApi.listar).mockImplementation(async (status?: string) =>
    status === 'APROVADA' ? aprovadas : pendentes,
  );
}

function adiavel<T>() {
  let resolver!: (valor: T) => void;
  const promessa = new Promise<T>((resolve) => { resolver = resolve; });
  return { promessa, resolver };
}

function LocalAtual() {
  const local = useLocation();
  return <div data-testid="local">{local.pathname + local.search}</div>;
}

function renderComRotas() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/solicitacoes" element={<LocalAtual />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('HomePage (Central de Operações)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    logarComo(PERFIS.GESTOR_FROTA);
    vi.mocked(dashboardApi.consultar).mockResolvedValue({
      periodo: { inicio: null, fim: null },
      solicitacoes_pendentes: 3,
      viagens_em_andamento: 2,
      veiculos_disponiveis: { total: 5, administrativa: 4, svo: 1 },
      alertas: { total: 2, veiculos_em_manutencao: 1, motoristas_cnh_vencida: 1 },
    });

    mockFila([
      {
        id: 42,
        solicitante_id: 1,
        solicitante_nome: 'Carlos Enfermeiro',
        origem: 'Base Central',
        destino: 'Hospital Regional',
        finalidade: 'Transporte de insumos',
        data_saida_desejada: '2026-11-10T09:00:00Z',
        status: 'PENDENTE_APROVACAO',
      } as any,
    ], []);
  });

  it('deve renderizar os indicadores da API REST e a fila de solicitações pendentes', async () => {
    render(
      <MemoryRouter>
        <HomePage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Carlos Enfermeiro')).toBeInTheDocument();
      expect(screen.getByText('Hospital Regional')).toBeInTheDocument();
      expect(screen.getByText('Base Central')).toBeInTheDocument();
    });

    expect(screen.getByText('Solicitações pendentes')).toBeInTheDocument();
    expect(screen.getByText('Viagens em andamento')).toBeInTheDocument();
    expect(screen.getByText('Veículos no pátio')).toBeInTheDocument();
    expect(screen.getByText('Fila de Aprovação')).toBeInTheDocument();
    expect(screen.getByText('Alertas e Bloqueios')).toBeInTheDocument();
  });

  it('deve exibir "Fila limpa" quando a API retornar lista vazia de solicitações', async () => {
    vi.mocked(solicitacoesApi.listar).mockResolvedValueOnce([]);

    render(
      <MemoryRouter>
        <HomePage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Fila limpa')).toBeInTheDocument();
      expect(screen.getByText('Nenhuma solicitação aguardando despacho no momento.')).toBeInTheDocument();
    });
  });

  it('deve exibir mensagem de erro e botão de tentar novamente quando a listagem de solicitações falhar, sem exibir "Fila limpa"', async () => {
    vi.mocked(solicitacoesApi.listar).mockRejectedValueOnce(new Error('Network error'));

    render(
      <MemoryRouter>
        <HomePage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Falha na comunicação')).toBeInTheDocument();
      expect(screen.getByText('Não foi possível carregar a fila de solicitações pendentes.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Tentar novamente/i })).toBeInTheDocument();
    });

    expect(screen.queryByText('Fila limpa')).not.toBeInTheDocument();
  });

  it('recupera apenas a fila, preserva os indicadores e bloqueia uma segunda tentativa durante o carregamento', async () => {
    const retry = adiavel<SolicitacaoViagem[]>();
    let chamadasPendentes = 0;
    vi.mocked(solicitacoesApi.listar).mockImplementation(async (status?: string) => {
      if (status === 'PENDENTE_APROVACAO') {
        chamadasPendentes += 1;
        return chamadasPendentes === 1 ? Promise.reject(new Error('Network error')) : retry.promessa;
      }
      return [];
    });
    const user = userEvent.setup();
    renderComRotas();

    expect(await screen.findByText('Não foi possível carregar a fila de solicitações pendentes.')).toBeInTheDocument();
    const consultasDashboard = vi.mocked(dashboardApi.consultar).mock.calls.length;
    await user.click(screen.getByRole('button', { name: /Tentar novamente/i }));

    expect(screen.getByText('Carregando solicitações...')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Tentar novamente/i })).not.toBeInTheDocument();
    expect(vi.mocked(dashboardApi.consultar)).toHaveBeenCalledTimes(consultasDashboard);
    expect(chamadasPendentes).toBe(2);

    await act(async () => retry.resolver([{
      id: 77,
      solicitante_id: 2,
      solicitante_nome: 'Solicitante sintético',
      origem: 'Sede',
      destino: 'Unidade de teste',
      finalidade: 'Homologação',
      data_saida_desejada: '2026-12-10T09:00:00Z',
      status: 'PENDENTE_APROVACAO',
    } as SolicitacaoViagem]));

    expect(await screen.findByText('Solicitante sintético')).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
    expect(vi.mocked(dashboardApi.consultar)).toHaveBeenCalledTimes(consultasDashboard);
  });

  it('não transforma falha simultânea do dashboard e da fila em indicadores zerados', async () => {
    vi.mocked(dashboardApi.consultar).mockRejectedValueOnce(new Error('offline'));
    vi.mocked(solicitacoesApi.listar).mockRejectedValue(new Error('offline'));

    renderComRotas();

    expect(await screen.findByText('Não foi possível carregar a fila de solicitações pendentes.')).toBeInTheDocument();
    expect(screen.getAllByText('—').length).toBeGreaterThan(0);
    expect(screen.queryByText('0 pendentes')).not.toBeInTheDocument();
    expect(screen.queryByText('Fila limpa')).not.toBeInTheDocument();
  });

  it('deve exibir alerta com opção de tentar novamente quando as métricas do dashboard falharem', async () => {
    vi.mocked(dashboardApi.consultar).mockRejectedValueOnce(new Error('Falha no servidor'));

    render(
      <MemoryRouter>
        <HomePage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(
        screen.getByText('Não foi possível carregar os indicadores operacionais da frota.')
      ).toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: /Tentar novamente/i }).length).toBeGreaterThan(0);
    });
  });

  it('Solicitante não vê o painel gerencial nem consulta o dashboard', async () => {
    logarComo(PERFIS.SOLICITANTE);
    render(
      <MemoryRouter>
        <HomePage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Olá, Ana')).toBeInTheDocument();
    expect(screen.queryByText('Central de Operações da Frota')).not.toBeInTheDocument();
    expect(screen.queryByText('Solicitações pendentes')).not.toBeInTheDocument();
    expect(screen.queryByText('Fila de Aprovação')).not.toBeInTheDocument();
    expect(dashboardApi.consultar).not.toHaveBeenCalled();
    expect(solicitacoesApi.listar).not.toHaveBeenCalled();
    // Só os atalhos do perfil
    expect(screen.getByText('Nova Solicitação')).toBeInTheDocument();
    expect(screen.queryByText('Registrar Abastecimento')).not.toBeInTheDocument();
    expect(screen.queryByText('Registrar Multa')).not.toBeInTheDocument();
  });

  it('Gestor SVO vê os indicadores, mas não a fila de aprovação da frota administrativa', async () => {
    logarComo(PERFIS.GESTOR_SVO);
    render(
      <MemoryRouter>
        <HomePage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Viagens em andamento')).toBeInTheDocument();
    await waitFor(() => expect(dashboardApi.consultar).toHaveBeenCalled());
    expect(screen.queryByText('Fila de Aprovação')).not.toBeInTheDocument();
    expect(solicitacoesApi.listar).not.toHaveBeenCalled();
  });

  it('Motorista vê só os atalhos que pode usar', async () => {
    logarComo(PERFIS.MOTORISTA_FROTA);
    render(
      <MemoryRouter>
        <HomePage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Registrar Abastecimento')).toBeInTheDocument();
    expect(screen.queryByText('Registrar Multa')).not.toBeInTheDocument();
    expect(screen.queryByText('Nova Solicitação')).not.toBeInTheDocument();
    expect(screen.queryByText('Ver Agenda')).not.toBeInTheDocument();
    expect(dashboardApi.consultar).not.toHaveBeenCalled();
  });

  describe('SCRUM-318: aprovadas aguardando agendamento', () => {
    it('não mostra "Fila limpa" quando há aprovada sem viagem e oferece Agendar', async () => {
      mockFila([], [aprovada(7, 'Joana Lima')]);
      const user = userEvent.setup();
      renderComRotas();

      expect(await screen.findByText(/Aguardando agendamento \(1\)/)).toBeInTheDocument();
      expect(screen.queryByText('Fila limpa')).not.toBeInTheDocument();
      expect(screen.getByText('Nenhuma solicitação aguardando aprovação.')).toBeInTheDocument();
      expect(screen.getByText('Joana Lima')).toBeInTheDocument();
      expect(solicitacoesApi.listar).toHaveBeenCalledWith('APROVADA');

      await user.click(screen.getByRole('button', { name: 'Agendar a solicitação #7' }));
      expect(screen.getByTestId('local')).toHaveTextContent('/solicitacoes?status=aprovadas');
    });

    it('usa o total do dashboard no cartão, no singular e no plural', async () => {
      vi.mocked(dashboardApi.consultar).mockResolvedValueOnce({
        periodo: { inicio: null, fim: null },
        solicitacoes_pendentes: 0,
        solicitacoes_aguardando_agendamento: 1,
        viagens_em_andamento: 0,
        veiculos_disponiveis: { total: 0, administrativa: 0, svo: 0 },
        alertas: { total: 0, veiculos_em_manutencao: 0, motoristas_cnh_vencida: 0 },
      });
      mockFila([], [aprovada(7, 'Joana Lima')]);
      const { unmount } = renderComRotas();
      expect(await screen.findByText('1 aguardando agendamento')).toBeInTheDocument();
      unmount();

      vi.mocked(dashboardApi.consultar).mockResolvedValueOnce({
        periodo: { inicio: null, fim: null },
        solicitacoes_pendentes: 2,
        solicitacoes_aguardando_agendamento: 3,
        viagens_em_andamento: 0,
        veiculos_disponiveis: { total: 0, administrativa: 0, svo: 0 },
        alertas: { total: 0, veiculos_em_manutencao: 0, motoristas_cnh_vencida: 0 },
      });
      renderComRotas();
      expect(await screen.findByText('3 aguardando agendamento')).toBeInTheDocument();
    });

    it('sem pendentes, o cartão leva às aprovadas', async () => {
      vi.mocked(dashboardApi.consultar).mockResolvedValueOnce({
        periodo: { inicio: null, fim: null },
        solicitacoes_pendentes: 0,
        solicitacoes_aguardando_agendamento: 2,
        viagens_em_andamento: 0,
        veiculos_disponiveis: { total: 0, administrativa: 0, svo: 0 },
        alertas: { total: 0, veiculos_em_manutencao: 0, motoristas_cnh_vencida: 0 },
      });
      mockFila([], [aprovada(7, 'Joana Lima'), aprovada(8, 'Rui Costa')]);
      const user = userEvent.setup();
      renderComRotas();

      await user.click(await screen.findByText('2 aguardando agendamento'));
      expect(screen.getByTestId('local')).toHaveTextContent('/solicitacoes?status=aprovadas');
    });

    it('com mais de 4 aprovadas, mostra 4 e um atalho para ver todas', async () => {
      mockFila([], [1, 2, 3, 4, 5, 6].map((i) => aprovada(i, `Pessoa ${i}`)));
      const user = userEvent.setup();
      renderComRotas();

      expect(await screen.findByText('Pessoa 4')).toBeInTheDocument();
      expect(screen.queryByText('Pessoa 5')).not.toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: /Agendar a solicitação/ })).toHaveLength(4);
      await user.click(screen.getByRole('button', { name: 'Ver as 6 aprovadas' }));
      expect(screen.getByTestId('local')).toHaveTextContent('/solicitacoes?status=aprovadas');
    });

    it('se a lista de aprovadas falhar, mostra o erro e não "Fila limpa"', async () => {
      vi.mocked(solicitacoesApi.listar).mockImplementation(async (status?: string) => {
        if (status === 'APROVADA') throw new Error('falhou');
        return [];
      });
      renderComRotas();

      expect(await screen.findByText('Falha na comunicação')).toBeInTheDocument();
      expect(screen.queryByText('Fila limpa')).not.toBeInTheDocument();
    });

    it('Gestor SVO não consulta as aprovadas da frota administrativa', async () => {
      logarComo(PERFIS.GESTOR_SVO);
      renderComRotas();
      await waitFor(() => expect(dashboardApi.consultar).toHaveBeenCalled());
      expect(solicitacoesApi.listar).not.toHaveBeenCalledWith('APROVADA');
      expect(screen.queryByText(/aguardando agendamento/)).not.toBeInTheDocument();
    });
  });

  describe('SCRUM-400: indicadores no escopo do perfil', () => {
    const base = {
      periodo: { inicio: null, fim: null },
      viagens_em_andamento: 2,
      alertas: { total: 1, veiculos_em_manutencao: 1, motoristas_cnh_vencida: 0 },
    };

    it('Gestor SVO vê a fila de ordens SVO, não as solicitações administrativas', async () => {
      logarComo(PERFIS.GESTOR_SVO);
      vi.mocked(dashboardApi.consultar).mockResolvedValueOnce({
        ...base,
        escopo: { administrativa: false, svo: true },
        solicitacoes_pendentes: null,
        solicitacoes_aguardando_agendamento: null,
        ordens_svo_aguardando_alocacao: 5,
        viagens_em_andamento_por_frota: { administrativa: null, svo: 2 },
        veiculos_disponiveis: { total: 2, administrativa: null, svo: 2 },
      });
      renderComRotas();

      expect(await screen.findByText('Ordens SVO aguardando alocação')).toBeInTheDocument();
      expect(screen.getByText('5')).toBeInTheDocument();
      expect(screen.queryByText('Solicitações pendentes')).not.toBeInTheDocument();
      expect(screen.getAllByText('Frota SVO')).toHaveLength(2);
      expect(screen.queryByText(/Adm./)).not.toBeInTheDocument();
    });

    it('Gestor de Frota vê só a frota administrativa nos cartões', async () => {
      vi.mocked(dashboardApi.consultar).mockResolvedValueOnce({
        ...base,
        escopo: { administrativa: true, svo: false },
        solicitacoes_pendentes: 1,
        solicitacoes_aguardando_agendamento: 0,
        ordens_svo_aguardando_alocacao: null,
        viagens_em_andamento_por_frota: { administrativa: 2, svo: null },
        veiculos_disponiveis: { total: 3, administrativa: 3, svo: null },
      });
      renderComRotas();

      expect(await screen.findAllByText('Frota administrativa')).toHaveLength(2);
      expect(screen.queryByText(/SVO/)).not.toBeInTheDocument();
    });

    it('Administrador vê as duas frotas separadas', async () => {
      logarComo(PERFIS.ADMINISTRADOR);
      vi.mocked(dashboardApi.consultar).mockResolvedValueOnce({
        ...base,
        escopo: { administrativa: true, svo: true },
        solicitacoes_pendentes: 1,
        solicitacoes_aguardando_agendamento: 0,
        ordens_svo_aguardando_alocacao: 0,
        viagens_em_andamento_por_frota: { administrativa: 1, svo: 1 },
        veiculos_disponiveis: { total: 4, administrativa: 3, svo: 1 },
      });
      renderComRotas();

      expect(await screen.findByText('1 Adm. • 1 SVO')).toBeInTheDocument();
      expect(screen.getByText('3 Adm. • 1 SVO')).toBeInTheDocument();
    });

    it('com falha nos indicadores, mostra "—" e "indisponível" em vez de zero e "nenhum impedido"', async () => {
      vi.mocked(dashboardApi.consultar).mockRejectedValueOnce(new Error('offline'));
      renderComRotas();

      expect(await screen.findByText('Não foi possível carregar os indicadores operacionais da frota.')).toBeInTheDocument();
      expect(screen.getAllByText('—')).toHaveLength(3);
      expect(screen.queryByText('0')).not.toBeInTheDocument();
      expect(screen.getAllByText('Indicador indisponível')).toHaveLength(3);
      expect(screen.getAllByText('Indicador indisponível no momento.')).toHaveLength(1);
      expect(screen.queryByText('Nenhum condutor impedido pela validade cadastrada.')).not.toBeInTheDocument();
      expect(screen.queryByText('Toda a frota operacional ativa no pátio.')).not.toBeInTheDocument();
    });

    it('ao trocar de conta e falhar a consulta, descarta indicadores anteriores desatualizados', async () => {
      vi.mocked(dashboardApi.consultar).mockResolvedValueOnce({
        ...base,
        escopo: { administrativa: true, svo: false },
        solicitacoes_pendentes: 4,
        solicitacoes_aguardando_agendamento: 0,
        ordens_svo_aguardando_alocacao: null,
        viagens_em_andamento_por_frota: { administrativa: 2, svo: null },
        veiculos_disponiveis: { total: 3, administrativa: 3, svo: null },
      });
      const { rerender } = render(
        <MemoryRouter>
          <HomePage />
        </MemoryRouter>,
      );

      expect(await screen.findAllByText('Frota administrativa')).toHaveLength(2);
      expect(screen.getByText('4')).toBeInTheDocument();

      logarComo(PERFIS.GESTOR_SVO);
      vi.mocked(dashboardApi.consultar).mockRejectedValueOnce(new Error('sem associação'));
      rerender(
        <MemoryRouter>
          <HomePage />
        </MemoryRouter>,
      );

      expect(await screen.findByText('Não foi possível carregar os indicadores operacionais da frota.')).toBeInTheDocument();
      expect(screen.queryByText('4')).not.toBeInTheDocument();
      expect(screen.queryByText('Frota administrativa')).not.toBeInTheDocument();
      expect(screen.getAllByText('—')).toHaveLength(3);
    });
  });

  it('abre a análise pela fila sem recursão e exibe a solicitação correta no drawer', async () => {
    (solicitacoesApi as unknown as Record<string, unknown>).consultarDisponibilidade = vi
      .fn()
      .mockResolvedValue({ veiculos_disponiveis: [], motoristas_disponiveis: [] });
    vi.mocked(dashboardApi.consultar).mockResolvedValueOnce({
      periodo: { inicio: '2026-12-01', fim: '2026-12-31' },
      solicitacoes_pendentes: 1,
      solicitacoes_aguardando_agendamento: 0,
      viagens_em_andamento: 0,
      veiculos_disponiveis: { total: 2, administrativa: 2, svo: 0 },
      alertas: {
        total: 0,
        veiculos_em_manutencao: 0,
        motoristas_cnh_vencida: 0,
        motoristas_cnh_impedida: 0,
      },
    });
    vi.mocked(solicitacoesApi.listar).mockResolvedValueOnce([
      {
        id: 77,
        solicitante_id: 1,
        solicitante_nome: 'Maria Silva',
        origem: 'HEMOSE',
        destino: 'LACEN',
        data_saida_desejada: '2026-12-10T10:00:00Z',
        finalidade: 'Transporte',
        status: 'PENDENTE_APROVACAO',
        material_sensivel: false,
        criado_em: '2026-12-10T08:00:00Z',
      },
    ]);
    renderComRotas();

    const btnAnalisar = await screen.findByRole('button', { name: 'Analisar' });
    await userEvent.click(btnAnalisar);

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toBeInTheDocument();
    expect(dialog.textContent).toContain('Maria Silva');
  });

  it.each([
    {
      nome: 'solicitação',
      atalho: 'Nova Solicitação',
      dialogo: 'Nova Solicitação',
      botao: 'Salvar solicitação',
      api: () => vi.mocked(solicitacoesApi.criar),
      sucesso: { id: 81 },
      feedback: /#81 cadastrad/,
    },
    {
      nome: 'abastecimento',
      atalho: 'Registrar Abastecimento',
      dialogo: 'Registrar Abastecimento',
      botao: 'Salvar abastecimento',
      api: () => vi.mocked(abastecimentosApi.criar),
      sucesso: { id: 82 },
      feedback: /ABS-0082/,
    },
    {
      nome: 'multa',
      atalho: 'Registrar Multa',
      dialogo: 'Registrar Multa',
      botao: 'Salvar multa',
      api: () => vi.mocked(multasApi.criar),
      sucesso: { id: 83 },
      feedback: /Multa #83/,
    },
    {
      nome: 'manutenção',
      atalho: 'Nova Manutenção',
      dialogo: 'Registrar Manutenção',
      botao: 'Salvar manutenção',
      api: () => vi.mocked(manutencoesApi.criar),
      sucesso: { id: 84 },
      feedback: /Manutenção #84/,
    },
  ])('descarta o fechamento tardio do modal de $nome após troca de sessão e reabertura', async ({ atalho, dialogo, botao, api, sucesso, feedback }) => {
    const pendente = adiavel<any>();
    api().mockReturnValue(pendente.promessa);
    const user = userEvent.setup();
    const tela = renderComRotas();

    await user.click(await screen.findByRole('button', { name: atalho }));
    await user.click(screen.getByRole('button', { name: botao }));
    await waitFor(() => expect(api()).toHaveBeenCalledTimes(1));

    logarComo(PERFIS.GESTOR_FROTA, 2);
    tela.rerender(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/solicitacoes" element={<LocalAtual />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await user.click(await screen.findByRole('button', { name: atalho }));
    expect(await screen.findByRole('dialog', { name: dialogo })).toBeInTheDocument();
    await act(async () => pendente.resolver(sucesso));

    expect(screen.getByRole('dialog', { name: dialogo })).toBeInTheDocument();
    expect(screen.queryByText(feedback)).not.toBeInTheDocument();
  });

  it.each([
    { nome: 'solicitação', atalho: 'Nova Solicitação', dialogo: 'Nova Solicitação', botao: 'Salvar solicitação', api: () => vi.mocked(solicitacoesApi.criar), sucesso: { id: 91 }, feedback: /#91 cadastrada/ },
    { nome: 'abastecimento', atalho: 'Registrar Abastecimento', dialogo: 'Registrar Abastecimento', botao: 'Salvar abastecimento', api: () => vi.mocked(abastecimentosApi.criar), sucesso: { id: 92 }, feedback: /ABS-0092/ },
    { nome: 'multa', atalho: 'Registrar Multa', dialogo: 'Registrar Multa', botao: 'Salvar multa', api: () => vi.mocked(multasApi.criar), sucesso: { id: 93 }, feedback: /Multa #93/ },
    { nome: 'manutenção', atalho: 'Nova Manutenção', dialogo: 'Registrar Manutenção', botao: 'Salvar manutenção', api: () => vi.mocked(manutencoesApi.criar), sucesso: { id: 94 }, feedback: /Manutenção #94/ },
  ])('invalida a operação de $nome quando a mesma conta perde a capacidade', async ({ atalho, dialogo, botao, api, sucesso, feedback }) => {
    const pendente = adiavel<any>();
    api().mockReturnValue(pendente.promessa);
    const user = userEvent.setup();
    const tela = renderComRotas();

    await user.click(await screen.findByRole('button', { name: atalho }));
    await user.click(screen.getByRole('button', { name: botao }));
    await waitFor(() => expect(api()).toHaveBeenCalledTimes(1));

    logarComo(PERFIS.SOLICITANTE, 1);
    tela.rerender(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/solicitacoes" element={<LocalAtual />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.queryByRole('dialog', { name: dialogo })).not.toBeInTheDocument());
    await act(async () => pendente.resolver(sucesso));

    expect(screen.queryByRole('dialog', { name: dialogo })).not.toBeInTheDocument();
    expect(screen.queryByText(feedback)).not.toBeInTheDocument();
  });

  it.each([
    { nome: 'solicitação', atalho: 'Nova Solicitação', dialogo: 'Nova Solicitação', botao: 'Salvar solicitação', fechar: 'Fechar solicitação', api: () => vi.mocked(solicitacoesApi.criar), sucesso: { id: 101 }, feedback: /#101 cadastrada/ },
    { nome: 'abastecimento', atalho: 'Registrar Abastecimento', dialogo: 'Registrar Abastecimento', botao: 'Salvar abastecimento', fechar: 'Fechar abastecimento', api: () => vi.mocked(abastecimentosApi.criar), sucesso: { id: 102 }, feedback: /ABS-0102/ },
    { nome: 'multa', atalho: 'Registrar Multa', dialogo: 'Registrar Multa', botao: 'Salvar multa', fechar: 'Fechar multa', api: () => vi.mocked(multasApi.criar), sucesso: { id: 103 }, feedback: /Multa #103/ },
    { nome: 'manutenção', atalho: 'Nova Manutenção', dialogo: 'Registrar Manutenção', botao: 'Salvar manutenção', fechar: 'Fechar manutenção', api: () => vi.mocked(manutencoesApi.criar), sucesso: { id: 104 }, feedback: /Manutenção #104/ },
  ])('preserva a mutação concluída de $nome sem fechar a nova abertura da mesma sessão', async ({ atalho, dialogo, botao, fechar, api, sucesso, feedback }) => {
    const pendente = adiavel<any>();
    api().mockReturnValue(pendente.promessa);
    const user = userEvent.setup();
    renderComRotas();

    await user.click(await screen.findByRole('button', { name: atalho }));
    await user.click(screen.getByRole('button', { name: botao }));
    await user.click(screen.getByRole('button', { name: fechar }));
    await user.click(await screen.findByRole('button', { name: atalho }));
    expect(await screen.findByRole('dialog', { name: dialogo })).toBeInTheDocument();

    await act(async () => pendente.resolver(sucesso));

    expect(screen.getByRole('dialog', { name: dialogo })).toBeInTheDocument();
    expect(await screen.findByText(feedback)).toBeInTheDocument();
  });
});

