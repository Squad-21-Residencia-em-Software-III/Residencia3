import { act, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import SolicitacoesPage from './SolicitacoesPage';
import { ApiError } from '../services/api/http';
import { solicitacoesApi } from '../services/api/solicitacoesApi';
import type { SolicitacaoViagem } from '../types/solicitacao';

const sessao = vi.hoisted(() => ({
  perfil: 'SOLICITANTE',
  versao: 0,
  geracao: 'g_teste',
}));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    usuario: { id: 2, nome: 'Carla Solicitante', perfil: sessao.perfil },
    versaoSessao: sessao.versao,
    geracaoSessao: sessao.geracao,
    temPerfil: (...perfis: string[]) => perfis.includes(sessao.perfil),
  }),
}));

vi.mock('./TriagemSvoPage', () => ({ default: () => <input aria-label="Rascunho de triagem" /> }));

vi.mock('../services/api/solicitacoesApi', () => ({
  solicitacoesApi: {
    listar: vi.fn(),
    listarMinhas: vi.fn(),
    criar: vi.fn(),
    consultarDisponibilidade: vi.fn(),
    aprovar: vi.fn(),
    recusar: vi.fn(),
    excluir: vi.fn(),
  },
}));

const api = vi.mocked(solicitacoesApi);

afterEach(() => vi.unstubAllGlobals());

function adiavel<T>() {
  let resolver!: (valor: T) => void;
  let rejeitar!: (erro: unknown) => void;
  const promessa = new Promise<T>((resolve, reject) => {
    resolver = resolve;
    rejeitar = reject;
  });
  return { promessa, resolver, rejeitar };
}

const pendente: SolicitacaoViagem = {
  id: 9,
  solicitante_id: 2,
  solicitante_nome: 'Carla Solicitante',
  origem: 'Sede',
  destino: 'Hospital Regional',
  finalidade: 'Reunião',
  data_saida_desejada: '2026-11-20T08:00:00',
  status: 'PENDENTE_APROVACAO',
};

function abrir() {
  return render(
    <MemoryRouter>
      <SolicitacoesPage />
    </MemoryRouter>,
  );
}

function LocalAtual() {
  const location = useLocation();
  return <output data-testid="local-atual">{location.pathname + location.search}</output>;
}

function abrirComLocal() {
  return render(
    <MemoryRouter initialEntries={['/solicitacoes']}>
      <SolicitacoesPage />
      <LocalAtual />
    </MemoryRouter>,
  );
}

