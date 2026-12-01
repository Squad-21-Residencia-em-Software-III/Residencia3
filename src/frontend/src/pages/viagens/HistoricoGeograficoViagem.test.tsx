import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '../../services/api/http';
import type { HistoricoGeografico } from '../../services/api/historicoGeograficoApi';
import { PERFIS, type Perfil } from '../../types/usuario';
import type { Viagem } from '../../types/viagem';

const estado = vi.hoisted(() => ({ perfil: 'GESTOR_FROTA' as string, flags: { mapasInternos: true, mapasSvo: true } as Record<string, boolean> }));
const api = vi.hoisted(() => ({ consultar: vi.fn(), exportar: vi.fn() }));

vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ usuario: { id: 9, perfil: estado.perfil } }) }));
vi.mock('../../config/recursosBackend', () => ({ recursoAtivo: (chave: string) => estado.flags[chave] ?? false }));
vi.mock('../../services/api/historicoGeograficoApi', () => ({ historicoGeograficoApi: api, LIMITE_PAGINA_HISTORICO: 100 }));

import { HistoricoGeograficoViagem, podeVerHistorico, viagemTemHistorico } from './HistoricoGeograficoViagem';

const viagem = (parcial: Partial<Viagem> = {}) =>
  ({
    id: 7,
    tipo_operacao: 'ADMINISTRATIVA',
    status: 'CONCLUIDA',
    origem: 'Sede FSPH',
    destino: 'LACEN',
    km_inicial: 1000,
    km_final: 1030,
    data_hora_efetiva_saida: '2026-11-28T08:00:00-03:00',
    ...parcial,
  }) as Viagem;

function resposta(parcial: Partial<HistoricoGeografico> = {}): HistoricoGeografico {
  return {
    deslocamentoId: null,
    roteiroOriginal: { versao: 1, metodo: 'OSRM', distanciaMetros: 12000, geometriaPlanejada: null, retornarOrigem: false, pontos: [] },
    alteracoes: [],
    versaoUtilizada: 1,
    estadoEvidencias: 'DISPONIVEL',
    estadoRetencao: null,
    evidencias: [
      {
        id: 'c-1', tipo: 'CHECKPOINT', marco: 'SAIDA', origem: 'GPS', baixaPrecisao: false, ocorridoEm: null,
        capturadoEm: '2026-11-28T08:00:00-03:00', recebidoEm: null, lacunaInicioEm: null, lacunaFimEm: null, lacunaMotivo: null,
        coordenadas: { latitude: -10.9, longitude: -37 }, precisaoMetros: 10,
      },
    ],
    segmentos: [],
    proximoCursor: null,
    ...parcial,
  };
}

beforeEach(() => {
  estado.perfil = PERFIS.GESTOR_FROTA;
  estado.flags = { mapasInternos: true, mapasSvo: true };
  api.consultar.mockResolvedValue(resposta());
  api.exportar.mockResolvedValue('historico-administrativa-7.csv');
});
afterEach(() => vi.clearAllMocks());

