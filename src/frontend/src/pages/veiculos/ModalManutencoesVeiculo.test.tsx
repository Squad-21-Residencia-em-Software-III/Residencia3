import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { manutencoesApi } from '../../services/api/manutencoesApi';
import { veiculosApi } from '../../services/api/veiculosApi';
import type { Manutencao } from '../../types/manutencao';
import type { Veiculo } from '../../types/veiculo';
import { ModalManutencoesVeiculo } from './ModalManutencoesVeiculo';

vi.mock('../../services/api/manutencoesApi', () => ({
  manutencoesApi: {
    listarPorVeiculo: vi.fn(),
    criar: vi.fn(),
    atualizarStatus: vi.fn(),
  },
}));

vi.mock('../../services/api/veiculosApi', () => ({
  veiculosApi: { listar: vi.fn() },
}));

const veiculo: Veiculo = {
  id: 7,
  placa: 'ABC1D23',
  modelo: 'Veículo de Teste',
  tipo_frota: 'ADMINISTRATIVA',
  capacidade_maxima: 4,
  km_atual: 12000,
  status: 'DISPONIVEL',
};

const manutencaoAgendada: Manutencao = {
  id: 31,
  veiculo_id: veiculo.id,
  tipo_manutencao: 'PREVENTIVA',
  data_manutencao: '2026-12-01',
  descricao: 'Revisão programada',
  custo: 450,
  status: 'AGENDADA',
};

const manutencaoEmAndamento: Manutencao = {
  ...manutencaoAgendada,
  status: 'EM_ANDAMENTO',
};

const manutencaoConcluida: Manutencao = {
  ...manutencaoAgendada,
  status: 'CONCLUIDA',
};

const manutencaoCriada: Manutencao = {
  ...manutencaoConcluida,
  descricao: 'Troca de óleo e filtros',
};

function promessaControlada<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolver, rejeitar) => {
    resolve = resolver;
    reject = rejeitar;
  });
  return { promise, resolve, reject };
}

async function abrir(historico: Manutencao[] = []) {
  const onClose = vi.fn();
  const onManutencaoSalva = vi.fn();
  vi.mocked(manutencoesApi.listarPorVeiculo).mockResolvedValueOnce(historico);
  render(
    <ModalManutencoesVeiculo
      veiculo={veiculo}
      onClose={onClose}
      onManutencaoSalva={onManutencaoSalva}
    />,
  );
  await waitFor(() => expect(veiculosApi.listar).toHaveBeenCalledTimes(1));
  return { onClose, onManutencaoSalva };
}

function preencherFormulario() {
  fireEvent.change(screen.getByLabelText(/Custo Total/), { target: { value: '450.00' } });
  fireEvent.change(screen.getByLabelText(/Descrição Detalhada/), {
    target: { value: 'Troca de óleo e filtros' },
  });
}

describe('ModalManutencoesVeiculo: fechamento e navegação', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(manutencoesApi.listarPorVeiculo).mockResolvedValue([]);
    vi.mocked(manutencoesApi.criar).mockResolvedValue(manutencaoConcluida);
    vi.mocked(manutencoesApi.atualizarStatus).mockResolvedValue(manutencaoEmAndamento);
    vi.mocked(veiculosApi.listar).mockResolvedValue([veiculo]);
  });

  it('permite Escape no histórico, protege o formulário contra Escape e mantém X e Voltar disponíveis', async () => {
    const { onClose } = await abrir();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Registrar Nova Manutenção' }));
    preencherFormulario();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText(/Descrição Detalhada/)).toHaveValue('Troca de óleo e filtros');

    fireEvent.click(screen.getByRole('button', { name: 'Voltar ao Histórico' }));
    expect(screen.getByText('Histórico de Manutenções')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Registrar Nova Manutenção' }));
    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('ModalManutencoesVeiculo: registro', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(manutencoesApi.listarPorVeiculo).mockResolvedValue([]);
    vi.mocked(manutencoesApi.criar).mockResolvedValue(manutencaoConcluida);
    vi.mocked(manutencoesApi.atualizarStatus).mockResolvedValue(manutencaoEmAndamento);
    vi.mocked(veiculosApi.listar).mockResolvedValue([veiculo]);
  });

  it('bloqueia fechamento e duplicidade durante criação, preserva o formulário após falha e libera uma nova tentativa', async () => {
    const primeiraTentativa = promessaControlada<Manutencao>();
    const segundaTentativa = promessaControlada<Manutencao>();
    vi.mocked(manutencoesApi.criar)
      .mockReturnValueOnce(primeiraTentativa.promise)
      .mockReturnValueOnce(segundaTentativa.promise);
    const { onClose, onManutencaoSalva } = await abrir();

    fireEvent.click(screen.getByRole('button', { name: 'Registrar Nova Manutenção' }));
    preencherFormulario();
    const formulario = document.querySelector('form');
    expect(formulario).not.toBeNull();

    act(() => {
      fireEvent.submit(formulario!);
      fireEvent.submit(formulario!);
    });

    expect(manutencoesApi.criar).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Salvando Manutenção...' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Voltar ao Histórico' })).toBeDisabled();
    expect(screen.getByLabelText(/Descrição Detalhada/)).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Fechar' })).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    primeiraTentativa.reject(new Error('Falha simulada ao salvar'));
    expect(await screen.findByText('Falha simulada ao salvar')).toBeTruthy();
    expect(screen.getByLabelText(/Descrição Detalhada/)).toHaveValue('Troca de óleo e filtros');
    expect(screen.getByLabelText(/Custo Total/)).toHaveValue(450);
    expect(screen.getByRole('button', { name: 'Salvar Registro de Manutenção' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Voltar ao Histórico' })).toBeEnabled();

    vi.mocked(manutencoesApi.listarPorVeiculo).mockResolvedValueOnce([manutencaoCriada]);
    fireEvent.click(screen.getByRole('button', { name: 'Salvar Registro de Manutenção' }));
    expect(manutencoesApi.criar).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: 'Salvando Manutenção...' })).toBeDisabled();

    segundaTentativa.resolve(manutencaoCriada);
    await waitFor(() => expect(onManutencaoSalva).toHaveBeenCalledTimes(1));
    expect(screen.getByText('Histórico de Manutenções')).toBeTruthy();
    expect(screen.getByText('Troca de óleo e filtros')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Fechar' })).toBeEnabled();
  });
});