describe('SolicitacoesPage por perfil', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    sessao.perfil = 'SOLICITANTE';
    sessao.versao = 0;
    sessao.geracao = 'g_teste';
    api.consultarDisponibilidade.mockResolvedValue({
      veiculos_disponiveis: [],
      motoristas_disponiveis: [],
    });
    api.aprovar.mockResolvedValue(pendente);
    api.recusar.mockResolvedValue(pendente);
  });

  it('Solicitante vê só as próprias solicitações e pode criar, sem analisar', async () => {
    sessao.perfil = 'SOLICITANTE';
    // GET /minhas não traz o nome do solicitante: a tela usa o do usuário logado
    api.listarMinhas.mockResolvedValue([{ ...pendente, solicitante_nome: undefined as never }]);

    abrir();

    expect(await screen.findByText('Hospital Regional')).toBeInTheDocument();
    expect(api.listarMinhas).toHaveBeenCalled();
    expect(api.listar).not.toHaveBeenCalled();
    expect(screen.getByText('Minhas Solicitações de Viagem')).toBeInTheDocument();
    expect(screen.getAllByText('Carla Solicitante').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /Nova Solicitação/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Analisar' })).not.toBeInTheDocument();
  });

  it('mostra indisponibilidade e indicadores neutros quando a listagem falha, e permite tentar novamente', async () => {
    sessao.perfil = 'ADMINISTRADOR';
    api.listar.mockRejectedValueOnce(new Error('Falha temporária')).mockResolvedValueOnce([pendente]);
    const user = userEvent.setup();

    abrir();

    expect(await screen.findByRole('alert')).toHaveTextContent('Falha temporária');
    expect(screen.getAllByText('—')).toHaveLength(6);
    expect(screen.queryByText('Nenhuma solicitação encontrada para os filtros selecionados.')).not.toBeInTheDocument();
    expect(screen.getByText('Não foi possível carregar as solicitações.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    expect(await screen.findByText('Hospital Regional')).toBeInTheDocument();
    expect(api.listar).toHaveBeenCalledTimes(2);
  });

  it('reapresenta o carregamento na nova tentativa, evita cliques repetidos e mantém o filtro selecionado', async () => {
    sessao.perfil = 'ADMINISTRADOR';
    const tentativa = adiavel<SolicitacaoViagem[]>();
    api.listar
      .mockRejectedValueOnce(new Error('Falha temporária'))
      .mockReturnValueOnce(tentativa.promessa);
    const user = userEvent.setup();

    abrir();
    expect(await screen.findByRole('alert')).toHaveTextContent('Falha temporária');
    const filtroPendentes = screen.getByRole('button', { name: /Pendentes de Decisão/ });
    await user.click(filtroPendentes);
    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }));

    expect(screen.getByText('Carregando solicitações...')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Tentar novamente' })).not.toBeInTheDocument();
    expect(api.listar).toHaveBeenCalledTimes(2);

    await act(async () => tentativa.resolver([{ ...pendente, id: 10 }]));
    expect(await screen.findByText('Hospital Regional')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Pendentes de Decisão/ })).toHaveAttribute('aria-pressed', 'true');
    expect(api.listar).toHaveBeenCalledTimes(2);
  });

  it('descarta o painel de triagem ao trocar de operação', async () => {
    sessao.perfil = 'GESTOR_SVO';
    api.listarMinhas.mockResolvedValue([]);
    abrir();
    await userEvent.type(screen.getByLabelText('Rascunho de triagem'), 'dados sintéticos');
    await userEvent.click(screen.getByRole('tab', { name: 'Administrativo' }));
    expect(screen.queryByLabelText('Rascunho de triagem')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: 'SVO' }));
    expect(screen.getByLabelText('Rascunho de triagem')).toHaveValue('');
  });

  it('Gestor SVO acompanha só as próprias solicitações e pode solicitar, sem analisar nem agendar', async () => {
    sessao.perfil = 'GESTOR_SVO';
    api.listarMinhas.mockResolvedValue([pendente, { ...pendente, id: 10, status: 'APROVADA' }]);

    abrir();

    expect(screen.getByRole('tab', { name: 'SVO' })).toHaveAttribute('aria-selected', 'true');
    await userEvent.click(screen.getByRole('tab', { name: 'Administrativo' }));
    expect(await screen.findAllByText('Hospital Regional')).toHaveLength(2);
    expect(api.listarMinhas).toHaveBeenCalled();
    expect(api.listar).not.toHaveBeenCalled();
    expect(screen.getByText('Minhas Solicitações de Viagem')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Nova Solicitação/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Analisar' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Agendar/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getAllByText('Hospital Regional')[0]);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it.each(['SOLICITANTE', 'GESTOR_FROTA'])('mostra o vencimento sem ação de agendar para %s', async (perfil) => {
    sessao.perfil = perfil;
    const expirada: SolicitacaoViagem = { ...pendente, status: 'EXPIRADA' };
    api.listarMinhas.mockResolvedValue([expirada]);
    api.listar.mockResolvedValue([expirada]);

    abrir();

    expect(await screen.findByText('Expirada')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Agendar/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByText('Hospital Regional'));
    expect(await screen.findByText(/O prazo de agendamento terminou 30 minutos/)).toBeInTheDocument();
  });

  it('Gestor de Frota analisa as pendentes e também cria solicitação (SCRUM-321)', async () => {
    sessao.perfil = 'GESTOR_FROTA';
    api.listar.mockResolvedValue([pendente]);

    abrir();

    expect(await screen.findByRole('button', { name: 'Analisar' })).toBeInTheDocument();
    expect(api.listar).toHaveBeenCalled();
    expect(api.listarMinhas).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /Nova Solicitação/ })).toBeInTheDocument();
  });

  it('Gestor de Frota vê "Analisar" também na solicitação criada por ele (SCRUM-321)', async () => {
    sessao.perfil = 'GESTOR_FROTA';
    api.listar.mockResolvedValue([{ ...pendente, solicitante_id: 2, solicitante_nome: 'Carla Solicitante' }]);

    abrir();

    expect(await screen.findByRole('button', { name: 'Analisar' })).toBeInTheDocument();
  });

  it.each([
    ['aprovadas', 'Unidade aprovada', 'Hospital Regional'],
    ['pendentes', 'Hospital Regional', 'Unidade aprovada'],
  ])('SCRUM-318: abre já filtrada por ?status=%s', async (parametro, visivel, oculto) => {
    sessao.perfil = 'GESTOR_FROTA';
    api.listar.mockResolvedValue([
      pendente,
      { ...pendente, id: 10, destino: 'Unidade aprovada', status: 'APROVADA' },
    ]);

    render(
      <MemoryRouter initialEntries={[`/solicitacoes?status=${parametro}`]}>
        <SolicitacoesPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText(visivel)).toBeInTheDocument();
    expect(screen.queryByText(oculto)).not.toBeInTheDocument();
    // os filtros abrem para mostrar por que a lista está reduzida
    expect(screen.getByLabelText('Filtrar por status')).toBeVisible();
  });

  it('SCRUM-318: ignora ?status desconhecido e mostra todas', async () => {
    sessao.perfil = 'GESTOR_FROTA';
    api.listar.mockResolvedValue([
      pendente,
      { ...pendente, id: 10, destino: 'Unidade aprovada', status: 'APROVADA' },
    ]);

    render(
      <MemoryRouter initialEntries={['/solicitacoes?status=xyz']}>
        <SolicitacoesPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Unidade aprovada')).toBeInTheDocument();
    expect(screen.getByText('Hospital Regional')).toBeInTheDocument();
  });

  describe('ordenação da tabela', () => {
    const lista: SolicitacaoViagem[] = [
      { ...pendente, id: 1, destino: 'Bravo', finalidade: 'Curso', data_saida_desejada: '2026-11-22T08:00:00' },
      { ...pendente, id: 3, destino: 'Alfa', finalidade: 'Auditoria', data_saida_desejada: '2026-11-21T08:00:00' },
      { ...pendente, id: 2, destino: 'Charlie', finalidade: 'Busca', data_saida_desejada: '2026-11-20T08:00:00' },
    ];

    const destinosNaOrdem = () =>
      screen
        .getAllByRole('row')
        .slice(1)
        .map((linha) => within(linha).getAllByRole('cell')[3].querySelector('span')?.textContent);

    beforeEach(() => {
      sessao.perfil = 'GESTOR_FROTA';
      api.listar.mockResolvedValue(lista);
    });

    it('abre ordenada pela abertura, da mais recente para a mais antiga', async () => {
      abrir();
      await screen.findByText('Alfa');
      expect(destinosNaOrdem()).toEqual(['Alfa', 'Charlie', 'Bravo']);
      expect(screen.getByRole('columnheader', { name: /ID/ })).toHaveAttribute('aria-sort', 'descending');
    });

    it('alterna crescente e decrescente ao clicar no cabeçalho', async () => {
      abrir();
      await screen.findByText('Alfa');
      const periodo = screen.getByRole('button', { name: /Período Pretendido/ });

      await userEvent.click(periodo);
      expect(destinosNaOrdem()).toEqual(['Charlie', 'Alfa', 'Bravo']);
      expect(screen.getByRole('columnheader', { name: /Período Pretendido/ })).toHaveAttribute('aria-sort', 'ascending');

      await userEvent.click(periodo);
      expect(destinosNaOrdem()).toEqual(['Bravo', 'Alfa', 'Charlie']);

      await userEvent.click(screen.getByRole('button', { name: /^ID/ }));
      expect(destinosNaOrdem()).toEqual(['Bravo', 'Charlie', 'Alfa']);
    });

    it('não torna a coluna Ação ordenável', async () => {
      abrir();
      await screen.findByText('Alfa');
      expect(screen.getByRole('columnheader', { name: 'Ações' })).not.toHaveAttribute('aria-sort');
      expect(screen.queryByRole('button', { name: /Ação/ })).not.toBeInTheDocument();
    });
  });

  describe('painel lateral da solicitação', () => {
    it('abre ao clicar em qualquer ponto da linha', async () => {
      sessao.perfil = 'SOLICITANTE';
      api.listarMinhas.mockResolvedValue([pendente]);
      abrir();

      await userEvent.click(await screen.findByText('Reunião'));

      const painel = await screen.findByRole('dialog');
      expect(within(painel).getByText('Solicitação #9')).toBeInTheDocument();
      expect(within(painel).getByText('Hospital Regional')).toBeInTheDocument();

      await userEvent.click(within(painel).getByRole('button', { name: 'Fechar painel' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('o botão Agendar da linha não abre o painel', async () => {
      sessao.perfil = 'GESTOR_FROTA';
      api.listar.mockResolvedValue([{ ...pendente, status: 'APROVADA' }]);
      abrir();

      await userEvent.click(await screen.findByRole('button', { name: /Agendar/ }));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('mantém B aberta e atualiza a lista quando a aprovação anterior de A termina', async () => {
      sessao.perfil = 'GESTOR_FROTA';
      const a = { ...pendente, id: 9, destino: 'Destino A' };
      const b = { ...pendente, id: 10, destino: 'Destino B' };
      let chamadas = 0;
      api.listar.mockImplementation(async () => {
        chamadas += 1;
        return chamadas === 1 ? [a, b] : [{ ...a, status: 'APROVADA' }, b];
      });
      const aprovacao = adiavel<SolicitacaoViagem>();
      api.aprovar.mockReturnValue(aprovacao.promessa);
      const user = userEvent.setup();
      abrir();

      await user.click(await screen.findByText('Destino A'));
      let painel = await screen.findByRole('dialog');
      await user.click(within(painel).getByRole('button', { name: /Aprovar Solicitação/ }));
      await user.click(within(painel).getByRole('button', { name: 'Fechar painel' }));
      await user.click(screen.getByText('Destino B'));
      painel = await screen.findByRole('dialog');
      expect(within(painel).getByText('Solicitação #10')).toBeInTheDocument();

      await act(async () => aprovacao.resolver(a));

      await waitFor(() => expect(api.listar).toHaveBeenCalledTimes(2));
      expect(within(screen.getByRole('dialog')).getByText('Solicitação #10')).toBeInTheDocument();
      expect(screen.getByText(/Solicitação #9 aprovada com sucesso/)).toBeInTheDocument();
      expect(within(screen.getByText('Destino A').closest('tr')!).getByText('Aprovada')).toBeInTheDocument();
    });

    it('descarta painel e feedback antigos após a sessão perder permissão de análise', async () => {
      sessao.perfil = 'GESTOR_FROTA';
      const a = { ...pendente, id: 9, destino: 'Destino A' };
      const propria = { ...pendente, id: 20, destino: 'Destino da nova sessão' };
      api.listar.mockResolvedValue([a]);
      api.listarMinhas.mockResolvedValue([propria]);
      const aprovacao = adiavel<SolicitacaoViagem>();
      api.aprovar.mockReturnValue(aprovacao.promessa);
      const user = userEvent.setup();
      const view = abrir();

      await user.click(await screen.findByText('Destino A'));
      const painel = await screen.findByRole('dialog');
      await user.click(within(painel).getByRole('button', { name: /Aprovar Solicitação/ }));

      sessao.perfil = 'SOLICITANTE';
      view.rerender(
        <MemoryRouter>
          <SolicitacoesPage />
        </MemoryRouter>,
      );

      expect(await screen.findByText('Destino da nova sessão')).toBeInTheDocument();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      await act(async () => aprovacao.resolver(a));

      expect(api.listar).toHaveBeenCalledTimes(1);
      expect(api.listarMinhas).toHaveBeenCalledTimes(1);
      expect(screen.queryByText(/Solicitação #9 aprovada com sucesso/)).not.toBeInTheDocument();
    });

    it('não mostra em B o erro de uma recusa iniciada em A', async () => {
      sessao.perfil = 'GESTOR_FROTA';
      const a = { ...pendente, id: 9, destino: 'Destino A' };
      const b = { ...pendente, id: 10, destino: 'Destino B' };
      api.listar.mockResolvedValue([a, b]);
      const recusa = adiavel<SolicitacaoViagem>();
      api.recusar.mockReturnValue(recusa.promessa);
      const user = userEvent.setup();
      abrir();

      await user.click(await screen.findByText('Destino A'));
      let painel = await screen.findByRole('dialog');
      await user.click(within(painel).getByRole('button', { name: /^Recusar$/ }));
      await user.type(within(painel).getByLabelText(/Justificativa da Recusa/), 'Sem veículo');
      await user.click(within(painel).getByRole('button', { name: 'Confirmar Recusa' }));
      await user.click(within(painel).getByRole('button', { name: 'Fechar painel' }));
      await user.click(screen.getByText('Destino B'));
      painel = await screen.findByRole('dialog');

      await act(async () => recusa.rejeitar(new Error('Falha antiga de A')));

      await waitFor(() => expect(api.listar).toHaveBeenCalledTimes(2));
      expect(within(screen.getByRole('dialog')).getByText('Solicitação #10')).toBeInTheDocument();
      expect(screen.queryByText('Falha antiga de A')).not.toBeInTheDocument();
    });

    it('reabrir A durante aprovação preserva o bloqueio de duplicidade e a resposta antiga não fecha a nova sessão', async () => {
      sessao.perfil = 'GESTOR_FROTA';
      const a = { ...pendente, id: 9, destino: 'Destino A' };
      let chamadas = 0;
      api.listar.mockImplementation(async () => {
        chamadas += 1;
        return chamadas === 1 ? [a] : [{ ...a, status: 'APROVADA' }];
      });
      const aprovacao = adiavel<SolicitacaoViagem>();
      api.aprovar.mockReturnValue(aprovacao.promessa);
      const user = userEvent.setup();
      abrir();

      await user.click(await screen.findByText('Destino A'));
      let painel = await screen.findByRole('dialog');
      await user.click(within(painel).getByRole('button', { name: /Aprovar Solicitação/ }));
      await user.click(within(painel).getByRole('button', { name: 'Fechar painel' }));
      await user.click(screen.getAllByText('Destino A')[0]);
      painel = await screen.findByRole('dialog');
      expect(within(painel).getByRole('button', { name: /Aprovar Solicitação/ })).toBeDisabled();

      await act(async () => aprovacao.resolver(a));

      await waitFor(() => expect(api.listar).toHaveBeenCalledTimes(2));
      painel = screen.getByRole('dialog');
      expect(within(painel).getByText('Solicitação #9')).toBeInTheDocument();
      expect(within(painel).getByText('Aprovada')).toBeInTheDocument();
      expect(api.aprovar).toHaveBeenCalledTimes(1);
    });

    it('limpa o modo e a justificativa de recusa ao reabrir o mesmo registro', async () => {
      sessao.perfil = 'GESTOR_FROTA';
      api.listar.mockResolvedValue([pendente]);
      const user = userEvent.setup();
      abrir();

      await user.click(await screen.findByText('Hospital Regional'));
      let painel = await screen.findByRole('dialog');
      await user.click(within(painel).getByRole('button', { name: /^Recusar$/ }));
      await user.type(within(painel).getByLabelText(/Justificativa da Recusa/), 'Justificativa antiga');
      await user.click(within(painel).getByRole('button', { name: 'Fechar painel' }));
      await user.click(screen.getAllByText('Hospital Regional')[0]);
      painel = await screen.findByRole('dialog');

      expect(within(painel).queryByLabelText(/Justificativa da Recusa/)).not.toBeInTheDocument();
      expect(within(painel).queryByRole('button', { name: 'Confirmar Recusa' })).not.toBeInTheDocument();
      expect(within(painel).getByRole('button', { name: /Aprovar Solicitação/ })).toBeInTheDocument();
    });

    it('limpa um erro da API ao reabrir o mesmo registro e libera a ação que falhou', async () => {
      sessao.perfil = 'GESTOR_FROTA';
      api.listar.mockResolvedValue([pendente]);
      api.aprovar.mockRejectedValueOnce(new Error('Falha temporária da API'));
      const user = userEvent.setup();
      abrir();

      await user.click(await screen.findByText('Hospital Regional'));
      let painel = await screen.findByRole('dialog');
      await user.click(within(painel).getByRole('button', { name: /Aprovar Solicitação/ }));
      expect(await within(painel).findByText('Falha temporária da API')).toBeInTheDocument();
      expect(within(painel).getByRole('button', { name: /Aprovar Solicitação/ })).toBeEnabled();

      await user.click(within(painel).getByRole('button', { name: 'Fechar painel' }));
      await user.click(screen.getAllByText('Hospital Regional')[0]);
      painel = await screen.findByRole('dialog');

      expect(within(painel).queryByText('Falha temporária da API')).not.toBeInTheDocument();
      expect(within(painel).getByRole('button', { name: /Aprovar Solicitação/ })).toBeEnabled();
    });

    it('atualiza o status após conflito de recusa e remove ações que perderam elegibilidade', async () => {
      sessao.perfil = 'GESTOR_FROTA';
      const aprovada = { ...pendente, status: 'APROVADA' as const };
      let chamadas = 0;
      api.listar.mockImplementation(async () => {
        chamadas += 1;
        return chamadas === 1 ? [pendente] : [aprovada];
      });
      api.recusar.mockRejectedValue(new ApiError('A solicitação já foi aprovada.', 409));
      const user = userEvent.setup();
      abrir();

      await user.click(await screen.findByText('Hospital Regional'));
      const painel = await screen.findByRole('dialog');
      await user.click(within(painel).getByRole('button', { name: /^Recusar$/ }));
      await user.type(within(painel).getByLabelText(/Justificativa da Recusa/), 'Sem veículo');
      await user.click(within(painel).getByRole('button', { name: 'Confirmar Recusa' }));

      await waitFor(() => expect(api.listar).toHaveBeenCalledTimes(2));
      expect(await within(screen.getByRole('dialog')).findByText('Aprovada')).toBeInTheDocument();
      expect(within(screen.getByRole('dialog')).queryByRole('button', { name: /^Recusar$/ })).not.toBeInTheDocument();
      expect(within(screen.getByRole('dialog')).queryByRole('button', { name: /Aprovar Solicitação/ })).not.toBeInTheDocument();
    });

    it('SCRUM-317: exclui logicamente solicitação elegível após motivo e confirmação, atualiza a lista e bloqueia APROVADA', async () => {
      sessao.perfil = 'SOLICITANTE';
      const propria: SolicitacaoViagem = { ...pendente, id: 70, solicitante_id: 2, status: 'PENDENTE_APROVACAO' };
      const aprovada: SolicitacaoViagem = { ...pendente, id: 71, solicitante_id: 2, status: 'APROVADA', destino: 'Unidade Aprovada' };
      let listaAtual = [propria, aprovada];
      api.listarMinhas.mockImplementation(async () => listaAtual);
      api.excluir.mockImplementation(async (id) => {
        listaAtual = listaAtual.filter((s) => s.id !== id);
        return { id, excluida: true, excluida_em: '2026-12-06T12:00:00Z', excluida_por: 2 };
      });
      const user = userEvent.setup();
      abrir();

      // Solicitação aprovada não oferece opção de exclusão no menu ⋮
      await screen.findByText('Unidade Aprovada');
      await user.click(screen.getByRole('button', { name: 'Mais ações da solicitação #71' }));
      expect(screen.queryByRole('menuitem', { name: 'Excluir solicitação' })).not.toBeInTheDocument();
      await user.keyboard('{Escape}');

      // Solicitação própria pendente permite excluir pelo menu ⋮ com validação de motivo + diálogo de confirmação
      await user.click(screen.getByRole('button', { name: 'Mais ações da solicitação #70' }));
      await user.click(screen.getByRole('menuitem', { name: 'Excluir solicitação' }));
      const painel = await screen.findByRole('dialog');
      await user.type(within(painel).getByLabelText(/Motivo da exclusão/), 'abc');
      await user.click(within(painel).getByRole('button', { name: 'Confirmar exclusão' }));
      expect(within(painel).getByText(/pelo menos 5 caracteres/)).toBeInTheDocument();
      expect(api.excluir).not.toHaveBeenCalled();

      await user.clear(within(painel).getByLabelText(/Motivo da exclusão/));
      await user.type(within(painel).getByLabelText(/Motivo da exclusão/), 'Pedido cadastrado por engano');
      await user.click(within(painel).getByRole('button', { name: 'Confirmar exclusão' }));

      const dialogo = await screen.findByRole('alertdialog');
      await user.click(within(dialogo).getByRole('button', { name: 'Confirmar exclusão' }));

      expect(api.excluir).toHaveBeenCalledWith(70, 'Pedido cadastrado por engano');
      expect(await screen.findByText(/Solicitação #70 excluída da listagem/)).toBeInTheDocument();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(within(screen.getByRole('table')).queryByText('Hospital Regional')).not.toBeInTheDocument();
    });

    it('SCRUM-317: oculta Excluir quando possui_vinculo_operacional=true mesmo sem viagem_id e limpa confirmação em 409', async () => {
      sessao.perfil = 'GESTOR_FROTA';
      const comHistorico: SolicitacaoViagem = {
        ...pendente,
        id: 72,
        status: 'CANCELADA',
        destino: 'Destino Com Histórico',
        viagem_id: null,
        possui_vinculo_operacional: true,
      };
      const semVinculo: SolicitacaoViagem = {
        ...pendente,
        id: 73,
        status: 'CANCELADA',
        destino: 'Destino Conflito 409',
        viagem_id: null,
        possui_vinculo_operacional: false,
      };
      let chamadas = 0;
      api.listar.mockImplementation(async () => {
        chamadas += 1;
        return chamadas === 1
          ? [comHistorico, semVinculo]
          : [comHistorico, { ...semVinculo, possui_vinculo_operacional: true }];
      });
      api.excluir.mockRejectedValueOnce(new ApiError('Já existe viagem vinculada a esta solicitação.', 409));
      const user = userEvent.setup();
      abrir();

      // Solicitação com vínculo histórico (viagem_id=null, possui_vinculo_operacional=true) não oferece Excluir
      await screen.findByText('Destino Com Histórico');
      await user.click(screen.getByRole('button', { name: 'Mais ações da solicitação #72' }));
      expect(screen.queryByRole('menuitem', { name: 'Excluir solicitação' })).not.toBeInTheDocument();
      await user.keyboard('{Escape}');

      // Conflito 409 recarrega a lista, limpa o modo de exclusão/confirmação e remove o menu de exclusão
      await user.click(screen.getByRole('button', { name: 'Mais ações da solicitação #73' }));
      await user.click(screen.getByRole('menuitem', { name: 'Excluir solicitação' }));
      let painel = await screen.findByRole('dialog');
      await user.type(within(painel).getByLabelText(/Motivo da exclusão/), 'Motivo válido para exclusão');
      await user.click(within(painel).getByRole('button', { name: 'Confirmar exclusão' }));
      const dialogo = await screen.findByRole('alertdialog');
      await user.click(within(dialogo).getByRole('button', { name: 'Confirmar exclusão' }));

      await waitFor(() => expect(api.listar).toHaveBeenCalledTimes(2));
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      painel = screen.getByRole('dialog');
      expect(await within(painel).findByText('Já existe viagem vinculada a esta solicitação.')).toBeInTheDocument();
      expect(within(painel).queryByLabelText(/Motivo da exclusão/)).not.toBeInTheDocument();
      await user.click(within(painel).getByRole('button', { name: 'Fechar painel' }));
      await user.click(screen.getByRole('button', { name: 'Mais ações da solicitação #73' }));
      expect(screen.queryByRole('menuitem', { name: 'Excluir solicitação' })).not.toBeInTheDocument();
    });
  });

  describe('indicadores como filtro', () => {
    it('filtra a tabela pelo status do card e volta a todas ao clicar de novo', async () => {
      sessao.perfil = 'GESTOR_FROTA';
      api.listar.mockResolvedValue([
        { ...pendente, id: 1, destino: 'Pendente A' },
        { ...pendente, id: 2, destino: 'Recusada B', status: 'RECUSADA' },
      ]);
      abrir();
      await screen.findByText('Pendente A');

      const recusadas = screen.getByRole('button', { name: /Solicitações Recusadas/ });
      expect(recusadas).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByRole('button', { name: /Total de Solicitações/ })).toHaveAttribute('aria-pressed', 'true');

      await userEvent.click(recusadas);
      expect(recusadas).toHaveAttribute('aria-pressed', 'true');
      expect(screen.queryByText('Pendente A')).not.toBeInTheDocument();
      expect(screen.getByText('Recusada B')).toBeInTheDocument();
      expect(screen.getByLabelText('Filtrar por status')).toHaveValue('RECUSADAS');

      await userEvent.click(recusadas);
      expect(screen.getByText('Pendente A')).toBeInTheDocument();
      expect(screen.getByLabelText('Filtrar por status')).toHaveValue('TODAS');
    });
  });

  describe('links para viagens administrativas', () => {
    const resultadoMatchMedia = (matches: boolean) => ({
      matches,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });

    it('o link mobile navega pela aba administrativa e preserva os dois IDs', async () => {
      vi.stubGlobal('matchMedia', vi.fn(() => resultadoMatchMedia(false)));
      sessao.perfil = 'GESTOR_FROTA';
      api.listar.mockResolvedValue([{ ...pendente, status: 'AGENDADA', viagem_id: 41 }]);
      abrirComLocal();

      await userEvent.click(await screen.findByRole('button', { name: 'Ver viagem' }));
      await waitFor(() => expect(screen.getByTestId('local-atual')).toHaveTextContent(
        '/viagens?aba=administrativo&viagem=41&solicitacao=9',
      ));
    });

    it('o menu desktop navega pela aba administrativa e preserva os dois IDs', async () => {
      vi.stubGlobal('matchMedia', vi.fn(() => resultadoMatchMedia(true)));
      sessao.perfil = 'GESTOR_FROTA';
      api.listar.mockResolvedValue([{ ...pendente, status: 'AGENDADA', viagem_id: 42 }]);
      abrirComLocal();

      await userEvent.click(await screen.findByRole('button', { name: 'Mais ações da solicitação #9' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Abrir viagem' }));
      await waitFor(() => expect(screen.getByTestId('local-atual')).toHaveTextContent(
        '/viagens?aba=administrativo&viagem=42&solicitacao=9',
      ));
    });
  });
});
