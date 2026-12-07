import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

vi.mock('../../services/api/documentosApi', () => ({
  documentosApi: { listarDoVeiculo: vi.fn(), cadastrar: vi.fn(), renovar: vi.fn() },
}));

import { documentosApi, type DocumentoVeiculo } from '../../services/api/documentosApi';
import { ApiError } from '../../services/api/http';
import { SecaoDocumentosVeiculo } from './SecaoDocumentosVeiculo';

// SCRUM-402: cadastro, consulta e renovação dos documentos do veículo.
const doc = (p: Partial<DocumentoVeiculo>): DocumentoVeiculo => ({
  id: 1, veiculo_id: 7, tipo: 'CRLV', data_vencimento: '2026-12-01', dias_para_vencimento: -5, status_vencimento: 'VENCIDO', ...p,
});

beforeEach(() => vi.clearAllMocks());

describe('SecaoDocumentosVeiculo', () => {
  it('mostra situação e prazo de cada documento', async () => {
    vi.mocked(documentosApi.listarDoVeiculo).mockResolvedValue([
      doc({}),
      doc({ id: 2, tipo: 'Seguro obrigatório', data_vencimento: '2026-12-20', dias_para_vencimento: 14, status_vencimento: 'PROXIMO_VENCIMENTO' }),
      doc({ id: 3, tipo: 'Licenciamento', data_vencimento: '2027-06-01', dias_para_vencimento: 177, status_vencimento: 'VALIDO' }),
    ]);
    render(<SecaoDocumentosVeiculo veiculoId={7} />);
    const crlv = (await screen.findByText('CRLV')).closest('li')!;
    expect(within(crlv).getByText('Vencido')).toBeTruthy();
    expect(within(crlv).getByText(/01\/12\/2026 · vencido há 5 dia\(s\)/)).toBeTruthy();
    expect(screen.getByText('Vence em breve')).toBeTruthy();
    expect(screen.getByText('Em dia')).toBeTruthy();
  });

  it('cadastra, recarrega a lista e avisa a tela', async () => {
    vi.mocked(documentosApi.listarDoVeiculo).mockResolvedValueOnce([]).mockResolvedValueOnce([doc({ data_vencimento: '2027-03-10', dias_para_vencimento: 90, status_vencimento: 'VALIDO' })]);
    vi.mocked(documentosApi.cadastrar).mockResolvedValue(doc({ data_vencimento: '2027-03-10' }));
    const onAlterado = vi.fn();
    render(<SecaoDocumentosVeiculo veiculoId={7} onAlterado={onAlterado} />);
    await screen.findByText('Nenhum documento cadastrado para este veículo.');

    fireEvent.click(screen.getByRole('button', { name: /Novo documento/ }));
    fireEvent.change(screen.getByLabelText('Tipo do documento'), { target: { value: 'CRLV' } });
    fireEvent.change(screen.getByLabelText('Vencimento'), { target: { value: '2027-03-10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cadastrar' }));

    expect(await screen.findByText('Documento "CRLV" cadastrado com vencimento em 10/03/2027.')).toBeTruthy();
    expect(documentosApi.cadastrar).toHaveBeenCalledWith(7, { tipo: 'CRLV', data_vencimento: '2027-03-10' });
    await waitFor(() => expect(onAlterado).toHaveBeenCalledTimes(1));
    expect(screen.getByText('Em dia')).toBeTruthy();
  });

  it('duplicidade: mostra a orientação do servidor e mantém o formulário', async () => {
    vi.mocked(documentosApi.listarDoVeiculo).mockResolvedValue([doc({})]);
    vi.mocked(documentosApi.cadastrar).mockRejectedValue(new ApiError('Este veículo já tem o documento "CRLV". Renove o vencimento dele em vez de cadastrar outro.', 409));
    render(<SecaoDocumentosVeiculo veiculoId={7} />);
    await screen.findByText('CRLV');
    fireEvent.click(screen.getByRole('button', { name: /Novo documento/ }));
    fireEvent.change(screen.getByLabelText('Tipo do documento'), { target: { value: 'crlv' } });
    fireEvent.change(screen.getByLabelText('Vencimento'), { target: { value: '2027-03-10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cadastrar' }));
    expect(await screen.findByText(/Renove o vencimento dele/)).toBeTruthy();
    expect(screen.getByLabelText('Tipo do documento')).toHaveValue('crlv');
  });

  it('renova o vencimento de um documento', async () => {
    vi.mocked(documentosApi.listarDoVeiculo).mockResolvedValue([doc({})]);
    vi.mocked(documentosApi.renovar).mockResolvedValue(doc({ data_vencimento: '2027-12-01' }));
    render(<SecaoDocumentosVeiculo veiculoId={7} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Renovar CRLV' }));
    fireEvent.change(screen.getByLabelText('Novo vencimento'), { target: { value: '2027-12-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar renovação' }));
    expect(await screen.findByText('"CRLV" renovado: novo vencimento em 01/12/2027.')).toBeTruthy();
    expect(documentosApi.renovar).toHaveBeenCalledWith(7, 1, '2027-12-01');
  });

  it('falha na carga não parece lista vazia e permite tentar de novo', async () => {
    vi.mocked(documentosApi.listarDoVeiculo).mockRejectedValueOnce(new ApiError('Servidor indisponível', 503)).mockResolvedValueOnce([doc({})]);
    render(<SecaoDocumentosVeiculo veiculoId={7} />);
    expect(await screen.findByText(/Não foi possível carregar os documentos: Servidor indisponível/)).toBeTruthy();
    expect(screen.queryByText('Nenhum documento cadastrado para este veículo.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    expect(await screen.findByText('CRLV')).toBeTruthy();
  });
});
