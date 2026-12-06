import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import UsuariosPage from './UsuariosPage';
import { usuariosApi } from '../services/api/usuariosApi';

vi.mock('../services/api/usuariosApi', () => ({
  usuariosApi: {
    listar: vi.fn(),
    criar: vi.fn(),
    atualizar: vi.fn(),
    redefinirSenha: vi.fn(),
  },
}));

vi.mock('../services/api/unidadesApi', () => ({
  unidadesApi: {
    listarGestores: vi.fn().mockResolvedValue([]),
    listar: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    usuario: { id: 1, nome: 'Admin', perfil: 'ADMINISTRADOR', ativo: true },
    temPerfil: () => true,
  }),
}));

describe('UsuariosPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(usuariosApi.listar).mockImplementation(async (filtros = {}) => {
      if (filtros.limite === 1) {
        // Indicadores globais
        return {
          dados: [],
          paginacao: { pagina: 1, limite: 1, total: 10, totalPaginas: 10 },
        };
      }
      return {
        dados: [
          {
            id: 1,
            nome: 'Carlos Silva',
            email: 'carlos@exemplo.com',
            tipo_usuario: 'ADMINISTRADOR',
            perfil: 'ADMINISTRADOR',
            ativo: true,
          },
          {
            id: 2,
            nome: 'Maria Souza',
            email: 'maria@exemplo.com',
            tipo_usuario: 'SOLICITANTE',
            perfil: 'SOLICITANTE',
            ativo: true,
          },
        ],
        paginacao: {
          pagina: filtros.pagina ?? 1,
          limite: 50,
          total: 100,
          totalPaginas: 2,
        },
      };
    });
  });

  it('deve listar usuários retornados pela API', async () => {
    render(
      <MemoryRouter>
        <UsuariosPage />
      </MemoryRouter>,
    );

    expect(screen.getByText('Carregando usuários...')).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText('Carlos Silva')).toBeInTheDocument();
      expect(screen.getByText('maria@exemplo.com')).toBeInTheDocument();
    });

    expect(usuariosApi.listar).toHaveBeenCalled();
  });

  it('deve navegar de página ao clicar no controle de paginação', async () => {
    render(
      <MemoryRouter>
        <UsuariosPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Carlos Silva')).toBeInTheDocument();
    });

    // Encontra o botão para ir para página 2
    const botaoPagina2 = screen.getByRole('button', { name: '2' });
    fireEvent.click(botaoPagina2);

    await waitFor(() => {
      expect(usuariosApi.listar).toHaveBeenCalledWith(
        expect.objectContaining({ pagina: 2 }),
      );
    });
  });

  it('deve repassar filtro de perfil para a API', async () => {
    render(
      <MemoryRouter>
        <UsuariosPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Carlos Silva')).toBeInTheDocument();
    });

    const selectFiltro = screen.getByLabelText('Filtrar por perfil');
    fireEvent.change(selectFiltro, { target: { value: 'ADMINISTRADOR' } });

    await waitFor(() => {
      expect(usuariosApi.listar).toHaveBeenCalledWith(
        expect.objectContaining({ perfil: 'ADMINISTRADOR', pagina: 1 }),
      );
    });
  });

  it('deve exibir mensagem de erro e botão de tentar novamente em caso de falha', async () => {
    vi.mocked(usuariosApi.listar).mockRejectedValueOnce(new Error('Falha de conexão com a API'));

    render(
      <MemoryRouter>
        <UsuariosPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText(/Falha na comunicação com o servidor/i)).toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: /Tentar novamente/i }).length).toBeGreaterThan(0);
    });
  });

  it('SCRUM-326: depois de criar, mostra o novo usuário mesmo com busca e filtro ativos', async () => {
    vi.mocked(usuariosApi.criar).mockResolvedValueOnce({
      id: 30, nome: 'Nova Pessoa', email: 'nova.pessoa@exemplo.com', tipo_usuario: 'SOLICITANTE', perfil: 'SOLICITANTE', ativo: true,
    });
    render(<MemoryRouter><UsuariosPage /></MemoryRouter>);
    await screen.findByText('Carlos Silva');

    fireEvent.change(screen.getByLabelText('Filtrar por perfil'), { target: { value: 'ADMINISTRADOR' } });
    fireEvent.click(screen.getByRole('button', { name: '2' }));
    await waitFor(() => expect(usuariosApi.listar).toHaveBeenCalledWith(expect.objectContaining({ perfil: 'ADMINISTRADOR' })));

    fireEvent.click(screen.getByRole('button', { name: /Novo Usuário/ }));
    fireEvent.change(screen.getByLabelText(/Nome Completo/), { target: { value: 'Nova Pessoa' } });
    fireEvent.change(screen.getByLabelText(/E-mail Institucional/), { target: { value: 'Nova.Pessoa@exemplo.com' } });
    fireEvent.change(screen.getByLabelText(/Perfil de Acesso/), { target: { value: 'SOLICITANTE' } });
    fireEvent.change(screen.getByLabelText(/^Senha Inicial/), { target: { value: 'Teste@2026x' } });
    fireEvent.change(screen.getByLabelText(/Confirmar Senha Inicial/), { target: { value: 'Teste@2026x' } });
    vi.mocked(usuariosApi.listar).mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Cadastrar Usuário' }));

    await waitFor(() => expect(usuariosApi.criar).toHaveBeenCalledWith(expect.objectContaining({ email: 'nova.pessoa@exemplo.com', perfil: 'SOLICITANTE' })));
    await waitFor(() =>
      expect(usuariosApi.listar).toHaveBeenCalledWith({ pagina: 1, limite: 50, busca: 'nova.pessoa@exemplo.com', perfil: undefined, ativo: undefined }),
    );
    expect(await screen.findByText(/Usuário "Nova Pessoa" cadastrado com sucesso/)).toBeInTheDocument();
  });

  it('SCRUM-326: senha acima de 72 caracteres é barrada antes de enviar, como no servidor', async () => {
    render(<MemoryRouter><UsuariosPage /></MemoryRouter>);
    await screen.findByText('Carlos Silva');
    fireEvent.click(screen.getByRole('button', { name: /Novo Usuário/ }));
    fireEvent.change(screen.getByLabelText(/Nome Completo/), { target: { value: 'Nova Pessoa' } });
    fireEvent.change(screen.getByLabelText(/E-mail Institucional/), { target: { value: 'nova@exemplo.com' } });
    const longa = 'Aa1!' + 'x'.repeat(70);
    fireEvent.change(screen.getByLabelText(/^Senha Inicial/), { target: { value: longa } });
    fireEvent.change(screen.getByLabelText(/Confirmar Senha Inicial/), { target: { value: longa } });
    fireEvent.click(screen.getByRole('button', { name: 'Cadastrar Usuário' }));

    expect(await screen.findByText('A senha deve ter no máximo 72 caracteres.')).toBeInTheDocument();
    expect(usuariosApi.criar).not.toHaveBeenCalled();
  });
});
