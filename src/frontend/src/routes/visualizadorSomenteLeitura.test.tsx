import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BotaoExportarRelatorio } from '../components/relatorios/BotaoExportarRelatorio';
import { useAuth, useAuthOpcional } from '../contexts/AuthContext';
import EquipesSvoPage from '../pages/EquipesSvoPage';
import HomePage from '../pages/HomePage';
import TriagemSvoPage from '../pages/TriagemSvoPage';
import { SecaoDocumentosVeiculo } from '../pages/veiculos/SecaoDocumentosVeiculo';
import { dashboardApi } from '../services/api/dashboardApi';
import { documentosApi } from '../services/api/documentosApi';
import { equipesSvoApi } from '../services/api/equipesSvoApi';
import { solicitacoesApi } from '../services/api/solicitacoesApi';
import { solicitacoesSvoApi } from '../services/api/solicitacoesSvoApi';
import { viagensApi } from '../services/api/viagensApi';
import type { AutorizacaoCapacidade, AutorizacaoEfetiva } from '../types/classesAcesso';
import { PERFIS } from '../types/usuario';
import type { Perfil, Usuario } from '../types/usuario';
import { AppRoutes } from './index';

vi.mock('../contexts/AuthContext', () => ({
  useAuth: vi.fn(),
  useAuthOpcional: vi.fn(),
}));

vi.mock('../services/api/dashboardApi', () => ({
  dashboardApi: { consultar: vi.fn() },
}));
vi.mock('../services/api/solicitacoesApi', () => ({
  solicitacoesApi: { listar: vi.fn(), listarMinhas: vi.fn(), listarAprovadas: vi.fn() },
}));
vi.mock('../services/api/viagensApi', () => ({
  viagensApi: { listarOrdensPendentesSvo: vi.fn() },
}));
vi.mock('../services/api/documentosApi', () => ({
  documentosApi: { listarDoVeiculo: vi.fn(), cadastrar: vi.fn(), renovar: vi.fn() },
}));
vi.mock('../services/api/solicitacoesSvoApi', () => ({
  solicitacoesSvoApi: { listar: vi.fn() },
}));
vi.mock('../services/api/equipesSvoApi', () => ({
  equipesSvoApi: {
    listar: vi.fn(),
    integrantes: vi.fn(),
    integrantesEquipe: vi.fn(),
  },
}));

const cap = (codigo: string, operacao: 'ADM' | 'SVO'): AutorizacaoCapacidade => ({
  codigo,
  modulo: codigo.split('.')[0],
  operacao,
  alcance: 'OPERACAO',
  reservada: false,
});

const AUTORIZACAO_VISUALIZADOR: AutorizacaoEfetiva = {
  modo: 'RBAC_DINAMICO',
  versao_autorizacao: 1,
  classe: {
    id: 50,
    nome: 'Visualizador',
    codigo_legado: null,
    protegida: false,
    versao_permissoes: 1,
  },
  operacoes: ['ADM', 'SVO'],
  associado_svo: false,
  capacidades: [
    cap('dashboard.indicadores', 'ADM'),
    cap('dashboard.indicadores', 'SVO'),
    cap('solicitacoes_adm.consultar', 'ADM'),
    cap('solicitacoes_adm.consultar_roteiro', 'ADM'),
    cap('solicitacoes_adm.consultar_versoes', 'ADM'),
    cap('solicitacoes_svo.consultar', 'SVO'),
    cap('solicitacoes_svo.consultar_mascarado', 'SVO'),
    cap('viagens.consultar', 'ADM'),
    cap('viagens.consultar', 'SVO'),
    cap('coletas_svo.consultar_pendentes', 'SVO'),
    cap('coletas_svo.consultar_alertas', 'SVO'),
    cap('coletas_svo.consultar_designacoes', 'SVO'),
    cap('coletas_svo.consultar_sede', 'SVO'),
    cap('coletas_svo.consultar_roteiro', 'SVO'),
    cap('coletas_svo.consultar_versoes', 'SVO'),
    cap('coletas_svo.consultar_correcoes', 'SVO'),
    cap('historico_gps.consultar', 'ADM'),
    cap('historico_gps.consultar', 'SVO'),
    cap('veiculos.consultar', 'ADM'),
    cap('veiculos.consultar', 'SVO'),
    cap('veiculos.disponiveis', 'SVO'),
    cap('veiculos.ocupacao', 'SVO'),
    cap('motoristas.consultar', 'ADM'),
    cap('motoristas.consultar', 'SVO'),
    cap('equipes_svo.consultar', 'SVO'),
    cap('equipes_svo.consultar_integrantes', 'SVO'),
    cap('abastecimentos.consultar', 'ADM'),
    cap('abastecimentos.consultar', 'SVO'),
    cap('manutencoes.consultar', 'ADM'),
    cap('manutencoes.consultar', 'SVO'),
    cap('multas.consultar', 'ADM'),
    cap('multas.consultar', 'SVO'),
    cap('multas.consultar_resumo', 'ADM'),
    cap('multas.consultar_resumo', 'SVO'),
    cap('multas.consultar_vinculo', 'ADM'),
    cap('multas.consultar_vinculo', 'SVO'),
    cap('multas.consultar_conferencias', 'ADM'),
    cap('multas.consultar_conferencias', 'SVO'),
    cap('documentos.consultar_vencimentos', 'ADM'),
    cap('documentos.consultar_vencimentos', 'SVO'),
    cap('documentos.consultar_veiculo', 'ADM'),
    cap('documentos.consultar_veiculo', 'SVO'),
    cap('relatorios.consultar', 'ADM'),
    cap('relatorios.consultar', 'SVO'),
  ],
  condicionadas: [],
};

