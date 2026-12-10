import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError, CODIGO_CANCELADO, tokenStorage } from '../../services/api/http';
import type { EvidenciaGeografica, HistoricoGeografico, TrechoRodoviarioHistorico } from '../../services/api/historicoGeograficoApi';
import { PERFIS, type Perfil } from '../../types/usuario';
import type { Viagem } from '../../types/viagem';

const estado = vi.hoisted(() => ({ perfil: 'GESTOR_FROTA' as string, usuarioId: 9, versaoSessao: 1, flags: { mapasInternos: true, mapasSvo: true } as Record<string, boolean> }));
const api = vi.hoisted(() => ({ consultar: vi.fn(), exportar: vi.fn() }));
const salvar = vi.hoisted(() => vi.fn());

vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ usuario: { id: estado.usuarioId, perfil: estado.perfil }, versaoSessao: estado.versaoSessao }) }));
vi.mock('../../config/recursosBackend', () => ({ recursoAtivo: (chave: string) => estado.flags[chave] ?? false }));
vi.mock('../../services/api/historicoGeograficoApi', () => ({ historicoGeograficoApi: api, salvarExportacaoHistorico: salvar, LIMITE_PAGINA_HISTORICO: 100 }));

import { aplicarPagina, HistoricoGeograficoViagem, podeVerHistorico, viagemTemHistorico } from './HistoricoGeograficoViagem';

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

const ARQUIVO = { blob: new Blob(['a;b']), nome: 'historico-administrativa-7.csv' };

const periodico = (id: string, minuto: number): EvidenciaGeografica => ({
  id, tipo: 'PONTO_PERIODICO', marco: null, origem: null, versaoRoteiro: null, paradaId: null, ordemSvoId: null, baixaPrecisao: false,
  ocorridoEm: null, capturadoEm: `2026-11-28T08:${String(minuto).padStart(2, '0')}:00-03:00`, recebidoEm: null,
  lacunaInicioEm: null, lacunaFimEm: null, lacunaMotivo: null, coordenadas: { latitude: -10.9 - minuto / 1000, longitude: -37 }, precisaoMetros: 15,
});

function resposta(parcial: Partial<HistoricoGeografico> = {}): HistoricoGeografico {
  return {
    deslocamentoId: null,
    roteiroOriginal: { versao: 1, metodo: 'OSRM', distanciaMetros: 12000, geometriaPlanejada: null, retornarOrigem: false, pontos: [] },
    alteracoes: [],
    versaoUtilizada: 1,
    execucaoEtapas: [],
    estadoEvidencias: 'DISPONIVEL',
    estadoRetencao: null,
    evidencias: [
      {
        id: 'c-1', tipo: 'CHECKPOINT', marco: 'SAIDA', origem: 'GPS', versaoRoteiro: 1, paradaId: null, ordemSvoId: null, baixaPrecisao: false, ocorridoEm: null,
        capturadoEm: '2026-11-28T08:00:00-03:00', recebidoEm: null, lacunaInicioEm: null, lacunaFimEm: null, lacunaMotivo: null,
        coordenadas: { latitude: -10.9, longitude: -37 }, precisaoMetros: 10,
      },
    ],
    segmentos: [],
    reconstrucaoRodoviaria: { estado: 'DESATIVADO', trechos: [] },
    proximoCursor: null,
    ...parcial,
  };
}