describe.each([
  {
    acao: 'Iniciar',
    statusInicial: manutencaoAgendada,
    statusFinal: manutencaoEmAndamento,
    statusEnviado: 'EM_ANDAMENTO' as const,
    mensagem: /Manutenção iniciada/,
    proximaAcao: 'Concluir',
  },
  {
    acao: 'Concluir',
    statusInicial: manutencaoEmAndamento,
    statusFinal: manutencaoConcluida,
    statusEnviado: 'CONCLUIDA' as const,
    mensagem: /Manutenção concluída/,
    proximaAcao: null,
  },
])(
  'ModalManutencoesVeiculo: $acao manutenção',
  ({ acao, statusInicial, statusFinal, statusEnviado, mensagem, proximaAcao }) => {
    beforeEach(() => {
      vi.resetAllMocks();
      vi.mocked(manutencoesApi.listarPorVeiculo).mockResolvedValue([]);
      vi.mocked(manutencoesApi.criar).mockResolvedValue(manutencaoConcluida);
      vi.mocked(manutencoesApi.atualizarStatus).mockResolvedValue(statusFinal);
      vi.mocked(veiculosApi.listar).mockResolvedValue([veiculo]);
    });

    it('bloqueia fechamento e chamadas duplicadas até atualizar o histórico com sucesso', async () => {
      const operacao = promessaControlada<Manutencao>();
      vi.mocked(manutencoesApi.atualizarStatus).mockReturnValueOnce(operacao.promise);
      const { onClose, onManutencaoSalva } = await abrir([statusInicial]);
      const botao = screen.getByRole('button', { name: acao });

      act(() => {
        fireEvent.click(botao);
        fireEvent.click(botao);
      });

      expect(manutencoesApi.atualizarStatus).toHaveBeenCalledTimes(1);
      expect(manutencoesApi.atualizarStatus).toHaveBeenCalledWith(statusInicial.id, statusEnviado);
      expect(
        screen.getByRole('button', {
          name: `${acao === 'Iniciar' ? 'Iniciando' : 'Concluindo'}...`,
        }),
      ).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Fechar' })).toBeDisabled();
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(onClose).not.toHaveBeenCalled();

      vi.mocked(manutencoesApi.listarPorVeiculo).mockResolvedValueOnce([statusFinal]);
      operacao.resolve(statusFinal);
      await waitFor(() =>
        expect(onManutencaoSalva).toHaveBeenCalledWith(expect.stringMatching(mensagem)),
      );
      expect(
        screen.getByText(statusFinal.status === 'CONCLUIDA' ? 'Concluída' : 'Em Andamento'),
      ).toBeTruthy();
      if (proximaAcao) {
        expect(screen.getByRole('button', { name: proximaAcao })).toBeEnabled();
      } else {
        expect(screen.queryByRole('button', { name: 'Concluir' })).toBeNull();
      }
      expect(screen.getByRole('button', { name: 'Fechar' })).toBeEnabled();
    });
  },
);

// SCRUM-404: falha na carga não pode aparecer como "nenhuma manutenção".
describe('ModalManutencoesVeiculo — falha ao carregar', () => {
  it('mostra a falha com retentativa e, ao repetir, a lista', async () => {
    vi.mocked(veiculosApi.listar).mockResolvedValue([]);
    vi.mocked(manutencoesApi.listarPorVeiculo)
      .mockRejectedValueOnce(new Error('Servidor indisponível'))
      .mockResolvedValueOnce([{ ...manutencaoConcluida, descricao: 'Troca de óleo' }]);
    render(<ModalManutencoesVeiculo veiculo={veiculo} onClose={vi.fn()} onManutencaoSalva={vi.fn()} />);

    expect(await screen.findByText(/Não foi possível carregar as manutenções: Servidor indisponível/)).toBeTruthy();
    expect(screen.queryByText('Nenhuma manutenção registrada para este veículo.')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    expect(await screen.findByText('Troca de óleo')).toBeTruthy();
  });
});
