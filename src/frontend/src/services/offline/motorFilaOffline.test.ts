import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PERFIS } from '../../types/usuario';
import { authApi } from '../api/authApi';
import { evidenciasOdometroApi } from '../api/evidenciasOdometroApi';
import { ApiError, tokenStorage } from '../api/http';
import { marcoGpsApi } from '../api/marcoGpsApi';
import { percursoGpsApi } from '../api/percursoGpsApi';
import { roteiroSvoApi } from '../api/roteiroSvoApi';
import { viagensApi } from '../api/viagensApi';
import {
  listarItensDaConta,
  obterMidiaOffline,
  resetarEstadoInternoFilaDbParaTeste,
  salvarItemNaFila,
} from './filaOfflineDb';
import { TTL_FILA_OFFLINE_MS, grupoCausalDaViagem, type ItemFilaOffline } from './filaOfflineTipos';
import {
  EVENTO_LOTE_PERCURSO_SINCRONIZADO,
  comTravaDeSincronizacao,
  criarMotorFilaOffline,
  type ProgressoSincronizacaoFila,
} from './motorFilaOffline';

vi.mock('../api/authApi', () => ({ authApi: { me: vi.fn() } }));

vi.mock('../api/viagensApi', () => ({
  viagensApi: {
    iniciar: vi.fn(),
    registrarChegadaLocalSvo: vi.fn(),
    finalizar: vi.fn(),
    finalizarDeslocamentoSvo: vi.fn(),
    listar: vi.fn(),
  },
}));

vi.mock('../api/evidenciasOdometroApi', () => ({
  evidenciasOdometroApi: {
    enviar: vi.fn(),
  },
}));

vi.mock('../api/marcoGpsApi', () => ({
  marcoGpsApi: {
    consultarPolitica: vi.fn(),
  },
}));

vi.mock('../api/roteiroSvoApi', () => ({
  roteiroSvoApi: {
    porOrdem: vi.fn(),
  },
}));

vi.mock('../api/percursoGpsApi', () => ({
  percursoGpsApi: {
    consultarCaptura: vi.fn(),
    enviarLote: vi.fn(),
  },
}));

const viagemBase = {
  id: 148,
  tipo_operacao: 'ADMINISTRATIVA' as const,
  solicitacao_id: 500,
  veiculo_id: 7,
  motorista_id: 10,
  status: 'AGENDADA' as const,
};

function criarDependenciasPadrao(
  aoMudarProgresso?: (p: ProgressoSincronizacaoFila) => void,
  agora?: () => number,
) {
  return {
    obterContaAtiva: () => ({
      contaId: 10,
      perfil: PERFIS.MOTORISTA_FROTA,
      geracaoSessao: 'g_1',
    }),
    sessaoValida: () => true,
    aoMudarProgresso,
    agora,
  };
}

