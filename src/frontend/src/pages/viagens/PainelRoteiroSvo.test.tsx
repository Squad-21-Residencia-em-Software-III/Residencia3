import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RECURSOS_BACKEND } from '../../config/recursosBackend';
import { ApiError } from '../../services/api/http';
import { evidenciasOdometroApi } from '../../services/api/evidenciasOdometroApi';
import { marcoGpsApi } from '../../services/api/marcoGpsApi';
import { roteiroSvoApi, type RoteiroSvoVigente } from '../../services/api/roteiroSvoApi';
import { viagensApi } from '../../services/api/viagensApi';
import type { Viagem } from '../../types/viagem';
import { ModalFinalizarViagem } from './ModalFinalizarViagem';
import { PainelRoteiroSvo } from './PainelRoteiroSvo';

vi.mock('../../services/api/roteiroSvoApi', () => ({ roteiroSvoApi: {
  porOrdem: vi.fn(), publicar: vi.fn(), versoes: vi.fn(), correcoes: vi.fn(), solicitarCorrecao: vi.fn(), decidirCorrecao: vi.fn(),
} }));
vi.mock('../../services/api/viagensApi', () => ({ viagensApi: { finalizarDeslocamentoSvo: vi.fn() } }));

const api = vi.mocked(roteiroSvoApi);
const consultarEvidencia = vi.spyOn(evidenciasOdometroApi, 'consultar');
const coord = { latitude: -10.91, longitude: -37.07 };
const ponto = (endereco: string) => ({ endereco, coordenadas: null });
const etapa = (id: number, ordemId: number, tipo: 'COLETA' | 'ENTREGA', endereco: string, realizadaEm: string | null = null) =>
  ({ id, chave: tipo.toLowerCase() + '-' + ordemId, ordemId, tipo, realizadaEm, ...ponto(endereco) });
const roteiro: RoteiroSvoVigente = {
  deslocamentoId: 80, versao: 2, versaoSaida: 1, encerramento: null, status: 'EM_CURSO', distanciaMetros: 2500,
  metodo: 'HAVERSINE_APROXIMADO', geometria: null,
  roteiro: {
    origem: { endereco: 'Sede da saída', coordenadas: coord }, destinoFinal: ponto('Pátio de passagem'), retornarOrigem: true,
    etapas: [
      etapa(10, 1, 'COLETA', 'Coleta A', '2026-11-29T10:00:00Z'),
      etapa(12, 2, 'COLETA', 'Coleta B'),
      etapa(11, 1, 'ENTREGA', 'Entrega A'),
      etapa(13, 2, 'ENTREGA', 'Entrega B'),
    ],
  },
};
const viagem: Viagem = {
  id: 1, tipo_operacao: 'SVO', solicitacao_id: 51, origem: null, destino: 'Coleta A', finalidade: null, solicitante_nome: null,
  veiculo_id: 3, veiculo_placa: 'ABC1D23', veiculo_modelo: 'Van', motorista_id: 4, motorista_nome: 'Motorista',
  km_inicial: 100, status: 'NO_LOCAL',
};

