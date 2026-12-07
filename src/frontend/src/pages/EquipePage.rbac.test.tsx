import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuth } from '../contexts/AuthContext';
import { classesAcessoApi } from '../services/api/classesAcessoApi';
import type { AutorizacaoEfetiva, PermissaoCatalogo } from '../types/classesAcesso';
import { PERFIS, type Usuario } from '../types/usuario';
import {
  autorizacaoAbasDeVeiculos,
  autorizacaoAbasDeViagens,
  autorizacaoPode,
  autorizacaoPodeNaFrota,
} from '../utils/permissoes';
import EquipePage from './EquipePage';
import ClassesAcessoPage from './classesAcesso/ClassesAcessoPage';

const usuariosRenderSpy = vi.fn();
const motoristasRenderSpy = vi.fn();
const equipesSvoRenderSpy = vi.fn();

vi.mock('../contexts/AuthContext', () => ({ useAuth: vi.fn() }));
vi.mock('./UsuariosPage', () => ({
  default: () => {
    usuariosRenderSpy();
    return <div>Conteudo Usuarios</div>;
  },
}));
vi.mock('./MotoristasPage', () => ({
  default: () => {
    motoristasRenderSpy();
    return <div>Conteudo Motoristas</div>;
  },
}));
vi.mock('./EquipesSvoPage', () => ({
  default: () => {
    equipesSvoRenderSpy();
    return <div>Conteudo Equipe SVO</div>;
  },
}));
vi.mock('../services/api/classesAcessoApi', () => ({
  classesAcessoApi: {
    catalogo: vi.fn(),
    listar: vi.fn(),
    buscar: vi.fn(),
    impacto: vi.fn(),
    criar: vi.fn(),
    duplicar: vi.fn(),
    atualizar: vi.fn(),
    alterarEstado: vi.fn(),
    definirDelegacao: vi.fn(),
    atribuir: vi.fn(),
  },
}));

function criarAutorizacao(
  capacidades: AutorizacaoEfetiva['capacidades'],
  overrides: Partial<AutorizacaoEfetiva> = {},
): AutorizacaoEfetiva {
  return {
    modo: 'RBAC_DINAMICO',
    versao_autorizacao: 1,
    classe: {
      id: 99,
      nome: 'Classe Teste',
      codigo_legado: null,
      versao_permissoes: 1,
      protegida: false,
    },
    operacoes: [...new Set(capacidades.map((c) => c.operacao))],
    associado_svo: true,
    capacidades,
    condicionadas: [],
    ...overrides,
  };
}

function mockSessao(autorizacao: AutorizacaoEfetiva | null) {
  vi.mocked(useAuth).mockReturnValue({
    usuario: {
      id: 10,
      nome: 'Operador Teste',
      email: 'operador@fsph.se.gov.br',
      perfil: PERFIS.PERSONALIZADO,
      tipo_usuario: 'PERSONALIZADO',
      ativo: true,
    } as Usuario,
    autorizacao,
    carregandoAutorizacao: false,
    erroAutorizacao: null,
    versaoSessao: 1,
    carregando: false,
    login: vi.fn(),
    logout: vi.fn(),
    temPerfil: () => false,
  });
}

