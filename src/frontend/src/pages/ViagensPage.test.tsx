import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RECURSOS_BACKEND } from '../config/recursosBackend';
import { solicitacoesApi } from '../services/api/solicitacoesApi';
import { motoristasApi } from '../services/api/motoristasApi';
import { veiculosApi } from '../services/api/veiculosApi';
import { ApiError } from '../services/api/http';
import { viagensApi } from '../services/api/viagensApi';
import { evidenciasOdometroApi } from '../services/api/evidenciasOdometroApi';
import type { SolicitacaoViagem } from '../types/solicitacao';
import type { Viagem } from '../types/viagem';
import type { AutorizacaoCapacidade, AutorizacaoEfetiva, OperacaoRBAC } from '../types/classesAcesso';
import ViagensPage from './ViagensPage';

beforeEach(() => {
  vi.mocked(evidenciasOdometroApi.configuracao).mockResolvedValue({ fotos_disponiveis: false, excecoes_disponiveis: false });
});
vi.mock('../services/api/evidenciasOdometroApi', () => ({
  evidenciasOdometroApi: { configuracao: vi.fn(), consultar: vi.fn() },
}));

vi.mock('../services/api/viagensApi', () => ({
  viagensApi: {
    listar: vi.fn(),
    listarMinhasAdministrativas: vi.fn(),
    listarOrdensPendentesSvo: vi.fn(),
    listarAlertasSvo: vi.fn(),
    agendarColetaSvo: vi.fn(),
    reprogramarColetaSvo: vi.fn(),
    criar: vi.fn(),
    iniciar: vi.fn(),
    finalizar: vi.fn(),
    registrarChegadaLocalSvo: vi.fn(),
    cancelar: vi.fn(),
  },
}));
vi.mock('../services/api/veiculosApi', () => ({
  veiculosApi: { listar: vi.fn(), listarOcupacaoSvo: vi.fn() },
}));
vi.mock('../services/api/motoristasApi', () => ({ motoristasApi: { listar: vi.fn() } }));
vi.mock('../services/api/solicitacoesApi', () => ({
  solicitacoesApi: { listarAprovadas: vi.fn().mockResolvedValue([]), consultarDisponibilidade: vi.fn().mockResolvedValue({ veiculos_disponiveis: [], motoristas_disponiveis: [], motoristas_impedidos: [] }) },
}));

const sessao = vi.hoisted(() => ({ perfil: 'ADMINISTRADOR', autorizacao: undefined as any, geracao: 1 }));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    usuario: { id: 1, nome: 'Usuário', perfil: sessao.perfil },
    geracaoSessao: `sessao-${sessao.geracao}`,
    versaoSessao: 1,
    autorizacao: sessao.autorizacao,
    temPerfil: (...perfis: string[]) => perfis.includes(sessao.perfil),
  }),
}));

function autorizacaoViagens(...concessoes: Array<[string, OperacaoRBAC]>): AutorizacaoEfetiva {
  const capacidades: AutorizacaoCapacidade[] = concessoes.map(([codigo, operacao]) => ({
    codigo,
    modulo: codigo.split('.')[0],
    operacao,
    alcance: 'GLOBAL',
    reservada: false,
  }));
  return {
    modo: 'RBAC_DINAMICO',
    versao_autorizacao: 1,
    classe: {
      id: 92,
      nome: 'Classe de teste',
      codigo_legado: null,
      versao_permissoes: 1,
      protegida: false,
    },
    operacoes: ['GLOBAL', 'SVO', 'ADM'],
    associado_svo: true,
    capacidades,
    condicionadas: [],
  };
}

const viagem = (id: number, tipo: Viagem['tipo_operacao'], destino: string): Viagem => ({
  id,
  solicitacao_id: id,
  tipo_operacao: tipo,
  origem: tipo === 'SVO' ? null : 'Sede FSPH',
  destino,
  finalidade: null,
  solicitante_nome: null,
  veiculo_id: 1,
  veiculo_modelo: 'Fiat Ducato',
  veiculo_placa: 'ABC1D23',
  motorista_id: 1,
  motorista_nome: 'João Motorista',
  km_inicial: null,
  status: 'AGENDADA',
});

const api = vi.mocked(viagensApi);

function abrir(url = '/viagens') {
  render(
    <MemoryRouter initialEntries={[url]}>
      <>
        <ViagensPage />
        <LocalizacaoAtual />
      </>
    </MemoryRouter>,
  );
}

function LocalizacaoAtual() {
  const location = useLocation();
  return <output data-testid="localizacao-atual">{location.pathname + location.search}</output>;
}

function ControlesAtalho() {
  const navigate = useNavigate();
  return <div>
    <button type="button" onClick={() => navigate('/viagens?aba=svo', { state: { agendarSolicitacaoSvoId: 31 } })}>Alvo 31</button>
    <button type="button" onClick={() => navigate('/viagens?aba=svo', { state: { agendarSolicitacaoSvoId: 32 } })}>Alvo 32</button>
  </div>;
}

