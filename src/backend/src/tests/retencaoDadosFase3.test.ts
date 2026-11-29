import { describe, expect, it, vi } from 'vitest';
import { carregarRecursosOperacionais } from '../config/recursosOperacionais';
import {
  executarRetencaoDadosFase3,
  lerArgumentosRetencaoDados,
} from '../services/retencaoDadosFase3';

describe('Retenção segura de dados geográficos e SVO externo (SCRUM-295)', () => {
  it('interpreta argumentos válidos e rejeita política, limite ou motivo fora do padrão', () => {
    expect(
      lerArgumentosRetencaoDados([
        '--politica=externa',
        '--aplicar',
        '--limite=50',
        '--lotes=2',
        '--motivo=RETENCAO_AUTORIZADA_2026',
        '--executor-id=1',
      ])
    ).toEqual({
      politica: 'externa',
      aplicar: true,
      limite: 50,
      lotes: 2,
      motivo: 'RETENCAO_AUTORIZADA_2026',
      executorId: 1,
      diasRetencaoGps: 90,
    });

    expect(() => lerArgumentosRetencaoDados(['--politica=invalida'])).toThrow(/Política inválida/);
    expect(() => lerArgumentosRetencaoDados(['--motivo=motivo minusculo'])).toThrow(/padrão categorizado/);
    expect(() => lerArgumentosRetencaoDados(['--limite=0'])).toThrow(/--limite/);
  });

  it('bloqueia --aplicar quando as travas quádruplas de autorização estão desligadas', async () => {
    const flagsDesligadas = carregarRecursosOperacionais({}).flags;
    const dbMock = { transaction: vi.fn() } as never;

    for (const politica of ['externa', 'gps_checkpoints', 'gps_intermediarios'] as const) {
      await expect(
        executarRetencaoDadosFase3(
          dbMock,
          {
            politica,
            aplicar: true,
            limite: 10,
            lotes: 1,
            motivo: 'RETENCAO_LEGAL_12_MESES',
            executorId: 1,
            diasRetencaoGps: 90,
          },
          flagsDesligadas
        )
      ).rejects.toThrow(/bloqueada/);
    }
    expect((dbMock as { transaction: ReturnType<typeof vi.fn> }).transaction).not.toHaveBeenCalled();
  });

  it('permite simulação (dry-run) mesmo com flags de aplicação desligadas sem alterar registros', async () => {
    const flagsDesligadas = carregarRecursosOperacionais({}).flags;
    const trxMock = Object.assign(
      vi.fn((tabela: string) => {
        if (tabela === 'solicitacoes_svo_dados_externos') {
          return {
            where: () => ({
              whereNull: () => ({
                whereNull: () => ({
                  count: async () => [{ total: '2' }],
                }),
              }),
            }),
          };
        }
        return {
          join: () => ({
            select: () => ({
              where: () => ({
                whereIn: () => ({
                  where: () => ({
                    whereNull: () => ({
                      whereNull: () => ({
                        whereNotNull: () => ({
                          whereRaw: () => ({
                            orderBy: () => ({
                              limit: () => ({
                                forUpdate: () => ({
                                  skipLocked: async () => [{ solicitacao_id: 10 }, { solicitacao_id: 11 }],
                                }),
                              }),
                            }),
                          }),
                        }),
                      }),
                    }),
                  }),
                }),
              }),
            }),
          }),
        };
      }),
      {}
    );
    const dbMock = {
      transaction: vi.fn(async (cb: (trx: unknown) => Promise<unknown>) => cb(trxMock)),
    } as never;

    const resultado = await executarRetencaoDadosFase3(
      dbMock,
      {
        politica: 'externa',
        aplicar: false,
        limite: 100,
        lotes: 1,
        motivo: 'RETENCAO_LEGAL_12_MESES',
        diasRetencaoGps: 90,
      },
      flagsDesligadas
    );

    expect(resultado.lotes).toEqual([
      {
        politica: 'externa',
        modo: 'simulacao',
        elegiveis: 2,
        tratados: 0,
        bloqueadosPreservacao: 2,
      },
    ]);
  });
});
