import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import UsuariosPage from './UsuariosPage';
import { classesAcessoApi } from '../services/api/classesAcessoApi';
import { motoristasApi } from '../services/api/motoristasApi';
import { usuariosApi } from '../services/api/usuariosApi';
import type { AutorizacaoEfetiva } from '../types/classesAcesso';

const authState = vi.hoisted(() => ({ versao: 1, autorizacao: null as any }));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    usuario: { id: 1, nome: 'Admin', perfil: 'ADMINISTRADOR', ativo: true },
    versaoSessao: authState.versao,
    geracaoSessao: `g_${authState.versao}`,
    autorizacao: authState.autorizacao,
    temPerfil: () => true,
  }),
  useAuthOpcional: () => ({
    usuario: { id: 1, nome: 'Admin', perfil: 'ADMINISTRADOR', ativo: true },
    versaoSessao: authState.versao,
    geracaoSessao: `g_${authState.versao}`,
    autorizacao: authState.autorizacao,
  }),
}));
vi.mock('../services/api/usuariosApi', () => ({
  usuariosApi: { listar: vi.fn(), criar: vi.fn(), atualizar: vi.fn(), redefinirSenha: vi.fn(), avaliarElegibilidadeRemocao: vi.fn(), remover: vi.fn() },
}));
vi.mock('../services/api/motoristasApi', () => ({ motoristasApi: { listar: vi.fn(), criar: vi.fn() } }));
vi.mock('../services/api/classesAcessoApi', () => ({ classesAcessoApi: { listar: vi.fn() } }));
vi.mock('../services/api/unidadesApi', () => ({ unidadesApi: { listarGestores: vi.fn().mockResolvedValue([]), listar: vi.fn().mockResolvedValue([]) } }));

const createAuth = (capacidades: Array<{ codigo: string; operacao?: 'GLOBAL' | 'ADM' | 'SVO' }>) => ({
  modo: 'EFETIVO',
  versao_autorizacao: 1,
  classe: { id: 91, nome: 'Classe personalizada', codigo_legado: null, versao_permissoes: 1, protegida: false },
  operacoes: ['GLOBAL', 'ADM', 'SVO'],
  associado_svo: true,
  capacidades: capacidades.map((c) => ({ codigo: c.codigo, modulo: c.codigo.split('.')[0], operacao: c.operacao ?? 'GLOBAL', alcance: 'GLOBAL', reservada: false })),
  condicionadas: [],
}) as AutorizacaoEfetiva;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

async function abrirCadastro(perfil: 'MOTORISTA_FROTA' | 'MOTORISTA_SVO' = 'MOTORISTA_FROTA') {
  render(<MemoryRouter><UsuariosPage /></MemoryRouter>);
  await userEvent.click(await screen.findByRole('button', { name: 'Novo Usuário' }));
  await userEvent.type(screen.getByLabelText('Nome Completo *'), 'João Motorista');
  await userEvent.type(screen.getByLabelText('E-mail Institucional *'), 'joao@exemplo.com');
  await userEvent.type(screen.getByPlaceholderText('Mínimo de 8 caracteres'), 'Senha@123');
  await userEvent.type(screen.getByPlaceholderText('Digite a mesma senha'), 'Senha@123');
  fireEvent.change(screen.getByLabelText('Perfil de Acesso *'), { target: { value: perfil } });
}

function preencherCnh() {
  fireEvent.change(screen.getByLabelText('Número da CNH'), { target: { value: '12345678901' } });
  fireEvent.change(screen.getByLabelText('Validade da CNH'), { target: { value: '2099-12-31' } });
  fireEvent.click(screen.getByRole('button', { name: 'B' }));
}

