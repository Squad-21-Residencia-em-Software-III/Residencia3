import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ModalNovaSolicitacaoSvo } from './ModalNovaSolicitacaoSvo';
import { solicitacoesSvoApi } from '../../services/api/solicitacoesSvoApi';
import { ApiError } from '../../services/api/http';
import type { CoordenadaMapa } from '../../types/mapa';
import { recursoAtivo } from '../../config/recursosBackend';

vi.mock('../../services/api/solicitacoesSvoApi', () => ({
  solicitacoesSvoApi: { criar: vi.fn() },
}));
vi.mock('../../services/api/mapasApi', () => ({ mapasApi: { buscar: vi.fn(async () => ({ resultados: [], degradado: false })) } }));
vi.mock('../../config/recursosBackend', () => ({ recursoAtivo: vi.fn(() => false) }));
// Com a chave de mapas SVO, o seletor real busca endereços; aqui basta um campo de texto.
vi.mock('../../components/mapas/SeletorLocalMapa', () => ({
  SeletorLocalMapa: ({ label, valor, onChange }: { label: string; valor: string; onChange: (v: string, c: CoordenadaMapa | null) => void }) => (
    <label>
      {label} (mapa)
      <input value={valor} onChange={(e) => onChange(e.target.value, { latitude: 0, longitude: label.includes('destino') ? 0 : -37 })} />
    </label>
  ),
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ usuario: { nome: 'Gestor SVO' } }) }));

describe('Nova solicitação SVO', () => {
  it('identifica o registrante e mostra a unidade SVO sem seletor', () => {
    render(<ModalNovaSolicitacaoSvo onClose={vi.fn()} onCriada={vi.fn()} />);
    expect(screen.getByLabelText('Registrado por')).toHaveValue('Gestor SVO');
    expect(screen.getByLabelText('Unidade')).toHaveValue('SVO');
    expect(screen.getByLabelText('Unidade')).toHaveAttribute('readonly');
    expect(screen.getByPlaceholderText('Informe o local de origem da ocorrência')).toHaveClass('text-ellipsis');
    expect(screen.getByPlaceholderText('Informe o destino da ocorrência')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Descreva a finalidade da viagem')).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Material sensível')).not.toBeInTheDocument();
  });
  it('envia apenas campos autorizados, impede envio repetido e usa o id retornado', async () => {
    let resolver!: (valor: never) => void;
    vi.mocked(solicitacoesSvoApi.criar).mockReturnValue(
      new Promise((resolve) => {
        resolver = resolve;
      }),
    );
    const criada = vi.fn();
    render(<ModalNovaSolicitacaoSvo onClose={vi.fn()} onCriada={criada} />);
    await userEvent.type(screen.getByLabelText('Dados do solicitante *'), ' Pessoa ');
    await userEvent.type(screen.getByLabelText('Local de origem da ocorrência *'), ' Rua A ');
    await userEvent.type(screen.getByLabelText('Local de Destino *'), 'SVO');
    fireEvent.change(screen.getByLabelText('Data/Hora de Saída Desejada *'), { target: { value: '2099-01-01T10:00' } });
    await userEvent.type(screen.getByLabelText('Finalidade Institucional *'), 'Coleta');
    const form = screen.getByRole('button', { name: 'Registrar solicitação' }).closest('form')!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(solicitacoesSvoApi.criar).toHaveBeenCalledTimes(1);
    expect(solicitacoesSvoApi.criar).toHaveBeenCalledWith({
      dados_solicitante: 'Pessoa\nSaída desejada: 2099-01-01T10:00\nFinalidade: Coleta',
      local_ocorrencia: 'Rua A', local_lat: null, local_lng: null,
      destino: 'SVO', destino_lat: null, destino_lng: null,
    });
    resolver({ id: 42 } as never);
    await waitFor(() => expect(criada).toHaveBeenCalledWith(42));
  });

  it.each([400, 401, 403, 500])(
    'mostra erro %s e permite nova tentativa sem informar sucesso',
    async (status) => {
      vi.mocked(solicitacoesSvoApi.criar)
        .mockReset()
        .mockRejectedValue(new ApiError('Falha no servidor', status));
      const criada = vi.fn();
      render(<ModalNovaSolicitacaoSvo onClose={vi.fn()} onCriada={criada} />);
      await userEvent.type(screen.getByLabelText('Dados do solicitante *'), 'Pessoa');
      await userEvent.type(screen.getByLabelText('Local de origem da ocorrência *'), 'Rua A');
      await userEvent.type(screen.getByLabelText('Local de Destino *'), 'SVO');
      fireEvent.change(screen.getByLabelText('Data/Hora de Saída Desejada *'), { target: { value: '2099-01-01T10:00' } });
      await userEvent.type(screen.getByLabelText('Finalidade Institucional *'), 'Coleta');
      await userEvent.click(screen.getByRole('button', { name: 'Registrar solicitação' }));
      expect(await screen.findByText('Falha no servidor')).toBeInTheDocument();
      expect(criada).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Registrar solicitação' })).toBeEnabled();
    },
  );

  it('envia coleta e destino estruturados com coordenadas iguais a zero', async () => {
    vi.mocked(recursoAtivo).mockImplementation((r) => r === 'mapasSvo');
    vi.mocked(solicitacoesSvoApi.criar).mockReset().mockResolvedValue({ id: 7 } as never);
    const criada = vi.fn();
    render(<ModalNovaSolicitacaoSvo onClose={vi.fn()} onCriada={criada} />);
    await userEvent.type(screen.getByLabelText('Dados do solicitante *'), 'Pessoa');
    await userEvent.type(screen.getByLabelText('Local de origem da ocorrência (mapa)'), 'Rua A');
    await userEvent.type(screen.getByLabelText('Local de destino (mapa)'), 'SVO');
    fireEvent.change(screen.getByLabelText('Data/Hora de Saída Desejada *'), { target: { value: '2099-01-01T10:00' } });
    await userEvent.type(screen.getByLabelText('Finalidade Institucional *'), 'Coleta');
    await userEvent.click(screen.getByRole('button', { name: 'Registrar solicitação' }));
    await waitFor(() => expect(criada).toHaveBeenCalledWith(7));
    expect(solicitacoesSvoApi.criar).toHaveBeenCalledWith({
      dados_solicitante: 'Pessoa\nSaída desejada: 2099-01-01T10:00\nFinalidade: Coleta',
      local_ocorrencia: 'Rua A', local_lat: 0, local_lng: -37,
      destino: 'SVO', destino_lat: 0, destino_lng: 0,
    });
    vi.mocked(recursoAtivo).mockReturnValue(false);
  });
});
