import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { RECURSOS_BACKEND } from '../config/recursosBackend';
import { ApiError, request } from '../services/api/http';
import MinhasColetasSvoPage from './MinhasColetasSvoPage';

vi.mock('../services/api/http', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/api/http')>()),
  request: vi.fn(),
}));

it('mantém a mesma coleta visível e somente para consulta após a chegada ao local', async () => {
  const coleta = {
    id: 24, origem: 'Local da ocorrência', motorista_nome: 'Motorista SVO',
    veiculo_modelo: 'Veículo SVO', veiculo_placa: 'ABC1D23',
    inicio_previsto: null, fim_previsto: null, data_hora_saida: '2099-01-01T09:00:00Z', data_hora_conclusao: null,
  };
  const resposta = (status: string) => ({ dados: [{ ...coleta, status }], paginacao: { pagina: 1, totalPaginas: 1 } });
  vi.mocked(request).mockResolvedValueOnce(resposta('EM_DESLOCAMENTO')).mockResolvedValueOnce(resposta('NO_LOCAL'));

  const primeira = render(<MinhasColetasSvoPage />);
  expect(await screen.findByRole('heading', { name: /Coleta #24.*Em deslocamento/ })).toBeInTheDocument();
  primeira.unmount();
  render(<MinhasColetasSvoPage />);
  expect(await screen.findByRole('heading', { name: /Coleta #24.*No local/ })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /iniciar|chegar|finalizar|reagendar/i })).not.toBeInTheDocument();
  expect(vi.mocked(request).mock.calls).toEqual(Array.from({ length: 2 }, () =>
    ['GET', '/viagens/coletas-svo/minhas', { query: { pagina: 1, limite: 20 } }]));
});

it.each([
  ['ALOCADA', true, true],
  ['EM_DESLOCAMENTO', true, true],
  ['NO_LOCAL', true, false],
  ['CONCLUIDA', true, false],
  ['ALOCADA', false, false],
] as const)('oferece navegação da coleta atribuída conforme status %s e flag %s', async (status, flag, visivel) => {
  const anterior = RECURSOS_BACKEND.mapasSvo;
  RECURSOS_BACKEND.mapasSvo = flag;
  try {
    vi.mocked(request).mockResolvedValueOnce({ dados: [{
      id: 912, origem: 'Rua Érica, 3 & 4', status, motorista_nome: 'Nome protegido',
    }], paginacao: { pagina: 1, totalPaginas: 1 } });
    render(<MinhasColetasSvoPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ver detalhes' }));
    const link = screen.queryByRole('link', { name: /abrir local da coleta no Google Maps/i });
    if (visivel) {
      const url = new URL(link!.getAttribute('href')!);
      expect(url.searchParams.get('destination')).toBe('Rua Érica, 3 & 4');
      expect(url.href).not.toMatch(/912|protegido/);
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    } else {
      expect(link).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: /Waze/i })).not.toBeInTheDocument();
    }
  } finally {
    RECURSOS_BACKEND.mapasSvo = anterior;
  }
});

it('renderiza as etapas da consulta individual e respeita a indisponibilidade devolvida pela API', async () => {
  vi.mocked(request).mockReset();
  vi.mocked(request).mockResolvedValueOnce({ dados: [
    { id: 101, origem: 'Ocorrência A', status: 'ALOCADA' },
    { id: 102, origem: 'Ocorrência B', status: 'ALOCADA' },
  ], paginacao: { pagina: 1, totalPaginas: 1 } })
    .mockResolvedValueOnce({ etapas: [{ ordemId: 101, tipo: 'ENTREGA', endereco: 'Destino atribuído', coordenadas: null }] })
    .mockRejectedValueOnce(new ApiError('Roteiro SVO não disponível para esta designação', 404));
  render(<MinhasColetasSvoPage />);
  fireEvent.click((await screen.findAllByRole('button', { name: 'Ver detalhes' }))[0]!);
  expect(await screen.findByText(/Entrega da ordem #101 · Destino atribuído/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Ver detalhes' }));
  await waitFor(() => expect(vi.mocked(request)).toHaveBeenCalledWith('GET', '/viagens/ordens-svo/102/roteiro', expect.anything()));
  expect(screen.queryByText(/Destino atribuído/)).not.toBeInTheDocument();
  expect(screen.queryByRole('list', { name: 'Etapas da sua designação' })).not.toBeInTheDocument();
});
