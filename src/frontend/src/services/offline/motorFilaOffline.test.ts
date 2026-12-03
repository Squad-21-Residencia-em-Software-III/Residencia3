import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PERFIS } from '../../types/usuario';
import { evidenciasOdometroApi } from '../api/evidenciasOdometroApi';
import { ApiError, tokenStorage } from '../api/http';
import { paradasAdministrativasApi } from '../api/paradasAdministrativasApi';
import { percursoGpsApi } from '../api/percursoGpsApi';
import { viagensApi } from '../api/viagensApi';
import {
  listarItensDaConta,
  obterMidiaOffline,
  resetarEstadoInternoFilaDbParaTeste,
  salvarItemNaFila,
} from './filaOfflineDb';
import { TTL_FILA_OFFLINE_MS, type ItemFilaOffline } from './filaOfflineTipos';
import { criarMotorFilaOffline } from './motorFilaOffline';

vi.mock('../api/evidenciasOdometroApi', () => ({
  evidenciasOdometroApi: { enviar: vi.fn() },
}));
vi.mock('../api/viagensApi', () => ({
  viagensApi: {
    iniciar: vi.fn(),
    registrarChegadaLocalSvo: vi.fn(),
    finalizar: vi.fn(),
    finalizarDeslocamentoSvo: vi.fn(),
  },
}));
vi.mock('../api/paradasAdministrativasApi', () => ({
  paradasAdministrativasApi: { decidir: vi.fn() },
}));
vi.mock('../api/percursoGpsApi', () => ({
  percursoGpsApi: { enviarLote: vi.fn() },
}));