describe('ViagensPage: abas Administrativo/SVO (SCRUM-171)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessao.perfil = 'ADMINISTRADOR';
    sessao.autorizacao = undefined;
    sessao.geracao = 1;
    api.listarAlertasSvo.mockResolvedValue([]);
    // Viagem administrativa e ordem SVO com o mesmo id: cada uma só na sua aba
    api.listar.mockResolvedValue([
      viagem(7, 'ADMINISTRATIVA', 'Hospital de Lagarto'),
      viagem(7, 'SVO', 'Rua das Flores, 10'),
    ]);
    api.listarOrdensPendentesSvo.mockResolvedValue([
      {
        ordem_id: null,
        solicitacao_id: 31,
        local_ocorrencia: 'Av. Beira Mar, 500',
        material_sensivel: true,
        confirmado_em: '2026-11-16T10:00:00.000Z',
      },
    ]);
    vi.mocked(veiculosApi.listar).mockResolvedValue([]);
    vi.mocked(veiculosApi.listarOcupacaoSvo).mockResolvedValue([]);
    vi.mocked(motoristasApi.listar).mockResolvedValue([]);
  });

  afterEach(() => {
    RECURSOS_BACKEND.minhasViagensAdministrativas = false;
  });

  it('oferece agendamento e consulta alertas sem configuração de lançamento', async () => {
    abrir('/viagens?aba=svo');
    expect(await screen.findByRole('button', { name: /Agendar coleta/ })).toBeEnabled();
    expect(api.listarAlertasSvo).toHaveBeenCalled();
  });

  it.each([['AGENDADA', true], ['EM_ANDAMENTO', false]] as const)('respeita a disponibilidade de cancelar no drawer SVO %s', async (status, cancelavel) => {
    api.listar.mockResolvedValue([{ ...viagem(7, 'SVO', 'Rua das Flores'), status }]);
    abrir('/viagens?aba=svo');
    await userEvent.click(await screen.findByText('Rua das Flores'));
    const drawer = await screen.findByRole('dialog');
    expect(Boolean(within(drawer).queryByRole('button', { name: 'Cancelar viagem' }))).toBe(cancelavel);
    expect(within(drawer).queryByRole('button', { name: /Iniciar viagem|Finalizar viagem/ })).not.toBeInTheDocument();
  });

  it('restaura a busca e o status da própria operação ao voltar à aba', async () => {
    const user = userEvent.setup();
    const busca = () => screen.getByPlaceholderText('Buscar por trajeto, condutor ou placa...');
    const status = () => screen.getByLabelText('Filtrar por status');
    abrir();
    await screen.findByText('Hospital de Lagarto');
    await user.type(busca(), 'Lagarto');
    await user.selectOptions(status(), 'AGENDADA');

    await user.click(screen.getByRole('tab', { name: 'SVO' }));
    expect(busca()).toHaveValue('');
    expect(status()).toHaveValue('TODOS');
    await user.type(busca(), 'Flores');
    await user.selectOptions(status(), 'NO_LOCAL');

    await user.click(screen.getByRole('tab', { name: 'Administrativo' }));
    expect(busca()).toHaveValue('Lagarto');
    expect(status()).toHaveValue('AGENDADA');
    await user.click(screen.getByRole('tab', { name: 'SVO' }));
    expect(busca()).toHaveValue('Flores');
    expect(status()).toHaveValue('NO_LOCAL');
  });
  it('busca o destino de coletas ainda sem motorista e sem veículo', async () => {
    const dto = {
      ...viagem(8, 'SVO', 'Rua dos Ipês'), status: 'AGUARDANDO_ALOCACAO',
      motorista_id: null, motorista_nome: null, veiculo_id: null, veiculo_placa: null,
    };
    api.listar.mockResolvedValue([dto as unknown as Viagem]);
    abrir('/viagens?aba=svo');
    await screen.findByText('Rua dos Ipês');
    await userEvent.type(screen.getByPlaceholderText('Buscar por trajeto, condutor ou placa...'), 'Ipês');
    expect(screen.getByText('Rua dos Ipês')).toBeInTheDocument();
  });

  it('Administrador alterna entre as abas sem misturar registros de mesmo id', async () => {
    abrir();

    expect(await screen.findByText('Hospital de Lagarto')).toBeInTheDocument();
    expect(screen.queryByText('Rua das Flores, 10')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Agendar Viagem/ })).toBeInTheDocument();
    // Ordens pendentes só na aba SVO
    expect(screen.queryByText('Aguardando agendamento')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('tab', { name: /SVO/ }));

    expect(await screen.findByText('Rua das Flores, 10')).toBeInTheDocument();
    expect(screen.queryByText('Hospital de Lagarto')).not.toBeInTheDocument();
    // Em SVO não existe "Nova Viagem" genérico; o caminho é Agendar coleta
    expect(screen.queryByRole('button', { name: /Agendar Viagem/ })).not.toBeInTheDocument();
    expect(await screen.findByText('Av. Beira Mar, 500')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Agendar coleta/ })).toBeInTheDocument();
  });

  it('atualiza a lista após o prazo vencer e permite escolher outra solicitação', async () => {
    const aprovada: SolicitacaoViagem = {
      id: 21, solicitante_id: 3, solicitante_nome: 'Maria', origem: 'Sede', destino: 'Centro',
      finalidade: 'Atendimento', data_saida_desejada: '2099-01-01T12:00:00Z', status: 'APROVADA',
    };
    vi.mocked(solicitacoesApi.listarAprovadas).mockResolvedValueOnce([aprovada, { ...aprovada, id: 22 }])
      .mockResolvedValueOnce([aprovada, { ...aprovada, id: 22 }]);
    vi.mocked(veiculosApi.listar).mockResolvedValueOnce([{
      id: 1, modelo: 'Spin', placa: 'ABC1D23', tipo_frota: 'ADMINISTRATIVA',
      capacidade_maxima: 4, km_atual: 100, status: 'DISPONIVEL',
    }]);
    vi.mocked(motoristasApi.listar).mockResolvedValueOnce([{
      id: 1, nome: 'Marcos', usuario_id: 10, cnh_final: '1234', categoria_cnh: 'B',
      validade_cnh: '2099-12-31', tipo_motorista: 'FROTA', status: 'DISPONIVEL',
    }]);
    vi.mocked(solicitacoesApi.consultarDisponibilidade).mockResolvedValue({ veiculos_disponiveis: [], motoristas_disponiveis: [{ id: 1 }], motoristas_impedidos: [] });
    api.criar.mockRejectedValueOnce(new ApiError('A solicitação expirou.', 409, [], 'SOLICITACAO_EXPIRADA'));
    abrir();

    await userEvent.click(await screen.findByRole('button', { name: 'Agendar Viagem' }));
    const modal = within(await screen.findByRole('dialog', { name: 'Agendar Viagem' }));
    const seletor = modal.getByLabelText('Solicitação Vinculada *');
    const agendar = modal.getByRole('button', { name: 'Agendar Viagem' });
    expect(seletor).toHaveValue('21');
    await waitFor(() => expect(agendar).toBeEnabled());
    await userEvent.click(agendar);

    expect(await modal.findByText('A solicitação expirou.')).toBeInTheDocument();
    expect(solicitacoesApi.listarAprovadas).toHaveBeenCalledTimes(2);
    expect(modal.queryByRole('option', { name: /#21/ })).not.toBeInTheDocument();
    expect(seletor).toHaveValue('');
    expect(agendar).toBeDisabled();
    await userEvent.selectOptions(seletor, '22');
    await waitFor(() => expect(agendar).toBeEnabled());
  });

  it('Gestor de Frota só vê o Administrativo, sem seletor e sem ordens SVO', async () => {
    sessao.perfil = 'GESTOR_FROTA';
    abrir('/viagens?aba=svo');

    expect(await screen.findByText('Hospital de Lagarto')).toBeInTheDocument();
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    expect(api.listarOrdensPendentesSvo).not.toHaveBeenCalled();
  });

  it('apresenta alertas de atraso e oferece reprogramação ao gestor SVO', async () => {
    sessao.perfil = 'GESTOR_SVO';
    api.listar.mockResolvedValue([viagem(7, 'SVO', 'Rua das Flores, 10')]);
    api.listarAlertasSvo.mockResolvedValue([{ id: 1, ordem_em_atraso_id: 6, ordem_afetada_id: 7,
      inicio_previsto_afetada: '2099-01-01T16:20:00Z' }]);
    abrir();
    expect(await screen.findByText(/coleta #6 está atrasada e afeta a coleta #7/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reagendar coleta' })).toBeInTheDocument();
  });

  it('Gestor SVO vê as coletas e as ordens pendentes, sem agendar viagem administrativa', async () => {
    sessao.perfil = 'GESTOR_SVO';
    api.listar.mockResolvedValue([viagem(7, 'SVO', 'Rua das Flores, 10')]);
    abrir();

    expect(await screen.findByText('Rua das Flores, 10')).toBeInTheDocument();
    expect(await screen.findByText('Av. Beira Mar, 500')).toBeInTheDocument();
    // Sem a consulta própria do backend (SCRUM-179) não há aba Administrativo
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    expect(api.listarMinhasAdministrativas).not.toHaveBeenCalled();
  });

  it('Gestor SVO acompanha só as próprias viagens administrativas, sem ações', async () => {
    RECURSOS_BACKEND.minhasViagensAdministrativas = true;
    sessao.perfil = 'GESTOR_SVO';
    api.listarMinhasAdministrativas.mockResolvedValue([
      viagem(3, 'ADMINISTRATIVA', 'Secretaria de Saúde'),
    ]);
    abrir('/viagens?aba=administrativo');

    expect(await screen.findByText('Secretaria de Saúde')).toBeInTheDocument();
    expect(api.listarMinhasAdministrativas).toHaveBeenCalled();
    expect(screen.getByText(/só as viagens administrativas das solicitações feitas por você/)).toBeInTheDocument();
    const linha = screen.getByText('Secretaria de Saúde').closest('tr')!;
    expect(within(linha).queryByRole('button', { name: /Iniciar|Cancelar/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Agendar Viagem/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: /Motorista|Veículo|Odômetro/ })).not.toBeInTheDocument();
  });

  it('Motorista SVO vê as próprias coletas, sem ordens pendentes', async () => {
    sessao.perfil = 'MOTORISTA_SVO';
    api.listar.mockResolvedValue([viagem(7, 'SVO', 'Rua das Flores, 10')]);
    abrir();

    expect(await screen.findByText('Rua das Flores, 10')).toBeInTheDocument();
    expect(screen.queryByText('Aguardando agendamento')).not.toBeInTheDocument();
    expect(api.listarOrdensPendentesSvo).not.toHaveBeenCalled();
  });

  it('o atalho de Solicitações SVO abre o agendamento da ordem', async () => {
    render(
      <MemoryRouter
        initialEntries={[{ pathname: '/viagens', search: '?aba=svo', state: { agendarSolicitacaoSvoId: 31 } }]}
      >
        <ViagensPage />
      </MemoryRouter>,
    );

    const modal = await screen.findByRole('dialog');
    expect(within(modal).getByText('Agendar coleta SVO')).toBeInTheDocument();
    expect(within(modal).getByText('Solicitação SVO #31')).toBeInTheDocument();
    await waitFor(() => expect(veiculosApi.listar).toHaveBeenCalled());
  });

  it('seleciona por solicitacao_id quando ordem_id é diferente e há várias ordens', async () => {
    api.listarOrdensPendentesSvo.mockResolvedValue([
      { ordem_id: 900, solicitacao_id: 31, local_ocorrencia: 'Local 31', material_sensivel: false, confirmado_em: null },
      { ordem_id: 31, solicitacao_id: 32, local_ocorrencia: 'Local 32', material_sensivel: false, confirmado_em: null },
    ]);
    render(
      <MemoryRouter initialEntries={[{ pathname: '/viagens', search: '?aba=svo', state: { agendarSolicitacaoSvoId: 32 } }]}>
        <ViagensPage />
      </MemoryRouter>,
    );

    const modal = await screen.findByRole('dialog');
    expect(within(modal).getByText('Solicitação SVO #32')).toBeInTheDocument();
    expect(within(modal).getByText('Ordem #31')).toBeInTheDocument();
    expect(within(modal).queryByText('Ordem #32')).not.toBeInTheDocument();
  });

  it('mantém o alvo após falha inicial e abre a ordem depois do retry', async () => {
    api.listarOrdensPendentesSvo
      .mockRejectedValueOnce(new Error('temporária'))
      .mockResolvedValueOnce([
        { ordem_id: 701, solicitacao_id: 31, local_ocorrencia: 'Local recuperado', material_sensivel: false, confirmado_em: null },
      ]);
    render(
      <MemoryRouter initialEntries={[{ pathname: '/viagens', search: '?aba=svo', state: { agendarSolicitacaoSvoId: 31 } }]}>
        <ViagensPage />
      </MemoryRouter>,
    );

    expect(await screen.findByRole('button', { name: 'Tentar novamente' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    const modal = await screen.findByRole('dialog');
    expect(within(modal).getByText('Solicitação SVO #31')).toBeInTheDocument();
    expect(api.listarOrdensPendentesSvo).toHaveBeenCalledTimes(2);
  });

  it('dá feedback neutro quando a consulta válida não encontra o alvo', async () => {
    api.listarOrdensPendentesSvo.mockResolvedValue([
      { ordem_id: 800, solicitacao_id: 80, local_ocorrencia: 'Outra solicitação', material_sensivel: true, confirmado_em: null },
    ]);
    render(
      <MemoryRouter initialEntries={[{ pathname: '/viagens', search: '?aba=svo', state: { agendarSolicitacaoSvoId: 99 } }]}>
        <ViagensPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('Ordem SVO indisponível para alocação.')).toBeInTheDocument();
    expect(screen.getByText('Ordem SVO indisponível para alocação.')).not.toHaveTextContent('Outra solicitação');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('não consulta nem abre o atalho sem capacidade efetiva de consultar ordens', async () => {
    sessao.perfil = 'PERSONALIZADO';
    sessao.autorizacao = autorizacaoViagens(
      ['viagens.consultar', 'SVO'],
      ['viagens.agendar', 'SVO'],
    );
    render(
      <MemoryRouter initialEntries={[{ pathname: '/viagens', search: '?aba=svo', state: { agendarSolicitacaoSvoId: 31 } }]}>
        <ViagensPage />
      </MemoryRouter>,
    );
    await screen.findByText('Coletas SVO');
    expect(api.listarOrdensPendentesSvo).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Alocar/ })).not.toBeInTheDocument();
  });

  it('classe somente leitura consulta ordens, mas não recebe ações de alocação', async () => {
    sessao.perfil = 'PERSONALIZADO';
    sessao.autorizacao = autorizacaoViagens(
      ['viagens.consultar', 'SVO'],
      ['coletas_svo.consultar_pendentes', 'SVO'],
    );
    abrir('/viagens?aba=svo');
    expect(api.listarOrdensPendentesSvo).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Av. Beira Mar, 500')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Alocar/ })).not.toBeInTheDocument();
  });

  it('nova navegação seleciona outra solicitação e fechar o modal não reabre o alvo', async () => {
    api.listarOrdensPendentesSvo.mockResolvedValue([
      { ordem_id: 901, solicitacao_id: 31, local_ocorrencia: 'Local 31', material_sensivel: false, confirmado_em: null },
      { ordem_id: 902, solicitacao_id: 32, local_ocorrencia: 'Local 32', material_sensivel: false, confirmado_em: null },
    ]);
    render(
      <MemoryRouter initialEntries={['/viagens?aba=svo']}>
        <ViagensPage />
        <ControlesAtalho />
      </MemoryRouter>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Alvo 31' }));
    let modal = await screen.findByRole('dialog');
    expect(within(modal).getByText('Solicitação SVO #31')).toBeInTheDocument();
    await userEvent.click(within(modal).getByRole('button', { name: 'Fechar' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Alvo 32' }));
    modal = await screen.findByRole('dialog');
    expect(within(modal).getByText('Solicitação SVO #32')).toBeInTheDocument();
  });

  it('descarta consulta anterior quando a navegação muda de alvo', async () => {
    let chamada = 0;
    const antiga = (() => {
      let resolver!: (ordens: any[]) => void;
      const promessa = new Promise<any[]>((resolve) => { resolver = resolve; });
      return { promessa, resolver };
    })();
    api.listarOrdensPendentesSvo.mockImplementation(() => {
      chamada += 1;
      return chamada === 1
        ? antiga.promessa
        : Promise.resolve([
            { ordem_id: 902, solicitacao_id: 32, local_ocorrencia: 'Local atual', material_sensivel: false, confirmado_em: null },
          ]);
    });
    render(
      <MemoryRouter initialEntries={['/viagens?aba=svo']}>
        <ViagensPage />
        <ControlesAtalho />
      </MemoryRouter>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Alvo 31' }));
    await userEvent.click(screen.getByRole('button', { name: 'Alvo 32' }));
    const modal = await screen.findByRole('dialog');
    expect(within(modal).getByText('Solicitação SVO #32')).toBeInTheDocument();
    await act(async () => antiga.resolver([
      { ordem_id: 901, solicitacao_id: 31, local_ocorrencia: 'Local obsoleto', material_sensivel: false, confirmado_em: null },
    ]));
    expect(screen.getByRole('dialog')).toHaveTextContent('Solicitação SVO #32');
    expect(screen.queryByText('Local obsoleto')).not.toBeInTheDocument();
  });

  it('descarta consulta pendente após troca de sessão', async () => {
    let resolver!: (ordens: any[]) => void;
    const promessa = new Promise<any[]>((resolve) => { resolver = resolve; });
    api.listarOrdensPendentesSvo.mockReturnValueOnce(promessa);
    const view = render(
      <MemoryRouter initialEntries={[{ pathname: '/viagens', search: '?aba=svo', state: { agendarSolicitacaoSvoId: 31 } }]}>
        <ViagensPage />
      </MemoryRouter>,
    );
    sessao.geracao += 1;
    sessao.autorizacao = autorizacaoViagens(['viagens.consultar', 'SVO']);
    view.rerender(
      <MemoryRouter initialEntries={[{ pathname: '/viagens', search: '?aba=svo', state: { agendarSolicitacaoSvoId: 31 } }]}>
        <ViagensPage />
      </MemoryRouter>,
    );
    await act(async () => resolver([
      { ordem_id: 901, solicitacao_id: 31, local_ocorrencia: 'Sessão antiga', material_sensivel: false, confirmado_em: null },
    ]));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText('Sessão antiga')).not.toBeInTheDocument();
  });

  it('abre o link administrativo sem aba e preserva os demais parâmetros da URL', async () => {
    abrir('/viagens?viagem=7&solicitacao=7&origem=home');

    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByText('Hospital de Lagarto')).toBeInTheDocument();
    expect(within(drawer).queryByText('Rua das Flores, 10')).not.toBeInTheDocument();
    await waitFor(() => {
      const [, search = ''] = screen.getByTestId('localizacao-atual').textContent?.split('?') ?? [];
      const params = new URLSearchParams(search);
      expect(params.get('aba')).toBe('administrativo');
      expect(params.get('origem')).toBe('home');
      expect(params.has('viagem')).toBe(false);
      expect(params.has('solicitacao')).toBe(false);
    });
  });

  it('prioriza o alvo administrativo sobre aba inválida e valida os dois identificadores', async () => {
    abrir('/viagens?aba=svo&viagem=7&solicitacao=7&origem=home');

    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByText('Hospital de Lagarto')).toBeInTheDocument();
    await waitFor(() => {
      const [, search = ''] = screen.getByTestId('localizacao-atual').textContent?.split('?') ?? [];
      const params = new URLSearchParams(search);
      expect(params.get('aba')).toBe('administrativo');
      expect(params.get('origem')).toBe('home');
      expect(params.has('viagem')).toBe(false);
      expect(params.has('solicitacao')).toBe(false);
    });
  });

  it('recusa um link com identificadores administrativos divergentes', async () => {
    api.listar.mockResolvedValue([
      viagem(7, 'ADMINISTRATIVA', 'Hospital de Lagarto'),
      viagem(7, 'SVO', 'Rua das Flores, 10'),
    ]);
    abrir('/viagens?aba=svo&viagem=8&solicitacao=7&origem=home');
    expect(await screen.findByText('Viagem indisponível para consulta.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => {
      const [, search = ''] = screen.getByTestId('localizacao-atual').textContent?.split('?') ?? [];
      const params = new URLSearchParams(search);
      expect(params.get('aba')).toBe('administrativo');
      expect(params.get('origem')).toBe('home');
      expect(params.has('viagem')).toBe(false);
      expect(params.has('solicitacao')).toBe(false);
    });
  });

  it('abre um deep link legado identificado somente pela solicitação', async () => {
    api.listar.mockResolvedValue([
      { ...viagem(8, 'ADMINISTRATIVA', 'Unidade legado'), solicitacao_id: 8 },
    ]);
    abrir('/viagens?solicitacao=8&origem=legado');

    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByText('Unidade legado')).toBeInTheDocument();
    await waitFor(() => {
      const [, search = ''] = screen.getByTestId('localizacao-atual').textContent?.split('?') ?? [];
      const params = new URLSearchParams(search);
      expect(params.get('aba')).toBe('administrativo');
      expect(params.get('origem')).toBe('legado');
      expect(params.has('viagem')).toBe(false);
      expect(params.has('solicitacao')).toBe(false);
    });
  });

  it('mostra resposta neutra e consome um identificador de viagem inexistente', async () => {
    api.listar.mockResolvedValue([viagem(7, 'ADMINISTRATIVA', 'Outra viagem')]);
    abrir('/viagens?aba=administrativo&viagem=99&origem=legado');

    expect(await screen.findByText('Viagem indisponível para consulta.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => {
      const [, search = ''] = screen.getByTestId('localizacao-atual').textContent?.split('?') ?? [];
      const params = new URLSearchParams(search);
      expect(params.get('aba')).toBe('administrativo');
      expect(params.get('origem')).toBe('legado');
      expect(params.has('viagem')).toBe(false);
      expect(params.has('solicitacao')).toBe(false);
    });
  });

  it('não expõe uma viagem SVO com o mesmo identificador pelo link administrativo', async () => {
    sessao.perfil = 'GESTOR_SVO';
    api.listar.mockResolvedValue([viagem(7, 'SVO', 'Rua das Flores, 10')]);
    abrir('/viagens?aba=svo&viagem=7&solicitacao=7&origem=home');

    expect(await screen.findByText('Viagem indisponível para consulta.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(await screen.findByText('Rua das Flores, 10')).toBeInTheDocument();
    await waitFor(() => {
      const [, search = ''] = screen.getByTestId('localizacao-atual').textContent?.split('?') ?? [];
      const params = new URLSearchParams(search);
      expect(params.get('aba')).toBe('svo');
      expect(params.get('origem')).toBe('home');
      expect(params.has('viagem')).toBe(false);
      expect(params.has('solicitacao')).toBe(false);
    });
  });

  it('mantém o deep link na URL quando a lista falha temporariamente', async () => {
    api.listar.mockRejectedValueOnce(new Error('offline'));
    abrir('/viagens?aba=administrativo&viagem=7&solicitacao=7&origem=home');

    expect(await screen.findByText(/offline/i)).toBeInTheDocument();
    expect(screen.getByTestId('localizacao-atual')).toHaveTextContent(
      '/viagens?aba=administrativo&viagem=7&solicitacao=7&origem=home',
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('preserva o alvo após falha transitória e abre o drawer correto após tentar novamente', async () => {
    api.listar
      .mockRejectedValueOnce(new Error('Falha temporária'))
      .mockResolvedValueOnce([
        { ...viagem(7, 'ADMINISTRATIVA', 'Hospital após retry'), solicitacao_id: 7 },
        { ...viagem(7, 'SVO', 'Rua SVO que não deve abrir'), solicitacao_id: 7 },
      ]);
    const user = userEvent.setup();
    abrir('/viagens?aba=administrativo&viagem=7&solicitacao=7&origem=solicitacoes&filtro=preservado');

    expect(await screen.findByText('Falha temporária')).toBeInTheDocument();
    expect(screen.getByTestId('localizacao-atual')).toHaveTextContent(
      '/viagens?aba=administrativo&viagem=7&solicitacao=7&origem=solicitacoes&filtro=preservado',
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByText('Hospital após retry')).toBeInTheDocument();
    expect(within(drawer).queryByText('Rua SVO que não deve abrir')).not.toBeInTheDocument();
    expect(api.listar).toHaveBeenCalledTimes(2);

    await waitFor(() => {
      const [, search = ''] = screen.getByTestId('localizacao-atual').textContent?.split('?') ?? [];
      const params = new URLSearchParams(search);
      expect(params.get('aba')).toBe('administrativo');
      expect(params.get('origem')).toBe('solicitacoes');
      expect(params.get('filtro')).toBe('preservado');
      expect(params.has('viagem')).toBe(false);
      expect(params.has('solicitacao')).toBe(false);
    });
  });
});

describe('ViagensPage: status e ações da coleta SVO por perfil (SCRUM-110)', () => {
  const gpsOriginal = RECURSOS_BACKEND.gpsObrigatorio;
  const coleta = (status: Viagem['status']): Viagem => ({
    ...viagem(7, 'SVO', 'Rua das Flores, 10'),
    status,
    solicitacao_id: 31,
  });
  const linhaDaColeta = () => screen.getByText('Rua das Flores, 10').closest('tr')!;

  beforeEach(() => {
    vi.clearAllMocks();
    RECURSOS_BACKEND.gpsObrigatorio = false;
    api.listar.mockReset();
    api.registrarChegadaLocalSvo.mockReset();
    sessao.perfil = 'ADMINISTRADOR';
    api.listarAlertasSvo.mockResolvedValue([]);
    api.listarOrdensPendentesSvo.mockResolvedValue([]);
    vi.mocked(veiculosApi.listar).mockResolvedValue([]);
    vi.mocked(veiculosApi.listarOcupacaoSvo).mockResolvedValue([]);
    vi.mocked(motoristasApi.listar).mockResolvedValue([]);
  });

  afterEach(() => {
    RECURSOS_BACKEND.gpsObrigatorio = gpsOriginal;
  });

  it.each([
    ['EM_ANDAMENTO', 'A caminho'],
    ['NO_LOCAL', 'No local'],
    ['CONCLUIDA', 'Concluída'],
  ] as const)('apresenta a coleta SVO %s como "%s"', async (status, rotulo) => {
    api.listar.mockResolvedValue([coleta(status)]);
    abrir('/viagens?aba=svo');

    expect(await screen.findByText('Rua das Flores, 10')).toBeInTheDocument();
    expect(within(linhaDaColeta()).getByText(rotulo)).toBeInTheDocument();
  });

  it('Motorista SVO inicia a coleta agendada e finaliza a coleta a caminho ou no local', async () => {
    sessao.perfil = 'MOTORISTA_SVO';

    api.listar.mockResolvedValue([coleta('AGENDADA')]);
    const agendada = render(
      <MemoryRouter>
        <ViagensPage />
      </MemoryRouter>,
    );
    await screen.findByText('Rua das Flores, 10');
    expect(within(linhaDaColeta()).getByRole('button', { name: /Iniciar/ })).toBeInTheDocument();
    agendada.unmount();

    for (const status of ['EM_ANDAMENTO', 'NO_LOCAL'] as const) {
      api.listar.mockResolvedValue([coleta(status)]);
      const tela = render(
        <MemoryRouter>
          <ViagensPage />
        </MemoryRouter>,
      );
      await screen.findByText('Rua das Flores, 10');
      if (status === 'EM_ANDAMENTO') {
        expect(within(linhaDaColeta()).getByRole('button', { name: /Cheguei ao local/ })).toBeInTheDocument();
        await userEvent.click(within(linhaDaColeta()).getByRole('button', { name: /Ações da viagem/ }));
        expect(screen.getByRole('menuitem', { name: /Finalizar/ })).toBeInTheDocument();
      } else {
        expect(within(linhaDaColeta()).getByRole('button', { name: /Finalizar/ }), status).toBeInTheDocument();
      }
      tela.unmount();
    }
  });

  it('Motorista SVO não vê ações na coleta concluída', async () => {
    sessao.perfil = 'MOTORISTA_SVO';
    api.listar.mockResolvedValue([coleta('CONCLUIDA')]);
    abrir();

    await screen.findByText('Rua das Flores, 10');
    expect(within(linhaDaColeta()).queryByRole('button', { name: /Iniciar|Finalizar|Cancelar/ })).not.toBeInTheDocument();
  });

  it.each(['GESTOR_SVO', 'ADMINISTRADOR'] as const)(
    '%s acompanha a coleta no local sem Iniciar nem Finalizar',
    async (perfil) => {
      sessao.perfil = perfil;
      api.listar.mockResolvedValue([coleta('NO_LOCAL')]);
      abrir('/viagens?aba=svo');

      await screen.findByText('Rua das Flores, 10');
      expect(within(linhaDaColeta()).getByText('No local')).toBeInTheDocument();
      expect(within(linhaDaColeta()).queryByRole('button', { name: /Iniciar|Finalizar/ })).not.toBeInTheDocument();

      await userEvent.click(screen.getByText('Rua das Flores, 10'));
      const drawer = await screen.findByRole('dialog');
      expect(within(drawer).queryByRole('button', { name: /Iniciar viagem|Finalizar viagem/ })).not.toBeInTheDocument();
    },
  );

  it.each(['GESTOR_SVO', 'ADMINISTRADOR'] as const)(
    '%s não inicia coleta SVO agendada',
    async (perfil) => {
      sessao.perfil = perfil;
      api.listar.mockResolvedValue([coleta('AGENDADA')]);
      abrir('/viagens?aba=svo');

      await screen.findByText('Rua das Flores, 10');
      expect(within(linhaDaColeta()).queryByRole('button', { name: /Iniciar/ })).not.toBeInTheDocument();
    },
  );

  it('viagem administrativa mantém Finalizar para quem executa a frota administrativa', async () => {
    api.listar.mockResolvedValue([
      { ...viagem(3, 'ADMINISTRATIVA', 'Hospital de Lagarto'), status: 'EM_ANDAMENTO' },
    ]);
    abrir();

    const linha = (await screen.findByText('Hospital de Lagarto')).closest('tr')!;
    expect(within(linha).getByRole('button', { name: /Finalizar/ })).toBeInTheDocument();
    expect(within(linha).queryByText('A caminho')).not.toBeInTheDocument();
  });

  it.each(['GESTOR_SVO', 'ADMINISTRADOR', 'GESTOR_FROTA', 'MOTORISTA_FROTA', 'SOLICITANTE', 'INTEGRANTE_SVO'])(
    '%s não registra a chegada na lista ou nos detalhes',
    async (perfil) => {
      sessao.perfil = perfil;
      api.listar.mockResolvedValue([coleta('EM_ANDAMENTO')]);
      abrir('/viagens?aba=svo');
      if (['GESTOR_SVO', 'ADMINISTRADOR'].includes(perfil)) {
        await screen.findByText('Rua das Flores, 10');
        await userEvent.click(linhaDaColeta());
        expect(await screen.findByRole('dialog')).toBeInTheDocument();
      }
      expect(screen.queryByRole('button', { name: 'Cheguei ao local' })).not.toBeInTheDocument();
      expect(api.registrarChegadaLocalSvo).not.toHaveBeenCalled();
    },
  );

  it.each(['AGENDADA', 'NO_LOCAL', 'CONCLUIDA', 'CANCELADA'] as const)(
    'Motorista SVO não registra chegada com status %s',
    async (status) => {
      sessao.perfil = 'MOTORISTA_SVO';
      api.listar.mockResolvedValue([coleta(status)]);
      abrir();
      await screen.findByText('Rua das Flores, 10');
      await userEvent.click(linhaDaColeta());
      expect(await screen.findByRole('dialog')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Cheguei ao local' })).not.toBeInTheDocument();
    },
  );

  it('sincroniza lista e drawer após confirmar o PATCH, sem depender de recarregar a lista', async () => {
    sessao.perfil = 'MOTORISTA_SVO';
    api.listar.mockResolvedValueOnce([coleta('EM_ANDAMENTO')]).mockRejectedValueOnce(new Error('GET indisponível'));
    let confirmar!: (viagemAtualizada: Viagem) => void;
    api.registrarChegadaLocalSvo.mockReturnValueOnce(new Promise((resolve) => { confirmar = resolve; }));
    abrir();

    await screen.findByText('Rua das Flores, 10');
    const tr = linhaDaColeta();
    const linha = within(tr);
    const chegadaNaLista = linha.getByRole('button', { name: 'Cheguei ao local' });
    await userEvent.click(tr);
    const drawer = within(await screen.findByRole('dialog'));
    const chegadaNoDrawer = drawer.getByRole('button', { name: 'Cheguei ao local' });

    act(() => {
      fireEvent.click(chegadaNoDrawer);
      fireEvent.click(chegadaNaLista);
    });

    expect(api.registrarChegadaLocalSvo).toHaveBeenCalledExactlyOnceWith(7);
    expect(drawer.getByText('A caminho')).toBeInTheDocument();
    expect(linha.getByText('A caminho')).toBeInTheDocument();
    expect(drawer.getByRole('button', { name: 'Registrando chegada…' })).toBeDisabled();
    expect(chegadaNaLista.closest('[inert]')).not.toBeNull();
    expect(linha.getByText('Registrando chegada…', { selector: 'button' })).toBeDisabled();

    await act(async () => confirmar(coleta('NO_LOCAL')));
    expect(drawer.getByText('No local')).toBeInTheDocument();
    expect(drawer.getByText('Chegada ao local registrada.')).toBeInTheDocument();
    expect(drawer.queryByRole('button', { name: 'Cheguei ao local' })).not.toBeInTheDocument();
    expect(drawer.getByRole('button', { name: 'Finalizar viagem' })).toBeEnabled();
    expect(linha.getByText('No local')).toBeInTheDocument();
    expect(linha.queryByRole('button', { name: 'Finalizar' })).not.toBeInTheDocument();
    expect(api.listar).toHaveBeenCalledTimes(1);

    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(linha.getByRole('button', { name: 'Finalizar' })).toBeEnabled();
    await userEvent.click(tr);
    expect(within(await screen.findByRole('dialog')).getByText('No local')).toBeInTheDocument();
  });

  it.each([
    new ApiError('Sua sessão expirou.', 401),
    new ApiError('Acesso negado.', 403),
    new ApiError('Não foi possível conectar ao servidor.', 0),
    new ApiError('O servidor demorou a responder. Tente novamente.', 0),
  ])('exibe a falha %s com o status original e libera o botão', async (error) => {
    sessao.perfil = 'MOTORISTA_SVO';
    api.listar.mockResolvedValue([coleta('EM_ANDAMENTO')]);
    api.registrarChegadaLocalSvo.mockRejectedValueOnce(error);
    abrir();

    await userEvent.click(await screen.findByRole('button', { name: 'Cheguei ao local' }));
    expect(await screen.findByText(error.message)).toBeInTheDocument();
    expect(within(linhaDaColeta()).getByText('A caminho')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cheguei ao local' })).toBeEnabled();
  });

  it('revalida a coleta com o servidor após receber 409', async () => {
    sessao.perfil = 'MOTORISTA_SVO';
    api.listar.mockResolvedValueOnce([coleta('EM_ANDAMENTO')]).mockResolvedValueOnce([coleta('NO_LOCAL')]);
    api.registrarChegadaLocalSvo.mockRejectedValueOnce(new ApiError('A coleta mudou de status.', 409));
    abrir();

    await userEvent.click(await screen.findByRole('button', { name: 'Cheguei ao local' }));
    expect(await screen.findByText('A coleta mudou de status.')).toBeInTheDocument();
    expect(within(linhaDaColeta()).getByText('No local')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cheguei ao local' })).not.toBeInTheDocument();
    expect(api.listar).toHaveBeenCalledTimes(2);
  });

  it('preserva o status e apresenta a falha de atualização após um conflito', async () => {
    sessao.perfil = 'MOTORISTA_SVO';
    api.listar.mockResolvedValueOnce([coleta('EM_ANDAMENTO')]).mockRejectedValueOnce(new Error('Sem conexão'));
    api.registrarChegadaLocalSvo.mockRejectedValueOnce(new ApiError('A coleta mudou de status.', 409));
    abrir();

    await userEvent.click(await screen.findByRole('button', { name: 'Cheguei ao local' }));
    expect(await screen.findByText(/Não foi possível atualizar o status/)).toBeInTheDocument();
    expect(within(linhaDaColeta()).getByText('A caminho')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cheguei ao local' })).toBeEnabled();
  });

  it('remove a ordem da lista quando o PATCH retorna 404 e a consulta confirma a ausência', async () => {
    sessao.perfil = 'MOTORISTA_SVO';
    api.listar.mockResolvedValueOnce([coleta('EM_ANDAMENTO')]).mockResolvedValueOnce([]);
    api.registrarChegadaLocalSvo.mockRejectedValueOnce(new ApiError('Coleta inexistente.', 404));
    abrir();

    await userEvent.click(await screen.findByRole('button', { name: 'Cheguei ao local' }));
    expect(await screen.findByText('Coleta inexistente.')).toBeInTheDocument();
    expect(screen.queryByText('Rua das Flores, 10')).not.toBeInTheDocument();
  });

  it('exibe uma mensagem segura quando a API falha internamente', async () => {
    sessao.perfil = 'MOTORISTA_SVO';
    api.listar.mockResolvedValue([coleta('EM_ANDAMENTO')]);
    api.registrarChegadaLocalSvo.mockRejectedValueOnce(new ApiError('Detalhes internos do servidor', 500));
    abrir();

    await userEvent.click(await screen.findByRole('button', { name: 'Cheguei ao local' }));
    expect(await screen.findByText(/O servidor não conseguiu confirmar a chegada/)).toBeInTheDocument();
    expect(screen.queryByText('Detalhes internos do servidor')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cheguei ao local' })).toBeEnabled();
  });

  const opcoesDoFiltroDeStatus = () =>
    Array.from(
      (screen.getByLabelText('Filtrar por status') as HTMLSelectElement).querySelectorAll('option'),
    ).map((opcao) => opcao.textContent);

  it('filtro de status da aba SVO oferece "A caminho" e "No local"', async () => {
    api.listar.mockResolvedValue([coleta('NO_LOCAL')]);
    abrir('/viagens?aba=svo');

    await screen.findByText('Rua das Flores, 10');
    expect(opcoesDoFiltroDeStatus()).toEqual(
      expect.arrayContaining(['A caminho', 'No local']),
    );
  });

  it('filtro de status da aba Administrativo não oferece "No local" nem "A caminho"', async () => {
    api.listar.mockResolvedValue([
      { ...viagem(3, 'ADMINISTRATIVA', 'Hospital de Lagarto'), status: 'EM_ANDAMENTO' },
    ]);
    abrir();

    await screen.findByText('Hospital de Lagarto');
    const opcoes = opcoesDoFiltroDeStatus();
    expect(opcoes).toContain('Em Andamento');
    expect(opcoes).not.toContain('No local');
    expect(opcoes).not.toContain('A caminho');
  });
});

vi.mock('../services/api/evidenciasOdometroApi', () => ({
  evidenciasOdometroApi: { enviar: vi.fn(), consultar: vi.fn(), arquivo: vi.fn(), configuracao: vi.fn() },
}));

describe('ViagensPage: fotos do odômetro no detalhe (SCRUM-207)', () => {
  const concluida = { ...viagem(7, 'ADMINISTRATIVA', 'Hospital de Lagarto'), status: 'CONCLUIDA' as const, km_inicial: 100, km_final: 150 };

  beforeEach(() => {
    vi.clearAllMocks();
    sessao.perfil = 'GESTOR_FROTA';
    api.listar.mockResolvedValue([concluida]);
    api.listarAlertasSvo.mockResolvedValue([]);
    vi.mocked(evidenciasOdometroApi.configuracao).mockResolvedValue({ fotos_disponiveis: true, excecoes_disponiveis: false });
    vi.mocked(evidenciasOdometroApi.consultar).mockReturnValue(new Promise(() => {}));
  });

  afterEach(() => {
    sessao.perfil = 'ADMINISTRADOR';
  });

  it('o detalhe não oferece fotos quando o armazenamento está indisponível', async () => {
    vi.mocked(evidenciasOdometroApi.configuracao).mockResolvedValue({ fotos_disponiveis: false, excecoes_disponiveis: false });
    abrir();
    fireEvent.click(await screen.findByTitle('Clique para ver os detalhes da viagem'));
    expect(await screen.findByText('Viagem #7')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Fotos do odômetro/ })).not.toBeInTheDocument();
  });

  it('Gestor de Frota abre as fotos da viagem administrativa', async () => {
    abrir();
    fireEvent.click(await screen.findByTitle('Clique para ver os detalhes da viagem'));
    fireEvent.click(await screen.findByRole('button', { name: /Fotos do odômetro/ }));
    expect(await screen.findByText(/Fotos do odômetro · Viagem administrativa #7/)).toBeInTheDocument();
    expect(evidenciasOdometroApi.consultar).toHaveBeenCalledWith(expect.objectContaining({ id: 7, tipo_operacao: 'ADMINISTRATIVA' }));
  });
});

describe('ViagensPage: ordenação da tabela', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessao.perfil = 'ADMINISTRADOR';
    api.listarAlertasSvo.mockResolvedValue([]);
    api.listarOrdensPendentesSvo.mockResolvedValue([]);
    vi.mocked(veiculosApi.listar).mockResolvedValue([]);
    vi.mocked(veiculosApi.listarOcupacaoSvo).mockResolvedValue([]);
    vi.mocked(motoristasApi.listar).mockResolvedValue([]);
    api.listar.mockResolvedValue([
      { ...viagem(1, 'ADMINISTRATIVA', 'Bravo'), motorista_nome: 'Carlos', km_inicial: 500 },
      { ...viagem(3, 'ADMINISTRATIVA', 'Alfa'), motorista_nome: 'Ana', km_inicial: null },
      { ...viagem(2, 'ADMINISTRATIVA', 'Charlie'), motorista_nome: 'Bruno', km_inicial: 100 },
    ]);
  });

  const tabela = () =>
    screen.getByRole('columnheader', { name: /Odômetro/ }).closest('table') as HTMLTableElement;
  const destinosNaOrdem = () =>
    within(tabela())
      .getAllByRole('row')
      .slice(1)
      .map((linha) => ['Alfa', 'Bravo', 'Charlie'].find((d) => linha.textContent?.includes(d)));
  const idsNaOrdem = () =>
    within(tabela())
      .getAllByRole('row')
      .slice(1)
      .map((linha) => Number(linha.getAttribute('data-viagem-id')));

  it('abre com as viagens mais recentes primeiro', async () => {
    abrir();
    await screen.findByText('Alfa');
    expect(destinosNaOrdem()).toEqual(['Alfa', 'Charlie', 'Bravo']);
    expect(screen.queryByRole('columnheader', { name: /^ID/ })).not.toBeInTheDocument();
  });

  it('alterna crescente e decrescente em colunas simples e compostas, sem ordenar Ações', async () => {
    const user = userEvent.setup();
    abrir();
    await screen.findByText('Alfa');

    const motorista = screen.getByRole('button', { name: /Motorista/ });
    await user.click(motorista);
    expect(destinosNaOrdem()).toEqual(['Alfa', 'Charlie', 'Bravo']);
    expect(screen.getByRole('columnheader', { name: /Motorista/ })).toHaveAttribute('aria-sort', 'ascending');
    await user.click(motorista);
    expect(destinosNaOrdem()).toEqual(['Bravo', 'Charlie', 'Alfa']);

    expect(within(tabela()).getByRole('columnheader', { name: 'Origem / Destino' })).toHaveAttribute('aria-sort', 'none');
    expect(within(tabela()).getByRole('columnheader', { name: 'Veículo' })).toHaveAttribute('aria-sort', 'none');
    expect(within(tabela()).getByRole('columnheader', { name: 'Odômetro / Km' })).toHaveAttribute('aria-sort', 'none');
    expect(within(tabela()).getByRole('columnheader', { name: 'Ações' })).not.toHaveAttribute('aria-sort');

    const trajeto = within(tabela()).getByRole('button', { name: /Origem \/ Destino/ });
    await user.click(trajeto);
    expect(within(tabela()).getByRole('columnheader', { name: 'Origem / Destino' })).toHaveAttribute('aria-sort', 'ascending');
    await user.click(trajeto);
    expect(within(tabela()).getByRole('columnheader', { name: 'Origem / Destino' })).toHaveAttribute('aria-sort', 'descending');

    const veiculo = within(tabela()).getByRole('button', { name: /Veículo/ });
    await user.click(veiculo);
    expect(within(tabela()).getByRole('columnheader', { name: 'Veículo' })).toHaveAttribute('aria-sort', 'ascending');

    const odometro = within(tabela()).getByRole('button', { name: /Odômetro \/ Km/ });
    await user.click(odometro);
    expect(within(tabela()).getByRole('columnheader', { name: 'Odômetro / Km' })).toHaveAttribute('aria-sort', 'ascending');
  });

  it('o clique no cabeçalho não abre o painel da viagem', async () => {
    abrir();
    await screen.findByText('Alfa');
    await userEvent.click(screen.getByRole('button', { name: /Status/ }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('ordena as viagens da aba SVO por motorista', async () => {
    api.listar.mockResolvedValue([
      { ...viagem(7, 'SVO', 'Destino AA'), motorista_nome: 'Zélia' },
      { ...viagem(6, 'SVO', 'Destino A'), motorista_nome: 'Ana' },
    ]);
    abrir('/viagens?aba=svo');
    await screen.findByText('Destino A');

    await userEvent.click(screen.getByRole('button', { name: /Motorista/ }));
    expect(idsNaOrdem()).toEqual([6, 7]);
  });

  it('compara origem e destino campo a campo nas duas direções', async () => {
    api.listar.mockResolvedValue([
      { ...viagem(1, 'ADMINISTRATIVA', 'Z'), origem: 'A' },
      { ...viagem(2, 'ADMINISTRATIVA', 'A'), origem: 'AA' },
      { ...viagem(3, 'ADMINISTRATIVA', 'BC'), origem: 'A' },
      { ...viagem(8, 'ADMINISTRATIVA', 'C'), origem: 'AB' },
      { ...viagem(5, 'ADMINISTRATIVA', 'B'), origem: 'A' },
      { ...viagem(6, 'ADMINISTRATIVA', 'Z'), origem: 'A' },
    ]);
    abrir();
    await screen.findByText('C');

    const user = userEvent.setup();
    const cabecalho = screen.getByRole('button', { name: /Origem \/ Destino/ });
    await user.click(cabecalho);
    expect(idsNaOrdem()).toEqual([5, 3, 6, 1, 2, 8]);
    await user.click(cabecalho);
    expect(idsNaOrdem()).toEqual([8, 2, 6, 1, 3, 5]);
  });

  it('compara modelo e placa campo a campo nas duas direções', async () => {
    api.listar.mockResolvedValue([
      { ...viagem(1, 'ADMINISTRATIVA', 'Linha 1'), veiculo_modelo: 'Ford', veiculo_placa: 'XYZ 9' },
      { ...viagem(2, 'ADMINISTRATIVA', 'Linha 2'), veiculo_modelo: 'Ford Transit', veiculo_placa: 'AAA 1' },
      { ...viagem(3, 'ADMINISTRATIVA', 'Linha 3'), veiculo_modelo: 'Ford', veiculo_placa: 'ABC 2' },
      { ...viagem(4, 'ADMINISTRATIVA', 'Linha 4'), veiculo_modelo: 'Ford', veiculo_placa: 'ABC 2' },
    ]);
    abrir();
    await screen.findByText('Linha 1');

    const user = userEvent.setup();
    const cabecalho = screen.getByRole('button', { name: /Veículo/ });
    await user.click(cabecalho);
    expect(idsNaOrdem()).toEqual([4, 3, 1, 2]);
    await user.click(cabecalho);
    expect(idsNaOrdem()).toEqual([2, 1, 4, 3]);
  });

  it('ordena o trajeto na aba SVO', async () => {
    api.listar.mockResolvedValue([
      { ...viagem(7, 'SVO', 'Destino AA'), origem: 'AA' },
      { ...viagem(6, 'SVO', 'Destino A'), origem: 'A' },
    ]);
    abrir('/viagens?aba=svo');
    await screen.findByText('Destino A');
    await userEvent.click(screen.getByRole('button', { name: /Origem \/ Destino/ }));
    expect(idsNaOrdem()).toEqual([6, 7]);
  });

  it('mantém odômetros ausentes no fim nas duas direções e considera zero válido', async () => {
    api.listar.mockResolvedValue([
      { ...viagem(1, 'ADMINISTRATIVA', 'Linha 1'), km_inicial: 5 },
      { ...viagem(2, 'ADMINISTRATIVA', 'Linha 2'), km_inicial: 0 },
      { ...viagem(3, 'ADMINISTRATIVA', 'Linha 3'), km_inicial: null },
      { ...viagem(4, 'ADMINISTRATIVA', 'Linha 4'), km_inicial: 2 },
    ]);
    abrir();
    await screen.findByText('Linha 1');

    const odometro = screen.getByRole('button', { name: /Odômetro \/ Km/ });
    await userEvent.click(odometro);
    expect(idsNaOrdem()).toEqual([2, 4, 1, 3]);
    await userEvent.click(odometro);
    expect(idsNaOrdem()).toEqual([1, 4, 2, 3]);
  });

  it('mantém campos compostos ausentes no fim nos dois sentidos e aceita whitespace como ausente', async () => {
    api.listar.mockResolvedValue([
      { ...viagem(1, 'ADMINISTRATIVA', 'X'), origem: 'A', destino: 'X', veiculo_modelo: 'Sedan', veiculo_placa: 'XYZ 1' },
      { ...viagem(2, 'ADMINISTRATIVA', '—'), origem: 'A', destino: '   ', veiculo_modelo: 'Sedan', veiculo_placa: '   ' },
      { ...viagem(3, 'ADMINISTRATIVA', 'Centro'), origem: 'A', destino: 'Centro', veiculo_modelo: 'Sedan', veiculo_placa: 'ABC 2' },
      { ...viagem(4, 'ADMINISTRATIVA', 'Destino B'), origem: 'B', destino: 'Destino B', veiculo_modelo: 'SUV', veiculo_placa: 'BBB 3' },
      { ...viagem(5, 'ADMINISTRATIVA', '—'), origem: 'B', destino: null, veiculo_modelo: 'SUV', veiculo_placa: null },
      { ...viagem(6, 'ADMINISTRATIVA', 'Aeroporto'), origem: null, destino: 'Aeroporto', veiculo_modelo: null, veiculo_placa: 'AAA 4' },
      { ...viagem(7, 'ADMINISTRATIVA', '—'), origem: 'A', destino: undefined, veiculo_modelo: 'Sedan', veiculo_placa: undefined },
      { ...viagem(8, 'ADMINISTRATIVA', 'Z'), origem: '', destino: 'Z', veiculo_modelo: '', veiculo_placa: '' },
      { ...viagem(9, 'ADMINISTRATIVA', 'Zeta'), origem: '   ', destino: 'Zeta', veiculo_modelo: '   ', veiculo_placa: 'ZZZ' },
    ] as unknown as Viagem[]);
    abrir();
    await screen.findByText('Aeroporto');

    const trajeto = screen.getByRole('button', { name: /Origem \/ Destino/ });
    await userEvent.click(trajeto);
    expect(idsNaOrdem()).toEqual([3, 1, 7, 2, 4, 5, 6, 8, 9]);
    await userEvent.click(trajeto);
    expect(idsNaOrdem()).toEqual([4, 5, 1, 3, 7, 2, 9, 8, 6]);

    const veiculo = screen.getByRole('button', { name: /Veículo/ });
    await userEvent.click(veiculo);
    expect(idsNaOrdem()).toEqual([3, 1, 7, 2, 4, 5, 6, 9, 8]);
    await userEvent.click(veiculo);
    expect(idsNaOrdem()).toEqual([4, 5, 1, 3, 7, 2, 9, 6, 8]);
  });

  it('ordena a lista filtrada inteira antes da paginação e volta à primeira página', async () => {
    api.listar.mockResolvedValue(
      Array.from({ length: 12 }, (_, index) => {
        const id = index + 1;
        return {
          ...viagem(id, 'ADMINISTRATIVA', id === 1 ? 'Alvo norte' : id === 2 ? 'Alvo sul' : `Destino ${id}`),
          origem: id === 1 ? 'A' : id === 2 ? 'B' : 'Sede FSPH',
          motorista_nome: id === 1 ? 'Ana' : id === 2 ? 'Bruno' : 'Carlos',
        };
      }),
    );
    abrir();
    await screen.findByText('Destino 12');

    const user = userEvent.setup();
    expect(idsNaOrdem()).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
    await user.click(screen.getByRole('button', { name: 'Próxima página' }));
    expect(idsNaOrdem()).toEqual([2, 1]);
    expect(screen.getByText(/Exibindo/)).toHaveTextContent('Exibindo 11–12 de 12 registros');

    await user.click(screen.getByRole('button', { name: /Motorista/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: '1' })).toHaveAttribute('aria-current', 'page'));
    expect(idsNaOrdem()[0]).toBe(1);
    expect(screen.getByText(/Exibindo/)).toHaveTextContent('Exibindo 1–10 de 12 registros');

    await user.click(screen.getByRole('button', { name: /Filtrar/ }));
    const busca = screen.getByPlaceholderText('Buscar por trajeto, condutor ou placa...');
    await user.type(busca, 'Alvo');
    expect(await screen.findByText('Alvo sul')).toBeInTheDocument();
    expect(idsNaOrdem()).toEqual([1, 2]);
    expect(screen.getByText(/Exibindo/)).toHaveTextContent('Exibindo 1–2 de 2 registros');

    await user.click(screen.getByRole('button', { name: /Motorista/ }));
    expect(busca).toHaveValue('Alvo');
    expect(idsNaOrdem()).toEqual([2, 1]);
    expect(screen.getByText(/Exibindo/)).toHaveTextContent('Exibindo 1–2 de 2 registros');
  });

  it('mantém datas inválidas no fim ao ordenar por Horários', async () => {
    api.listar.mockResolvedValue([
      { ...viagem(1, 'ADMINISTRATIVA', 'Linha 1'), km_inicial: 5, inicio_previsto: '2026-01-01T10:00:00Z' },
      { ...viagem(2, 'ADMINISTRATIVA', 'Linha 2'), km_inicial: 0, inicio_previsto: 'data inválida' },
      { ...viagem(3, 'ADMINISTRATIVA', 'Linha 3'), km_inicial: null, inicio_previsto: '2026-01-02T10:00:00Z' },
      { ...viagem(4, 'ADMINISTRATIVA', 'Linha 4'), km_inicial: 2, inicio_previsto: '   ' },
    ]);
    abrir();
    await screen.findByText('Linha 1');

    const user = userEvent.setup();
    const horarios = screen.getByRole('button', { name: /Horários/ });
    await user.click(horarios);
    expect(idsNaOrdem()).toEqual([1, 3, 4, 2]);
    await user.click(horarios);
    expect(idsNaOrdem()).toEqual([3, 1, 4, 2]);
  });

  it('os indicadores filtram a tabela; clicar de novo volta a todos', async () => {
    const user = userEvent.setup();
    api.listar.mockResolvedValue([
      { ...viagem(1, 'ADMINISTRATIVA', 'Alfa'), status: 'CONCLUIDA' },
      { ...viagem(2, 'ADMINISTRATIVA', 'Bravo'), status: 'AGENDADA' },
    ]);
    abrir();
    await screen.findByText('Alfa');

    const concluidas = screen.getByRole('button', { name: /Concluídas/ });
    await user.click(concluidas);
    expect(concluidas).toHaveAttribute('aria-pressed', 'true');
    expect(destinosNaOrdem()).toEqual(['Alfa']);
    expect(screen.getByLabelText('Filtrar por status')).toHaveValue('CONCLUIDA');

    await user.click(concluidas);
    expect(destinosNaOrdem()).toEqual(['Bravo', 'Alfa']);
    expect(screen.getByRole('button', { name: /Total de Viagens|Total/ })).toHaveAttribute('aria-pressed', 'true');
  });

  it('no SVO, Em Andamento junta a caminho e no local', async () => {
    const user = userEvent.setup();
    api.listar.mockResolvedValue([
      { ...viagem(1, 'SVO', 'Alfa'), status: 'EM_ANDAMENTO' },
      { ...viagem(2, 'SVO', 'Bravo'), status: 'NO_LOCAL' },
      { ...viagem(3, 'SVO', 'Charlie'), status: 'AGENDADA' },
    ]);
    abrir('/viagens?aba=svo');
    await screen.findByText('Alfa');

    await user.click(screen.getByRole('button', { name: /Em Andamento/ }));
    expect(destinosNaOrdem()).toEqual(['Bravo', 'Alfa']);
    expect(screen.getByLabelText('Filtrar por status')).toHaveValue('EM_CURSO');
  });

  it.each([
    ['ADMINISTRATIVA', 'ADMINISTRADOR', 'Enter', false],
    ['ADMINISTRATIVA', 'ADMINISTRADOR', 'Space', true],
    ['SVO', 'MOTORISTA_SVO', 'Enter', false],
    ['SVO', 'MOTORISTA_SVO', 'Space', true],
  ] as const)('abre viagem concluída %s por %s e restaura foco ao fechar com Escape', async (operacao, perfil, tecla, mobile) => {
    const originalMatchMedia = window.matchMedia;
    if (mobile) {
      window.matchMedia = vi.fn().mockImplementation((media: string) => ({
        matches: false,
        media,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })) as typeof window.matchMedia;
    }

    const user = userEvent.setup();
    sessao.perfil = perfil;
    api.listar.mockResolvedValue([
      { ...viagem(10, operacao, 'Destino Concluido'), status: 'CONCLUIDA' },
    ]);
    abrir(operacao === 'SVO' ? '/viagens?aba=svo' : '/viagens?aba=administrativo');
    const botoesDetalhes = await screen.findAllByRole('button', {
      name: /Ver detalhes da viagem .*Destino Concluido/i,
    });
    const btnDetalhes = mobile ? botoesDetalhes[botoesDetalhes.length - 1] : botoesDetalhes[0];
    btnDetalhes.focus();
    if (tecla === 'Enter') await user.keyboard('{Enter}');
    else fireEvent.keyDown(btnDetalhes, { key: ' ', code: 'Space' });

    try {
      const drawer = await screen.findByRole('dialog');
      expect(within(drawer).queryByRole('button', { name: /Iniciar|Finalizar|Registrar chegada|Cancelar viagem/ })).not.toBeInTheDocument();
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(btnDetalhes).toHaveFocus();
    } finally {
      if (mobile) {
        if (originalMatchMedia) window.matchMedia = originalMatchMedia;
        else Reflect.deleteProperty(window, 'matchMedia');
      }
    }
  });
});
