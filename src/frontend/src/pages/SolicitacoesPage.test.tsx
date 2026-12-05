import { render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import SolicitacoesPage from './SolicitacoesPage';
import { solicitacoesApi } from '../services/api/solicitacoesApi';
import type { SolicitacaoViagem } from '../types/solicitacao';

const sessao = vi.hoisted(() => ({ perfil: 'SOLICITANTE' }));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    usuario: { id: 2, nome: 'Carla Solicitante', perfil: sessao.perfil },
    temPerfil: (...perfis: string[]) => perfis.includes(sessao.perfil),
  }),
}));

vi.mock('./TriagemSvoPage', () => ({ default: () => <input aria-label="Rascunho de triagem" /> }));

vi.mock('../services/api/solicitacoesApi', () => ({
  solicitacoesApi: { listar: vi.fn(), listarMinhas: vi.fn(), criar: vi.fn() },
}));

const api = vi.mocked(solicitacoesApi);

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
  render(
    <MemoryRouter>
      <SolicitacoesPage />
    </MemoryRouter>,
  );
}

describe('SolicitacoesPage por perfil', () => {
  beforeEach(() => {
    vi.resetAllMocks();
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
    expect(screen.getAllByRole('button', { name: /Detalhes/ })).toHaveLength(2);
  });

  it.each(['SOLICITANTE', 'GESTOR_FROTA'])('mostra o vencimento sem ação de agendar para %s', async (perfil) => {
    sessao.perfil = perfil;
    const expirada: SolicitacaoViagem = { ...pendente, status: 'EXPIRADA' };
    api.listarMinhas.mockResolvedValue([expirada]);
    api.listar.mockResolvedValue([expirada]);

    abrir();

    expect(await screen.findByText('Expirada')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Agendar/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Detalhes/ }));
    expect(screen.getByText(/O prazo de agendamento terminou 30 minutos/)).toBeInTheDocument();
  });

  it('Gestor de Frota analisa as pendentes, mas não cria solicitação', async () => {
    sessao.perfil = 'GESTOR_FROTA';
    api.listar.mockResolvedValue([pendente]);

    abrir();

    expect(await screen.findByRole('button', { name: 'Analisar' })).toBeInTheDocument();
    expect(api.listar).toHaveBeenCalled();
    expect(api.listarMinhas).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /Nova Solicitação/ })).not.toBeInTheDocument();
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
        .map((linha) => within(linha).getAllByRole('cell')[2].textContent?.replace(/Origem:.*/, ''));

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
      const trajeto = screen.getByRole('button', { name: /Trajeto Solicitado/ });

      await userEvent.click(trajeto);
      expect(destinosNaOrdem()).toEqual(['Alfa', 'Bravo', 'Charlie']);
      expect(screen.getByRole('columnheader', { name: /Trajeto/ })).toHaveAttribute('aria-sort', 'ascending');

      await userEvent.click(trajeto);
      expect(destinosNaOrdem()).toEqual(['Charlie', 'Bravo', 'Alfa']);

      await userEvent.click(screen.getByRole('button', { name: /Período Pretendido/ }));
      expect(destinosNaOrdem()).toEqual(['Charlie', 'Alfa', 'Bravo']);

      await userEvent.click(screen.getByRole('button', { name: /Finalidade/ }));
      expect(destinosNaOrdem()).toEqual(['Alfa', 'Charlie', 'Bravo']);

      await userEvent.click(screen.getByRole('button', { name: /^ID/ }));
      expect(destinosNaOrdem()).toEqual(['Bravo', 'Charlie', 'Alfa']);
    });

    it('não torna a coluna Ação ordenável', async () => {
      abrir();
      await screen.findByText('Alfa');
      expect(screen.getByRole('columnheader', { name: 'Ação' })).not.toHaveAttribute('aria-sort');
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
  });
});