describe('EquipePage — ordem D53, fallback e bloqueio sem consulta proibida', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(classesAcessoApi.catalogo).mockResolvedValue({ permissoes: [] });
    vi.mocked(classesAcessoApi.listar).mockResolvedValue({
      dados: [],
      paginacao: { pagina: 1, limite: 20, total: 0, totalPaginas: 0 },
    });
  });

  it('exibe as 4 abas exatamente na ordem D53: Usuários → Classes de usuário → Motoristas → Equipe SVO', () => {
    mockSessao(
      criarAutorizacao([
        { codigo: 'usuarios.consultar', modulo: 'usuarios', operacao: 'GLOBAL', alcance: 'GLOBAL', reservada: false },
        { codigo: 'classes.consultar', modulo: 'classes', operacao: 'GLOBAL', alcance: 'GLOBAL', reservada: false },
        { codigo: 'motoristas.consultar', modulo: 'motoristas', operacao: 'ADM', alcance: 'OPERACAO', reservada: false },
        { codigo: 'equipes_svo.consultar', modulo: 'equipes_svo', operacao: 'SVO', alcance: 'OPERACAO', reservada: false },
      ]),
    );

    render(
      <MemoryRouter initialEntries={['/equipe']}>
        <EquipePage />
      </MemoryRouter>,
    );

    const tabs = screen.getAllByRole('tab').map((el) => el.textContent?.trim());
    expect(tabs).toEqual(['Usuários', 'Classes de usuário', 'Motoristas', 'Equipe SVO']);
    expect(screen.getByText('Conteudo Usuarios')).toBeInTheDocument();
  });

  it('redireciona URL direta ?aba=usuarios proibida para a primeira aba autorizada sem montar UsuariosPage', () => {
    mockSessao(
      criarAutorizacao([
        { codigo: 'motoristas.consultar', modulo: 'motoristas', operacao: 'ADM', alcance: 'OPERACAO', reservada: false },
        { codigo: 'equipes_svo.consultar', modulo: 'equipes_svo', operacao: 'SVO', alcance: 'UNIDADES', reservada: false },
      ]),
    );

    render(
      <MemoryRouter initialEntries={['/equipe?aba=usuarios']}>
        <EquipePage />
      </MemoryRouter>,
    );

    expect(usuariosRenderSpy).not.toHaveBeenCalled();
    expect(motoristasRenderSpy).toHaveBeenCalled();
    expect(screen.getByText('Conteudo Motoristas')).toBeInTheDocument();
    expect(screen.getAllByRole('tab').map((el) => el.textContent?.trim())).toEqual([
      'Motoristas',
      'Equipe SVO',
    ]);
  });

  it('exibe acesso negado (deny-by-default) para classe vazia sem disparar consultas', () => {
    mockSessao(criarAutorizacao([]));

    render(
      <MemoryRouter initialEntries={['/equipe?aba=classes']}>
        <EquipePage />
      </MemoryRouter>,
    );

    expect(screen.getByText('Acesso não autorizado')).toBeInTheDocument();
    expect(usuariosRenderSpy).not.toHaveBeenCalled();
    expect(motoristasRenderSpy).not.toHaveBeenCalled();
    expect(equipesSvoRenderSpy).not.toHaveBeenCalled();
    expect(classesAcessoApi.listar).not.toHaveBeenCalled();
  });
});

describe('Avaliador dinâmico de permissões no frontend (SCRUM-419)', () => {
  it('classe combinada ADM + SVO libera exatamente operações e ações concedidas', () => {
    const combinada = criarAutorizacao([
      { codigo: 'veiculos.consultar', modulo: 'veiculos', operacao: 'ADM', alcance: 'OPERACAO', reservada: false },
      { codigo: 'veiculos.criar', modulo: 'veiculos', operacao: 'ADM', alcance: 'OPERACAO', reservada: false },
      { codigo: 'veiculos.consultar', modulo: 'veiculos', operacao: 'SVO', alcance: 'UNIDADES', reservada: false },
      { codigo: 'viagens.consultar', modulo: 'viagens', operacao: 'ADM', alcance: 'OPERACAO', reservada: false },
      { codigo: 'viagens.consultar', modulo: 'viagens', operacao: 'SVO', alcance: 'UNIDADES', reservada: false },
      { codigo: 'solicitacoes_svo.consultar', modulo: 'solicitacoes_svo', operacao: 'SVO', alcance: 'UNIDADES', reservada: false },
    ]);

    expect(autorizacaoPode(combinada, 'veiculos.acessar')).toBe(true);
    expect(autorizacaoPodeNaFrota(combinada, 'veiculos.cadastrar', 'ADMINISTRATIVA')).toBe(true);
    expect(autorizacaoPodeNaFrota(combinada, 'veiculos.cadastrar', 'SVO')).toBe(false);
    expect(autorizacaoPode(combinada, 'triagemSvo.acessar')).toBe(true);
    expect(autorizacaoPode(combinada, 'triagemSvo.analisar')).toBe(false);
    expect(autorizacaoPode(combinada, 'auditoria.acessar')).toBe(false);
    expect(autorizacaoAbasDeVeiculos(combinada)).toEqual(['ADMINISTRATIVA', 'SVO']);
    expect(autorizacaoAbasDeViagens(combinada, true)).toEqual(['ADMINISTRATIVA', 'SVO']);
  });

  it('classe somente leitura e classe nula (deny-by-default) bloqueiam mutações', () => {
    const somenteLeitura = criarAutorizacao([
      { codigo: 'veiculos.consultar', modulo: 'veiculos', operacao: 'ADM', alcance: 'OPERACAO', reservada: false },
      { codigo: 'multas.consultar', modulo: 'multas', operacao: 'ADM', alcance: 'OPERACAO', reservada: false },
    ]);

    expect(autorizacaoPode(somenteLeitura, 'veiculos.acessar')).toBe(true);
    expect(autorizacaoPode(somenteLeitura, 'veiculos.cadastrar')).toBe(false);
    expect(autorizacaoPode(somenteLeitura, 'multas.acessar')).toBe(true);
    expect(autorizacaoPode(somenteLeitura, 'multas.gerenciar')).toBe(false);
    expect(autorizacaoPode(null, 'veiculos.acessar')).toBe(false);
  });
});

