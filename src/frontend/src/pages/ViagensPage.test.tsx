import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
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

const sessao = vi.hoisted(() => ({ perfil: 'ADMINISTRADOR' }));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    usuario: { id: 1, nome: 'Usuário', perfil: sessao.perfil },
    temPerfil: (...perfis: string[]) => perfis.includes(sessao.perfil),
  }),
}));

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
      <ViagensPage />
    </MemoryRouter>,
  );
}

function LocalAtual() {
  const location = useLocation();
  return <output data-testid="local-atual">{location.pathname + location.search}</output>;
}

function abrirComLocal(url: string) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <ViagensPage />
      <LocalAtual />
    </MemoryRouter>,
  );
}

describe('ViagensPage: abas Administrativo/SVO (SCRUM-171)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessao.perfil = 'ADMINISTRADOR';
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

  it('alterna crescente e decrescente ao clicar no cabeçalho, sem ordenar colunas compostas nem Ações', async () => {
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

  it('ordena as viagens da aba SVO', async () => {
    api.listar.mockResolvedValue([
      { ...viagem(7, 'SVO', 'Destino AA'), origem: 'AA' },
      { ...viagem(6, 'SVO', 'Destino A'), origem: 'A' },
    ]);
    abrir('/viagens?aba=svo');
    await screen.findByText('Destino A');

    await userEvent.click(screen.getByRole('button', { name: /Origem \/ Destino/ }));
    expect(idsNaOrdem()).toEqual([6, 7]);
  });

  it.each([
    {
      coluna: 'Origem / Destino',
      textoCarga: 'C',
      viagens: [
        { ...viagem(1, 'ADMINISTRATIVA', 'Linha 1'), origem: 'A', destino: 'C' },
        { ...viagem(2, 'ADMINISTRATIVA', 'Linha 2'), origem: 'A', destino: '   ' },
        { ...viagem(6, 'ADMINISTRATIVA', 'Linha 6'), origem: 'B', destino: null },
        { ...viagem(4, 'ADMINISTRATIVA', 'Linha 4'), origem: '  ', destino: 'B' },
        { ...viagem(3, 'ADMINISTRATIVA', 'Linha 3'), origem: null, destino: 'Z' },
        { ...viagem(7, 'ADMINISTRATIVA', 'Linha 7'), origem: undefined as unknown as null, destino: 'A' },
        { ...viagem(8, 'ADMINISTRATIVA', 'Linha 8'), origem: '', destino: '' },
        { ...viagem(5, 'ADMINISTRATIVA', 'Linha 5'), origem: null, destino: null },
      ],
      crescente: [1, 2, 6, 7, 4, 3, 8, 5],
      decrescente: [6, 1, 2, 3, 4, 7, 8, 5],
    },
    {
      coluna: 'Veículo',
      textoCarga: 'Linha 1',
      viagens: [
        { ...viagem(1, 'ADMINISTRATIVA', 'Linha 1'), veiculo_modelo: 'A', veiculo_placa: 'Z' },
        { ...viagem(2, 'ADMINISTRATIVA', 'Linha 2'), veiculo_modelo: 'A', veiculo_placa: '   ' },
        { ...viagem(6, 'ADMINISTRATIVA', 'Linha 6'), veiculo_modelo: 'B', veiculo_placa: null as unknown as string },
        { ...viagem(4, 'ADMINISTRATIVA', 'Linha 4'), veiculo_modelo: '  ', veiculo_placa: 'B' },
        { ...viagem(3, 'ADMINISTRATIVA', 'Linha 3'), veiculo_modelo: null as unknown as string, veiculo_placa: 'Z' },
        { ...viagem(7, 'ADMINISTRATIVA', 'Linha 7'), veiculo_modelo: undefined as unknown as string, veiculo_placa: 'A' },
        { ...viagem(8, 'ADMINISTRATIVA', 'Linha 8'), veiculo_modelo: '', veiculo_placa: '' },
        { ...viagem(5, 'ADMINISTRATIVA', 'Linha 5'), veiculo_modelo: null as unknown as string, veiculo_placa: null as unknown as string },
      ],
      crescente: [1, 2, 6, 7, 4, 3, 8, 5],
      decrescente: [6, 1, 2, 3, 4, 7, 8, 5],
    },
  ] satisfies Array<{
    coluna: string;
    textoCarga: string;
    viagens: Viagem[];
    crescente: number[];
    decrescente: number[];
  }>)('mantém campos compostos ausentes no fim ao ordenar $coluna', async ({ coluna, textoCarga, viagens, crescente, decrescente }) => {
    api.listar.mockResolvedValue(viagens);
    abrir();
    await screen.findByText(textoCarga);

    const user = userEvent.setup();
    const cabecalho = screen.getByRole('button', { name: coluna });
    await user.click(cabecalho);
    expect(idsNaOrdem()).toEqual(crescente);

    await user.click(cabecalho);
    expect(idsNaOrdem()).toEqual(decrescente);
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

    await user.click(screen.getByRole('button', { name: /Origem \/ Destino/ }));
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
    expect(idsNaOrdem()).toEqual([1, 2]);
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
    const odometro = screen.getByRole('button', { name: /Odômetro/ });
    await user.click(odometro);
    expect(idsNaOrdem()).toEqual([2, 4, 1, 3]);
    await user.click(odometro);
    expect(idsNaOrdem()).toEqual([1, 4, 2, 3]);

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

  it('abre detalhes de viagem concluída por teclado (Enter) e restaura foco ao fechar com Escape', async () => {
    const user = userEvent.setup();
    api.listar.mockResolvedValue([
      { ...viagem(10, 'ADMINISTRATIVA', 'Destino Concluido'), status: 'CONCLUIDA' },
    ]);
    abrir('/viagens?aba=administrativo');
    const btnDetalhes = await screen.findByRole('button', {
      name: /Ver detalhes da viagem .*Destino Concluido/i,
    });
    btnDetalhes.focus();
    await user.keyboard('{Enter}');

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(btnDetalhes).toHaveFocus();
  });
});

describe('ViagensPage: deep-link administrativo', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessao.perfil = 'ADMINISTRADOR';
    RECURSOS_BACKEND.minhasViagensAdministrativas = false;
    api.listarAlertasSvo.mockResolvedValue([]);
    api.listarOrdensPendentesSvo.mockResolvedValue([]);
    vi.mocked(veiculosApi.listar).mockResolvedValue([]);
    vi.mocked(veiculosApi.listarOcupacaoSvo).mockResolvedValue([]);
    vi.mocked(motoristasApi.listar).mockResolvedValue([]);
  });

  it.each([
    ['/viagens?aba=administrativo&viagem=7&solicitacao=7&origem=solicitacoes', 7],
    ['/viagens?solicitacao=8&origem=legado', 8],
    ['/viagens?aba=svo&viagem=7&solicitacao=7&origem=mobile', 7],
    ['/viagens?aba=invalida&viagem=7&solicitacao=7&origem=normalizada', 7],
  ])('abre a viagem administrativa correta para %s', async (url, id) => {
    api.listar.mockResolvedValue([
      { ...viagem(7, 'ADMINISTRATIVA', 'Hospital administrativo'), solicitacao_id: 7 },
      { ...viagem(7, 'SVO', 'Rua SVO'), solicitacao_id: 7 },
      { ...viagem(8, 'ADMINISTRATIVA', 'Unidade legado'), solicitacao_id: 8 },
    ]);
    abrirComLocal(url);

    const drawer = await screen.findByRole('dialog');
    expect(drawer).toHaveTextContent(id === 8 ? 'Unidade legado' : 'Hospital administrativo');
    expect(drawer).not.toHaveTextContent('Rua SVO');
    if (url.includes('aba=')) await waitFor(() => expect(screen.getByTestId('local-atual')).toHaveTextContent('aba=administrativo'));
    await waitFor(() => expect(screen.getByTestId('local-atual')).toHaveTextContent('origem='));
    await waitFor(() => expect(screen.getByTestId('local-atual')).not.toHaveTextContent('viagem='));
    await waitFor(() => expect(screen.getByTestId('local-atual')).not.toHaveTextContent('solicitacao='));
  });

  it('nega o alvo a quem não tem aba administrativa e mostra aviso neutro sem dados protegidos', async () => {
    sessao.perfil = 'GESTOR_SVO';
    api.listar.mockResolvedValue([
      viagem(7, 'ADMINISTRATIVA', 'Hospital protegido'),
      viagem(7, 'SVO', 'Rua autorizada'),
    ]);
    abrirComLocal('/viagens?aba=svo&viagem=7&solicitacao=7&origem=aviso');

    expect(await screen.findByText('Viagem indisponível para consulta.')).toBeInTheDocument();
    expect(await screen.findByText('Rua autorizada')).toBeInTheDocument();
    expect(screen.queryByText('Hospital protegido')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('local-atual')).toHaveTextContent('aba=svo'));
    expect(screen.getByTestId('local-atual')).toHaveTextContent('origem=aviso');
    await waitFor(() => expect(screen.getByTestId('local-atual')).not.toHaveTextContent('viagem='));
    expect(api.listarMinhasAdministrativas).not.toHaveBeenCalled();
  });

  it.each([
    ['/viagens?aba=administrativo&viagem=99', [viagem(7, 'ADMINISTRATIVA', 'Outra viagem')]],
    ['/viagens?aba=administrativo&viagem=7&solicitacao=8', [
      { ...viagem(7, 'ADMINISTRATIVA', 'Viagem 7'), solicitacao_id: 7 },
      { ...viagem(8, 'ADMINISTRATIVA', 'Viagem 8'), solicitacao_id: 8 },
    ]],
  ])('dá feedback neutro e consome alvo ausente/divergente em %s', async (url, lista) => {
    api.listar.mockResolvedValue(lista);
    abrirComLocal(url);

    expect(await screen.findByText('Viagem indisponível para consulta.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('local-atual')).not.toHaveTextContent('viagem='));
    expect(screen.getByTestId('local-atual')).not.toHaveTextContent('solicitacao=');
  });

  it('preserva o alvo durante falha transitória e abre a viagem após tentar novamente', async () => {
    api.listar.mockRejectedValueOnce(new Error('Falha temporária'));
    api.listar.mockResolvedValueOnce([
      { ...viagem(7, 'ADMINISTRATIVA', 'Hospital após retry'), solicitacao_id: 7 },
    ]);
    abrirComLocal('/viagens?aba=administrativo&viagem=7&solicitacao=7&filtro=preservado');

    expect(await screen.findByText('Falha temporária')).toBeInTheDocument();
    expect(screen.getByTestId('local-atual')).toHaveTextContent('viagem=7');
    expect(screen.getByTestId('local-atual')).toHaveTextContent('filtro=preservado');
    await userEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));

    expect(await screen.findByRole('dialog')).toHaveTextContent('Hospital após retry');
    await waitFor(() => expect(screen.getByTestId('local-atual')).not.toHaveTextContent('viagem='));
    expect(screen.getByTestId('local-atual')).toHaveTextContent('filtro=preservado');
  });
});