describe('motorFilaOffline — ordem causal, Opção B em 2 passos, reconciliação 409 e TTL 24h', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    resetarEstadoInternoFilaDbParaTeste(true);
    tokenStorage.set('token-teste-valido');
  });

  it('executa Opção B em 2 passos, preserva evidenciaId em retry 503 e reenvia Blob em 422 EVIDENCIA_EXPIRADA mantendo chave GPS', async () => {
    const agora = Date.parse('2026-12-03T14:00:00.000Z');
    const blob = new Blob(['conteudo-jpg'], { type: 'image/jpeg' });
    const chaveMarco = '11111111-1111-4111-8111-111111111111';

    const item: ItemFilaOffline = {
      id: chaveMarco,
      sequencia: 0,
      contaId: 10,
      perfil: PERFIS.MOTORISTA_FROTA,
      grupoCausal: 'ADMINISTRATIVA:148',
      chaveDeduplicacao: 'SAIDA:ADMINISTRATIVA:148',
      tipo: 'INICIAR_VIAGEM',
      resumo: 'Saída da viagem #148',
      ocorridoEm: '2026-12-03T13:55:00.000Z',
      criadoEm: agora,
      expiraEm: agora + TTL_FILA_OFFLINE_MS,
      status: 'PENDENTE',
      tentativas: 0,
      proximoEnvioEm: null,
      ultimoErro: null,
      payload: {
        tipo: 'INICIAR_VIAGEM',
        dados: {
          viagem: {
            id: 148,
            tipo_operacao: 'ADMINISTRATIVA',
            solicitacao_id: 501,
            veiculo_id: 3,
            motorista_id: 9,
            status: 'AGENDADA',
          },
          kmInicial: 48210,
          marcoGps: {
            chave: chaveMarco,
            versao: 1,
            ocorridoEm: '2026-12-03T13:55:00.000Z',
            evidencia: {
              origem: 'GPS',
              gps: {
                latitude: -10.91,
                longitude: -37.07,
                precisaoMetros: 18,
                capturadoEm: '2026-12-03T13:54:55.000Z',
              },
            },
          },
          fotoPendente: {
            midiaId: chaveMarco,
            fase: 'SAIDA',
            viagemReferenciaId: 148,
            tipoOperacao: 'ADMINISTRATIVA',
            nomeArquivo: 'saida.jpg',
            mimeType: 'image/jpeg',
            tamanhoBytes: blob.size,
            chaveIdempotenciaFoto: 'chave-foto-inicial',
            evidenciaIdObtido: null,
            evidenciaExpiraEm: null,
            tentativasReenvioFoto: 0,
          },
        },
      },
    };

    await salvarItemNaFila(item, { blob, nomeArquivo: 'saida.jpg', mimeType: 'image/jpeg' });

    // 1º ciclo: Passo 1 (upload) OK -> Passo 2 falha com 503 (resultado incerto)
    vi.mocked(evidenciasOdometroApi.enviar)
      .mockResolvedValueOnce({
        id: 'ev-1',
        fase: 'SAIDA',
        expira_em: '2026-12-03T14:30:00.000Z',
      })
      .mockResolvedValueOnce({
        id: 'ev-2',
        fase: 'SAIDA',
        expira_em: '2026-12-03T15:30:00.000Z',
      });

    vi.mocked(viagensApi.iniciar)
      .mockRejectedValueOnce(new ApiError('Serviço indisponível', 503))
      .mockRejectedValueOnce(new ApiError('Foto expirada', 422, [], 'EVIDENCIA_EXPIRADA'))
      .mockResolvedValueOnce({ id: 148 } as never);

    const sincronizados: string[] = [];
    const motor = criarMotorFilaOffline({
      contaId: () => 10,
      sessaoValida: () => true,
      estaOnline: () => true,
      agora: () => agora,
      aoSincronizarItem: (ev) => sincronizados.push(ev.id),
    });

    await motor.sincronizar(true);
    expect(evidenciasOdometroApi.enviar).toHaveBeenCalledTimes(1);
    expect(viagensApi.iniciar).toHaveBeenCalledTimes(1);
    // Blob permanece salvo após 503 no Passo 2
    expect(await obterMidiaOffline(chaveMarco, 10)).not.toBeNull();

    // 2º ciclo (retry forçado): NÃO reenvia foto antes de tentar Passo 2; recebe 422 EVIDENCIA_EXPIRADA -> reenvia Blob com nova chave e conclui Passo 2 com MESMA chave GPS!
    await motor.sincronizar(true);
    expect(evidenciasOdometroApi.enviar).toHaveBeenCalledTimes(2);
    const chaveFoto1 = vi.mocked(evidenciasOdometroApi.enviar).mock.calls[0]?.[3].chaveIdempotencia;
    const chaveFoto2 = vi.mocked(evidenciasOdometroApi.enviar).mock.calls[1]?.[3].chaveIdempotencia;
    expect(chaveFoto2).not.toBe(chaveFoto1);

    expect(viagensApi.iniciar).toHaveBeenCalledTimes(3);
    expect(vi.mocked(viagensApi.iniciar).mock.calls[1]?.[2]).toBe('ev-1');
    expect(vi.mocked(viagensApi.iniciar).mock.calls[2]?.[2]).toBe('ev-2');
    // Chave GPS preservada em todas as tentativas
    expect(vi.mocked(viagensApi.iniciar).mock.calls[2]?.[3]?.chave).toBe(chaveMarco);

    // Após confirmação 2xx, item e Blob foram removidos
    expect(sincronizados).toEqual([chaveMarco]);
    expect(await listarItensDaConta(10)).toEqual([]);
    expect(await obterMidiaOffline(chaveMarco, 10)).toBeNull();
  });

  it('mantém ordem causal (saída -> parada -> lote) e retém dependentes quando um item entra em atenção', async () => {
    const agora = Date.parse('2026-12-03T14:00:00.000Z');
    const ordemExecucao: string[] = [];

    await salvarItemNaFila({
      id: 'item-1-saida',
      sequencia: 0,
      contaId: 10,
      perfil: PERFIS.MOTORISTA_FROTA,
      grupoCausal: 'ADMINISTRATIVA:148',
      chaveDeduplicacao: 'SAIDA:ADMINISTRATIVA:148',
      tipo: 'INICIAR_VIAGEM',
      resumo: 'Saída #148',
      ocorridoEm: '2026-12-03T13:50:00.000Z',
      criadoEm: agora,
      expiraEm: agora + TTL_FILA_OFFLINE_MS,
      status: 'PENDENTE',
      tentativas: 0,
      proximoEnvioEm: null,
      ultimoErro: null,
      payload: {
        tipo: 'INICIAR_VIAGEM',
        dados: {
          viagem: {
            id: 148,
            tipo_operacao: 'ADMINISTRATIVA',
            solicitacao_id: 501,
            veiculo_id: 3,
            motorista_id: 9,
            status: 'AGENDADA',
          },
          kmInicial: 1000,
        },
      },
    });

    await salvarItemNaFila({
      id: 'item-2-parada',
      sequencia: 0,
      contaId: 10,
      perfil: PERFIS.MOTORISTA_FROTA,
      grupoCausal: 'ADMINISTRATIVA:148',
      chaveDeduplicacao: 'PARADA:148:70',
      tipo: 'DECIDIR_PARADA_ADM',
      resumo: 'Parada #1',
      ocorridoEm: '2026-12-03T13:55:00.000Z',
      criadoEm: agora + 1,
      expiraEm: agora + TTL_FILA_OFFLINE_MS,
      status: 'PENDENTE',
      tentativas: 0,
      proximoEnvioEm: null,
      ultimoErro: null,
      payload: {
        tipo: 'DECIDIR_PARADA_ADM',
        dados: {
          viagemId: 148,
          solicitacaoId: 501,
          paradaId: 70,
          numeroParada: 1,
          versaoRoteiro: 1,
          chaveIdempotencia: 'item-2-parada',
          decisao: { decisao: 'NAO_REALIZADA', motivo: 'Unidade fechada' },
        },
      },
    });

    await salvarItemNaFila({
      id: 'item-3-lote',
      sequencia: 0,
      contaId: 10,
      perfil: PERFIS.MOTORISTA_FROTA,
      grupoCausal: 'ADMINISTRATIVA:148',
      chaveDeduplicacao: 'LOTE:item-3-lote',
      tipo: 'LOTE_PERCURSO_GPS',
      resumo: 'Lote percurso',
      ocorridoEm: '2026-12-03T13:58:00.000Z',
      criadoEm: agora + 2,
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
            sessao: 'sessao-1',
            chaveLote: 'item-3-lote',
            geracao: 'gen-1',
            amostras: [],
          },
        },
      },
    });

    vi.mocked(viagensApi.iniciar).mockImplementation(async () => {
      ordemExecucao.push('SAIDA');
      return { id: 148 } as never;
    });
    vi.mocked(paradasAdministrativasApi.decidir).mockImplementation(async () => {
      ordemExecucao.push('PARADA');
      throw new ApiError('Roteiro desatualizado', 409, [], 'PARADA_ESTADO_DESATUALIZADO');
    });
    vi.mocked(percursoGpsApi.enviarLote).mockImplementation(async (lote) => {
      ordemExecucao.push('LOTE');
      return { chaveLote: lote.chaveLote } as never;
    });

    const motor = criarMotorFilaOffline({
      contaId: () => 10,
      sessaoValida: () => true,
      estaOnline: () => true,
      agora: () => agora,
    });

    await motor.sincronizar(true);

    // Saída executou antes da Parada; como Parada entrou em REQUER_ATENCAO, Lote do mesmo grupo aguardou!
    expect(ordemExecucao).toEqual(['SAIDA', 'PARADA']);
    const restantes = await listarItensDaConta(10);
    expect(restantes.map((i) => [i.id, i.status])).toEqual([
      ['item-2-parada', 'REQUER_ATENCAO'],
      ['item-3-lote', 'PENDENTE'],
    ]);
  });

  it('reconcilia 409 via reconciliarOperacaoGps (CONCLUIDO limpa item), pausa em 401 e expira > 24h removendo Blob', async () => {
    const agora = Date.parse('2026-12-03T14:00:00.000Z');
    const blobExpirado = new Blob(['foto-velha'], { type: 'image/jpeg' });

    await salvarItemNaFila({
      id: 'item-409-ja-concluido',
      sequencia: 0,
      contaId: 10,
      perfil: PERFIS.MOTORISTA_FROTA,
      grupoCausal: 'ADMINISTRATIVA:200',
      chaveDeduplicacao: 'SAIDA:ADMINISTRATIVA:200',
      tipo: 'INICIAR_VIAGEM',
      resumo: 'Saída #200',
      ocorridoEm: '2026-12-03T13:50:00.000Z',
      criadoEm: agora,
      expiraEm: agora + TTL_FILA_OFFLINE_MS,
      status: 'PENDENTE',
      tentativas: 0,
      proximoEnvioEm: null,
      ultimoErro: null,
      payload: {
        tipo: 'INICIAR_VIAGEM',
        dados: {
          viagem: {
            id: 200,
            tipo_operacao: 'ADMINISTRATIVA',
            solicitacao_id: 600,
            veiculo_id: 4,
            motorista_id: 9,
            status: 'AGENDADA',
          },
          kmInicial: 2000,
        },
      },
    });

    await salvarItemNaFila(
      {
        id: 'item-expirado',
        sequencia: 0,
        contaId: 10,
        perfil: PERFIS.MOTORISTA_FROTA,
        grupoCausal: 'ADMINISTRATIVA:201',
        chaveDeduplicacao: 'SAIDA:ADMINISTRATIVA:201',
        tipo: 'INICIAR_VIAGEM',
        resumo: 'Saída #201',
        ocorridoEm: '2026-12-01T10:00:00.000Z',
        criadoEm: agora - TTL_FILA_OFFLINE_MS - 10_000,
        expiraEm: agora - 10_000,
        status: 'PENDENTE',
        tentativas: 0,
        proximoEnvioEm: null,
        ultimoErro: null,
        payload: {
          tipo: 'INICIAR_VIAGEM',
          dados: {
            viagem: {
              id: 201,
              tipo_operacao: 'ADMINISTRATIVA',
              solicitacao_id: 601,
              veiculo_id: 4,
              motorista_id: 9,
              status: 'AGENDADA',
            },
            kmInicial: 2100,
            fotoPendente: {
              midiaId: 'item-expirado',
              fase: 'SAIDA',
              viagemReferenciaId: 201,
              tipoOperacao: 'ADMINISTRATIVA',
              nomeArquivo: 'velha.jpg',
              mimeType: 'image/jpeg',
              tamanhoBytes: blobExpirado.size,
              chaveIdempotenciaFoto: 'fk-velha',
              evidenciaIdObtido: null,
              evidenciaExpiraEm: null,
              tentativasReenvioFoto: 0,
            },
          },
        },
      },
      { blob: blobExpirado, nomeArquivo: 'velha.jpg', mimeType: 'image/jpeg' },
    );

    vi.mocked(viagensApi.iniciar).mockRejectedValueOnce(
      new ApiError('Conflito de marco', 409, [], 'GPS_MARCO_CONFLITO'),
    );

    const reconciliarOperacao = vi.fn().mockResolvedValue({
      operacao: 'ADMINISTRATIVA',
      registroId: 200,
      etapa: 'SAIDA',
      versao: 1,
      deslocamentoId: null,
      status: 'CONCLUIDO',
    });

    const motor = criarMotorFilaOffline({
      contaId: () => 10,
      sessaoValida: () => true,
      estaOnline: () => true,
      agora: () => agora,
      reconciliarOperacao,
    });

    await motor.sincronizar(true);
    expect(reconciliarOperacao).toHaveBeenCalledTimes(1);

    const restantes = await listarItensDaConta(10);
    // item-409-ja-concluido foi removido após reconciliação CONCLUIDO; item-expirado virou EXPIRADO e teve o Blob apagado
    expect(restantes).toHaveLength(1);
    expect(restantes[0]?.id).toBe('item-expirado');
    expect(restantes[0]?.status).toBe('EXPIRADO');
    expect(await obterMidiaOffline('item-expirado', 10)).toBeNull();
  });

  it('pausa em 401 sem perder o item da fila e usa ordemReferenciaId no encerramento físico SVO', async () => {
    const agora = Date.parse('2026-12-03T14:00:00.000Z');
    const blob = new Blob(['foto-svo'], { type: 'image/jpeg' });

    await salvarItemNaFila(
      {
        id: 'item-svo-final',
        sequencia: 0,
        contaId: 10,
        perfil: PERFIS.MOTORISTA_SVO,
        grupoCausal: 'SVO:80',
        chaveDeduplicacao: 'FINAL_DESLOCAMENTO:SVO:80',
        tipo: 'FINALIZAR_DESLOCAMENTO_SVO',
        resumo: 'Encerramento SVO #80',
        ocorridoEm: '2026-12-03T13:55:00.000Z',
        criadoEm: agora,
        expiraEm: agora + TTL_FILA_OFFLINE_MS,
        status: 'PENDENTE',
        tentativas: 0,
        proximoEnvioEm: null,
        ultimoErro: null,
        payload: {
          tipo: 'FINALIZAR_DESLOCAMENTO_SVO',
          dados: {
            deslocamentoId: 80,
            ordemReferenciaId: 312,
            viagem: {
              id: 312,
              tipo_operacao: 'SVO',
              solicitacao_id: 700,
              veiculo_id: 5,
              motorista_id: 11,
              status: 'NO_LOCAL',
            },
            kmFinal: 12100,
            fotoPendente: {
              midiaId: 'item-svo-final',
              fase: 'CHEGADA',
              viagemReferenciaId: 312,
              tipoOperacao: 'SVO',
              nomeArquivo: 'svo.jpg',
              mimeType: 'image/jpeg',
              tamanhoBytes: blob.size,
              chaveIdempotenciaFoto: 'fk-svo',
              evidenciaIdObtido: null,
              evidenciaExpiraEm: null,
              tentativasReenvioFoto: 0,
            },
          },
        },
      },
      { blob, nomeArquivo: 'svo.jpg', mimeType: 'image/jpeg' },
    );

    vi.mocked(evidenciasOdometroApi.enviar)
      .mockRejectedValueOnce(new ApiError('Sessão expirada', 401))
      .mockResolvedValueOnce({
        id: 'ev-svo-1',
        fase: 'CHEGADA',
        expira_em: '2026-12-03T14:30:00.000Z',
      });
    vi.mocked(viagensApi.finalizarDeslocamentoSvo).mockResolvedValueOnce({
      deslocamentoId: 80,
      status: 'CONCLUIDO',
    } as never);

    const estados: string[] = [];
    const motor = criarMotorFilaOffline({
      contaId: () => 10,
      sessaoValida: () => true,
      estaOnline: () => true,
      agora: () => agora,
      aoMudarEstadoMotor: (snap) => estados.push(snap.estadoMotor),
    });

    await motor.sincronizar(true);
    expect(estados).toContain('PAUSADO_SESSAO');
    expect(await listarItensDaConta(10)).toHaveLength(1);

    // Após reautenticação da mesma conta, retoma e envia foto com ordemReferenciaId=312 e finaliza deslocamento 80
    await motor.sincronizar(true);
    expect(evidenciasOdometroApi.enviar).toHaveBeenLastCalledWith(
      { id: 312, tipo_operacao: 'SVO' },
      'CHEGADA',
      expect.any(File),
      expect.objectContaining({ chaveIdempotencia: 'fk-svo' }),
    );
    expect(viagensApi.finalizarDeslocamentoSvo).toHaveBeenCalledWith(
      80,
      12100,
      'ev-svo-1',
      undefined,
    );
    expect(await listarItensDaConta(10)).toEqual([]);
  });
});
