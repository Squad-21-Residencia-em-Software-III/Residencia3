import { beforeEach, describe, expect, it } from 'vitest';
import { PERFIS } from '../../types/usuario';
import {
  ErroFilaOffline,
  filaEmModoMemoria,
  lerPoliticaSessaoCache,
  limparFilaOffline,
  listarItensDaConta,
  obterCotaDaConta,
  obterMidiaOffline,
  purgarContasDiferentes,
  removerItemEMidiaDaFila,
  resetarEstadoInternoFilaDbParaTeste,
  salvarItemNaFila,
  salvarPoliticaSessaoCache,
} from './filaOfflineDb';
import {
  LIMITE_BYTES_MIDIA_OFFLINE,
  LIMITE_FOTOS_OFFLINE,
  TTL_FILA_OFFLINE_MS,
  type ItemFilaOffline,
} from './filaOfflineTipos';

function criarItem(
  parcial: Partial<ItemFilaOffline> & { id: string; contaId: number },
): ItemFilaOffline {
  const agora = Date.now();
  return {
    sequencia: 0,
    perfil: PERFIS.MOTORISTA_FROTA,
    grupoCausal: 'ADMINISTRATIVA:148',
    chaveDeduplicacao: `SAIDA:ADMINISTRATIVA:${parcial.id}`,
    tipo: 'INICIAR_VIAGEM',
    resumo: `Saída da viagem #${parcial.id}`,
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
      },
    },
    ocorridoEm: new Date(agora).toISOString(),
    criadoEm: agora,
    expiraEm: agora + TTL_FILA_OFFLINE_MS,
    status: 'PENDENTE',
    tentativas: 0,
    proximoEnvioEm: null,
    ultimoErro: null,
    ...parcial,
  };
}