beforeEach(() => {
  estado.perfil = PERFIS.GESTOR_FROTA;
  estado.usuarioId = 9;
  estado.versaoSessao = 1;
  estado.flags = { mapasInternos: true, mapasSvo: true };
  api.consultar.mockResolvedValue(resposta());
  api.exportar.mockResolvedValue(ARQUIVO);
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
      estadoRetencao: { checkpoints: 'DISPONIVEL', pontosIntermediarios: 'DESCARTADO_RETENCAO', permiteEstimativaDeLacuna: false, descartadoEm: null },
      evidencias: [
        {
          id: 'c-9', tipo: 'CHECKPOINT', marco: 'CHEGADA', origem: 'REGISTRO_ADMINISTRATIVO', versaoRoteiro: null, paradaId: null, ordemSvoId: null, baixaPrecisao: false,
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
    expect(api.exportar).toHaveBeenCalledWith({ operacao: 'ADMINISTRATIVA', id: 7 }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    await waitFor(() => expect(screen.getByText('Exportação historico-administrativa-7.csv gerada.')).toHaveAttribute('role', 'status'));
    expect(salvar).toHaveBeenCalledWith(ARQUIVO);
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

  it('mesmo usuário com nova sessão: cancela a consulta pendente e descarta a resposta', async () => {
    let resolver: (v: HistoricoGeografico) => void = () => undefined;
    let sinal: AbortSignal | undefined;
    api.consultar.mockImplementation((_ref, opcoes) => {
      sinal = opcoes.signal;
      return new Promise((r) => { resolver = r; });
    });
    const user = userEvent.setup();
    const props = { viagem: viagem() };
    const { rerender } = render(<HistoricoGeograficoViagem {...props} />);
    await user.click(await screen.findByRole('button', { name: 'Ver histórico geográfico' }));
    estado.versaoSessao += 1;
    rerender(<HistoricoGeograficoViagem {...props} />);
    expect(sinal?.aborted).toBe(true);
    resolver(resposta());
    expect(await screen.findByRole('button', { name: 'Ver histórico geográfico' })).toBeInTheDocument();
    expect(screen.queryByText('Versões do roteiro')).not.toBeInTheDocument();
  });

  it('mudança de perfil no mesmo usuário invalida a consulta pendente', async () => {
    let resolver: (v: HistoricoGeografico) => void = () => undefined;
    let sinal: AbortSignal | undefined;
    api.consultar.mockImplementation((_ref, opcoes) => {
      sinal = opcoes.signal;
      return new Promise((r) => { resolver = r; });
    });
    const user = userEvent.setup();
    const props = { viagem: viagem() };
    const { rerender } = render(<HistoricoGeograficoViagem {...props} />);
    await user.click(await screen.findByRole('button', { name: 'Ver histórico geográfico' }));
    estado.perfil = PERFIS.ADMINISTRADOR;
    rerender(<HistoricoGeograficoViagem {...props} />);
    expect(sinal?.aborted).toBe(true);
    resolver(resposta());
    expect(await screen.findByRole('button', { name: 'Ver histórico geográfico' })).toBeInTheDocument();
    expect(screen.queryByText('Versões do roteiro')).not.toBeInTheDocument();
  });

  it('troca de operação e viagem invalida a consulta e exige outra autorização explícita', async () => {
    let resolver: (v: HistoricoGeografico) => void = () => undefined;
    let sinal: AbortSignal | undefined;
    api.consultar.mockImplementation((_ref, opcoes) => {
      sinal = opcoes.signal;
      return new Promise((r) => { resolver = r; });
    });
    const user = userEvent.setup();
    estado.perfil = PERFIS.ADMINISTRADOR;
    const { rerender } = render(<HistoricoGeograficoViagem viagem={viagem()} />);
    await user.click(await screen.findByRole('button', { name: 'Ver histórico geográfico' }));
    rerender(<HistoricoGeograficoViagem viagem={viagem({ id: 8, tipo_operacao: 'SVO' })} />);
    expect(sinal?.aborted).toBe(true);
    resolver(resposta());
    expect(await screen.findByRole('button', { name: 'Ver histórico geográfico' })).toBeInTheDocument();
    expect(api.consultar).toHaveBeenCalledTimes(1);
  });

  async function abrirPronto(primeira = resposta()) {
    api.consultar.mockResolvedValueOnce(primeira);
    const user = userEvent.setup();
    const r = render(<HistoricoGeograficoViagem viagem={viagem()} />);
    await user.click(screen.getByRole('button', { name: 'Ver histórico geográfico' }));
    await screen.findByText('Versões do roteiro');
    return { user, ...r };
  }

  it('retenção muda entre páginas: descarta o acumulado e recomeça do início', async () => {
    const retencao = { checkpoints: 'DISPONIVEL', pontosIntermediarios: 'DISPONIVEL', permiteEstimativaDeLacuna: true, descartadoEm: null } as const;
    const { user } = await abrirPronto(resposta({ estadoRetencao: retencao, evidencias: [periodico('p-1', 1)], proximoCursor: 'c2' }));
    api.consultar
      .mockResolvedValueOnce(resposta({ estadoRetencao: { ...retencao, pontosIntermediarios: 'DESCARTADO_RETENCAO' }, evidencias: [periodico('p-9', 9)] }))
      .mockResolvedValueOnce(resposta({ estadoRetencao: { ...retencao, pontosIntermediarios: 'DESCARTADO_RETENCAO' }, evidencias: [] }));
    await user.click(screen.getByRole('button', { name: 'Carregar mais pontos' }));
    expect(await screen.findByText(/A retenção das evidências mudou durante a consulta/)).toBeInTheDocument();
    expect(api.consultar).toHaveBeenCalledTimes(3);
    expect(api.consultar.mock.calls[2]![1]).toMatchObject({ cursor: undefined });
    expect(screen.getByText(/pontos intermediários foram removidos/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Carregar mais pontos' })).not.toBeInTheDocument();
  });

  it('segunda página fora de DISPONIVEL: nada da primeira fica na tela', async () => {
    const { user } = await abrirPronto(resposta({ proximoCursor: 'c2' }));
    api.consultar
      .mockResolvedValueOnce(resposta({ estadoEvidencias: 'DESCARTADO', evidencias: [] }))
      .mockResolvedValueOnce(resposta({ estadoEvidencias: 'DESCARTADO', evidencias: [] }));
    await user.click(screen.getByRole('button', { name: 'Carregar mais pontos' }));
    expect(await screen.findByText(/A retenção das evidências mudou/)).toBeInTheDocument();
    expect(screen.getByText(/removidas ao fim do prazo de retenção/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Exportar/ })).not.toBeInTheDocument();
  });

  it('mantém reconstruções de páginas anteriores e marca o acumulado como parcial se outra página não traçar', () => {
    const trecho = (id: string): TrechoRodoviarioHistorico => ({
      id, classificacao: 'RECONSTRUIDO', origemEstimativa: 'AMOSTRAS_DENSAS', metodo: 'OSRM_MATCH',
      inicioEm: '2026-11-28T08:00:00Z', fimEm: '2026-11-28T08:02:00Z', distanciaMetros: 1200,
      confianca: 0.9, geometria: '_p~iF~ps|U_ulLnnqC_mqNvxq`@',
    });
    const primeira = aplicarPagina(null, resposta({
      reconstrucaoRodoviaria: { estado: 'DISPONIVEL', trechos: [trecho('t1')] },
      proximoCursor: 'cursor-2',
    }), false)!;
    const segunda = aplicarPagina(primeira, resposta({
      reconstrucaoRodoviaria: { estado: 'SEM_EVIDENCIAS', trechos: [] },
    }), true)!;
    expect(segunda.historico.reconstrucaoRodoviaria).toEqual({ estado: 'PARCIAL', trechos: [trecho('t1')] });
  });

  it('descarta reconstruções acumuladas se a autorização do provedor mudar entre páginas', () => {
    const trecho: TrechoRodoviarioHistorico = {
      id: 't1', classificacao: 'ESTIMADO', origemEstimativa: 'EVIDENCIAS_ESPARSAS', metodo: 'OSRM_ROUTE',
      inicioEm: '2026-11-28T08:00:00Z', fimEm: '2026-11-28T08:02:00Z', distanciaMetros: 1200,
      confianca: null, geometria: '_p~iF~ps|U_ulLnnqC_mqNvxq`@',
    };
    const primeira = aplicarPagina(null, resposta({
      reconstrucaoRodoviaria: { estado: 'DISPONIVEL', trechos: [trecho] }, proximoCursor: 'cursor-2',
    }), false)!;
    const segunda = aplicarPagina(primeira, resposta({
      reconstrucaoRodoviaria: { estado: 'DESATIVADO', trechos: [] },
    }), true)!;
    expect(segunda.historico.reconstrucaoRodoviaria).toEqual({ estado: 'DESATIVADO', trechos: [] });
  });

  it('exportação: duplo clique pede uma vez só', async () => {
    let resolver: (v: typeof ARQUIVO) => void = () => undefined;
    api.exportar.mockImplementation(() => new Promise((r) => { resolver = r; }));
    const { user } = await abrirPronto();
    const botao = screen.getByRole('button', { name: 'Exportar evidências (CSV)' });
    await user.click(botao);
    await user.click(botao);
    expect(api.exportar).toHaveBeenCalledTimes(1);
    resolver(ARQUIVO);
    await waitFor(() => expect(salvar).toHaveBeenCalledTimes(1));
  });

  it('exportação negada (403): o histórico sai da tela e nada é salvo', async () => {
    api.exportar.mockRejectedValue(new ApiError('Proibido', 403));
    const { user } = await abrirPronto();
    await user.click(screen.getByRole('button', { name: 'Exportar evidências (CSV)' }));
    expect(await screen.findByText('Você não tem acesso ao histórico geográfico desta viagem.')).toBeInTheDocument();
    expect(screen.queryByText('Versões do roteiro')).not.toBeInTheDocument();
    expect(salvar).not.toHaveBeenCalled();
  });

  it('exportação sem evidências (409, retenção): recarrega o histórico', async () => {
    api.exportar.mockRejectedValue(new ApiError('Sem evidências', 409, [], 'HISTORICO_SEM_EVIDENCIAS'));
    const { user } = await abrirPronto();
    api.consultar.mockResolvedValueOnce(resposta({ estadoEvidencias: 'DESCARTADO', evidencias: [] }));
    await user.click(screen.getByRole('button', { name: 'Exportar evidências (CSV)' }));
    expect(await screen.findByText(/Não há mais evidências para exportar/)).toBeInTheDocument();
    expect(screen.getByText(/removidas ao fim do prazo de retenção/)).toBeInTheDocument();
    expect(salvar).not.toHaveBeenCalled();
  });

  it('fechar durante a exportação cancela e não salva a resposta tardia', async () => {
    let sinal: AbortSignal | undefined;
    let resolver: (v: typeof ARQUIVO) => void = () => undefined;
    api.exportar.mockImplementation((_ref, opcoes) => { sinal = opcoes.signal; return new Promise((r) => { resolver = r; }); });
    const { user, unmount } = await abrirPronto();
    await user.click(screen.getByRole('button', { name: 'Exportar evidências (CSV)' }));
    unmount();
    expect(sinal?.aborted).toBe(true);
    resolver(ARQUIVO);
    await new Promise((r) => setTimeout(r, 0));
    expect(salvar).not.toHaveBeenCalled();
  });

  it('sessão muda durante a exportação: o arquivo é descartado', async () => {
    let resolver: (v: typeof ARQUIVO) => void = () => undefined;
    api.exportar.mockImplementation(() => new Promise((r) => { resolver = r; }));
    const { user } = await abrirPronto();
    await user.click(screen.getByRole('button', { name: 'Exportar evidências (CSV)' }));
    tokenStorage.set('outra-sessao');
    resolver(ARQUIVO);
    expect(await screen.findByText(/A sessão mudou durante a exportação/)).toBeInTheDocument();
    expect(salvar).not.toHaveBeenCalled();
  });

  it('troca de conta com o painel aberto: o histórico sai e a exportação pendente não salva', async () => {
    let resolver: (v: typeof ARQUIVO) => void = () => undefined;
    api.exportar.mockImplementation(() => new Promise((r) => { resolver = r; }));
    const { user, rerender } = await abrirPronto();
    await user.click(screen.getByRole('button', { name: 'Exportar evidências (CSV)' }));
    estado.usuarioId = 10;
    rerender(<HistoricoGeograficoViagem viagem={viagem()} />);
    expect(await screen.findByRole('button', { name: 'Ver histórico geográfico' })).toBeInTheDocument();
    resolver(ARQUIVO);
    await new Promise((r) => setTimeout(r, 0));
    expect(salvar).not.toHaveBeenCalled();
    expect(screen.queryByText('Versões do roteiro')).not.toBeInTheDocument();
  });

  it('mesmo usuário com nova versaoSessao durante exportação cancela e descarta o arquivo', async () => {
    let resolver: (v: typeof ARQUIVO) => void = () => undefined;
    let sinal: AbortSignal | undefined;
    api.exportar.mockImplementation((_ref, opcoes) => {
      sinal = opcoes.signal;
      return new Promise((r) => { resolver = r; });
    });
    const { user, rerender } = await abrirPronto();
    await user.click(screen.getByRole('button', { name: 'Exportar evidências (CSV)' }));
    estado.versaoSessao += 1;
    rerender(<HistoricoGeograficoViagem viagem={viagem()} />);
    expect(sinal?.aborted).toBe(true);
    resolver(ARQUIVO);
    await new Promise((r) => setTimeout(r, 0));
    expect(salvar).not.toHaveBeenCalled();
    expect(screen.queryByText('Versões do roteiro')).not.toBeInTheDocument();
  });

  it('cancelamento do download não vira mensagem de erro', async () => {
    api.exportar.mockRejectedValue(new ApiError('Cancelado', 0, [], CODIGO_CANCELADO));
    const { user } = await abrirPronto();
    await user.click(screen.getByRole('button', { name: 'Exportar evidências (CSV)' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Exportar evidências (CSV)' })).toBeEnabled());
    expect(screen.queryByText(/Não foi possível exportar/)).not.toBeInTheDocument();
  });

  it('versão usada desconhecida: o mapa diz que é o planejamento disponível', async () => {
    await abrirPronto(resposta({ versaoUtilizada: null }));
    expect(screen.getByText(/A versão do roteiro usada na execução não foi identificada/)).toBeInTheDocument();
    expect(screen.queryByText('Usada na execução')).not.toBeInTheDocument();
  });

  it('execução das etapas aparece em texto, com a versão só quando comprovada', async () => {
    await abrirPronto(resposta({
      execucaoEtapas: [
        { tipo: 'PARADA', paradaId: 31, ordemSvoId: null, estadoOperacional: 'REALIZADA', realizadaEm: '2026-11-28T08:10:00-03:00', versaoExecucao: 1, vinculoExecucao: 'CHECKPOINT', localDescartado: false },
        { tipo: 'PARADA', paradaId: 32, ordemSvoId: null, estadoOperacional: 'NAO_REALIZADA', realizadaEm: null, versaoExecucao: null, vinculoExecucao: 'INDETERMINADO', localDescartado: false },
      ],
    }));
    expect(screen.getByText('Execução das etapas')).toBeInTheDocument();
    expect(screen.getByText(/executada na versão 1/)).toBeInTheDocument();
    expect(screen.getByText(/versão da execução não identificada/)).toBeInTheDocument();
  });

  it('deslocamento SVO ainda não encerrado (409): explica sem mostrar dados', async () => {
    api.consultar.mockRejectedValue(new ApiError('Não encerrado', 409, [], 'HISTORICO_OPERACAO_NAO_ENCERRADA'));
    estado.perfil = PERFIS.GESTOR_SVO;
    const user = userEvent.setup();
    render(<HistoricoGeograficoViagem viagem={viagem({ tipo_operacao: 'SVO' })} />);
    await user.click(screen.getByRole('button', { name: 'Ver histórico geográfico' }));
    expect(await screen.findByText(/só fica disponível depois que o deslocamento termina/)).toBeInTheDocument();
    expect(screen.queryByText('Versões do roteiro')).not.toBeInTheDocument();
  });
});