describe('quem vê e quando (SCRUM-294)', () => {
  it('só viagem encerrada: concluída ou cancelada depois de sair', () => {
    expect(viagemTemHistorico({ status: 'CONCLUIDA', data_hora_efetiva_saida: null })).toBe(true);
    expect(viagemTemHistorico({ status: 'CANCELADA', data_hora_efetiva_saida: '2026-11-28T08:00:00Z' })).toBe(true);
    expect(viagemTemHistorico({ status: 'CANCELADA', data_hora_efetiva_saida: null })).toBe(false);
    expect(viagemTemHistorico({ status: 'EM_ANDAMENTO', data_hora_efetiva_saida: '2026-11-28T08:00:00Z' })).toBe(false);
  });

  it.each<[Perfil, 'ADMINISTRATIVA' | 'SVO', boolean]>([
    [PERFIS.ADMINISTRADOR, 'ADMINISTRATIVA', true],
    [PERFIS.GESTOR_FROTA, 'ADMINISTRATIVA', true],
    [PERFIS.MOTORISTA_FROTA, 'ADMINISTRATIVA', true],
    [PERFIS.GESTOR_SVO, 'ADMINISTRATIVA', false],
    [PERFIS.SOLICITANTE, 'ADMINISTRATIVA', false],
    [PERFIS.GESTOR_SVO, 'SVO', true],
    [PERFIS.MOTORISTA_SVO, 'SVO', true],
    [PERFIS.INTEGRANTE_SVO, 'SVO', false],
    [PERFIS.GESTOR_FROTA, 'SVO', false],
  ])('%s em %s: %s', (perfil, tipo_operacao, esperado) => {
    expect(podeVerHistorico(perfil, { tipo_operacao })).toBe(esperado);
  });

  it('com o mapa da operação desligado, ninguém vê', () => {
    estado.flags = { mapasInternos: false, mapasSvo: true };
    expect(podeVerHistorico(PERFIS.ADMINISTRADOR, { tipo_operacao: 'ADMINISTRATIVA' })).toBe(false);
    expect(podeVerHistorico(PERFIS.ADMINISTRADOR, { tipo_operacao: 'SVO' })).toBe(true);
  });
});