describe('Roteiro compartilhado nas ações de viagem', () => {
  const flagsOriginais = { mapasSvo: RECURSOS_BACKEND.mapasSvo };
  beforeEach(() => {
    vi.resetAllMocks();
    RECURSOS_BACKEND.mapasSvo = true;
    api.porOrdem.mockResolvedValue(roteiro);
    api.correcoes.mockResolvedValue([]);
    api.versoes.mockResolvedValue([]);
    vi.spyOn(marcoGpsApi, 'consultarPolitica').mockResolvedValue({
      versao: roteiro.versao,
      gpsObrigatorio: false,
      deslocamentoId: roteiro.deslocamentoId,
      saidaFisicaRegistrada: true,
      ordemReferenciaFinal: 1,
    });
  });
  afterEach(() => Object.assign(RECURSOS_BACKEND, flagsOriginais));

  it('protege a saída e a etapa realizada e preserva a edição após conflitos e falhas de rede', async () => {
    const atualizado: RoteiroSvoVigente = { ...roteiro, versao: 3 };
    api.porOrdem.mockResolvedValueOnce(roteiro).mockResolvedValue(atualizado);
    api.publicar.mockRejectedValueOnce(new ApiError('Rede indisponível', 0))
      .mockRejectedValueOnce(new ApiError('Versão desatualizada', 409));
    render(<PainelRoteiroSvo ordem={viagem} acesso={{ perfil: 'gestao' }} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Editar roteiro publicado' }));
    expect(screen.getByLabelText('Saída', { exact: false, selector: 'input' })).toBeDisabled();
    expect(screen.getByLabelText(/1. Coleta da ordem #1/, { selector: 'input' })).toBeDisabled();
    const destino = screen.getByLabelText(/4. Entrega da ordem #2/, { selector: 'input' });
    fireEvent.change(destino, { target: { value: 'Destino revisado da ordem B' } });
    fireEvent.change(screen.getByLabelText('Justificativa'), { target: { value: 'Mudança da ordem B' } });
    fireEvent.click(screen.getByRole('button', { name: 'Publicar revisão' }));
    expect(await screen.findByText('Rede indisponível')).toBeVisible();
    expect(destino).toHaveValue('Destino revisado da ordem B');
    fireEvent.click(screen.getByRole('button', { name: 'Publicar revisão' }));
    expect(await screen.findByText(/Sua edição foi preservada/)).toBeVisible();
    const adotar = await screen.findByRole('button', { name: 'Usar versão publicada como base' });
    expect(destino).toHaveValue('Destino revisado da ordem B');
    expect(screen.getByRole('button', { name: 'Publicar revisão' })).toBeDisabled();
    const corpo = api.publicar.mock.calls[0]![1];
    expect(corpo.versao).toBe(2);
    expect(corpo.roteiro.origem.coordenadas).toEqual(coord);
    expect(corpo.roteiro.etapas.map(({ tipo, ordemId, endereco }) => [tipo, ordemId, endereco])).toEqual([
      ['COLETA', 1, 'Coleta A'], ['COLETA', 2, 'Coleta B'], ['ENTREGA', 1, 'Entrega A'], ['ENTREGA', 2, 'Destino revisado da ordem B'],
    ]);
    expect(corpo.roteiro.etapas[0]).not.toHaveProperty('realizadaEm');
    fireEvent.click(adotar);
    expect(screen.getByText(/Entrega da ordem #2 · Destino revisado da ordem B/)).toBeInTheDocument();
  });

  it('motorista envia motivo e versão sem receber o editor ou a publicação', async () => {
    api.solicitarCorrecao.mockResolvedValue({});
    render(<PainelRoteiroSvo ordem={viagem} acesso={{ perfil: 'motorista' }} />);
    fireEvent.change(await screen.findByLabelText('Motivo da correção'), { target: { value: 'Acesso interditado' } });
    fireEvent.click(screen.getByRole('button', { name: 'Solicitar correção' }));
    expect(await screen.findByText('Pedido de correção enviado.')).toBeVisible();
    expect(api.solicitarCorrecao).toHaveBeenCalledWith(80, 2, 'Acesso interditado');
    expect(api.versoes).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /editar|publicar/i })).not.toBeInTheDocument();
  });

  it('encerra após cancelamentos sem mapas, usa a referência do servidor e preserva os dados após falha', async () => {
    RECURSOS_BACKEND.mapasSvo = false;
    consultarEvidencia.mockResolvedValue({
      tipo_operacao: 'SVO', viagem_id: 1, motorista_nome: null, veiculo_placa: null,
      saida: { id: null, fase: 'SAIDA', situacao: 'SEM_REGISTRO', km: null, registrada_em: null,
        autor_nome: null, compartilhada: false, excecao: null, pode_baixar: false },
      chegada: { id: null, fase: 'CHEGADA', situacao: 'PENDENTE', km: null, registrada_em: null,
        autor_nome: null, compartilhada: false, excecao: null, pode_baixar: false },
      fotos_disponiveis: false, fotos_obrigatorias: false,
    });
    api.porOrdem.mockResolvedValueOnce({ ...roteiro, encerramento: { ordemReferenciaId: 1, kmInicial: 105, kmMinimo: 115 } })
      .mockResolvedValue({ ...roteiro, status: 'CONCLUIDO' });
    vi.mocked(viagensApi.finalizarDeslocamentoSvo).mockRejectedValueOnce(new ApiError('Falha no encerramento', 500))
      .mockResolvedValue({ deslocamentoId: 80, status: 'CONCLUIDO' });
    const onEncerrado = vi.fn();
    const cancelada = { ...viagem, id: 2, status: 'CANCELADA' as const, km_inicial: null };
    render(<PainelRoteiroSvo ordem={cancelada} acesso={{ perfil: 'motorista', podeEncerrar: true, onEncerrado }} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Registrar encerramento do percurso' }));
    expect(screen.getByRole('dialog', { name: 'Encerrar deslocamento SVO #80' })).toBeInTheDocument();
    expect(screen.getByText(/105 km/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Odômetro Final/)).toHaveAttribute('min', '115');
    expect(consultarEvidencia).toHaveBeenCalledWith({ id: 1, tipo_operacao: 'SVO' });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Confirmar encerramento físico' })).toBeEnabled());
    fireEvent.change(screen.getByLabelText(/Odômetro Final/), { target: { value: '119' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar encerramento físico' }));
    expect(await screen.findByText('Falha no encerramento')).toBeVisible();
    expect(screen.getByLabelText(/Odômetro Final/)).toHaveValue(119);
    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    await waitFor(() => expect(viagensApi.finalizarDeslocamentoSvo).toHaveBeenLastCalledWith(80, 119, undefined));
    await waitFor(() => expect(onEncerrado).toHaveBeenCalledOnce());
    expect(screen.queryByRole('button', { name: 'Solicitar correção' })).not.toBeInTheDocument();
  });

  it('mantém o encerramento indisponível quando o servidor sinaliza ordens pendentes', async () => {
    render(<PainelRoteiroSvo ordem={viagem} acesso={{ perfil: 'motorista', podeEncerrar: true }} />);
    expect(await screen.findByText('Percurso em andamento.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Registrar encerramento do percurso' })).not.toBeInTheDocument();
  });

  it('registra a entrega da ordem sem solicitar foto de encerramento físico', async () => {
    const onSalvar = vi.fn().mockResolvedValue(undefined);
    const onEntregue = vi.fn();
    render(<ModalFinalizarViagem viagem={viagem} onClose={vi.fn()} onSalvar={onSalvar} onEntregue={onEntregue} />);
    fireEvent.change(await screen.findByLabelText(/Odômetro na entrega/), { target: { value: '112' } });
    const confirmarEntrega = screen.getByRole('button', { name: 'Confirmar entrega' });
    await waitFor(() => expect(confirmarEntrega).toBeEnabled());
    fireEvent.click(confirmarEntrega);
    await waitFor(() => expect(onSalvar).toHaveBeenCalledWith(112));
    expect(onEntregue).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: /Carregar foto/ })).not.toBeInTheDocument();
  });
});