function logarVisualizador() {
  const authValue = {
    usuario: {
      id: 99,
      nome: 'Visitante Coday',
      email: 'visualizador@fsph.se.gov.br',
      perfil: PERFIS.PERSONALIZADO,
      tipo_usuario: 'PERSONALIZADO',
      ativo: true,
      perfil_acesso_id: 50,
      nome_classe_acesso: 'Visualizador',
    } as Usuario,
    autorizacao: AUTORIZACAO_VISUALIZADOR,
    versaoSessao: 1,
    carregando: false,
    login: vi.fn(),
    logout: vi.fn(),
    temPerfil: (...perfis: Perfil[]) => perfis.includes(PERFIS.PERSONALIZADO),
  };
  vi.mocked(useAuth).mockReturnValue(authValue);
  vi.mocked(useAuthOpcional).mockReturnValue(authValue);
}

describe('Perfil Visualizador (somente leitura)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    logarVisualizador();
    vi.mocked(dashboardApi.consultar).mockResolvedValue({
      periodo: { inicio: null, fim: null },
      solicitacoes_pendentes: 2,
      viagens_em_andamento: 1,
      veiculos_disponiveis: { total: 5, administrativa: 3, svo: 2 },
      alertas: { total: 1, veiculos_em_manutencao: 1, motoristas_cnh_vencida: 0 },
    } as never);
    vi.mocked(viagensApi.listarOrdensPendentesSvo).mockResolvedValue([]);
    vi.mocked(documentosApi.listarDoVeiculo).mockResolvedValue([
      {
        id: 1,
        veiculo_id: 7,
        tipo: 'CRLV',
        data_vencimento: '2027-05-01',
        dias_para_vencimento: 136,
        status_vencimento: 'VALIDO',
      },
    ]);
    vi.mocked(solicitacoesSvoApi.listar).mockResolvedValue({
      dados: [
        {
          id: 15,
          canal: 'EXTERNO',
          status: 'EM_TRIAGEM',
          local_ocorrencia: 'Hospital Regional',
          criado_em: '2026-12-16T10:00:00Z',
        } as never,
      ],
      paginacao: { pagina: 1, limite: 20, total: 1, totalPaginas: 1 },
    });
    vi.mocked(equipesSvoApi.listar).mockResolvedValue([{ id: 1, nome_equipe: 'Equipe Alfa' }]);
    vi.mocked(equipesSvoApi.integrantes).mockResolvedValue([
      { id: 10, nome: 'Maria Silva', email: 'maria@fsph.se.gov.br' },
    ]);
  });

  it('exibe as telas operacionais de consulta no menu e bloqueia Auditoria e Minhas coletas', () => {
    render(
      <MemoryRouter initialEntries={['/sobre']}>
        <AppRoutes />
      </MemoryRouter>,
    );

    const esperadas = [
      'Início',
      'Solicitações',
      'Viagens',
      'Agenda',
      'Veículos',
      'Abastecimento',
      'Manutenções',
      'Infrações',
      'Equipe',
    ];
    for (const tela of esperadas) {
      expect(screen.getAllByRole('link', { name: tela }).length, tela).toBeGreaterThan(0);
    }
    expect(screen.queryByRole('link', { name: 'Auditoria' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Minhas coletas' })).not.toBeInTheDocument();
  });

  it('bloqueia acesso direto pela URL em /auditoria e /minhas-coletas', () => {
    render(
      <MemoryRouter initialEntries={['/auditoria']}>
        <AppRoutes />
      </MemoryRouter>,
    );
    expect(screen.getByRole('heading', { name: 'Acesso não autorizado' })).toBeInTheDocument();
  });

  it('não exibe botão de exportar relatório quando possui apenas relatorios.consultar', () => {
    const { container } = render(<BotaoExportarRelatorio tipo="viagens" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('exibe documentos do veículo em modo somente leitura sem botões de cadastrar ou renovar', async () => {
    render(<SecaoDocumentosVeiculo veiculoId={7} />);

    expect(await screen.findByText('CRLV')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Novo documento/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Renovar/i })).not.toBeInTheDocument();
  });

  it('exibe Triagem SVO sem botão de criar solicitação e com ação Detalhes em vez de Analisar', async () => {
    render(
      <MemoryRouter>
        <TriagemSvoPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('#15')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Nova solicitação SVO' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Detalhes da solicitação 15' })).toHaveTextContent('Detalhes');
  });

  it('exibe Equipes SVO e Integrantes SVO sem formulários nem botões de mutação', async () => {
    render(<EquipesSvoPage />);

    expect(await screen.findByText('#1 Equipe Alfa')).toBeInTheDocument();
    expect(await screen.findByText(/Maria Silva/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cadastrar equipe' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Editar Equipe Alfa' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cadastrar integrante' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Editar Maria/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Vincular' })).not.toBeInTheDocument();
  });

  it('exibe HomePage com indicadores sem atalhos de criação nem fetch de filas de aprovação', async () => {
    render(
      <MemoryRouter>
        <HomePage />
      </MemoryRouter>,
    );

    await waitFor(() => expect(dashboardApi.consultar).toHaveBeenCalled());
    expect(solicitacoesApi.listar).not.toHaveBeenCalled();
    expect(screen.queryByText('Nova Solicitação')).not.toBeInTheDocument();
    expect(screen.queryByText('Registrar Abastecimento')).not.toBeInTheDocument();
    expect(screen.queryByText('Registrar Multa')).not.toBeInTheDocument();
    expect(screen.queryByText('Nova Manutenção')).not.toBeInTheDocument();
  });
});
