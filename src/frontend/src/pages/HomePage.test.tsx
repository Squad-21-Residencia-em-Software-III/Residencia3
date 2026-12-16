import { act, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import HomePage from './HomePage';
import { dashboardApi } from '../services/api/dashboardApi';
import { solicitacoesApi } from '../services/api/solicitacoesApi';
import { abastecimentosApi } from '../services/api/abastecimentosApi';
import { multasApi } from '../services/api/multasApi';
import { manutencoesApi } from '../services/api/manutencoesApi';
import { viagensApi } from '../services/api/viagensApi';
import { useAuth } from '../contexts/AuthContext';
import { PERFIS } from '../types/usuario';
import type { Perfil, Usuario } from '../types/usuario';
import type { AutorizacaoCapacidade, AutorizacaoEfetiva, OperacaoRBAC } from '../types/classesAcesso';
import type { SolicitacaoViagem } from '../types/solicitacao';

vi.mock('../contexts/AuthContext', () => ({ useAuth: vi.fn() }));
vi.mock('../services/api/viagensApi', () => ({
  viagensApi: {
    listarOrdensPendentesSvo: vi.fn().mockResolvedValue([]),
  },
}));

const quickModalCallbacks = vi.hoisted(() => ({
  solicitacao: [] as Array<() => Promise<void>>,
  abastecimento: [] as Array<() => Promise<void>>,
  multa: [] as Array<() => Promise<void>>,
  manutencao: [] as Array<() => Promise<void>>,
  fechamento: {
    solicitacao: [] as Array<() => void>,
    abastecimento: [] as Array<() => void>,
    multa: [] as Array<() => void>,
    manutencao: [] as Array<() => void>,
  },
}));

function autorizacaoHome(capacidadeRevogada?: string, versao = 1): AutorizacaoEfetiva {
  const concessoes = [
    ['dashboard.indicadores', 'GLOBAL'],
    ['solicitacoes_adm.aprovar', 'ADM'],
    ['solicitacoes_adm.criar', 'ADM'],
    ['viagens.agendar', 'ADM'],
    ['abastecimentos.criar', 'GLOBAL'],
    ['multas.criar', 'GLOBAL'],
    ['manutencoes.criar', 'GLOBAL'],
  ] as const;
  const capacidades: AutorizacaoCapacidade[] = concessoes
    .filter(([codigo]) => codigo !== capacidadeRevogada)
    .map(([codigo, operacao]) => ({
      codigo,
      modulo: codigo.split('.')[0],
      operacao,
      alcance: 'GLOBAL',
      reservada: false,
    }));
  return {
    modo: 'RBAC_DINAMICO',
    versao_autorizacao: versao,
    classe: {
      id: 91,
      nome: 'Classe temporária',
      codigo_legado: null,
      versao_permissoes: 1,
      protegida: false,
    },
    operacoes: ['GLOBAL', 'ADM', 'SVO'],
    associado_svo: true,
    capacidades,
    condicionadas: [],
  };
}

function autorizacaoComCapacidades(...concessoes: Array<[string, OperacaoRBAC]>): AutorizacaoEfetiva {
  const base = autorizacaoHome();
  return {
    ...base,
    capacidades: concessoes.map(([codigo, operacao]) => ({
      codigo,
      modulo: codigo.split('.')[0],
      operacao,
      alcance: 'GLOBAL',
      reservada: false,
    })),
  };
}

function ordemSvo(ordemId: number, solicitacaoId: number, destino: string | null = 'Unidade SVO') {
  return {
    ordem_id: ordemId,
    solicitacao_id: solicitacaoId,
    destino,
    local_ocorrencia: destino,
    material_sensivel: false,
    confirmado_em: '2026-12-10T09:00:00.000Z',
  };
}

function logarComo(
  perfil: Perfil,
  id = 1,
  versaoSessao = 1,
  autorizacao?: AutorizacaoEfetiva,
) {
  vi.mocked(useAuth).mockReturnValue({
    usuario: { id, nome: 'Ana Paula Lima', email: 'ana@exemplo.com', perfil } as Usuario,
    geracaoSessao: `sessao-${id}`,
    versaoSessao,
    ...(autorizacao === undefined ? {} : { autorizacao }),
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
    aprovar: vi.fn(),
    consultarDisponibilidade: vi.fn(),
  },
}));

