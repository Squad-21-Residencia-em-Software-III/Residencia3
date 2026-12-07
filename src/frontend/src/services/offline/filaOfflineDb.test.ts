import { beforeEach, describe, expect, it } from 'vitest';
import { PERFIS } from '../../types/usuario';
import {
  ErroFilaOffline,
  adquirirLeaseSincronizacao,
  atualizarItemNaFila,
  descartarItemAtomico,
  concluirGravacaoGps,
  reservarGravacaoGps,
  invalidarGravacoesFilaAnteriores,
  lerPoliticaSessaoCache,
  limparFilaOffline,
  listarItensDaConta,
  obterCotaDaConta,
  obterEpocaGravacaoFila,
  obterMidiaOffline,
  purgarContasDiferentes,
  resetarEstadoInternoFilaDbParaTeste,
  salvarItemNaFila,
  salvarPoliticaSessaoCache,
  varrerExpiracaoFilaOffline,
} from './filaOfflineDb';
import {
  LIMITE_FOTOS_OFFLINE,
  TTL_FILA_OFFLINE_MS,
  grupoCausalDaViagem,
  type ItemFilaOffline,
} from './filaOfflineTipos';

function criarItemTeste(overrides: Partial<ItemFilaOffline> = {}): ItemFilaOffline {
  const agora = Date.now();
  return {
    id: overrides.id ?? `item-${Math.random().toString(36).slice(2)}`,
    sequencia: 0,
    contaId: overrides.contaId ?? 10,
    perfil: overrides.perfil ?? PERFIS.MOTORISTA_FROTA,
    geracaoSessao: overrides.geracaoSessao ?? 'g_sessao_1',
    grupoCausal: overrides.grupoCausal ?? grupoCausalDaViagem('ADMINISTRATIVA', 100),
    chaveDeduplicacao: overrides.chaveDeduplicacao ?? `SAIDA:ADMINISTRATIVA:${Math.random()}`,
    tipo: 'INICIAR_VIAGEM',
    resumo: 'Saída da viagem #100',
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
        viagem: {
          id: 100,
          tipo_operacao: 'ADMINISTRATIVA',
          solicitacao_id: 200,
          veiculo_id: 5,
          motorista_id: 10,
          status: 'AGENDADA',
        },
        kmInicial: 15000,
      },
    },
    ...overrides,
  };
}

