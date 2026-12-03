import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ParadasDaViagem, paradasNoCartao } from './ParadasDaViagem';
import { roteiroAdministrativoApi, type RoteiroAdministrativo } from '../../services/api/roteiroAdministrativoApi';
import { capturarPosicaoAtual, paradasAdministrativasApi } from '../../services/api/paradasAdministrativasApi';
import { ApiError } from '../../services/api/http';
import { recursoAtivo } from '../../config/recursosBackend';
import type { Viagem } from '../../types/viagem';

const auth = vi.hoisted(() => ({ id: 5, perfil: 'MOTORISTA_FROTA', versaoSessao: 1 }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ usuario: { id: auth.id, perfil: auth.perfil }, versaoSessao: auth.versaoSessao }) }));
vi.mock('../../config/recursosBackend', () => ({ recursoAtivo: vi.fn(() => true) }));
vi.mock('../../services/api/roteiroAdministrativoApi', async (original) => ({
  ...(await original<typeof import('../../services/api/roteiroAdministrativoApi')>()),
  roteiroAdministrativoApi: { consultar: vi.fn(), versoes: vi.fn(), revisar: vi.fn() },
}));
vi.mock('../../services/api/paradasAdministrativasApi', async (original) => ({
  ...(await original<typeof import('../../services/api/paradasAdministrativasApi')>()),
  paradasAdministrativasApi: { decidir: vi.fn(), consultarDispensas: vi.fn(), pedirDispensa: vi.fn(), consultarProximidade: vi.fn(), solicitarConfirmacao: vi.fn(), avaliarPermanencia: vi.fn() },
  capturarPosicaoAtual: vi.fn(),
}));

const VIAGEM = { id: 40, solicitacao_id: 7, tipo_operacao: 'ADMINISTRATIVA', status: 'EM_ANDAMENTO' } as unknown as Viagem;
const GPS = { latitude: -10.92, longitude: -37.06, precisaoMetros: 12, capturadoEm: '2026-12-01T13:00:00.000Z' };

function roteiro(estados: ('PENDENTE' | 'REALIZADA' | 'NAO_REALIZADA')[], extra: Partial<RoteiroAdministrativo> = {}): RoteiroAdministrativo {
  return {
    solicitacaoId: 7, versaoRoteiro: 3, versaoRoteiroAprovada: 3, versaoRoteiroInicio: 3, viagemId: 40, viagemStatus: 'EM_ANDAMENTO',
    inicioPrevisto: '2026-12-01T12:00:00.000Z', fimPrevisto: '2026-12-01T16:00:00.000Z',
    retornarOrigem: false,
    origem: { endereco: 'Sede', coordenadas: null },
    destino: { endereco: 'HUSE', coordenadas: null },
    paradas: estados.map((estado, i) => ({
      id: 31 + i, ordem: i + 1, endereco: `Parada ${String.fromCharCode(65 + i)}`, coordenadas: i === 1 ? { latitude: -10.92, longitude: -37.06 } : null,
      estado, decididoEm: null, justificativaDecisao: null,
    })),
    distanciaEstimadaMetros: null, metodoCalculoDistancia: null, geometriaRoteiro: null,
    ...extra,
  };
}

const recibo = (paradaId: number, estado: 'REALIZADA' | 'NAO_REALIZADA', origemDecisao: 'MANUAL' | 'AUTOMATICA' = 'MANUAL') =>
  ({ paradaId, estado, origemDecisao, decididoEm: '2026-12-01T13:00:00.000Z', checkpointId: estado === 'REALIZADA' ? 9 : null });

const voltarAoApp = () => act(() => { document.dispatchEvent(new Event('visibilitychange')); });
const reconciliar = (reconciliado = () => true) => act(() => window.dispatchEvent(
  new CustomEvent('fsph:gps-percurso-reconciliado', { detail: { viagemId: 40, reconciliado } }),
));