vi.mock('../services/api/abastecimentosApi', () => ({ abastecimentosApi: { criar: vi.fn() } }));
vi.mock('../services/api/multasApi', () => ({ multasApi: { criar: vi.fn() } }));
vi.mock('../services/api/manutencoesApi', () => ({ manutencoesApi: { criar: vi.fn() } }));

vi.mock('./solicitacoes/ModalNovaSolicitacao', () => ({
  ModalNovaSolicitacao: ({ onClose, onSalvar }: any) => {
    const concluir = async () => { await onSalvar({}); onClose(); };
    quickModalCallbacks.solicitacao.push(concluir);
    quickModalCallbacks.fechamento.solicitacao.push(onClose);
    return <div role="dialog" aria-label="Mock Nova Solicitação">
      <button type="button" onClick={() => void quickModalCallbacks.solicitacao[0]?.()}>Concluir operação antiga</button>
    </div>;
  },
}));

vi.mock('./abastecimento/ModalAbastecimento', () => ({
  ModalAbastecimento: ({ onClose, onSalvar }: any) => {
    const concluir = async () => { await onSalvar({}); onClose(); };
    quickModalCallbacks.abastecimento.push(concluir);
    quickModalCallbacks.fechamento.abastecimento.push(onClose);
    return <div role="dialog" aria-label="Mock Registrar Abastecimento">
      <button type="button" onClick={() => void quickModalCallbacks.abastecimento[0]?.()}>Concluir operação antiga</button>
    </div>;
  },
}));

vi.mock('./multas/ModalMulta', () => ({
  ModalMulta: ({ onClose, onSalvar }: any) => {
    const concluir = async () => { await onSalvar({}); onClose(); };
    quickModalCallbacks.multa.push(concluir);
    quickModalCallbacks.fechamento.multa.push(onClose);
    return <div role="dialog" aria-label="Mock Registrar Multa">
      <button type="button" onClick={() => void quickModalCallbacks.multa[0]?.()}>Concluir operação antiga</button>
    </div>;
  },
}));