describe('filaOfflineDb — armazenamento protegido, isolamento por conta e cota de mídia', () => {
  beforeEach(() => {
    resetarEstadoInternoFilaDbParaTeste(true);
  });

  it('isola itens, mídias e políticas por conta e purga contas diferentes sem vazar dados', async () => {
    const blobA = new Blob(['foto-conta-10'], { type: 'image/jpeg' });
    const itemA = criarItem({
      id: 'uuid-a',
      contaId: 10,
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
          fotoPendente: {
            midiaId: 'uuid-a',
            fase: 'SAIDA',
            viagemReferenciaId: 148,
            tipoOperacao: 'ADMINISTRATIVA',
            nomeArquivo: 'saida.jpg',
            mimeType: 'image/jpeg',
            tamanhoBytes: blobA.size,
            chaveIdempotenciaFoto: 'foto-key-1',
            evidenciaIdObtido: null,
            evidenciaExpiraEm: null,
            tentativasReenvioFoto: 0,
          },
        },
      },
    });

    await salvarItemNaFila(itemA, {
      blob: blobA,
      nomeArquivo: 'saida.jpg',
      mimeType: 'image/jpeg',
    });
    await salvarPoliticaSessaoCache(10, 'ADMINISTRATIVA', 148, {
      versao: 2,
      gpsObrigatorio: true,
      deslocamentoId: null,
      saidaFisicaRegistrada: false,
      ordemReferenciaFinal: null,
    });

    // Conta 20 não enxerga nada da conta 10
    expect(await listarItensDaConta(20)).toEqual([]);
    expect(await obterMidiaOffline('uuid-a', 20)).toBeNull();
    expect(await lerPoliticaSessaoCache(20, 'ADMINISTRATIVA', 148)).toBeNull();

    // Ao purgar contas diferentes na entrada da conta 20, resíduos da conta 10 somem
    await purgarContasDiferentes(20);
    expect(await listarItensDaConta(10)).toEqual([]);
    expect(await obterMidiaOffline('uuid-a', 10)).toBeNull();
    expect(await lerPoliticaSessaoCache(10, 'ADMINISTRATIVA', 148)).toBeNull();
  });

  it('bloqueia duplicidade do mesmo marco e aplica cota rígida de 5 fotos / 25 MB', async () => {
    await salvarItemNaFila(
      criarItem({ id: 'u1', contaId: 10, chaveDeduplicacao: 'SAIDA:ADMINISTRATIVA:148' }),
    );
    await expect(
      salvarItemNaFila(
        criarItem({ id: 'u2', contaId: 10, chaveDeduplicacao: 'SAIDA:ADMINISTRATIVA:148' }),
      ),
    ).rejects.toMatchObject({ codigo: 'DUPLICADO' });

    // Respeita limite de 5 fotos
    for (let i = 1; i <= LIMITE_FOTOS_OFFLINE; i += 1) {
      const blob = new Blob([new Uint8Array(1024)], { type: 'image/jpeg' });
      const id = `foto-${i}`;
      await salvarItemNaFila(
        criarItem({
          id,
          contaId: 30,
          chaveDeduplicacao: `SAIDA:ADMINISTRATIVA:${200 + i}`,
          payload: {
            tipo: 'INICIAR_VIAGEM',
            dados: {
              viagem: {
                id: 200 + i,
                tipo_operacao: 'ADMINISTRATIVA',
                solicitacao_id: 600 + i,
                veiculo_id: 3,
                motorista_id: 9,
                status: 'AGENDADA',
              },
              kmInicial: 1000 + i,
              fotoPendente: {
                midiaId: id,
                fase: 'SAIDA',
                viagemReferenciaId: 200 + i,
                tipoOperacao: 'ADMINISTRATIVA',
                nomeArquivo: `foto-${i}.jpg`,
                mimeType: 'image/jpeg',
                tamanhoBytes: blob.size,
                chaveIdempotenciaFoto: `fk-${i}`,
                evidenciaIdObtido: null,
                evidenciaExpiraEm: null,
                tentativasReenvioFoto: 0,
              },
            },
          },
        }),
        { blob, nomeArquivo: `foto-${i}.jpg`, mimeType: 'image/jpeg' },
      );
    }

    const cota = await obterCotaDaConta(30);
    expect(cota.fotos).toBe(LIMITE_FOTOS_OFFLINE);

    // 6ª foto deve ser recusada com LIMITE_MIDIA
    const sexta = new Blob([new Uint8Array(512)], { type: 'image/jpeg' });
    await expect(
      salvarItemNaFila(
        criarItem({
          id: 'foto-6',
          contaId: 30,
          chaveDeduplicacao: 'SAIDA:ADMINISTRATIVA:299',
          payload: {
            tipo: 'INICIAR_VIAGEM',
            dados: {
              viagem: {
                id: 299,
                tipo_operacao: 'ADMINISTRATIVA',
                solicitacao_id: 699,
                veiculo_id: 3,
                motorista_id: 9,
                status: 'AGENDADA',
              },
              kmInicial: 1200,
              fotoPendente: {
                midiaId: 'foto-6',
                fase: 'SAIDA',
                viagemReferenciaId: 299,
                tipoOperacao: 'ADMINISTRATIVA',
                nomeArquivo: 'foto-6.jpg',
                mimeType: 'image/jpeg',
                tamanhoBytes: sexta.size,
                chaveIdempotenciaFoto: 'fk-6',
                evidenciaIdObtido: null,
                evidenciaExpiraEm: null,
                tentativasReenvioFoto: 0,
              },
            },
          },
        }),
        { blob: sexta, nomeArquivo: 'foto-6.jpg', mimeType: 'image/jpeg' },
      ),
    ).rejects.toBeInstanceOf(ErroFilaOffline);

    // Exceder 25 MB também rejeita com LIMITE_MIDIA
    const gigante = new Blob([new Uint8Array(LIMITE_BYTES_MIDIA_OFFLINE + 1)], {
      type: 'image/jpeg',
    });
    await expect(
      salvarItemNaFila(
        criarItem({
          id: 'foto-gigante',
          contaId: 40,
          chaveDeduplicacao: 'SAIDA:ADMINISTRATIVA:301',
          payload: {
            tipo: 'INICIAR_VIAGEM',
            dados: {
              viagem: {
                id: 301,
                tipo_operacao: 'ADMINISTRATIVA',
                solicitacao_id: 701,
                veiculo_id: 3,
                motorista_id: 9,
                status: 'AGENDADA',
              },
              kmInicial: 1500,
              fotoPendente: {
                midiaId: 'foto-gigante',
                fase: 'SAIDA',
                viagemReferenciaId: 301,
                tipoOperacao: 'ADMINISTRATIVA',
                nomeArquivo: 'gigante.jpg',
                mimeType: 'image/jpeg',
                tamanhoBytes: gigante.size,
                chaveIdempotenciaFoto: 'fk-g',
                evidenciaIdObtido: null,
                evidenciaExpiraEm: null,
                tentativasReenvioFoto: 0,
              },
            },
          },
        }),
        { blob: gigante, nomeArquivo: 'gigante.jpg', mimeType: 'image/jpeg' },
      ),
    ).rejects.toMatchObject({ codigo: 'LIMITE_MIDIA' });
  });

  it('limpa itens, mídias e políticas no logout e sinaliza modo degradado quando sem IndexedDB', async () => {
    expect(filaEmModoMemoria()).toBe(true);
    const blob = new Blob(['img'], { type: 'image/jpeg' });
    await salvarItemNaFila(
      criarItem({
        id: 'u-logout',
        contaId: 10,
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
            kmInicial: 100,
            fotoPendente: {
              midiaId: 'u-logout',
              fase: 'SAIDA',
              viagemReferenciaId: 148,
              tipoOperacao: 'ADMINISTRATIVA',
              nomeArquivo: 'img.jpg',
              mimeType: 'image/jpeg',
              tamanhoBytes: blob.size,
              chaveIdempotenciaFoto: 'fk-logout',
              evidenciaIdObtido: null,
              evidenciaExpiraEm: null,
              tentativasReenvioFoto: 0,
            },
          },
        },
      }),
      { blob, nomeArquivo: 'img.jpg', mimeType: 'image/jpeg' },
    );

    await removerItemEMidiaDaFila('u-logout', 'u-logout');
    expect(await listarItensDaConta(10)).toEqual([]);
    expect(await obterMidiaOffline('u-logout', 10)).toBeNull();

    await salvarItemNaFila(criarItem({ id: 'u-clear', contaId: 10 }));
    await limparFilaOffline();
    expect(await listarItensDaConta(10)).toEqual([]);
  });
});