describe('filaOfflineDb (isolamento, TTL sanitizado, cotas, descarte atômico e lease)', () => {
  beforeEach(() => {
    resetarEstadoInternoFilaDbParaTeste(true);
  });

  it('isola itens e mídias por conta/perfil, marca revalidação em nova geração e limpa no logout', async () => {
    const blobA = new Blob([new Uint8Array(1024)], { type: 'image/jpeg' });
    const itemA = criarItemTeste({
      id: 'item-a',
      contaId: 10,
      perfil: PERFIS.MOTORISTA_FROTA,
      geracaoSessao: 'g_antiga',
      chaveDeduplicacao: 'SAIDA:ADM:10',
      payload: {
        tipo: 'INICIAR_VIAGEM',
        dados: {
          viagem: {
            id: 10,
            tipo_operacao: 'ADMINISTRATIVA',
            solicitacao_id: 10,
            veiculo_id: 1,
            motorista_id: 10,
            status: 'AGENDADA',
          },
          kmInicial: 1000,
          fotoPendente: {
            midiaId: 'item-a',
            fase: 'SAIDA',
            viagemReferenciaId: 10,
            tipoOperacao: 'ADMINISTRATIVA',
            nomeArquivo: 'saida.jpg',
            mimeType: 'image/jpeg',
            tamanhoBytes: blobA.size,
            chaveIdempotenciaFoto: 'chave-foto-a',
            evidenciaIdObtido: null,
            evidenciaExpiraEm: null,
            tentativasReenvioFoto: 0,
          },
        },
      },
    });
    const itemB = criarItemTeste({
      id: 'item-b',
      contaId: 20,
      perfil: PERFIS.MOTORISTA_SVO,
      geracaoSessao: 'g_outra',
      chaveDeduplicacao: 'SAIDA:SVO:20',
    });

    await salvarItemNaFila(itemA, {
      blob: blobA,
      nomeArquivo: 'saida.jpg',
      mimeType: 'image/jpeg',
    });
    await salvarItemNaFila(itemB);

    // Mesma conta 10 mas nova geração de sessão: purga conta 20 e exige revalidação para itemA
    await purgarContasDiferentes(10, PERFIS.MOTORISTA_FROTA, 'g_nova');
    const itens10 = await listarItensDaConta(10, PERFIS.MOTORISTA_FROTA);
    expect(itens10).toHaveLength(1);
    expect(itens10[0]!.requerRevalidacaoSessao).toBe(true);
    expect(await listarItensDaConta(20)).toEqual([]);

    // Filtro por perfil impede vazar entre perfis da mesma conta
    expect(await listarItensDaConta(10, PERFIS.MOTORISTA_SVO)).toEqual([]);

    // Logout limpa tudo da geração
    await limparFilaOffline();
    expect(await listarItensDaConta(10)).toEqual([]);
    expect(await obterMidiaOffline('item-a', 10)).toBeNull();
  });

  it('impede gravação tardia após invalidação de sessão e bloqueia descarte durante SINCRONIZANDO', async () => {
    const epocaAntes = obterEpocaGravacaoFila();
    invalidarGravacoesFilaAnteriores();

    await expect(
      salvarItemNaFila(criarItemTeste({ id: 'tardio' }), undefined, epocaAntes),
    ).rejects.toMatchObject({ codigo: 'OPERACAO_INVALIDADA' });

    const ativo = await salvarItemNaFila(
      criarItemTeste({ id: 'em-envio', status: 'SINCRONIZANDO' }),
    );
    await expect(
      descartarItemAtomico(
        ativo.id,
        {
          contaId: 10,
          perfil: PERFIS.MOTORISTA_FROTA,
          geracaoSessao: ativo.geracaoSessao,
        },
        {
          epoca: obterEpocaGravacaoFila(),
          signal: new AbortController().signal,
          sessaoValida: () => true,
        },
      ),
    ).rejects.toMatchObject({ codigo: 'ITEM_EM_TRANSMISSAO' });
  });

  it.each([false, true])(
    'reserva o antecedente antes de a outra operação gravar e resolve abandono=%s',
    async (abandonada) => {
      const gps = criarItemTeste({
        tipo: 'LOTE_PERCURSO_GPS',
        loteAbertoAte: Date.now() + 30_000,
        payload: {
          tipo: 'LOTE_PERCURSO_GPS',
          dados: {
            lote: {
              operacao: 'ADMINISTRATIVA',
              viagemId: 100,
              chaveLote: 'chave-gps',
              sessao: 'sessao-gps',
              geracao: 'captura',
              amostras: [
                {
                  tipo: 'PONTO',
                  sequencia: 1,
                  coordenadas: { latitude: 1, longitude: 2 },
                  precisaoMetros: 3,
                  capturadoEm: new Date().toISOString(),
                },
              ],
            },
          },
        },
      });
      expect(await reservarGravacaoGps(gps, () => true)).toBe(true);
      const finalizacao = await salvarItemNaFila(criarItemTeste({ tipo: 'FINALIZAR_VIAGEM' }));
      const [reserva] = await listarItensDaConta(gps.contaId);
      expect(reserva).toMatchObject({ id: gps.id, payload: { tipo: 'EXPIRADO_SANITIZADO' } });
      expect(reserva!.sequencia).toBeLessThan(finalizacao.sequencia);

      if (abandonada) await varrerExpiracaoFilaOffline(reserva!.reservaGpsAte);
      const resultado = await concluirGravacaoGps(gps, undefined, () => true, 50);
      const [antecedente] = await listarItensDaConta(gps.contaId);
      expect(antecedente?.sequencia).toBe(reserva!.sequencia);
      if (abandonada) {
        expect(resultado).toBeUndefined();
        expect(antecedente).toMatchObject({
          status: 'REQUER_ATENCAO',
          ultimoErro: { codigo: 'GPS_NAO_PERSISTIDO' },
        });
      } else {
        expect(resultado).toBe('');
        expect(antecedente).toMatchObject({ loteAbertoAte: undefined, payload: gps.payload });
      }
    },
  );

  it('rejeita descarte de geração anterior, cancelado ou com época inválida e preserva o TTL', async () => {
    const item = await salvarItemNaFila(criarItemTeste());
    const controle = {
      epoca: obterEpocaGravacaoFila(),
      signal: new AbortController().signal,
      sessaoValida: () => true,
    };
    expect(
      await descartarItemAtomico(item.id, { ...item, geracaoSessao: 'anterior' }, controle),
    ).toBe(false);
    expect(
      await descartarItemAtomico(item.id, item, { ...controle, signal: AbortSignal.abort() }),
    ).toBe(false);
    invalidarGravacoesFilaAnteriores();
    expect(await descartarItemAtomico(item.id, item, controle)).toBe(false);
    await varrerExpiracaoFilaOffline(item.expiraEm);
    expect(await listarItensDaConta(item.contaId)).toMatchObject([
      { id: item.id, status: 'EXPIRADO' },
    ]);
  });

  it('varre TTL de 24 h em todos os estados, sanitiza dados sensíveis e remove Blobs/políticas vencidos', async () => {
    const agora = Date.now();
    const vencidoEm = agora - 10_000;
    const blob = new Blob([new Uint8Array(512)], { type: 'image/jpeg' });
    await salvarItemNaFila(
      criarItemTeste({
        id: 'vencido-atencao',
        status: 'REQUER_ATENCAO',
        criadoEm: vencidoEm - TTL_FILA_OFFLINE_MS,
        expiraEm: vencidoEm,
        payload: {
          tipo: 'INICIAR_VIAGEM',
          dados: {
            viagem: {
              id: 50,
              tipo_operacao: 'ADMINISTRATIVA',
              solicitacao_id: 50,
              veiculo_id: 1,
              motorista_id: 10,
              status: 'AGENDADA',
            },
            kmInicial: 5000,
            fotoPendente: {
              midiaId: 'vencido-atencao',
              fase: 'SAIDA',
              viagemReferenciaId: 50,
              tipoOperacao: 'ADMINISTRATIVA',
              nomeArquivo: 'foto.jpg',
              mimeType: 'image/jpeg',
              tamanhoBytes: blob.size,
              chaveIdempotenciaFoto: 'foto-vencida',
              evidenciaIdObtido: null,
              evidenciaExpiraEm: null,
              tentativasReenvioFoto: 0,
            },
          },
        },
      }),
      { blob, nomeArquivo: 'foto.jpg', mimeType: 'image/jpeg' },
    );

    await salvarPoliticaSessaoCache(
      10,
      'ADMINISTRATIVA',
      50,
      {
        versao: 1,
        gpsObrigatorio: true,
        deslocamentoId: null,
        saidaFisicaRegistrada: false,
        ordemReferenciaFinal: null,
      },
      { perfil: PERFIS.MOTORISTA_FROTA, geracaoSessao: 'g_1' },
    );

    const res = await varrerExpiracaoFilaOffline(agora + TTL_FILA_OFFLINE_MS + 60_000);
    expect(res.itensExpirados).toBe(1);
    expect(res.midiasRemovidas).toBe(1);
    expect(res.politicasRemovidas).toBe(1);

    const itens = await listarItensDaConta(10);
    expect(itens[0]!.status).toBe('EXPIRADO');
    expect(itens[0]!.payload.tipo).toBe('EXPIRADO_SANITIZADO');
    expect(await obterMidiaOffline('vencido-atencao', 10)).toBeNull();
    expect(
      await lerPoliticaSessaoCache(10, 'ADMINISTRATIVA', 50, agora + TTL_FILA_OFFLINE_MS + 60_000, {
        perfil: PERFIS.MOTORISTA_FROTA,
      }),
    ).toBeNull();
  });

  it('não restaura conteúdo a partir de cópia mantida por uma execução anterior à varredura TTL', async () => {
    const item = await salvarItemNaFila(criarItemTeste());
    await varrerExpiracaoFilaOffline(item.expiraEm);
    expect(await atualizarItemNaFila({ ...item, status: 'SINCRONIZANDO' })).toBe(false);
    expect(await listarItensDaConta(item.contaId)).toMatchObject([
      { status: 'EXPIRADO', payload: { tipo: 'EXPIRADO_SANITIZADO' } },
    ]);
  });

  it('recusa lease em memória e aplica cotas de fotos e duplicidade', async () => {
    await expect(adquirirLeaseSincronizacao('aba-1', 30_000, 1000)).rejects.toThrow('Armazenamento offline');

    const blobPequeno = new Blob([new Uint8Array(1024)], { type: 'image/jpeg' });
    for (let i = 1; i <= LIMITE_FOTOS_OFFLINE; i += 1) {
      await salvarItemNaFila(
        criarItemTeste({
          id: `foto-${i}`,
          chaveDeduplicacao: `SAIDA:ADM:${i}`,
          payload: {
            tipo: 'INICIAR_VIAGEM',
            dados: {
              viagem: {
                id: i,
                tipo_operacao: 'ADMINISTRATIVA',
                solicitacao_id: i,
                veiculo_id: 1,
                motorista_id: 10,
                status: 'AGENDADA',
              },
              kmInicial: 1000 + i,
              fotoPendente: {
                midiaId: `foto-${i}`,
                fase: 'SAIDA',
                viagemReferenciaId: i,
                tipoOperacao: 'ADMINISTRATIVA',
                nomeArquivo: `foto-${i}.jpg`,
                mimeType: 'image/jpeg',
                tamanhoBytes: blobPequeno.size,
                chaveIdempotenciaFoto: `k-${i}`,
                evidenciaIdObtido: null,
                evidenciaExpiraEm: null,
                tentativasReenvioFoto: 0,
              },
            },
          },
        }),
        { blob: blobPequeno, nomeArquivo: `foto-${i}.jpg`, mimeType: 'image/jpeg' },
      );
    }

    const cota = await obterCotaDaConta(10);
    expect(cota.fotos).toBe(LIMITE_FOTOS_OFFLINE);

    await expect(
      salvarItemNaFila(
        criarItemTeste({
          id: 'foto-excesso',
          chaveDeduplicacao: 'SAIDA:ADM:999',
          payload: {
            tipo: 'INICIAR_VIAGEM',
            dados: {
              viagem: {
                id: 999,
                tipo_operacao: 'ADMINISTRATIVA',
                solicitacao_id: 999,
                veiculo_id: 1,
                motorista_id: 10,
                status: 'AGENDADA',
              },
              kmInicial: 9000,
              fotoPendente: {
                midiaId: 'foto-excesso',
                fase: 'SAIDA',
                viagemReferenciaId: 999,
                tipoOperacao: 'ADMINISTRATIVA',
                nomeArquivo: 'foto-excesso.jpg',
                mimeType: 'image/jpeg',
                tamanhoBytes: blobPequeno.size,
                chaveIdempotenciaFoto: 'k-excesso',
                evidenciaIdObtido: null,
                evidenciaExpiraEm: null,
                tentativasReenvioFoto: 0,
              },
            },
          },
        }),
        { blob: blobPequeno, nomeArquivo: 'foto-excesso.jpg', mimeType: 'image/jpeg' },
      ),
    ).rejects.toThrow(ErroFilaOffline);
  });
});