describe('HistoricoGeograficoViagem', () => {
  it('só busca quando a pessoa pede, e mostra rota, pontos e versões', async () => {
    const user = userEvent.setup();
    render(<HistoricoGeograficoViagem viagem={viagem()} />);
    expect(api.consultar).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Ver histórico geográfico' }));
    expect(api.consultar).toHaveBeenCalledWith({ operacao: 'ADMINISTRATIVA', id: 7 }, expect.objectContaining({ cursor: undefined }));
    expect(await screen.findByText('Versões do roteiro')).toBeInTheDocument();
    expect(screen.getByText('Usada na execução')).toBeInTheDocument();
    expect(screen.getByText('Histórico geográfico carregado.')).toHaveAttribute('role', 'status');
  });

  it('marco registrado sem GPS aparece como texto, e a retenção dos pontos intermediários é explicada', async () => {
    api.consultar.mockResolvedValue(resposta({
      estadoRetencao: { checkpoints: 'DISPONIVEL', pontosIntermediarios: 'DESCARTADO_RETENCAO', descartadoEm: null },
      evidencias: [
        {
          id: 'c-9', tipo: 'CHECKPOINT', marco: 'CHEGADA', origem: 'REGISTRO_ADMINISTRATIVO', baixaPrecisao: false,
          ocorridoEm: '2026-11-28T09:00:00-03:00', capturadoEm: null, recebidoEm: '2026-11-28T09:05:00-03:00',
          lacunaInicioEm: null, lacunaFimEm: null, lacunaMotivo: null, coordenadas: null, precisaoMetros: null,
        },
      ],
    }));
    const user = userEvent.setup();
    render(<HistoricoGeograficoViagem viagem={viagem()} />);
    await user.click(screen.getByRole('button', { name: 'Ver histórico geográfico' }));
    expect(await screen.findByText('Registros sem localização')).toBeInTheDocument();
    expect(screen.getByText(/Chegada ao local por registro administrativo/)).toBeInTheDocument();
    expect(screen.getByText(/pontos intermediários foram removidos ao fim do prazo de retenção/)).toBeInTheDocument();
  });

  it('sem acesso (403): explica e não mostra nada do histórico', async () => {
    api.consultar.mockRejectedValue(new ApiError('Proibido', 403));
    const user = userEvent.setup();
    render(<HistoricoGeograficoViagem viagem={viagem()} />);
    await user.click(screen.getByRole('button', { name: 'Ver histórico geográfico' }));
    expect(await screen.findByText('Você não tem acesso ao histórico geográfico desta viagem.')).toBeInTheDocument();
    expect(screen.queryByText('Versões do roteiro')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Tentar novamente' })).not.toBeInTheDocument();
  });

  it('acesso revogado ao carregar mais: o que estava na tela some', async () => {
    api.consultar.mockResolvedValueOnce(resposta({ proximoCursor: 'c2' })).mockRejectedValueOnce(new ApiError('Proibido', 403));
    const user = userEvent.setup();
    render(<HistoricoGeograficoViagem viagem={viagem()} />);
    await user.click(screen.getByRole('button', { name: 'Ver histórico geográfico' }));
    await user.click(await screen.findByRole('button', { name: 'Carregar mais pontos' }));
    expect(api.consultar).toHaveBeenLastCalledWith({ operacao: 'ADMINISTRATIVA', id: 7 }, expect.objectContaining({ cursor: 'c2' }));
    expect(await screen.findByText('Você não tem acesso ao histórico geográfico desta viagem.')).toBeInTheDocument();
    expect(screen.queryByText('Versões do roteiro')).not.toBeInTheDocument();
  });

  it('falha do servidor permite tentar de novo', async () => {
    api.consultar.mockRejectedValueOnce(new ApiError('Servidor indisponível', 503)).mockResolvedValueOnce(resposta());
    const user = userEvent.setup();
    render(<HistoricoGeograficoViagem viagem={viagem()} />);
    await user.click(screen.getByRole('button', { name: 'Ver histórico geográfico' }));
    await user.click(await screen.findByRole('button', { name: 'Tentar novamente' }));
    expect(await screen.findByText('Versões do roteiro')).toBeInTheDocument();
  });

  it.each([
    ['DESCARTADO', /removidas ao fim do prazo de retenção/],
    ['SEM_DADOS', /Não há evidências de localização/],
    ['INDISPONIVEL', /temporariamente indisponíveis/],
  ] as const)('estado %s: explica e não oferece exportação', async (estadoEvidencias, texto) => {
    api.consultar.mockResolvedValue(resposta({ estadoEvidencias, evidencias: [] }));
    const user = userEvent.setup();
    render(<HistoricoGeograficoViagem viagem={viagem()} />);
    await user.click(screen.getByRole('button', { name: 'Ver histórico geográfico' }));
    expect(await screen.findByText(texto)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Exportar/ })).not.toBeInTheDocument();
  });

  it('gestor exporta; motorista não vê a exportação', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<HistoricoGeograficoViagem viagem={viagem()} />);
    await user.click(screen.getByRole('button', { name: 'Ver histórico geográfico' }));
    await user.click(await screen.findByRole('button', { name: 'Exportar evidências (CSV)' }));
    expect(api.exportar).toHaveBeenCalledWith({ operacao: 'ADMINISTRATIVA', id: 7 });
    await waitFor(() => expect(screen.getByText('Exportação historico-administrativa-7.csv gerada.')).toHaveAttribute('role', 'status'));
    unmount();

    estado.perfil = PERFIS.MOTORISTA_FROTA;
    render(<HistoricoGeograficoViagem viagem={viagem()} />);
    await user.click(screen.getByRole('button', { name: 'Ver histórico geográfico' }));
    await screen.findByText('Versões do roteiro');
    expect(screen.queryByRole('button', { name: /Exportar/ })).not.toBeInTheDocument();
  });

  it('fechar no meio da busca cancela a requisição', async () => {
    let sinal: AbortSignal | undefined;
    api.consultar.mockImplementation((_ref, opcoes) => {
      sinal = opcoes.signal;
      return new Promise(() => undefined);
    });
    const user = userEvent.setup();
    const { unmount } = render(<HistoricoGeograficoViagem viagem={viagem()} />);
    await user.click(screen.getByRole('button', { name: 'Ver histórico geográfico' }));
    unmount();
    expect(sinal?.aborted).toBe(true);
  });
});
