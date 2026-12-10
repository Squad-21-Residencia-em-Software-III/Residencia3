import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import UsuariosPage from './UsuariosPage';
import { useAuth } from '../contexts/AuthContext';
import { usuariosApi } from '../services/api/usuariosApi';

vi.mock('../services/api/usuariosApi', () => ({
  usuariosApi: {
    listar: vi.fn(),
    criar: vi.fn(),
    atualizar: vi.fn(),
    redefinirSenha: vi.fn(),
    avaliarElegibilidadeRemocao: vi.fn(),
    remover: vi.fn(),
  },
}));

vi.mock('../services/api/unidadesApi', () => ({
  unidadesApi: {
    listarGestores: vi.fn().mockResolvedValue([]),
    listar: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: vi.fn(),
  useAuthOpcional: vi.fn(() => null),
}));

describe('UsuariosPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useAuth).mockReturnValue({
      usuario: { id: 1, nome: 'Admin', perfil: 'ADMINISTRADOR', ativo: true },
      versaoSessao: 1,
      geracaoSessao: 'g_1',
      temPerfil: () => true,
    } as unknown as ReturnType<typeof useAuth>);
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

    expect((await screen.findAllByText('A senha deve ter no máximo 72 caracteres.')).length).toBeGreaterThan(0);
    expect(usuariosApi.criar).not.toHaveBeenCalled();
  });

  it('SCRUM-408: exibe diagnóstico de arquivamento para conta com histórico, exige motivo/confirmação e suporta filtro de arquivados', async () => {
    vi.mocked(usuariosApi.avaliarElegibilidadeRemocao).mockResolvedValueOnce({
      usuario_id: 2,
      pode_remover: true,
      estrategia_permitida: 'ARQUIVAMENTO_DEFINITIVO',
      bloqueios: [],
      dependencias_historicas: [
        { categoria: 'AUDITORIA', quantidade: 3, descricao: '3 registro(s) de auditoria' },
      ],
      possui_assinaturas_push: 1,
    });
    vi.mocked(usuariosApi.remover).mockResolvedValueOnce({
      id: 2,
      estrategia: 'ARQUIVAMENTO_DEFINITIVO',
      removido_em: '2026-12-06T15:00:00.000Z',
      sessoes_revogadas: true,
      push_removidos: 1,
    });

    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <UsuariosPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Maria Souza')).toBeInTheDocument();
    });

    // Menu de ações da Maria Souza (próprio admin fica desabilitado no menu)
    await user.click(screen.getByRole('button', { name: 'Ações do usuário Carlos Silva' }));
    expect(screen.getByRole('menuitem', { name: 'Remover' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Ações do usuário Maria Souza' }));
    const itemRemover = screen.getByRole('menuitem', { name: 'Remover' });
    expect(itemRemover).not.toBeDisabled();

    await user.click(itemRemover);
    const modal = await screen.findByRole('dialog');
    expect(await within(modal).findByText(/3 registro\(s\) de auditoria/)).toBeInTheDocument();

    await user.type(within(modal).getByLabelText(/Motivo da remoção/), 'Servidor desligado definitivamente');
    await user.click(within(modal).getByRole('checkbox'));
    await user.click(within(modal).getByRole('button', { name: 'Confirmar arquivamento definitivo' }));

    await waitFor(() => {
      expect(usuariosApi.remover).toHaveBeenCalledWith(2, {
        motivo: 'Servidor desligado definitivamente',
        estrategia: 'ARQUIVAMENTO_DEFINITIVO',
      });
    });
    expect(await screen.findByText(/arquivado definitivamente/i)).toBeInTheDocument();

    // Filtro Arquivados / Removidos envia somente_removidos: true
    fireEvent.change(screen.getByLabelText('Filtrar por perfil'), { target: { value: 'REMOVIDOS' } });
    await waitFor(() => {
      expect(usuariosApi.listar).toHaveBeenCalledWith(
        expect.objectContaining({ somente_removidos: true, pagina: 1 }),
      );
    });
  });
  it('mantém o modal aberto e informa o conflito quando a desativação reversível falha', async () => {
    vi.mocked(usuariosApi.avaliarElegibilidadeRemocao).mockResolvedValueOnce({
      usuario_id: 2,
      pode_remover: true,
      estrategia_permitida: 'EXCLUSAO_FISICA',
      bloqueios: [],
      dependencias_historicas: [],
      possui_assinaturas_push: 0,
    });
    vi.mocked(usuariosApi.atualizar).mockRejectedValueOnce(new Error('Há uma viagem administrativa agendada.'));
    const user = userEvent.setup();
    render(<MemoryRouter><UsuariosPage /></MemoryRouter>);

    await user.click(await screen.findByRole('button', { name: 'Ações do usuário Maria Souza' }));
    await user.click(screen.getByRole('menuitem', { name: 'Remover' }));
    const modal = await screen.findByRole('dialog');
    await user.click(await within(modal).findByRole('button', { name: 'Use a desativação reversível' }));

    expect(await within(modal).findByText('Há uma viagem administrativa agendada.')).toBeInTheDocument();
    expect(modal).toBeInTheDocument();
    expect(usuariosApi.atualizar).toHaveBeenCalledWith(2, { ativo: false });
    expect(screen.queryByText(/desativado com sucesso/)).not.toBeInTheDocument();
  });

  it('SCRUM-326: filtra por INTEGRANTE_SVO e descarta respostas obsoletas de listagem', async () => {
    let resolverAntiga!: (v: unknown) => void;
    const promessaAntiga = new Promise((resolve) => {
      resolverAntiga = resolve;
    });

    vi.mocked(usuariosApi.listar)
      .mockResolvedValueOnce({
        dados: [{ id: 1, nome: 'Carlos Silva', email: 'carlos@exemplo.com', tipo_usuario: 'ADMINISTRADOR', perfil: 'ADMINISTRADOR', ativo: true }],
        paginacao: { pagina: 1, limite: 50, total: 1, totalPaginas: 1 },
      })
      .mockResolvedValue({
        dados: [],
        paginacao: { pagina: 1, limite: 50, total: 0, totalPaginas: 0 },
      });

    render(
      <MemoryRouter>
        <UsuariosPage />
      </MemoryRouter>,
    );
    await screen.findByText('Carlos Silva');

    vi.mocked(usuariosApi.listar)
      .mockImplementationOnce(() => promessaAntiga as ReturnType<typeof usuariosApi.listar>)
      .mockResolvedValueOnce({
        dados: [{ id: 99, nome: 'Integrante Atual', email: 'integrante@exemplo.com', tipo_usuario: 'INTEGRANTE_SVO', perfil: 'INTEGRANTE_SVO', ativo: true }],
        paginacao: { pagina: 1, limite: 50, total: 1, totalPaginas: 1 },
      });

    const selectFiltro = screen.getByLabelText('Filtrar por perfil');
    fireEvent.change(selectFiltro, { target: { value: 'SOLICITANTE' } });
    fireEvent.change(selectFiltro, { target: { value: 'INTEGRANTE_SVO' } });

    await screen.findByText('Integrante Atual');

    // Resposta obsoleta da requisição anterior não deve sobrescrever a lista atual
    resolverAntiga({
      dados: [{ id: 88, nome: 'Resposta Obsoleta', email: 'obsoleto@exemplo.com', tipo_usuario: 'SOLICITANTE', perfil: 'SOLICITANTE', ativo: true }],
      paginacao: { pagina: 1, limite: 50, total: 1, totalPaginas: 1 },
    });

    await waitFor(() => {
      expect(screen.getByText('Integrante Atual')).toBeInTheDocument();
      expect(screen.queryByText('Resposta Obsoleta')).not.toBeInTheDocument();
    });
  });

  it('SCRUM-326: avisa quando edição faz usuário sair do filtro ativo', async () => {
    vi.mocked(usuariosApi.atualizar).mockResolvedValueOnce({
      id: 2, nome: 'Maria Souza', email: 'maria@exemplo.com', tipo_usuario: 'GESTOR_FROTA', perfil: 'GESTOR_FROTA', ativo: true,
    });

    render(<MemoryRouter><UsuariosPage /></MemoryRouter>);
    await screen.findByText('Maria Souza');

    fireEvent.change(screen.getByLabelText('Filtrar por perfil'), { target: { value: 'SOLICITANTE' } });
    await waitFor(() =>
      expect(usuariosApi.listar).toHaveBeenCalledWith(expect.objectContaining({ perfil: 'SOLICITANTE', pagina: 1 })),
    );

    const botoesEditar = screen.getAllByRole('button', { name: 'Editar' });
    fireEvent.click(botoesEditar[1]!);
    fireEvent.change(screen.getByLabelText(/Perfil de Acesso/), { target: { value: 'GESTOR_FROTA' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar Alterações' }));

    expect(
      await screen.findByText(/O registro não aparece nesta listagem devido aos filtros ativos/i),
    ).toBeInTheDocument();
  });

  it('SCRUM-326: invalida listagem e mutação pendentes na troca de sessão e desmontagem', async () => {
    let resolverStatusAntigo!: (v: unknown) => void;
    const promessaStatusAntigo = new Promise((resolve) => {
      resolverStatusAntigo = resolve;
    });

    vi.mocked(usuariosApi.atualizar).mockImplementationOnce(
      () => promessaStatusAntigo as ReturnType<typeof usuariosApi.atualizar>,
    );

    const { rerender, unmount } = render(
      <MemoryRouter>
        <UsuariosPage />
      </MemoryRouter>,
    );
    await screen.findByText('Maria Souza');

    // Dispara alteração de status na sessão g_1 (em voo)
    fireEvent.click(screen.getByRole('button', { name: 'Ações do usuário Maria Souza' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Desativar' }));

    // Troca para nova sessão/conta (g_2) antes da resposta da sessão anterior
    vi.mocked(useAuth).mockReturnValue({
      usuario: { id: 99, nome: 'Outro Admin', perfil: 'ADMINISTRADOR', ativo: true },
      versaoSessao: 2,
      geracaoSessao: 'g_2',
      temPerfil: () => true,
    } as unknown as ReturnType<typeof useAuth>);

    vi.mocked(usuariosApi.listar).mockResolvedValueOnce({
      dados: [{ id: 50, nome: 'Usuario Sessao 2', email: 's2@exemplo.com', tipo_usuario: 'SOLICITANTE', perfil: 'SOLICITANTE', ativo: true }],
      paginacao: { pagina: 1, limite: 50, total: 1, totalPaginas: 1 },
    });

    rerender(
      <MemoryRouter>
        <UsuariosPage />
      </MemoryRouter>,
    );

    await screen.findByText('Usuario Sessao 2');

    // Resposta tardia da sessão g_1 não deve exibir feedback nem recarregar a sessão g_2
    const chamadasAntes = vi.mocked(usuariosApi.listar).mock.calls.length;
    resolverStatusAntigo({
      id: 2, nome: 'Maria Souza', email: 'maria@exemplo.com', tipo_usuario: 'SOLICITANTE', perfil: 'SOLICITANTE', ativo: false,
    });

    await waitFor(() => {
      expect(screen.queryByText(/foi desativado com sucesso/i)).not.toBeInTheDocument();
    });
    expect(vi.mocked(usuariosApi.listar).mock.calls.length).toBe(chamadasAntes);

    // Desmontagem com requisição de listagem em voo não deve gerar erro
    let resolverListaDesmontada!: (v: Awaited<ReturnType<typeof usuariosApi.listar>>) => void;
    vi.mocked(usuariosApi.listar).mockImplementationOnce(
      () =>
        new Promise<Awaited<ReturnType<typeof usuariosApi.listar>>>((resolve) => {
          resolverListaDesmontada = resolve;
        }),
    );
    fireEvent.change(screen.getByLabelText('Filtrar por perfil'), { target: { value: 'ADMINISTRADOR' } });
    unmount();
    resolverListaDesmontada({
      dados: [{ id: 77, nome: 'Fantasma', email: 'fantasma@exemplo.com', tipo_usuario: 'ADMINISTRADOR', perfil: 'ADMINISTRADOR', ativo: true }],
      paginacao: { pagina: 1, limite: 50, total: 1, totalPaginas: 1 },
    });
  });
});