describe('motorFilaOffline (causalidade, revalidação prévia, SVO, Opção B, idempotência e locks)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal(
      'navigator',
      Object.assign(Object.create(navigator), {
        locks: {
          request: async (_nome: string, _opcoes: object, callback: (lock: object) => unknown) =>
            callback({}),
        },
      }),
    );
    vi.mocked(authApi.me).mockResolvedValue({
      id: 10,
      perfil: PERFIS.MOTORISTA_FROTA,
      ativo: true,
    } as never);
    resetarEstadoInternoFilaDbParaTeste(true);
    tokenStorage.set('token-valido');
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    vi.mocked(marcoGpsApi.consultarPolitica).mockResolvedValue({
      versao: 1,
      gpsObrigatorio: true,
      deslocamentoId: null,
      saidaFisicaRegistrada: false,
      ordemReferenciaFinal: null,
    });
    vi.mocked(viagensApi.listar).mockResolvedValue([viagemBase as never]);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    tokenStorage.clear();
  });

  it.each([
    'renovação',
    'resposta do upload renovado perdida',
    'alocação alterada no upload',
    'outra sessão registrou a saída',
    'resposta da saída perdida',
    'expiração durante upload',
    'logout durante upload',
  ])('protege foto, marco e revalidação em %s', async (cenario) => {
    const agora = Date.now();
    let relogio = agora;
    const ocorridoOriginal = '2026-12-03T12:00:00.000Z';
    const blob = new Blob([new Uint8Array(2048)], { type: 'image/jpeg' });

    const item: ItemFilaOffline = {
      id: 'chave-marco-1',
      sequencia: 0,
      contaId: 10,
      perfil: PERFIS.MOTORISTA_FROTA,
      geracaoSessao: 'g_1',
      grupoCausal: grupoCausalDaViagem('ADMINISTRATIVA', 148),
      chaveDeduplicacao: 'SAIDA:ADMINISTRATIVA:148',
      tipo: 'INICIAR_VIAGEM',
      resumo: 'Saída da viagem #148',
      ocorridoEm: ocorridoOriginal,
      criadoEm: agora,
      expiraEm: agora + TTL_FILA_OFFLINE_MS,
      status: 'PENDENTE',
      tentativas: 0,
      proximoEnvioEm: null,
      ultimoErro: null,
      payload: {
        tipo: 'INICIAR_VIAGEM',
        dados: {
          viagem: viagemBase,
          kmInicial: 48210,
          marcoGps: {
            chave: 'chave-marco-1',
            versao: 1,
            ocorridoEm: ocorridoOriginal,
            evidencia: {
              origem: 'GPS',
              gps: {
                latitude: -10.9,
                longitude: -37.0,
                precisaoMetros: 12,
                capturadoEm: ocorridoOriginal,
              },
            },
          },
          fotoPendente: {
            midiaId: 'chave-marco-1',
            fase: 'SAIDA',
            viagemReferenciaId: 148,
            tipoOperacao: 'ADMINISTRATIVA',
            nomeArquivo: 'saida.jpg',
            mimeType: 'image/jpeg',
            tamanhoBytes: blob.size,
            chaveIdempotenciaFoto: 'foto-1',
            evidenciaIdObtido: null,
            evidenciaExpiraEm: null,
            tentativasReenvioFoto: 0,
          },
        },
      },
    };
    await salvarItemNaFila(item, { blob, nomeArquivo: 'saida.jpg', mimeType: 'image/jpeg' });

    const recebimento = (id: string) =>
      ({
        id,
        expira_em: new Date(agora + 30 * 60 * 1000).toISOString(),
      }) as never;
    const recibo = {
      ...viagemBase,
      status: 'EM_ANDAMENTO',
      marcoGps: {
        checkpointId: 1,
        confirmadoEm: ocorridoOriginal,
      },
    } as never;
    const renovando = cenario === 'renovação' || cenario === 'resposta do upload renovado perdida';
    vi.mocked(evidenciasOdometroApi.enviar).mockImplementationOnce(async () => {
      if (cenario === 'alocação alterada no upload') {
        vi.mocked(viagensApi.listar).mockResolvedValue([
          { ...viagemBase, veiculo_id: 99 } as never,
        ]);
      }
      if (cenario === 'expiração durante upload') relogio += TTL_FILA_OFFLINE_MS;
      if (cenario === 'logout durante upload') tokenStorage.clear();
      return recebimento('ev-1');
    });
    if (renovando) {
      vi.mocked(viagensApi.iniciar).mockRejectedValueOnce(
        new ApiError('Evidência provisória expirada', 422, [], 'EVIDENCIA_EXPIRADA'),
      );
      if (cenario === 'resposta do upload renovado perdida') {
        vi.mocked(evidenciasOdometroApi.enviar).mockRejectedValueOnce(new ApiError('Rede', 0));
      }
      vi.mocked(evidenciasOdometroApi.enviar).mockResolvedValueOnce(recebimento('ev-2'));
    }
    if (cenario === 'outra sessão registrou a saída')
      vi.mocked(viagensApi.listar).mockResolvedValue([recibo]);
    if (cenario === 'resposta da saída perdida') {
      vi.mocked(viagensApi.iniciar).mockImplementationOnce(async () => {
        vi.mocked(viagensApi.listar).mockResolvedValue([recibo]);
        throw new ApiError('Resposta perdida', 0);
      });
    }
    vi.mocked(viagensApi.iniciar).mockResolvedValueOnce(recibo);

    const deps = criarDependenciasPadrao(undefined, () => relogio);
    await criarMotorFilaOffline(deps).sincronizar();

    if (
      cenario === 'resposta do upload renovado perdida' ||
      cenario === 'resposta da saída perdida'
    ) {
      const [pendente] = await listarItensDaConta(10);
      expect(pendente).toMatchObject({ status: 'PENDENTE' });
      relogio += 6000;
      await criarMotorFilaOffline(deps).sincronizar();
      if (cenario === 'resposta do upload renovado perdida') {
        const chamadas = vi.mocked(evidenciasOdometroApi.enviar).mock.calls;
        expect(chamadas).toHaveLength(3);
        expect(chamadas[2]![3].chaveIdempotencia).toBe(chamadas[1]![3].chaveIdempotencia);
        expect(chamadas[1]![3].chaveIdempotencia).not.toBe(chamadas[0]![3].chaveIdempotencia);
      } else {
        expect(evidenciasOdometroApi.enviar).toHaveBeenCalledTimes(1);
        expect(vi.mocked(viagensApi.iniciar).mock.calls[0]?.slice(0, 4)).toEqual(
          vi.mocked(viagensApi.iniciar).mock.calls[1]?.slice(0, 4),
        );
      }
      expect(await listarItensDaConta(10)).toEqual([]);
      return;
    }
    if (!renovando) {
      expect(viagensApi.iniciar).not.toHaveBeenCalled();
      const [pendente] = await listarItensDaConta(10);
      if (cenario === 'expiração durante upload') {
        expect(pendente?.payload.tipo).toBe('EXPIRADO_SANITIZADO');
        expect(await obterMidiaOffline(item.id, 10)).toBeNull();
      } else if (cenario !== 'logout durante upload') {
        expect(pendente?.status).toBe('REQUER_ATENCAO');
        expect(await obterMidiaOffline(item.id, 10)).not.toBeNull();
      }
      return;
    }

    expect(evidenciasOdometroApi.enviar).toHaveBeenCalledTimes(2);
    expect(viagensApi.iniciar).toHaveBeenCalledTimes(2);
    expect(viagensApi.iniciar).toHaveBeenNthCalledWith(
      2,
      { id: 148, tipo_operacao: 'ADMINISTRATIVA' },
      48210,
      'ev-2',
      expect.objectContaining({ chave: 'chave-marco-1', ocorridoEm: ocorridoOriginal }),
      expect.any(AbortSignal),
    );
    expect(await listarItensDaConta(10)).toEqual([]);
    expect(await obterMidiaOffline('chave-marco-1', 10)).toBeNull();
  });

  it('revalida alocação e versão antes do envio e bloqueia mutação obsoleta sem transmitir', async () => {
    const agora = Date.now();
    await salvarItemNaFila({
      id: 'item-obsoleto',
      sequencia: 0,
      contaId: 10,
      perfil: PERFIS.MOTORISTA_FROTA,
      geracaoSessao: 'g_1',
      grupoCausal: grupoCausalDaViagem('ADMINISTRATIVA', 148),
      chaveDeduplicacao: 'SAIDA:ADMINISTRATIVA:148',
      tipo: 'INICIAR_VIAGEM',
      resumo: 'Saída #148',
      ocorridoEm: new Date(agora).toISOString(),
      criadoEm: agora,
      expiraEm: agora + TTL_FILA_OFFLINE_MS,
      status: 'PENDENTE',
      tentativas: 0,
      proximoEnvioEm: null,
      ultimoErro: null,
      payload: {
        tipo: 'INICIAR_VIAGEM',
        dados: {
          viagem: viagemBase,
          kmInicial: 48210,
          marcoGps: {
            chave: 'item-obsoleto',
            versao: 1,
            ocorridoEm: new Date(agora).toISOString(),
            evidencia: { origem: 'EMERGENCIA', motivo: 'Sem sinal' },
          },
        },
      },
    });

    // Versão do roteiro mudou no servidor para 2 enquanto estava offline
    vi.mocked(marcoGpsApi.consultarPolitica).mockResolvedValueOnce({
      versao: 2,
      gpsObrigatorio: true,
      deslocamentoId: null,
      saidaFisicaRegistrada: false,
      ordemReferenciaFinal: null,
    });

    const motor = criarMotorFilaOffline(criarDependenciasPadrao());
    await motor.sincronizar();

    expect(viagensApi.iniciar).not.toHaveBeenCalled();
    const itens = await listarItensDaConta(10);
    expect(itens).toHaveLength(1);
    expect(itens[0]!.status).toBe('REQUER_ATENCAO');
    expect(itens[0]!.ultimoErro?.codigo).toBe('OPERACAO_OBSOLETA');
  });

  it('mantém encerramento físico SVO pendente quando ordem está CONCLUIDA mas deslocamento continua EM_CURSO', async () => {
    const agora = Date.now();
    await salvarItemNaFila({
      id: 'final-svo-1',
      sequencia: 0,
      contaId: 10,
      perfil: PERFIS.MOTORISTA_FROTA,
      geracaoSessao: 'g_1',
      grupoCausal: grupoCausalDaViagem('SVO', 91, 33),
      chaveDeduplicacao: 'FINAL_DESLOCAMENTO:SVO:33',
      tipo: 'FINALIZAR_DESLOCAMENTO_SVO',
      resumo: 'Encerramento físico — Deslocamento SVO #33',
      ocorridoEm: new Date(agora).toISOString(),
      criadoEm: agora,
      expiraEm: agora + TTL_FILA_OFFLINE_MS,
      status: 'PENDENTE',
      tentativas: 0,
      proximoEnvioEm: null,
      ultimoErro: null,
      payload: {
        tipo: 'FINALIZAR_DESLOCAMENTO_SVO',
        dados: {
          deslocamentoId: 33,
          ordemReferenciaId: 91,
          viagem: {
            id: 91,
            tipo_operacao: 'SVO',
            solicitacao_id: 901,
            veiculo_id: 7,
            motorista_id: 10,
            status: 'CONCLUIDA',
          },
          kmFinal: 50000,
          marcoGps: {
            chave: 'final-svo-1',
            versao: 1,
            deslocamentoId: 33,
            ocorridoEm: new Date(agora).toISOString(),
            evidencia: { origem: 'EMERGENCIA', motivo: 'Sem sinal' },
          },
        },
      },
    });

    vi.mocked(viagensApi.listar).mockResolvedValue([
      {
        id: 91,
        tipo_operacao: 'SVO',
        solicitacao_id: 901,
        veiculo_id: 7,
        motorista_id: 10,
        status: 'CONCLUIDA',
      } as never,
    ]);
    vi.mocked(roteiroSvoApi.porOrdem).mockResolvedValue({
      deslocamentoId: 33,
      status: 'EM_CURSO',
      versao: 1,
      versaoSaida: 1,
      encerramento: { ordemReferenciaId: 91, kmInicial: 49900, kmMinimo: 49900 },
      roteiro: { etapas: [] },
      distanciaMetros: null,
      metodo: 'INDISPONIVEL',
      geometria: null,
    } as never);
    // Simula conflito 409 enquanto deslocamento segue EM_CURSO
    vi.mocked(viagensApi.finalizarDeslocamentoSvo).mockRejectedValueOnce(
      new ApiError('Conflito operacional', 409),
    );

    const motor = criarMotorFilaOffline(criarDependenciasPadrao());
    await motor.sincronizar();

    // Não pode ter sido removido como CONCLUIDO só porque a ordem #91 está CONCLUIDA!
    const itens = await listarItensDaConta(10);
    expect(itens).toHaveLength(1);
    expect(itens[0]!.status).toBe('REQUER_ATENCAO');
  });

  it('impede retry cego sem idempotência após transmissão incerta e respeita ordem causal de lote GPS', async () => {
    const agora = Date.now();
    // 1) Item sem marcoGps com transmissão incerta prévia -> exige atenção, sem reenviar
    await salvarItemNaFila({
      id: 'sem-idemp-1',
      sequencia: 0,
      contaId: 10,
      perfil: PERFIS.MOTORISTA_FROTA,
      geracaoSessao: 'g_1',
      grupoCausal: grupoCausalDaViagem('ADMINISTRATIVA', 148),
      chaveDeduplicacao: 'SAIDA:ADMINISTRATIVA:148',
      tipo: 'INICIAR_VIAGEM',
      resumo: 'Saída sem GPS #148',
      ocorridoEm: new Date(agora).toISOString(),
      criadoEm: agora,
      expiraEm: agora + TTL_FILA_OFFLINE_MS,
      status: 'PENDENTE',
      tentativas: 1,
      proximoEnvioEm: null,
      ultimoErro: null,
      jaTransmitidoComIncerteza: true,
      payload: {
        tipo: 'INICIAR_VIAGEM',
        dados: { viagem: viagemBase, kmInicial: 1000 },
      },
    });

    // 2) Lote de percurso no MESMO grupo causal -> fica retido atrás da saída bloqueada
    await salvarItemNaFila({
      id: 'lote-1',
      sequencia: 0,
      contaId: 10,
      perfil: PERFIS.MOTORISTA_FROTA,
      geracaoSessao: 'g_1',
      grupoCausal: grupoCausalDaViagem('ADMINISTRATIVA', 148),
      chaveDeduplicacao: 'LOTE:lote-1',
      tipo: 'LOTE_PERCURSO_GPS',
      resumo: 'Lote de percurso (1 amostra)',
      ocorridoEm: new Date(agora).toISOString(),
      criadoEm: agora,
      expiraEm: agora + TTL_FILA_OFFLINE_MS,
      status: 'PENDENTE',
      tentativas: 0,
      proximoEnvioEm: null,
      ultimoErro: null,
      payload: {
        tipo: 'LOTE_PERCURSO_GPS',
        dados: {
          lote: {
            operacao: 'ADMINISTRATIVA',
            viagemId: 148,
            sessao: 's-1',
            chaveLote: 'lote-1',
            geracao: 'gen-1',
            amostras: [
              {
                tipo: 'PONTO',
                sequencia: 1,
                coordenadas: { latitude: -10.9, longitude: -37.0 },
                precisaoMetros: 10,
                capturadoEm: new Date(agora).toISOString(),
              },
            ],
          },
        },
      },
    });

    const eventosPercurso: Event[] = [];
    const ouvinte = (ev: Event) => eventosPercurso.push(ev);
    window.addEventListener(EVENTO_LOTE_PERCURSO_SINCRONIZADO, ouvinte);

    const motor = criarMotorFilaOffline(criarDependenciasPadrao());
    await motor.sincronizar();

    window.removeEventListener(EVENTO_LOTE_PERCURSO_SINCRONIZADO, ouvinte);
    expect(viagensApi.iniciar).not.toHaveBeenCalled();
    expect(percursoGpsApi.enviarLote).not.toHaveBeenCalled();
    expect(eventosPercurso).toHaveLength(0);

    const itens = await listarItensDaConta(10);
    expect(itens[0]!.ultimoErro?.codigo).toBe('REENVIO_SEM_IDEMPOTENCIA');
    expect(itens[1]!.status).toBe('PENDENTE');
  });

  it('nunca reexecuta callback fora da trava quando a própria callback lança erro e pausa em 401', async () => {
    const fn = vi.fn().mockRejectedValue(new Error('falha-interna'));
    await expect(comTravaDeSincronizacao(fn)).rejects.toThrow('falha-interna');
    expect(fn).toHaveBeenCalledTimes(1);

    const estados: ProgressoSincronizacaoFila['estado'][] = [];
    const agora = Date.now();
    await salvarItemNaFila({
      id: 'item-401',
      sequencia: 0,
      contaId: 10,
      perfil: PERFIS.MOTORISTA_FROTA,
      geracaoSessao: 'g_1',
      grupoCausal: grupoCausalDaViagem('ADMINISTRATIVA', 148),
      chaveDeduplicacao: 'SAIDA:ADMINISTRATIVA:148',
      tipo: 'INICIAR_VIAGEM',
      resumo: 'Saída #148',
      ocorridoEm: new Date(agora).toISOString(),
      criadoEm: agora,
      expiraEm: agora + TTL_FILA_OFFLINE_MS,
      status: 'PENDENTE',
      tentativas: 0,
      proximoEnvioEm: null,
      ultimoErro: null,
      payload: {
        tipo: 'INICIAR_VIAGEM',
        dados: { viagem: viagemBase, kmInicial: 1000 },
      },
    });
    vi.mocked(viagensApi.listar).mockRejectedValueOnce(new ApiError('Não autorizado', 401));

    const motor = criarMotorFilaOffline(criarDependenciasPadrao((p) => estados.push(p.estado)));
    await motor.sincronizar();
    expect(estados).toContain('PAUSADO_SESSAO');
  });
});