vi.mock('./manutencoes/ModalNovaManutencao', () => ({
  ModalNovaManutencao: ({ onClose, onSalvo }: any) => {
    const concluir = async () => {
      const criada = await manutencoesApi.criar({} as any);
      onSalvo(criada);
      onClose();
    };
    quickModalCallbacks.manutencao.push(concluir);
    quickModalCallbacks.fechamento.manutencao.push(onClose);
    return <div role="dialog" aria-label="Mock Nova Manutenção">
      <button type="button" onClick={() => void quickModalCallbacks.manutencao[0]?.()}>Concluir operação antiga</button>
    </div>;
  },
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

const casosModalRapido = [
  {
    nome: 'solicitação', tipo: 'solicitacao', atalho: 'Nova Solicitação', dialogo: 'Mock Nova Solicitação',
    capacidade: 'solicitacoes_adm.criar', idSucesso: 101,
  },
  {
    nome: 'abastecimento', tipo: 'abastecimento', atalho: 'Registrar Abastecimento', dialogo: 'Mock Registrar Abastecimento',
    capacidade: 'abastecimentos.criar', idSucesso: 102,
  },
  {
    nome: 'multa', tipo: 'multa', atalho: 'Registrar Multa', dialogo: 'Mock Registrar Multa',
    capacidade: 'multas.criar', idSucesso: 103,
  },
  {
    nome: 'manutenção', tipo: 'manutencao', atalho: 'Nova Manutenção', dialogo: 'Mock Nova Manutenção',
    capacidade: 'manutencoes.criar', idSucesso: 104,
  },
] as const;

type TipoModalRapido = (typeof casosModalRapido)[number]['tipo'];

function adiarMutacaoModal(tipo: TipoModalRapido, promessa: Promise<any>) {
  if (tipo === 'solicitacao') vi.mocked(solicitacoesApi.criar).mockReturnValueOnce(promessa as any);
  else if (tipo === 'abastecimento') vi.mocked(abastecimentosApi.criar).mockReturnValueOnce(promessa as any);
  else if (tipo === 'multa') vi.mocked(multasApi.criar).mockReturnValueOnce(promessa as any);
  else vi.mocked(manutencoesApi.criar).mockReturnValueOnce(promessa as any);
}

function verificarMutacaoModalIniciada(tipo: TipoModalRapido) {
  if (tipo === 'solicitacao') expect(solicitacoesApi.criar).toHaveBeenCalledTimes(1);
  else if (tipo === 'abastecimento') expect(abastecimentosApi.criar).toHaveBeenCalledTimes(1);
  else if (tipo === 'multa') expect(multasApi.criar).toHaveBeenCalledTimes(1);
  else expect(manutencoesApi.criar).toHaveBeenCalledTimes(1);
}

function feedbackDaMutacao(tipo: TipoModalRapido, id: number) {
  if (tipo === 'solicitacao') return `Solicitação #${id} cadastrada com sucesso! Aguardando análise.`;
  if (tipo === 'abastecimento') return `Abastecimento ABS-${String(id).padStart(4, '0')} registrado com sucesso!`;
  if (tipo === 'multa') return `Multa #${id} registrada com sucesso!`;
  return `Manutenção #${id} registrada com sucesso!`;
}

function LocalAtual() {
  const local = useLocation();
  return <>
    <div data-testid="local">{local.pathname + local.search}</div>
    <output data-testid="estado-navegacao">{JSON.stringify(local.state ?? null)}</output>
  </>;
}

function renderComRotas() {
  return render(elementoComRotas());
}

function elementoComRotas() {
  return (
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/solicitacoes" element={<LocalAtual />} />
        <Route path="/viagens" element={<LocalAtual />} />
      </Routes>
    </MemoryRouter>
  );
}

describe('HomePage (Central de Operações)', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    quickModalCallbacks.solicitacao.length = 0;
    quickModalCallbacks.abastecimento.length = 0;
    quickModalCallbacks.multa.length = 0;
    quickModalCallbacks.manutencao.length = 0;
    Object.values(quickModalCallbacks.fechamento).forEach((fechar) => { fechar.length = 0; });
    logarComo(PERFIS.GESTOR_FROTA);
    vi.mocked(viagensApi.listarOrdensPendentesSvo).mockReset();
    vi.mocked(viagensApi.listarOrdensPendentesSvo).mockResolvedValue([]);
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
    vi.mocked(solicitacoesApi.consultarDisponibilidade).mockResolvedValue({
      veiculos_disponiveis: [],
      motoristas_disponiveis: [],
    });
  });

  afterEach(() => vi.unstubAllGlobals());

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

  it.each([
    ['solicitacao', 'Nova Solicitação', 'Mock Nova Solicitação'],
    ['abastecimento', 'Registrar Abastecimento', 'Mock Registrar Abastecimento'],
    ['multa', 'Registrar Multa', 'Mock Registrar Multa'],
    ['manutencao', 'Nova Manutenção', 'Mock Nova Manutenção'],
  ] as const)('ignora a conclusão antiga do modal rápido de %s após trocar de sessão e reabrir', async (tipo, atalho, nomeDialogo) => {
    const user = userEvent.setup();
    const operacao = adiavel<any>();

    if (tipo === 'solicitacao') vi.mocked(solicitacoesApi.criar).mockReturnValueOnce(operacao.promessa as any);
    if (tipo === 'abastecimento') vi.mocked(abastecimentosApi.criar).mockReturnValueOnce(operacao.promessa as any);
    if (tipo === 'multa') vi.mocked(multasApi.criar).mockReturnValueOnce(operacao.promessa as any);
    if (tipo === 'manutencao') vi.mocked(manutencoesApi.criar).mockReturnValueOnce(operacao.promessa as any);

    const view = renderComRotas();
    await user.click((await screen.findAllByRole('button', { name: atalho }))[0]);
    expect(await screen.findByRole('dialog', { name: nomeDialogo })).toBeInTheDocument();
    const concluirOperacaoAntiga = quickModalCallbacks[tipo][0];
    const conclusaoAntiga = concluirOperacaoAntiga();

    logarComo(PERFIS.GESTOR_FROTA, 2, 2);
    view.rerender(elementoComRotas());
    await waitFor(() => expect(screen.queryByRole('dialog', { name: nomeDialogo })).not.toBeInTheDocument());

    await user.click((await screen.findAllByRole('button', { name: atalho }))[0]);
    const dialogoAtual = await screen.findByRole('dialog', { name: nomeDialogo });
    const consultasAposReabrir = vi.mocked(dashboardApi.consultar).mock.calls.length;

    await act(async () => operacao.resolver({ id: 99 }));
    await conclusaoAntiga;

    expect(dialogoAtual).toBeInTheDocument();
    expect(screen.queryByText(/registrad[ao] com sucesso|cadastrada com sucesso/i)).not.toBeInTheDocument();
    expect(dashboardApi.consultar).toHaveBeenCalledTimes(consultasAposReabrir);
  });

  it.each(casosModalRapido)(
    'descarta a conclusão de $nome após revogação da capacidade na mesma conta',
    async ({ tipo, atalho, dialogo, capacidade }) => {
      const pendente = adiavel<any>();
      adiarMutacaoModal(tipo, pendente.promessa);
      logarComo(PERFIS.PERSONALIZADO, 1, 1, autorizacaoHome());
      const view = renderComRotas();
      const user = userEvent.setup();

      await user.click((await screen.findAllByRole('button', { name: atalho }))[0]);
      expect(await screen.findByRole('dialog', { name: dialogo })).toBeInTheDocument();
      const conclusaoAntiga = quickModalCallbacks[tipo].at(-1)!();
      verificarMutacaoModalIniciada(tipo);

      logarComo(PERFIS.PERSONALIZADO, 1, 1, autorizacaoHome(capacidade, 2));
      view.rerender(elementoComRotas());
      await waitFor(() => expect(screen.queryByRole('dialog', { name: dialogo })).not.toBeInTheDocument());
      const consultasAposRevogacao = vi.mocked(dashboardApi.consultar).mock.calls.length;

      await act(async () => pendente.resolver({ id: 91 }));
      await conclusaoAntiga;

      expect(screen.queryByRole('dialog', { name: dialogo })).not.toBeInTheDocument();
      expect(screen.queryByText(feedbackDaMutacao(tipo, 91))).not.toBeInTheDocument();
      expect(dashboardApi.consultar).toHaveBeenCalledTimes(consultasAposRevogacao);
    },
  );

  it.each(casosModalRapido)(
    'preserva a mutação concluída de $nome sem fechar a nova abertura na mesma sessão',
    async ({ tipo, atalho, dialogo, idSucesso }) => {
      const id = idSucesso;
      const pendente = adiavel<any>();
      adiarMutacaoModal(tipo, pendente.promessa);
      logarComo(PERFIS.PERSONALIZADO, 1, 1, autorizacaoHome());
      renderComRotas();
      const user = userEvent.setup();

      await user.click((await screen.findAllByRole('button', { name: atalho }))[0]);
      expect(await screen.findByRole('dialog', { name: dialogo })).toBeInTheDocument();
      const aberturaAntiga = quickModalCallbacks[tipo].length - 1;
      const conclusaoAntiga = quickModalCallbacks[tipo][aberturaAntiga]();
      verificarMutacaoModalIniciada(tipo);

      act(() => quickModalCallbacks.fechamento[tipo][aberturaAntiga]());
      await waitFor(() => expect(screen.queryByRole('dialog', { name: dialogo })).not.toBeInTheDocument());
      await user.click((await screen.findAllByRole('button', { name: atalho }))[0]);
      expect(await screen.findByRole('dialog', { name: dialogo })).toBeInTheDocument();

      await act(async () => pendente.resolver({ id }));
      await conclusaoAntiga;

      expect(screen.getByRole('dialog', { name: dialogo })).toBeInTheDocument();
      expect(await screen.findByText(feedbackDaMutacao(tipo, id))).toBeInTheDocument();
    },
  );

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

  describe('Fila SVO da Home (PR #349)', () => {
    const gestorSvo = autorizacaoComCapacidades(
      ['dashboard.indicadores', 'GLOBAL'],
      ['coletas_svo.consultar_pendentes', 'SVO'],
      ['viagens.agendar', 'SVO'],
      ['viagens.consultar', 'SVO'],
    );

    it.each([
      ['desktop', true],
      ['mobile', false],
    ] as const)('$0 mostra a ordem e Alocar mantém o ID da solicitação', async (_layout, desktop) => {
      vi.stubGlobal('matchMedia', (query: string) => ({
        matches: query === '(min-width: 48rem)' ? desktop : true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }));
      logarComo(PERFIS.PERSONALIZADO, 1, 1, gestorSvo);
      // Cinco registros confirmam o limite e a ordem exata do alvo selecionado.
      vi.mocked(viagensApi.listarOrdensPendentesSvo).mockResolvedValueOnce(
        Array.from({ length: 5 }, (_, i) => ordemSvo(900 + i, 31 + i, `Unidade SVO ${i}`)) as any,
      );
      const user = userEvent.setup();
      renderComRotas();

      expect(await screen.findByText('Ordem #900')).toBeInTheDocument();
      expect(screen.getByText('Unidade SVO 0')).toBeInTheDocument();
      expect(screen.getAllByText(desktop ? /Confirmada:/ : /10\/12/)).toHaveLength(4);
      expect(screen.getAllByText(/Ordem #/)).toHaveLength(4);
      expect(screen.queryByText('Ordem #904')).not.toBeInTheDocument();
      expect(viagensApi.listarOrdensPendentesSvo).toHaveBeenCalledTimes(1);

      await user.click(screen.getAllByRole('button', { name: 'Alocar' })[1]);
      expect(screen.getByTestId('local')).toHaveTextContent('/viagens?aba=svo');
      expect(screen.getByTestId('estado-navegacao')).toHaveTextContent('"agendarSolicitacaoSvoId":32');
    });

    it('Ver todas mantém o destino genérico da aba SVO', async () => {
      logarComo(PERFIS.PERSONALIZADO, 1, 1, gestorSvo);
      vi.mocked(viagensApi.listarOrdensPendentesSvo).mockResolvedValue([ordemSvo(77, 31)] as any);
      renderComRotas();
      await userEvent.click(await screen.findByRole('button', { name: 'Ver todas' }));
      expect(screen.getByTestId('local')).toHaveTextContent('/viagens?aba=svo');
      expect(screen.getByTestId('estado-navegacao')).toHaveTextContent('null');
    });

    it('apresenta o estado vazio após uma consulta SVO bem-sucedida', async () => {
      logarComo(PERFIS.PERSONALIZADO, 1, 1, gestorSvo);
      renderComRotas();
      expect(await screen.findByText('Nenhuma ordem SVO aguardando alocação.')).toBeInTheDocument();
      expect(screen.getByText('Fila limpa')).toBeInTheDocument();
    });

    it('distingue erro de fila vazia e recupera pelo retry', async () => {
      logarComo(PERFIS.PERSONALIZADO, 1, 1, gestorSvo);
      vi.mocked(viagensApi.listarOrdensPendentesSvo)
        .mockRejectedValueOnce(new Error('detalhe privado'))
        .mockResolvedValueOnce([ordemSvo(77, 31)] as any);
      renderComRotas();
      expect(await screen.findByText('Não foi possível carregar as ordens SVO.')).toBeInTheDocument();
      expect(screen.queryByText('detalhe privado')).not.toBeInTheDocument();
      expect(screen.queryByText('Fila limpa')).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
      expect(await screen.findByText('Ordem #77')).toBeInTheDocument();
      expect(viagensApi.listarOrdensPendentesSvo).toHaveBeenCalledTimes(2);
    });

    it('classe somente leitura vê ordens, sem ações de alocação ou destino não autorizado', async () => {
      const leitura = autorizacaoComCapacidades(
        ['dashboard.indicadores', 'GLOBAL'],
        ['coletas_svo.consultar_pendentes', 'SVO'],
      );
      logarComo(PERFIS.PERSONALIZADO, 1, 1, leitura);
      vi.mocked(viagensApi.listarOrdensPendentesSvo).mockResolvedValue([ordemSvo(77, 31)] as any);
      renderComRotas();
      expect(await screen.findByText('Ordem #77')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Alocar' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Ver todas' })).not.toBeInTheDocument();
    });

    it.each([
      ['sem consulta', autorizacaoComCapacidades(['dashboard.indicadores', 'GLOBAL'])],
      ['só com agendamento', autorizacaoComCapacidades(
        ['dashboard.indicadores', 'GLOBAL'],
        ['viagens.agendar', 'SVO'],
        ['viagens.consultar', 'SVO'],
      )],
      ['sem painel gerencial', autorizacaoComCapacidades(
        ['coletas_svo.consultar_pendentes', 'SVO'],
        ['viagens.agendar', 'SVO'],
        ['viagens.consultar', 'SVO'],
      )],
    ])('$0 não consulta ordens sem as capacidades necessárias', async (_caso, auth) => {
      logarComo(PERFIS.PERSONALIZADO, 1, 1, auth);
      renderComRotas();
      await waitFor(() => expect(dashboardApi.consultar).toHaveBeenCalledTimes(auth.capacidades.some((c) => c.codigo === 'dashboard.indicadores') ? 1 : 0));
      expect(viagensApi.listarOrdensPendentesSvo).not.toHaveBeenCalled();
      expect(screen.queryByText('Fila de Ordens SVO')).not.toBeInTheDocument();
    });

    it('mantém as filas ADM e SVO quando as competências estão combinadas', async () => {
      const combinada = autorizacaoComCapacidades(
        ['dashboard.indicadores', 'GLOBAL'],
        ['solicitacoes_adm.aprovar', 'ADM'],
        ['viagens.agendar', 'ADM'],
        ['coletas_svo.consultar_pendentes', 'SVO'],
        ['viagens.agendar', 'SVO'],
        ['viagens.consultar', 'SVO'],
      );
      logarComo(PERFIS.PERSONALIZADO, 1, 1, combinada);
      mockFila([{ id: 52, solicitante_nome: 'Solicitante ADM', destino: 'Unidade ADM' }], []);
      vi.mocked(viagensApi.listarOrdensPendentesSvo).mockResolvedValue([ordemSvo(77, 31)] as any);
      renderComRotas();
      expect(await screen.findByText('Solicitante ADM')).toBeInTheDocument();
      expect(await screen.findByText('Ordem #77')).toBeInTheDocument();
      expect(solicitacoesApi.listar).toHaveBeenCalledWith('PENDENTE_APROVACAO');
      expect(viagensApi.listarOrdensPendentesSvo).toHaveBeenCalledTimes(1);
    });

    it.each(['svo', 'administrativa'] as const)('falha %s sem apagar a outra fila', async (filaComFalha) => {
      const combinada = autorizacaoComCapacidades(
        ['dashboard.indicadores', 'GLOBAL'],
        ['solicitacoes_adm.aprovar', 'ADM'],
        ['viagens.agendar', 'ADM'],
        ['coletas_svo.consultar_pendentes', 'SVO'],
        ['viagens.agendar', 'SVO'],
        ['viagens.consultar', 'SVO'],
      );
      logarComo(PERFIS.PERSONALIZADO, 1, 1, combinada);
      mockFila([{ id: 52, solicitante_nome: 'Solicitante ADM', destino: 'Unidade ADM' }], []);
      if (filaComFalha === 'svo') {
        vi.mocked(viagensApi.listarOrdensPendentesSvo).mockRejectedValueOnce(new Error('falhou'));
      } else {
        vi.mocked(solicitacoesApi.listar).mockRejectedValueOnce(new Error('falhou'));
        vi.mocked(solicitacoesApi.listar).mockResolvedValueOnce([]);
      }
      vi.mocked(viagensApi.listarOrdensPendentesSvo).mockResolvedValueOnce([ordemSvo(77, 31)] as any);
      renderComRotas();
      if (filaComFalha === 'svo') {
        expect(await screen.findByText('Não foi possível carregar as ordens SVO.')).toBeInTheDocument();
        expect(await screen.findByText('Solicitante ADM')).toBeInTheDocument();
      } else {
        expect(await screen.findByText('Ordem #77')).toBeInTheDocument();
        expect(await screen.findByText('Não foi possível carregar a fila de solicitações pendentes.')).toBeInTheDocument();
      }
    });

    it('descarta uma resposta SVO iniciada antes da revogação da consulta', async () => {
      const pendente = adiavel<any[]>();
      vi.mocked(viagensApi.listarOrdensPendentesSvo).mockReturnValueOnce(pendente.promessa);
      logarComo(PERFIS.PERSONALIZADO, 1, 1, gestorSvo);
      const view = renderComRotas();
      expect(viagensApi.listarOrdensPendentesSvo).toHaveBeenCalledTimes(1);
      logarComo(PERFIS.PERSONALIZADO, 1, 1, autorizacaoComCapacidades(['dashboard.indicadores', 'GLOBAL']));
      view.rerender(elementoComRotas());
      await act(async () => pendente.resolver([ordemSvo(77, 31, 'Dado obsoleto')]));
      expect(screen.queryByText('Fila de Ordens SVO')).not.toBeInTheDocument();
      expect(screen.queryByText('Dado obsoleto')).not.toBeInTheDocument();
      expect(viagensApi.listarOrdensPendentesSvo).toHaveBeenCalledTimes(1);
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

  it('mantém a análise B aberta quando a aprovação pendente de A termina após trocar a sessão', async () => {
    const aprovarA = adiavel<any>();
    const fila = [
      {
        id: 77, solicitante_id: 3, solicitante_nome: 'Solicitante A', origem: 'Sede', destino: 'Destino A',
        finalidade: 'Atendimento', data_saida_desejada: '2026-12-10T10:00:00Z', status: 'PENDENTE_APROVACAO',
      },
      {
        id: 78, solicitante_id: 4, solicitante_nome: 'Solicitante B', origem: 'Base', destino: 'Destino B',
        finalidade: 'Visita técnica', data_saida_desejada: '2026-12-11T10:00:00Z', status: 'PENDENTE_APROVACAO',
      },
    ] as SolicitacaoViagem[];
    vi.mocked(solicitacoesApi.listar).mockImplementation(async (status?: string) => status === 'APROVADA' ? [] : fila);
    vi.mocked(solicitacoesApi.aprovar).mockReturnValueOnce(aprovarA.promessa as any);

    const user = userEvent.setup();
    const view = renderComRotas();
    await screen.findByText('Solicitante B');
    await user.click(screen.getAllByRole('button', { name: 'Analisar' })[0]);
    const drawerA = await screen.findByRole('dialog');
    expect(drawerA).toHaveTextContent('Solicitante A');
    await user.click(within(drawerA).getByRole('button', { name: 'Aprovar Solicitação' }));
    await waitFor(() => expect(solicitacoesApi.aprovar).toHaveBeenCalledWith(77));

    logarComo(PERFIS.GESTOR_FROTA, 2, 2);
    view.rerender(elementoComRotas());
    await screen.findByText('Solicitante B');
    await user.click(screen.getAllByRole('button', { name: 'Analisar' })[1]);
    const drawerB = await screen.findByRole('dialog');
    expect(drawerB).toHaveTextContent('Solicitação #78');
    expect(drawerB).toHaveTextContent('Solicitante B');
    const chamadasFilaComB = vi.mocked(solicitacoesApi.listar).mock.calls.length;

    await act(async () => aprovarA.resolver({ id: 77 }));

    expect(screen.getByRole('dialog')).toHaveTextContent('Solicitação #78');
    expect(screen.getByRole('dialog')).toHaveTextContent('Solicitante B');
    expect(solicitacoesApi.listar).toHaveBeenCalledTimes(chamadasFilaComB);
    expect(screen.queryByText(/aprovada com sucesso/i)).not.toBeInTheDocument();
  });
});

