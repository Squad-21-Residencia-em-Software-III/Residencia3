import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ParadasDaViagem, paradasNoCartao } from './ParadasDaViagem';
import { roteiroAdministrativoApi, type RoteiroAdministrativo } from '../../services/api/roteiroAdministrativoApi';
import { capturarPosicaoAtual, paradasAdministrativasApi } from '../../services/api/paradasAdministrativasApi';
import { ApiError } from '../../services/api/http';
import { recursoAtivo } from '../../config/recursosBackend';
import type { Viagem } from '../../types/viagem';

vi.mock('../../config/recursosBackend', () => ({ recursoAtivo: vi.fn(() => true) }));
vi.mock('../../services/api/roteiroAdministrativoApi', async (original) => ({
  ...(await original<typeof import('../../services/api/roteiroAdministrativoApi')>()),
  roteiroAdministrativoApi: { consultar: vi.fn(), versoes: vi.fn(), revisar: vi.fn() },
}));
vi.mock('../../services/api/paradasAdministrativasApi', async (original) => ({
  ...(await original<typeof import('../../services/api/paradasAdministrativasApi')>()),
  paradasAdministrativasApi: { decidir: vi.fn() },
  capturarPosicaoAtual: vi.fn(),
}));

const VIAGEM = { id: 40, solicitacao_id: 7, tipo_operacao: 'ADMINISTRATIVA', status: 'EM_ANDAMENTO' } as unknown as Viagem;
const GPS = { latitude: -10.92, longitude: -37.06, precisaoMetros: 12, capturadoEm: '2026-12-01T13:00:00.000Z' };

function roteiro(estados: ('PENDENTE' | 'REALIZADA' | 'NAO_REALIZADA')[]): RoteiroAdministrativo {
  return {
    solicitacaoId: 7, versaoRoteiro: 3, versaoRoteiroAprovada: 3, versaoRoteiroInicio: 3, viagemId: 40, viagemStatus: 'EM_ANDAMENTO',
    retornarOrigem: false,
    origem: { endereco: 'Sede', coordenadas: null },
    destino: { endereco: 'HUSE', coordenadas: null },
    paradas: estados.map((estado, i) => ({
      id: 31 + i, ordem: i + 1, endereco: `Parada ${String.fromCharCode(65 + i)}`, coordenadas: i === 1 ? { latitude: -10.92, longitude: -37.06 } : null,
      estado, decididoEm: null, justificativaDecisao: null,
    })),
    distanciaEstimadaMetros: null, metodoCalculoDistancia: null, geometriaRoteiro: null,
  };
}

const sucesso = (paradaId: number, estado: 'REALIZADA' | 'NAO_REALIZADA') =>
  ({ paradaId, estado, origemDecisao: 'MANUAL' as const, decididoEm: null, checkpointId: estado === 'REALIZADA' ? 9 : null });

