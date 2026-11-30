import { describe, expect, it, vi } from 'vitest';
import { carregarRecursosOperacionais } from '../config/recursosOperacionais';
import {
  executarRetencaoDadosFase3,
  lerArgumentosRetencaoDados,
} from '../services/retencaoDadosFase3';

describe('Retenção segura de dados geográficos e SVO externo (SCRUM-295)', () => {
  it('interpreta argumentos válidos e rejeita override --dias-gps, política, limite ou motivo inválidos', () => {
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
    });

    expect(() => lerArgumentosRetencaoDados(['--dias-gps=30'])).toThrow(/não permitido/);
    expect(() => lerArgumentosRetencaoDados(['--politica=invalida'])).toThrow(/Política inválida/);
    expect(() => lerArgumentosRetencaoDados(['--motivo=motivo minusculo'])).toThrow(/padrão categorizado/);
    expect(() => lerArgumentosRetencaoDados(['--limite=0'])).toThrow(/--limite/);
  });

  it('bloqueia aplicação sem travas e encaminha intermediários autorizados ao banco', async () => {
    const flagsDesligadas = carregarRecursosOperacionais({}).flags;
    const flagsTodasLigadas = carregarRecursosOperacionais({
      RETENCAO_GPS_INTERMEDIARIOS_ATIVA: 'true',
      RETENCAO_GPS_INTERMEDIARIOS_INVENTARIO_VALIDADO: 'true',
      RETENCAO_GPS_INTERMEDIARIOS_SIMULACAO_VALIDADA: 'true',
      RETENCAO_GPS_INTERMEDIARIOS_AUTORIZADA: 'true',
    }).flags;
    const raw = vi.fn().mockResolvedValue({ rows: [{ tratados: 1 }] });
    const dbMock = { raw } as never;

    for (const politica of ['externa', 'gps_checkpoints', 'gps_intermediarios'] as const) {
      await expect(
        executarRetencaoDadosFase3(
          dbMock,
          { politica, aplicar: true, limite: 10, lotes: 1, motivo: 'RETENCAO_LEGAL_12_MESES', executorId: 1 },
          flagsDesligadas
        )
      ).rejects.toThrow();
    }

    expect(raw).not.toHaveBeenCalled();
    const args = lerArgumentosRetencaoDados(['--politica=gps_intermediarios', '--aplicar', '--executor-id=1']);
    await expect(executarRetencaoDadosFase3(dbMock, args, flagsTodasLigadas))
      .resolves.toMatchObject({ lotes: [{ tratados: 1 }] });
    expect(raw).toHaveBeenCalledWith(expect.stringContaining('retencao_fase3.aplicar'),
      ['gps_intermediarios', 1, 'RETENCAO_GPS_90_DIAS', 100]);
  });

  it('exige executor-id obrigatório ao aplicar retenção de checkpoints GPS', async () => {
    const flagsCheckpoints = carregarRecursosOperacionais({
      RETENCAO_GPS_CHECKPOINTS_ATIVA: 'true',
      RETENCAO_GPS_CHECKPOINTS_INVENTARIO_VALIDADO: 'true',
      RETENCAO_GPS_CHECKPOINTS_SIMULACAO_VALIDADA: 'true',
      RETENCAO_GPS_CHECKPOINTS_AUTORIZADA: 'true',
    }).flags;
    const dbMock = { transaction: vi.fn() } as never;

    await expect(
      executarRetencaoDadosFase3(
        dbMock,
        { politica: 'gps_checkpoints', aplicar: true, limite: 10, lotes: 1, motivo: 'RETENCAO_LEGAL_12_MESES' },
        flagsCheckpoints
      )
    ).rejects.toThrow(/--executor-id/);
  });

  it('distribui a simulação em lotes sem multiplicar o total e informa bloqueios apenas no primeiro lote', async () => {
    const dbMock = {
      raw: vi.fn().mockResolvedValue({
        rows: [{ total: '300', elegiveis: '250', preservacao: '3', revisao: '2', copias: '1' }],
      }),
    } as never;

    const resultado = await executarRetencaoDadosFase3(dbMock, {
      politica: 'externa',
      aplicar: false,
      limite: 100,
      lotes: 10,
      motivo: 'RETENCAO_LEGAL_12_MESES',
    });

    expect(resultado.lotes).toEqual([
      {
        politica: 'externa',
        modo: 'simulacao',
        elegiveis: 100,
        tratados: 0,
        inventariados: 300,
        bloqueadosPreservacao: 3,
        bloqueadosRevisao: 2,
        bloqueadosCopias: 1,
      },
      { politica: 'externa', modo: 'simulacao', elegiveis: 100, tratados: 0 },
      { politica: 'externa', modo: 'simulacao', elegiveis: 50, tratados: 0 },
    ]);
  });

  it('faz inventário e simulação de intermediários com a credencial dedicada', async () => {
    const raw = vi.fn().mockResolvedValue({
      rows: [{ total: '42', elegiveis: '7', preservacao: '2', revisao: '1', copias: '0' }],
    });
    const dbMock = { raw } as never;
    const opcoes = lerArgumentosRetencaoDados(['--politica=gps_intermediarios']);
    const resultado = await executarRetencaoDadosFase3(dbMock, opcoes, undefined, true);
    expect(resultado.lotes).toMatchObject([
      { politica: 'gps_intermediarios', modo: 'simulacao', elegiveis: 7, tratados: 0, inventariados: 42 },
    ]);
    expect(raw).toHaveBeenCalledWith('SELECT * FROM retencao_fase3.simular(?)', ['gps_intermediarios']);
  });
});