describe('UsuariosPage — autorização dinâmica para cadastro integrado de CNH', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authState.versao = 1;
    authState.autorizacao = createAuth([
      { codigo: 'usuarios.consultar' },
      { codigo: 'usuarios.criar' },
    ]);
    vi.mocked(usuariosApi.listar).mockResolvedValue({
      dados: [], paginacao: { pagina: 1, limite: 50, total: 0, totalPaginas: 1 },
    });
    vi.mocked(usuariosApi.criar).mockResolvedValue({ id: 22 } as Awaited<ReturnType<typeof usuariosApi.criar>>);
    vi.mocked(motoristasApi.criar).mockResolvedValue({ id: 32 } as Awaited<ReturnType<typeof motoristasApi.criar>>);
    vi.mocked(classesAcessoApi.listar).mockResolvedValue({ dados: [], paginacao: { pagina: 1, limite: 100, total: 0, totalPaginas: 1 } } as Awaited<ReturnType<typeof classesAcessoApi.listar>>);
  });

  it('cria motorista em ADM quando a classe tem usuarios.criar e motoristas.criar no escopo ADM', async () => {
    authState.autorizacao = createAuth([
      { codigo: 'usuarios.consultar' }, { codigo: 'usuarios.criar' }, { codigo: 'motoristas.criar', operacao: 'ADM' },
    ]);
    await abrirCadastro();
    preencherCnh();
    await userEvent.click(screen.getByRole('button', { name: 'Cadastrar Usuário' }));

    await waitFor(() => expect(motoristasApi.criar).toHaveBeenCalledWith({
      usuario_id: 22,
      numero_cnh: '12345678901',
      categoria_cnh: 'B',
      validade_cnh: '2099-12-31',
    }));
    expect(usuariosApi.criar).toHaveBeenCalledWith(expect.objectContaining({ perfil: 'MOTORISTA_FROTA' }));
    expect(screen.getByText(/Usuário e motorista/)).toBeInTheDocument();
  });

  it('respeita uma classe personalizada e mantém o vínculo da classe no usuário e o escopo ADM na CNH', async () => {
    authState.autorizacao = createAuth([
      { codigo: 'usuarios.consultar' }, { codigo: 'usuarios.criar' }, { codigo: 'motoristas.criar', operacao: 'ADM' },
      { codigo: 'classes.consultar' },
    ]);
    vi.mocked(classesAcessoApi.listar).mockResolvedValue({
      dados: [{
        id: 23, nome: 'Operação customizada', codigo_legado: null, estado: 'ATIVO', protegida: false,
        personalizada: true, concessoes_visiveis: true,
        acoes: { atribuir: true, editar: false, arquivar: false, duplicar: false },
    }], paginacao: { pagina: 1, limite: 100, total: 1, totalPaginas: 1 },
    } as Awaited<ReturnType<typeof classesAcessoApi.listar>>);
    render(<MemoryRouter><UsuariosPage /></MemoryRouter>);
    await userEvent.click(await screen.findByRole('button', { name: 'Novo Usuário' }));
    await userEvent.type(screen.getByLabelText('Nome Completo *'), 'João Motorista');
    await userEvent.type(screen.getByLabelText('E-mail Institucional *'), 'joao@exemplo.com');
    await userEvent.type(screen.getByPlaceholderText('Mínimo de 8 caracteres'), 'Senha@123');
    await userEvent.type(screen.getByPlaceholderText('Digite a mesma senha'), 'Senha@123');
    await screen.findByRole('option', { name: 'Operação customizada (Personalizada)' });
    fireEvent.change(screen.getByLabelText('Identidade Operacional (D36)'), { target: { value: 'MOTORISTA_FROTA' } });
    preencherCnh();
    await userEvent.click(screen.getByRole('button', { name: 'Cadastrar Usuário' }));

    await waitFor(() => expect(usuariosApi.criar).toHaveBeenCalledWith(expect.objectContaining({
      perfil: 'MOTORISTA_FROTA', perfil_acesso_id: 23,
    })));
    expect(motoristasApi.criar).toHaveBeenCalledWith(expect.objectContaining({ usuario_id: 22, numero_cnh: '12345678901' }));
  });

  it('permite usuário sem autorizar motorista e não chama motoristasApi', async () => {
    await abrirCadastro();
    expect(screen.getByLabelText('Número da CNH')).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Cadastrar Usuário' }));

    await waitFor(() => expect(usuariosApi.criar).toHaveBeenCalledWith(expect.objectContaining({ perfil: 'MOTORISTA_FROTA' })));
    expect(motoristasApi.criar).not.toHaveBeenCalled();
    expect(await screen.findByText(/cadastre a CNH em Motoristas/)).toBeInTheDocument();
  });

  it('não cai no perfil legado permissivo quando o AuthProvider informa autorização indisponível', async () => {
    authState.autorizacao = null;
    render(<MemoryRouter><UsuariosPage /></MemoryRouter>);
    await waitFor(() => expect(usuariosApi.listar).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Novo Usuário' })).not.toBeInTheDocument();
    expect(usuariosApi.criar).not.toHaveBeenCalled();
    expect(motoristasApi.criar).not.toHaveBeenCalled();
  });

  it('respeita o escopo SVO e não usa permissão ADM para cadastrar motorista SVO', async () => {
    authState.autorizacao = createAuth([
      { codigo: 'usuarios.consultar' }, { codigo: 'usuarios.criar' }, { codigo: 'motoristas.criar', operacao: 'ADM' },
    ]);
    await abrirCadastro('MOTORISTA_SVO');
    expect(screen.getByLabelText('Número da CNH')).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Cadastrar Usuário' }));
    await waitFor(() => expect(usuariosApi.criar).toHaveBeenCalled());
    expect(motoristasApi.criar).not.toHaveBeenCalled();
  });

  it('separa sucesso do usuário da falha ao persistir a CNH', async () => {
    authState.autorizacao = createAuth([
      { codigo: 'usuarios.consultar' }, { codigo: 'usuarios.criar' }, { codigo: 'motoristas.criar', operacao: 'ADM' },
    ]);
    vi.mocked(motoristasApi.criar).mockRejectedValue(new Error('CNH inválida no serviço'));
    await abrirCadastro();
    preencherCnh();
    await userEvent.click(screen.getByRole('button', { name: 'Cadastrar Usuário' }));

    expect(await screen.findByText(/Usuário .* criado, mas não foi possível salvar a CNH/)).toBeInTheDocument();
    expect(usuariosApi.criar).toHaveBeenCalledTimes(1);
    expect(motoristasApi.criar).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Complete o cadastro na aba Motoristas/)).toBeInTheDocument();
  });

  it('não inicia a criação do motorista se a autorização for revogada durante a criação do usuário', async () => {
    authState.autorizacao = createAuth([
      { codigo: 'usuarios.consultar' }, { codigo: 'usuarios.criar' }, { codigo: 'motoristas.criar', operacao: 'ADM' },
    ]);
    const pendente = deferred<Awaited<ReturnType<typeof usuariosApi.criar>>>();
    vi.mocked(usuariosApi.criar).mockReturnValue(pendente.promise);
    const user = userEvent.setup();
    const view = render(<MemoryRouter><UsuariosPage /></MemoryRouter>);
    await user.click(await screen.findByRole('button', { name: 'Novo Usuário' }));
    await user.type(screen.getByLabelText('Nome Completo *'), 'João Motorista');
    await user.type(screen.getByLabelText('E-mail Institucional *'), 'joao@exemplo.com');
    await user.type(screen.getByPlaceholderText('Mínimo de 8 caracteres'), 'Senha@123');
    await user.type(screen.getByPlaceholderText('Digite a mesma senha'), 'Senha@123');
    fireEvent.change(screen.getByLabelText('Perfil de Acesso *'), { target: { value: 'MOTORISTA_FROTA' } });
    preencherCnh();
    await user.click(screen.getByRole('button', { name: 'Cadastrar Usuário' }));
    await waitFor(() => expect(usuariosApi.criar).toHaveBeenCalledTimes(1));

    authState.versao = 2;
    authState.autorizacao = createAuth([{ codigo: 'usuarios.consultar' }, { codigo: 'usuarios.criar' }]);
    view.rerender(<MemoryRouter><UsuariosPage /></MemoryRouter>);
    pendente.resolve({ id: 22 } as Awaited<ReturnType<typeof usuariosApi.criar>>);
    await waitFor(() => expect(motoristasApi.criar).not.toHaveBeenCalled());
    expect(usuariosApi.criar).toHaveBeenCalledTimes(1);
  });
});