describe('Paradas da viagem na área do motorista (SCRUM-286)', () => {
  beforeEach(() => {
    auth.id = 5;
    auth.perfil = 'MOTORISTA_FROTA';
    auth.versaoSessao = 1;
    vi.mocked(recursoAtivo).mockReturnValue(true);
    vi.mocked(roteiroAdministrativoApi.consultar).mockReset().mockResolvedValue(roteiro(['REALIZADA', 'PENDENTE', 'PENDENTE']));
    vi.mocked(paradasAdministrativasApi.consultarProximidade).mockReset().mockResolvedValue({ proximidade: false, apresentado: false, vigente: true });
    vi.mocked(paradasAdministrativasApi.solicitarConfirmacao).mockReset().mockResolvedValue(undefined);
    vi.mocked(paradasAdministrativasApi.avaliarPermanencia).mockReset().mockResolvedValue({ confirmada: false, motivo: 'CRITERIOS_NAO_ATENDIDOS' });
    vi.mocked(paradasAdministrativasApi.decidir).mockReset();
    vi.mocked(paradasAdministrativasApi.consultarDispensas).mockReset();
    vi.mocked(paradasAdministrativasApi.pedirDispensa).mockReset();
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
  });

  it('"Cheguei": envia a evidência GPS com a versão do roteiro e confere o recibo antes de anunciar', async () => {
    vi.mocked(paradasAdministrativasApi.decidir).mockResolvedValue(recibo(32, 'REALIZADA'));
    const user = userEvent.setup();
    render(<ParadasDaViagem viagem={VIAGEM} />);
    vi.mocked(roteiroAdministrativoApi.consultar).mockResolvedValue(roteiro(['REALIZADA', 'REALIZADA', 'PENDENTE']));
    await user.click(await screen.findByRole('button', { name: /Cheguei na parada 2/ }));
    await waitFor(() => expect(paradasAdministrativasApi.decidir).toHaveBeenCalledTimes(1));
    const [viagemId, paradaId, entrada] = vi.mocked(paradasAdministrativasApi.decidir).mock.calls[0]!;
    expect([viagemId, paradaId]).toEqual([40, 32]);
    expect(entrada).toMatchObject({ versaoRoteiro: 3, decisao: 'REALIZADA', evidencia: { origem: 'GPS', gps: GPS } });
    expect(entrada.chaveIdempotencia).toMatch(/^[0-9a-f-]{36}$/);
    expect(await screen.findByText('Parada 2 registrada como realizada.')).toBeInTheDocument();
    expect(await screen.findByText('2 de 3 registradas')).toBeInTheDocument();
  });

  it('só registra apresentação após mostrar o aviso e só avalia após recibo de GPS', async () => {
    vi.mocked(paradasAdministrativasApi.consultarProximidade)
      .mockResolvedValueOnce({ proximidade: true, apresentado: false, vigente: true })
      .mockResolvedValue({ proximidade: true, apresentado: true, vigente: true });
    vi.mocked(paradasAdministrativasApi.solicitarConfirmacao).mockImplementation(async () => {
      expect(screen.getByText(/Registrando a solicitação de confirmação/)).toBeInTheDocument();
    });
    render(<ParadasDaViagem viagem={VIAGEM} />);
    expect(await screen.findByText(/Solicitação pendente/)).toBeInTheDocument();
    expect(paradasAdministrativasApi.avaliarPermanencia).not.toHaveBeenCalled();
    reconciliar();
    await waitFor(() => expect(paradasAdministrativasApi.avaliarPermanencia).toHaveBeenCalledWith(40, 32, expect.any(AbortSignal)));
    expect(screen.getByRole('button', { name: /Cheguei na parada 2/ })).toBeInTheDocument();
  });

  it('com a flag automática desligada não consulta ou avalia proximidade', async () => {
    vi.mocked(recursoAtivo).mockImplementation((nome) => nome !== 'confirmacaoAutomatica');
    render(<ParadasDaViagem viagem={VIAGEM} />);
    await screen.findByRole('button', { name: /Cheguei na parada 2/ });
    reconciliar();
    expect(paradasAdministrativasApi.consultarProximidade).not.toHaveBeenCalled();
    expect(paradasAdministrativasApi.avaliarPermanencia).not.toHaveBeenCalled();
  });

  it('revalida a decisão canônica quando o servidor confirma automaticamente', async () => {
    vi.mocked(paradasAdministrativasApi.consultarProximidade).mockResolvedValue({ proximidade: true, apresentado: true, vigente: true });
    vi.mocked(paradasAdministrativasApi.avaliarPermanencia).mockResolvedValue({ confirmada: true });
    vi.mocked(roteiroAdministrativoApi.consultar).mockResolvedValueOnce(roteiro(['REALIZADA', 'PENDENTE', 'PENDENTE']))
      .mockResolvedValue(roteiro(['REALIZADA', 'REALIZADA', 'PENDENTE']));
    render(<ParadasDaViagem viagem={VIAGEM} />);
    expect(await screen.findByText(/Solicitação pendente/)).toBeInTheDocument();
    voltarAoApp();
    await act(async () => window.dispatchEvent(new Event('online')));
    reconciliar(() => false);
    expect(paradasAdministrativasApi.avaliarPermanencia).not.toHaveBeenCalled();
    reconciliar();
    expect(await screen.findByText('Parada confirmada pelo servidor após avaliação automática.')).toBeInTheDocument();
    expect(await screen.findByText('2 de 3 registradas')).toBeInTheDocument();
    expect(paradasAdministrativasApi.solicitarConfirmacao).not.toHaveBeenCalled();
  });

  it('exibe origem persistida ao abrir o roteiro e distingue registros legados', async () => {
    const atual = roteiro(['REALIZADA', 'REALIZADA', 'NAO_REALIZADA']);
    atual.paradas[0]!.origemDecisao = 'MANUAL';
    atual.paradas[1]!.origemDecisao = 'AUTOMATICA';
    vi.mocked(roteiroAdministrativoApi.consultar).mockResolvedValue(atual);
    render(<ParadasDaViagem viagem={VIAGEM} />);
    expect(await screen.findByText('Decisão manual')).toBeInTheDocument();
    expect(screen.getByText('Decisão automática')).toBeInTheDocument();
    expect(screen.getByText('Origem não registrada')).toBeInTheDocument();
  });

  it('não aplica consulta tardia da sessão anterior', async () => {
    let responder: (valor: { proximidade: boolean; apresentado: boolean; vigente: boolean }) => void = () => {};
    vi.mocked(paradasAdministrativasApi.consultarProximidade).mockImplementationOnce(() => new Promise(resolve => { responder = resolve; }));
    const { rerender } = render(<ParadasDaViagem viagem={VIAGEM} />);
    await waitFor(() => expect(paradasAdministrativasApi.consultarProximidade).toHaveBeenCalled());
    auth.id = 9;
    auth.versaoSessao = 2;
    rerender(<ParadasDaViagem viagem={VIAGEM} />);
    await act(async () => responder({ proximidade: true, apresentado: false, vigente: true }));
    expect(paradasAdministrativasApi.solicitarConfirmacao).not.toHaveBeenCalled();
    expect(screen.queryByText(/Registrando a solicitação de confirmação/)).not.toBeInTheDocument();
  });

  it('origem da decisão vem do recibo (confirmação automática aparece como tal)', async () => {
    vi.mocked(paradasAdministrativasApi.decidir).mockResolvedValue(recibo(32, 'REALIZADA', 'AUTOMATICA'));
    const user = userEvent.setup();
    render(<ParadasDaViagem viagem={VIAGEM} />);
    await user.click(await screen.findByRole('button', { name: /Cheguei na parada 2/ }));
    expect(await screen.findByText('Parada 2 registrada como realizada (confirmação automática).')).toBeInTheDocument();
  });

  it('duplo toque durante a captura do GPS: uma captura e um envio só', async () => {
    let soltarGps: (g: typeof GPS) => void = () => undefined;
    vi.mocked(capturarPosicaoAtual).mockImplementation(() => new Promise((r) => { soltarGps = r; }));
    vi.mocked(paradasAdministrativasApi.decidir).mockResolvedValue(recibo(32, 'REALIZADA'));
    const user = userEvent.setup();
    render(<ParadasDaViagem viagem={VIAGEM} />);
    const botao = await screen.findByRole('button', { name: /Cheguei na parada 2/ });
    await user.click(botao);
    await user.click(botao);
    expect(capturarPosicaoAtual).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /Não passei/ })).toBeDisabled();
    await act(async () => soltarGps(GPS));
    await waitFor(() => expect(paradasAdministrativasApi.decidir).toHaveBeenCalledTimes(1));
  });

  it('falha de rede: não diz que registrou e o reenvio usa a mesma chave e o mesmo conteúdo', async () => {
    vi.mocked(paradasAdministrativasApi.decidir)
      .mockRejectedValueOnce(new ApiError('Sem conexão', 0))
      .mockResolvedValueOnce(recibo(32, 'REALIZADA'));
    const user = userEvent.setup();
    render(<ParadasDaViagem viagem={VIAGEM} />);
    await user.click(await screen.findByRole('button', { name: /Cheguei na parada 2/ }));
    expect(await screen.findByText(/a decisão ainda não aparece como registrada/)).toBeInTheDocument();
    expect(screen.queryByText(/registrada como realizada/)).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Enviar de novo a parada 2' }));
    await waitFor(() => expect(paradasAdministrativasApi.decidir).toHaveBeenCalledTimes(2));
    const [a, b] = vi.mocked(paradasAdministrativasApi.decidir).mock.calls.map(([, , e]) => e);
    expect(b).toEqual(a);
    expect(capturarPosicaoAtual).toHaveBeenCalledTimes(1);
  });

  it('recibo incoerente (2xx fora do contrato): resultado incerto, nada anunciado, mantém a tentativa', async () => {
    vi.mocked(paradasAdministrativasApi.decidir).mockRejectedValue(new ApiError('Resposta inesperada do servidor.', 502, [], 'RESPOSTA_PARADA_INVALIDA'));
    const user = userEvent.setup();
    render(<ParadasDaViagem viagem={VIAGEM} />);
    await user.click(await screen.findByRole('button', { name: /Cheguei na parada 2/ }));
    expect(await screen.findByText(/a decisão ainda não aparece como registrada/)).toBeInTheDocument();
    expect(screen.queryByText(/registrada como realizada/)).not.toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Enviar de novo a parada 2' })).toBeInTheDocument();
    // Reconsulta o estado autorizado
    await waitFor(() => expect(roteiroAdministrativoApi.consultar).toHaveBeenCalledTimes(2));
  });

  it('409 com a recarga funcionando: explica e diz que a lista foi atualizada', async () => {
    vi.mocked(paradasAdministrativasApi.decidir).mockRejectedValue(new ApiError('Divergente', 409, [], 'PARADA_ESTADO_DESATUALIZADO'));
    const user = userEvent.setup();
    render(<ParadasDaViagem viagem={VIAGEM} />);
    await user.click(await screen.findByRole('button', { name: /Cheguei na parada 2/ }));
    expect(await screen.findByText('O roteiro mudou ou esta parada já não é a próxima. A lista foi atualizada.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Enviar de novo/ })).not.toBeInTheDocument();
  });

  it('409 seguido de falha na recarga: não diz que atualizou e bloqueia as ações', async () => {
    vi.mocked(paradasAdministrativasApi.decidir).mockRejectedValue(new ApiError('Divergente', 409, [], 'PARADA_ESTADO_DESATUALIZADO'));
    const user = userEvent.setup();
    render(<ParadasDaViagem viagem={VIAGEM} />);
    const botao = await screen.findByRole('button', { name: /Cheguei na parada 2/ });
    vi.mocked(roteiroAdministrativoApi.consultar).mockRejectedValue(new ApiError('Sem conexão', 0));
    await user.click(botao);
    expect(await screen.findByText(/Não foi possível atualizar a lista: recarregue antes de continuar/)).toBeInTheDocument();
    expect(screen.queryByText(/A lista foi atualizada/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Cheguei/ })).not.toBeInTheDocument();
  });

  it('sucesso seguido de falha na recarga: avisa e bloqueia até recarregar', async () => {
    vi.mocked(paradasAdministrativasApi.decidir).mockResolvedValue(recibo(32, 'REALIZADA'));
    const user = userEvent.setup();
    render(<ParadasDaViagem viagem={VIAGEM} />);
    const botao = await screen.findByRole('button', { name: /Cheguei na parada 2/ });
    vi.mocked(roteiroAdministrativoApi.consultar).mockRejectedValue(new ApiError('Sem conexão', 0));
    await user.click(botao);
    expect(await screen.findByText(/as próximas ações ficam bloqueadas até recarregar/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Cheguei/ })).not.toBeInTheDocument();
    vi.mocked(roteiroAdministrativoApi.consultar).mockResolvedValue(roteiro(['REALIZADA', 'REALIZADA', 'PENDENTE']));
    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    expect(await screen.findByRole('button', { name: /Cheguei na parada 3/ })).toBeInTheDocument();
  });

  it('volta do app de navegação com roteiro revisado: a decisão usa a versão nova', async () => {
    vi.mocked(paradasAdministrativasApi.decidir).mockResolvedValue(recibo(32, 'REALIZADA'));
    const user = userEvent.setup();
    render(<ParadasDaViagem viagem={VIAGEM} />);
    await screen.findByRole('button', { name: /Cheguei na parada 2/ });
    vi.mocked(roteiroAdministrativoApi.consultar).mockResolvedValue(roteiro(['REALIZADA', 'PENDENTE', 'PENDENTE'], { versaoRoteiro: 4 }));
    voltarAoApp();
    await waitFor(() => expect(roteiroAdministrativoApi.consultar).toHaveBeenCalledTimes(2));
    await user.click(await screen.findByRole('button', { name: /Cheguei na parada 2/ }));
    await waitFor(() => expect(paradasAdministrativasApi.decidir).toHaveBeenCalled());
    expect(vi.mocked(paradasAdministrativasApi.decidir).mock.calls[0]![2].versaoRoteiro).toBe(4);
  });

  it('volta ao app e a consulta falha: a lista antiga fica, mas sem ações', async () => {
    render(<ParadasDaViagem viagem={VIAGEM} />);
    await screen.findByRole('button', { name: /Cheguei na parada 2/ });
    vi.mocked(roteiroAdministrativoApi.consultar).mockRejectedValue(new ApiError('Sem conexão', 0));
    voltarAoApp();
    expect(await screen.findByText(/A lista abaixo pode estar desatualizada/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Cheguei/ })).not.toBeInTheDocument();
    expect(screen.getByText('Parada B')).toBeInTheDocument();
  });

  it('roteiro de outra viagem: não oferece ação', async () => {
    vi.mocked(roteiroAdministrativoApi.consultar).mockResolvedValue(roteiro(['PENDENTE'], { viagemId: 99 }));
    render(<ParadasDaViagem viagem={VIAGEM} />);
    expect(await screen.findByText(/o roteiro devolvido não é desta viagem/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Cheguei/ })).not.toBeInTheDocument();
  });

  it('troca de conta com decisão pendente: nada é reenviado pela conta nova', async () => {
    vi.mocked(paradasAdministrativasApi.decidir).mockRejectedValue(new ApiError('Sem conexão', 0));
    const user = userEvent.setup();
    const { rerender } = render(<ParadasDaViagem viagem={VIAGEM} />);
    await user.click(await screen.findByRole('button', { name: /Cheguei na parada 2/ }));
    expect(await screen.findByRole('button', { name: 'Enviar de novo a parada 2' })).toBeInTheDocument();
    auth.id = 6;
    rerender(<ParadasDaViagem viagem={VIAGEM} />);
    await waitFor(() => expect(screen.queryByRole('button', { name: /Enviar de novo/ })).not.toBeInTheDocument());
    expect(paradasAdministrativasApi.decidir).toHaveBeenCalledTimes(1);
  });

  it('401: não guarda tentativa para reenviar', async () => {
    vi.mocked(paradasAdministrativasApi.decidir).mockRejectedValue(new ApiError('Sessão expirada', 401));
    const user = userEvent.setup();
    render(<ParadasDaViagem viagem={VIAGEM} />);
    await user.click(await screen.findByRole('button', { name: /Cheguei na parada 2/ }));
    expect(await screen.findByText(/Sessão expirada/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Enviar de novo/ })).not.toBeInTheDocument();
  });

  it.each(['sessão', 'conta', 'perfil', 'viagem'])('descarta GPS ao mudar %s', async (mudanca) => {
    let resolver!: (gps: typeof GPS) => void;
    vi.mocked(capturarPosicaoAtual).mockImplementation(() => new Promise((r) => { resolver = r; }));
    const user = userEvent.setup();
    const { rerender } = render(<ParadasDaViagem viagem={VIAGEM} />);
    await user.click(await screen.findByRole('button', { name: /Cheguei na parada 2/ }));
    if (mudanca === 'sessão') auth.versaoSessao++;
    if (mudanca === 'conta') auth.id++;
    if (mudanca === 'perfil') auth.perfil = 'GESTOR_FROTA';
    rerender(<ParadasDaViagem viagem={mudanca === 'viagem' ? { ...VIAGEM, id: 41 } : VIAGEM} />);
    await act(async () => resolver(GPS));
    expect(paradasAdministrativasApi.decidir).not.toHaveBeenCalled();
  });

  it('descarta decisão pendente ao iniciar nova sessão', async () => {
    vi.mocked(paradasAdministrativasApi.decidir).mockRejectedValue(new ApiError('Sem conexão', 0));
    const user = userEvent.setup();
    const { rerender } = render(<ParadasDaViagem viagem={VIAGEM} />);
    await user.click(await screen.findByRole('button', { name: /Cheguei/ }));
    expect(await screen.findByRole('button', { name: /Enviar de novo/ })).toBeInTheDocument();
    auth.versaoSessao++;
    rerender(<ParadasDaViagem viagem={VIAGEM} />);
    expect(screen.queryByRole('button', { name: /Enviar de novo/ })).not.toBeInTheDocument();
    expect(paradasAdministrativasApi.decidir).toHaveBeenCalledTimes(1);
  });

  it('não anuncia resposta de decisão após nova sessão', async () => {
    let resolver!: (valor: ReturnType<typeof recibo>) => void;
    vi.mocked(paradasAdministrativasApi.decidir).mockImplementation(() => new Promise((r) => { resolver = r; }));
    const user = userEvent.setup();
    const { rerender } = render(<ParadasDaViagem viagem={VIAGEM} />);
    await user.click(await screen.findByRole('button', { name: /Cheguei/ }));
    await waitFor(() => expect(paradasAdministrativasApi.decidir).toHaveBeenCalled());
    const signal = vi.mocked(paradasAdministrativasApi.decidir).mock.calls[0]![3]!;
    auth.versaoSessao++;
    rerender(<ParadasDaViagem viagem={VIAGEM} />);
    expect(signal.aborted).toBe(true);
    await act(async () => resolver(recibo(32, 'REALIZADA')));
    expect(screen.queryByText(/registrada como realizada/)).not.toBeInTheDocument();
  });

  it('descarta resposta tardia de dispensa após troca de conta', async () => {
    vi.mocked(capturarPosicaoAtual).mockRejectedValue(new Error('GPS indisponível'));
    let resolver!: (valor: unknown) => void;
    vi.mocked(paradasAdministrativasApi.pedirDispensa).mockImplementation(() => new Promise((r) => { resolver = r; }));
    const user = userEvent.setup();
    const { rerender } = render(<ParadasDaViagem viagem={VIAGEM} />);
    await user.click(await screen.findByRole('button', { name: /Cheguei/ }));
    await user.type(await screen.findByLabelText('Motivo para o gestor'), 'Sem GPS');
    await user.click(screen.getByRole('button', { name: 'Pedir dispensa' }));
    const signal = vi.mocked(paradasAdministrativasApi.pedirDispensa).mock.calls[0]![4]!;
    auth.id++;
    rerender(<ParadasDaViagem viagem={VIAGEM} />);
    expect(signal.aborted).toBe(true);
    await act(async () => resolver({}));
    expect(screen.queryByText(/Pedido de dispensa enviado/)).not.toBeInTheDocument();
  });

  it.each([401, 403])('revogação %s remove dados e exige nova consulta', async (status) => {
    vi.mocked(paradasAdministrativasApi.decidir).mockRejectedValue(new ApiError('Acesso negado', status));
    const user = userEvent.setup();
    render(<ParadasDaViagem viagem={VIAGEM} />);
    await user.click(await screen.findByRole('button', { name: /Cheguei/ }));
    expect(await screen.findByText(/Acesso negado/)).toBeInTheDocument();
    expect(screen.queryByText('Parada B')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Cheguei|Enviar de novo/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    expect(await screen.findByRole('button', { name: /Cheguei/ })).toBeInTheDocument();
  });

  it('sem localização: explica, não envia e oferece a dispensa do gestor', async () => {
    vi.mocked(capturarPosicaoAtual).mockRejectedValue(new Error('A localização demorou demais.'));
    vi.mocked(paradasAdministrativasApi.consultarDispensas)
      .mockResolvedValueOnce([{ id: 1, status: 'PENDENTE', autorizacaoId: null, revogada: false, expiraEm: null }])
      .mockResolvedValueOnce([{ id: 1, status: 'APROVADA', autorizacaoId: 71, revogada: false, expiraEm: '2099-01-01T00:00:00.000Z' }]);
    vi.mocked(paradasAdministrativasApi.pedirDispensa).mockResolvedValue({});
    vi.mocked(paradasAdministrativasApi.decidir).mockResolvedValue(recibo(32, 'REALIZADA'));
    const user = userEvent.setup();
    render(<ParadasDaViagem viagem={VIAGEM} />);
    await user.click(await screen.findByRole('button', { name: /Cheguei na parada 2/ }));
    expect(await screen.findByText(/A localização demorou demais. Sem a localização, a chegada só é registrada com uma dispensa/)).toBeInTheDocument();
    expect(paradasAdministrativasApi.decidir).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText('Motivo para o gestor'), 'GPS não pega no subsolo');
    await user.click(screen.getByRole('button', { name: 'Pedir dispensa' }));
    await waitFor(() => expect(paradasAdministrativasApi.pedirDispensa).toHaveBeenCalledWith(40, 32, 3, 'GPS não pega no subsolo', expect.any(AbortSignal)));
    await user.click(screen.getByRole('button', { name: 'Verificar dispensa' }));
    expect(await screen.findByText('O pedido de dispensa ainda aguarda o gestor.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Verificar dispensa' }));
    await user.click(await screen.findByRole('button', { name: 'Registrar chegada com a dispensa aprovada' }));
    await waitFor(() => expect(paradasAdministrativasApi.decidir).toHaveBeenCalledTimes(1));
    expect(vi.mocked(paradasAdministrativasApi.decidir).mock.calls[0]![2]).toMatchObject({ decisao: 'REALIZADA', evidencia: { origem: 'DISPENSA', autorizacaoId: 71 } });
  });

  it('"Não passei" exige o motivo, não perde o texto ao voltar e registra como não realizada', async () => {
    vi.mocked(paradasAdministrativasApi.decidir).mockResolvedValue(recibo(32, 'NAO_REALIZADA'));
    const user = userEvent.setup();
    render(<ParadasDaViagem viagem={VIAGEM} />);
    await user.click(await screen.findByRole('button', { name: /Não passei por esta parada/ }));
    await user.click(screen.getByRole('button', { name: 'Registrar não realizada' }));
    expect(screen.getByText('Explique por que a parada não foi feita.')).toBeInTheDocument();
    expect(paradasAdministrativasApi.decidir).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText(/Por que a parada não foi feita/), 'Local fechado');
    await user.click(screen.getByRole('button', { name: 'Voltar' }));
    await user.click(screen.getByRole('button', { name: /Não passei por esta parada/ }));
    expect(screen.getByLabelText(/Por que a parada não foi feita/)).toHaveValue('Local fechado');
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