describe('Paradas da viagem na área do motorista (SCRUM-286)', () => {
  beforeEach(() => {
    vi.mocked(recursoAtivo).mockReturnValue(true);
    vi.mocked(roteiroAdministrativoApi.consultar).mockReset().mockResolvedValue(roteiro(['REALIZADA', 'PENDENTE', 'PENDENTE']));
    vi.mocked(paradasAdministrativasApi.decidir).mockReset();
    vi.mocked(capturarPosicaoAtual).mockReset().mockResolvedValue(GPS);
  });

  it('só aparece em viagem administrativa em andamento, com a chave de paradas', () => {
    expect(paradasNoCartao({ tipo_operacao: 'ADMINISTRATIVA', status: 'EM_ANDAMENTO' })).toBe(true);
    expect(paradasNoCartao({ tipo_operacao: 'SVO', status: 'EM_ANDAMENTO' })).toBe(false);
    expect(paradasNoCartao({ tipo_operacao: 'ADMINISTRATIVA', status: 'AGENDADA' })).toBe(false);
    vi.mocked(recursoAtivo).mockReturnValue(false);
    expect(paradasNoCartao({ tipo_operacao: 'ADMINISTRATIVA', status: 'EM_ANDAMENTO' })).toBe(false);
  });

  it('lista as paradas, marca a próxima e oferece navegação até ela', async () => {
    render(<ParadasDaViagem viagem={VIAGEM} />);
    expect(await screen.findByText('1 de 3 registradas')).toBeInTheDocument();
    expect(screen.getByText('(próxima)').closest('li')).toHaveAttribute('aria-current', 'step');
    expect(screen.getByRole('button', { name: /Cheguei na parada 2/ })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Navegar até: Parada 2' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Abrir parada 2 no Google Maps/ })).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('"Cheguei": envia a localização como evidência GPS, com a versão do roteiro, e atualiza a lista', async () => {
    vi.mocked(paradasAdministrativasApi.decidir).mockResolvedValue(sucesso(32, 'REALIZADA'));
    const user = userEvent.setup();
    render(<ParadasDaViagem viagem={VIAGEM} />);
    vi.mocked(roteiroAdministrativoApi.consultar).mockResolvedValue(roteiro(['REALIZADA', 'REALIZADA', 'PENDENTE']));
    await user.click(await screen.findByRole('button', { name: /Cheguei na parada 2/ }));
    await waitFor(() => expect(paradasAdministrativasApi.decidir).toHaveBeenCalledTimes(1));
    const [viagemId, paradaId, entrada] = vi.mocked(paradasAdministrativasApi.decidir).mock.calls[0]!;
    expect([viagemId, paradaId]).toEqual([40, 32]);
    expect(entrada).toMatchObject({ versaoRoteiro: 3, decisao: 'REALIZADA', gps: GPS });
    expect(entrada.chaveIdempotencia).toMatch(/^[0-9a-f-]{36}$/);
    expect(await screen.findByText('Parada 2 registrada como realizada.')).toBeInTheDocument();
    expect(await screen.findByText('2 de 3 registradas')).toBeInTheDocument();
  });

  it('falha de rede: não diz que registrou e o reenvio usa a mesma chave', async () => {
    vi.mocked(paradasAdministrativasApi.decidir)
      .mockRejectedValueOnce(new ApiError('Sem conexão', 0))
      .mockResolvedValueOnce(sucesso(32, 'REALIZADA'));
    const user = userEvent.setup();
    render(<ParadasDaViagem viagem={VIAGEM} />);
    await user.click(await screen.findByRole('button', { name: /Cheguei na parada 2/ }));
    expect(await screen.findByText(/a decisão ainda não aparece como registrada/)).toBeInTheDocument();
    expect(screen.queryByText(/registrada como realizada/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Enviar de novo a parada 2' }));
    await waitFor(() => expect(paradasAdministrativasApi.decidir).toHaveBeenCalledTimes(2));
    const chaves = vi.mocked(paradasAdministrativasApi.decidir).mock.calls.map(([, , e]) => e.chaveIdempotencia);
    expect(chaves[0]).toBe(chaves[1]);
    expect(capturarPosicaoAtual).toHaveBeenCalledTimes(1);
  });

  it('roteiro mudou (409): explica e recarrega a lista', async () => {
    vi.mocked(paradasAdministrativasApi.decidir).mockRejectedValue(new ApiError('Divergente', 409, [], 'PARADA_ESTADO_DESATUALIZADO'));
    const user = userEvent.setup();
    render(<ParadasDaViagem viagem={VIAGEM} />);
    await user.click(await screen.findByRole('button', { name: /Cheguei na parada 2/ }));
    expect(await screen.findByText(/O roteiro mudou ou esta parada já não é a próxima/)).toBeInTheDocument();
    await waitFor(() => expect(roteiroAdministrativoApi.consultar).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('button', { name: /Enviar de novo/ })).not.toBeInTheDocument();
  });

  it('sem localização: explica e não envia nada', async () => {
    vi.mocked(capturarPosicaoAtual).mockRejectedValue(new Error('A localização está bloqueada para o FSPH.'));
    const user = userEvent.setup();
    render(<ParadasDaViagem viagem={VIAGEM} />);
    await user.click(await screen.findByRole('button', { name: /Cheguei na parada 2/ }));
    expect(await screen.findByText('A localização está bloqueada para o FSPH.')).toBeInTheDocument();
    expect(paradasAdministrativasApi.decidir).not.toHaveBeenCalled();
  });

  it('"Não passei" exige o motivo e registra como não realizada', async () => {
    vi.mocked(paradasAdministrativasApi.decidir).mockResolvedValue(sucesso(32, 'NAO_REALIZADA'));
    const user = userEvent.setup();
    render(<ParadasDaViagem viagem={VIAGEM} />);
    await user.click(await screen.findByRole('button', { name: /Não passei por esta parada/ }));
    await user.click(screen.getByRole('button', { name: 'Registrar não realizada' }));
    expect(screen.getByText('Explique por que a parada não foi feita.')).toBeInTheDocument();
    expect(paradasAdministrativasApi.decidir).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText(/Por que a parada não foi feita/), 'Local fechado');
    await user.click(screen.getByRole('button', { name: 'Registrar não realizada' }));
    await waitFor(() => expect(paradasAdministrativasApi.decidir).toHaveBeenCalledTimes(1));
    expect(vi.mocked(paradasAdministrativasApi.decidir).mock.calls[0]![2]).toMatchObject({ decisao: 'NAO_REALIZADA', motivo: 'Local fechado' });
    expect(capturarPosicaoAtual).not.toHaveBeenCalled();
    expect(await screen.findByText('Parada 2 registrada como não realizada.')).toBeInTheDocument();
  });

  it('todas registradas: orienta seguir para o destino', async () => {
    vi.mocked(roteiroAdministrativoApi.consultar).mockResolvedValue(roteiro(['REALIZADA', 'NAO_REALIZADA']));
    render(<ParadasDaViagem viagem={VIAGEM} />);
    expect(await screen.findByText(/Todas as paradas foram registradas/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Cheguei/ })).not.toBeInTheDocument();
  });

  it('sem paradas ou com o recurso desligado no servidor, o cartão não aparece', async () => {
    vi.mocked(roteiroAdministrativoApi.consultar).mockResolvedValueOnce(roteiro([]));
    const { container, unmount } = render(<ParadasDaViagem viagem={VIAGEM} />);
    await waitFor(() => expect(container).toBeEmptyDOMElement());
    unmount();
    vi.mocked(roteiroAdministrativoApi.consultar).mockRejectedValueOnce(new ApiError('Desligado', 404, [], 'RECURSO_DESATIVADO'));
    const segundo = render(<ParadasDaViagem viagem={VIAGEM} />);
    await waitFor(() => expect(segundo.container).toBeEmptyDOMElement());
  });
});