describe('ClassesAcessoPage — seleção em massa elegível (D55) e criação vazia (D10)', () => {
  it('permite abrir Nova Classe vazia e selecionar somente capacidades elegíveis do módulo', async () => {
    const catalogo: PermissaoCatalogo[] = [
      {
        codigo: 'veiculos.consultar',
        modulo: 'veiculos',
        nome: 'Consultar veículos',
        descricao: 'Consulta frota',
        sensivel: false,
        reservada: false,
        bloqueada: false,
        escopos: [{ operacao: 'ADM', alcance: 'OPERACAO', elegivel: true }],
      },
      {
        codigo: 'veiculos.reservada_teste',
        modulo: 'veiculos',
        nome: 'Ação reservada',
        descricao: 'Nunca selecionável em massa',
        sensivel: false,
        reservada: true,
        bloqueada: false,
        escopos: [{ operacao: 'ADM', alcance: 'OPERACAO', elegivel: false, motivo: 'RESERVADA' }],
      },
    ];

    vi.mocked(classesAcessoApi.catalogo).mockResolvedValue({ permissoes: catalogo });
    vi.mocked(classesAcessoApi.listar).mockResolvedValue({
      dados: [],
      paginacao: { pagina: 1, limite: 20, total: 0, totalPaginas: 0 },
    });
    vi.mocked(classesAcessoApi.criar).mockResolvedValue({
      classe: {
        id: 50,
        codigo_legado: null,
        nome: 'Leitor Frota',
        descricao: '',
        estado: 'ATIVO',
        protegida: false,
        personalizada: true,
        versao_permissoes: 1,
        criado_em: '2026-12-07T00:00:00Z',
        atualizado_em: '2026-12-07T00:00:00Z',
        usuarios_vinculados: 0,
        concessoes: [
          {
            codigo: 'veiculos.consultar',
            operacao: 'ADM',
            alcance: 'OPERACAO',
            sensivel: false,
            reservada: false,
            bloqueada: false,
          },
        ],
      },
    });

    mockSessao(
      criarAutorizacao([
        { codigo: 'classes.consultar', modulo: 'classes', operacao: 'GLOBAL', alcance: 'GLOBAL', reservada: false },
        { codigo: 'classes.criar', modulo: 'classes', operacao: 'GLOBAL', alcance: 'GLOBAL', reservada: false },
      ]),
    );

    render(<ClassesAcessoPage />);
    await waitFor(() => expect(classesAcessoApi.catalogo).toHaveBeenCalled());

    await userEvent.click(screen.getByRole('button', { name: /Nova Classe/i }));
    expect(screen.getByText(/0 concessões selecionadas/i)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /Selecionar elegíveis/i }));
    expect(screen.getByText(/1 concessões selecionadas/i)).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText(/Nome da Classe/i), 'Leitor Frota');
    await userEvent.click(screen.getByRole('button', { name: /Criar classe/i }));

    await waitFor(() =>
      expect(classesAcessoApi.criar).toHaveBeenCalledWith({
        nome: 'Leitor Frota',
        descricao: '',
        concessoes: [{ codigo: 'veiculos.consultar', operacao: 'ADM', alcance: 'OPERACAO' }],
      }),
    );
  });
});
