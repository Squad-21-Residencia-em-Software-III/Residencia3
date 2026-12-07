import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PERFIS } from '../constants/perfis';
import { LIMITE_LINHAS_EXPORTACAO } from '../constants/relatorios';
import { gerarPdf } from '../exportadores/pdfExportador';
import { gerarXlsx } from '../exportadores/xlsxExportador';
import { consultarHistoricoGeografico } from '../services/consultaHistoricoGeografico';
import { exportarEvidenciasGeograficas } from '../services/exportacaoHistoricoGeografico';
import {
  codificarCursorHistorico,
  decodificarCursorHistorico,
  referenciaHistoricoSchema,
} from '../validators/historicoGeograficoSchemas';
import { textoDoPdf } from './pdfHelper';

const { trx, registrar } = vi.hoisted(() => ({ trx: {}, registrar: vi.fn() }));
vi.mock('../config/database', () => ({
  db: { transaction: (fn: (conn: unknown) => unknown) => fn(trx) },
}));
vi.mock('../models/auditoriaModel', () => ({
  auditoriaModel: { registrar },
  MODULOS_AUDITORIA: { RELATORIOS: 'RELATORIOS' },
}));
vi.mock('../models/unidadeModel', () => ({ unidadeModel: { estaAssociadoPorNome: vi.fn(async () => true) } }));
vi.mock('../models/classesAcessoModel', async () => {
  const { criarClassesAcessoMockPorMapa } = await import('./helpers/rbacCatalogoTeste.js');
  return {
    classesAcessoModel: criarClassesAcessoMockPorMapa({
      7: 'GESTOR_FROTA',
      8: 'MOTORISTA_FROTA',
      10: 'SOLICITANTE',
      11: 'MOTORISTA_FROTA',
      12: 'MOTORISTA_SVO',
      13: 'INTEGRANTE_SVO',
    }),
  };
});

const adm = { operacao: 'ADMINISTRATIVA' as const, id: 11 };
const svo = { operacao: 'SVO' as const, id: 11 };
const autor = { id: 7, perfil: PERFIS.GESTOR_FROTA };
const ponto = {
  id: 'checkpoint:1',
  tipo: 'CHECKPOINT' as const,
  marco: 'SAIDA' as const,
  origem: 'GPS' as const,
  versaoRoteiro: 2,
  paradaId: 9,
  ordemSvoId: null,
  baixaPrecisao: true,
  ocorridoEm: '2026-11-27T12:00:05Z',
  capturadoEm: '2026-11-27T12:00:00Z',
  recebidoEm: '2026-11-27T12:00:10Z',
  coordenadas: { latitude: -10.123456, longitude: -37.987654 },
  precisaoMetros: 20,
  descricao: '=campo-externo-reservado',
};
const lacuna = {
  id: 'percurso:2',
  tipo: 'LACUNA' as const,
  marco: 'SAIDA' as const,
  origem: 'GPS' as const,
  versaoRoteiro: 2,
  capturadoEm: '2026-11-27T12:05:00Z',
  recebidoEm: '2026-11-27T12:05:05Z',
  lacunaInicioEm: '2026-11-27T12:01:00Z',
  lacunaFimEm: '2026-11-27T12:05:00Z',
  lacunaMotivo: 'SINAL_PERDIDO' as const,
  coordenadas: { latitude: -10.123456, longitude: -37.987654 },
  precisaoMetros: 20,
};

beforeEach(() => registrar.mockReset());

describe('validação estrita e cursor do histórico geográfico', () => {
  it('converte id numérico em string estrita e rejeita formatos ambíguos', () => {
    expect(referenciaHistoricoSchema.parse({ operacao: 'ADMINISTRATIVA', id: '11' })).toEqual(adm);
    for (const id of ['0', '-1', '011', '11.5', '11abc', '', '99999999999', true]) {
      expect(() => referenciaHistoricoSchema.parse({ operacao: 'ADMINISTRATIVA', id })).toThrow();
    }
  });

  it('vincula cursor opaco à operação e ao registro com precisão de microssegundos', () => {
    const cursor = codificarCursorHistorico({
      o: 'ADMINISTRATIVA',
      r: 11,
      t: '2026-11-27T12:00:00.123456Z',
      k: 0,
      i: 42,
    });
    expect(decodificarCursorHistorico(cursor, 'ADMINISTRATIVA', 11)).toEqual({
      v: 1,
      o: 'ADMINISTRATIVA',
      r: 11,
      t: '2026-11-27T12:00:00.123456Z',
      k: 0,
      i: 42,
    });
    expect(() => decodificarCursorHistorico(cursor, 'SVO', 11)).toThrow(/Cursor/);
    expect(() => decodificarCursorHistorico(cursor, 'ADMINISTRATIVA', 12)).toThrow(/Cursor/);
    expect(() => decodificarCursorHistorico('invalido!!!', 'ADMINISTRATIVA', 11)).toThrow(/Cursor/);
  });
});

describe('exportação de histórico geográfico', () => {
  it('segrega operações, preserva 6 casas decimais, neutraliza fórmulas e audita na mesma transação', async () => {
    const ler = vi.fn(async () => ({
      estadoEvidencias: 'DISPONIVEL' as const,
      evidencias: [
        { ...ponto, id: '=SUM(A1:A2)' },
        lacuna,
        { ...ponto, id: 'checkpoint:3', origem: 'DISPENSA' as const },
      ],
    }));
    const resultado = await exportarEvidenciasGeograficas({ operacao: 'ADMINISTRATIVA', id: '11' }, autor, ler);
    expect(ler).toHaveBeenCalledWith(trx, autor, adm, LIMITE_LINHAS_EXPORTACAO + 1);
    const csv = resultado.conteudo.toString('utf8');
    expect(csv).toContain('Parada ID;Ordem SVO ID;Baixa precisão;Ocorrido em (ISO 8601)');
    expect(csv).toContain('-10,123456;-37,987654');
    expect(csv).toContain("'=SUM(A1:A2)");
    expect(csv).not.toContain('campo-externo-reservado');
    const linhasCsv = csv.split('\r\n');
    const linhaPonto = linhasCsv.find((linha) => linha.startsWith("'=SUM(A1:A2);CHECKPOINT;"));
    expect(linhaPonto).toContain(';2;9;;SIM;2026-11-27T12:00:05Z;');
    const linhaLacuna = linhasCsv.find((linha) => linha.startsWith('percurso:2;LACUNA;'));
    expect(linhaLacuna).toContain('2026-11-27T12:01:00Z;2026-11-27T12:05:00Z;SINAL_PERDIDO;;;');
    expect(linhaLacuna).not.toContain('-10,123456');
    const linhaDispensa = linhasCsv.find((linha) => linha.startsWith('checkpoint:3;CHECKPOINT;SAIDA;DISPENSA;'));
    expect(linhaDispensa).toContain(';NAO;2026-11-27T12:00:05Z;');
    expect(linhaDispensa).not.toContain('-10,123456');
    expect(registrar).toHaveBeenCalledOnce();
    expect(registrar).toHaveBeenCalledWith(
      {
        usuario_id: 7,
        modulo: 'RELATORIOS',
        acao: 'EXPORTOU_HISTORICO_GEOGRAFICO operacao=ADMINISTRATIVA registro=11 linhas=3',
      },
      trx,
    );
    await expect(exportarEvidenciasGeograficas(svo, autor, ler)).rejects.toMatchObject({ statusCode: 403 });
    expect(ler).toHaveBeenCalledOnce();
  });

  it('bloqueia exportação quando o estado não é DISPONIVEL (retenção/indisponível/sem dados) sem auditar', async () => {
    await expect(
      exportarEvidenciasGeograficas(adm, autor, async () => ({
        estadoEvidencias: 'DESCARTADO',
        evidencias: [ponto],
      })),
    ).rejects.toMatchObject({ statusCode: 410, codigo: 'HISTORICO_EVIDENCIAS_DESCARTADAS' });

    await expect(
      exportarEvidenciasGeograficas(adm, autor, async () => ({
        estadoEvidencias: 'INDISPONIVEL',
        evidencias: [ponto],
      })),
    ).rejects.toMatchObject({ statusCode: 503, codigo: 'HISTORICO_EVIDENCIAS_INDISPONIVEIS' });

    await expect(
      exportarEvidenciasGeograficas(adm, autor, async () => ({
        estadoEvidencias: 'SEM_DADOS',
        evidencias: [],
      })),
    ).rejects.toMatchObject({ statusCode: 409, codigo: 'HISTORICO_SEM_EVIDENCIAS' });

    expect(registrar).not.toHaveBeenCalled();
  });

  it('rejeita registros revogados e perfis sem permissão de exportação', async () => {
    const ler = vi.fn(async () => undefined);
    await expect(exportarEvidenciasGeograficas(adm, autor, ler)).rejects.toMatchObject({ statusCode: 404 });
    for (const [idTeste, perfil] of [
      [10, PERFIS.SOLICITANTE],
      [11, PERFIS.MOTORISTA_FROTA],
      [12, PERFIS.MOTORISTA_SVO],
      [13, PERFIS.INTEGRANTE_SVO],
    ] as const) {
      await expect(
        exportarEvidenciasGeograficas(adm, { id: idTeste, perfil }, ler),
      ).rejects.toMatchObject({ statusCode: 403 });
    }
    expect(ler).toHaveBeenCalledOnce();
    expect(registrar).not.toHaveBeenCalled();
  });

  it('limita o conjunto sem truncamento silencioso, trata dado interno inválido como 500 e exige auditoria atômica', async () => {
    await expect(
      exportarEvidenciasGeograficas(adm, autor, async () => ({
        estadoEvidencias: 'DISPONIVEL',
        evidencias: Array.from({ length: LIMITE_LINHAS_EXPORTACAO + 1 }, () => ponto),
      })),
    ).rejects.toMatchObject({ statusCode: 422 });

    await expect(
      exportarEvidenciasGeograficas(adm, autor, async () => ({
        estadoEvidencias: 'DISPONIVEL',
        evidencias: [{ ...ponto, coordenadas: { latitude: 999, longitude: 0 } }],
      })),
    ).rejects.toMatchObject({ statusCode: 500, codigo: 'HISTORICO_DADOS_INCONSISTENTES' });

    expect(registrar).not.toHaveBeenCalled();
    registrar.mockRejectedValueOnce(new Error('falha sintética'));
    await expect(
      exportarEvidenciasGeograficas(adm, autor, async () => ({
        estadoEvidencias: 'DISPONIVEL',
        evidencias: [ponto],
      })),
    ).rejects.toThrow('falha sintética');
  });

  it('aplica casasDecimais=6 também nos exportadores PDF e XLSX', () => {
    const tabela = {
      titulo: 'Coordenadas',
      colunas: [{ chave: 'lat', titulo: 'Latitude', tipo: 'decimal' as const, casasDecimais: 6 as const }],
      linhas: [{ lat: -10.123456 }],
    };
    expect(textoDoPdf(gerarPdf(tabela))).toContain('-10,123456');
    const xlsx = gerarXlsx(tabela);
    expect(xlsx.subarray(0, 2).toString()).toBe('PK');
  });
});

describe('consulta de histórico geográfico', () => {
  it('projeta histórico paginado, mantém evidência descartada fora da resposta e converte anomalia interna em 500', async () => {
    const motorista = { id: 8, perfil: PERFIS.MOTORISTA_FROTA };
    const ler = vi.fn(async () => ({
      roteiroOriginal: {
        versao: 1,
        metodo: 'HAVERSINE_APROXIMADO' as const,
        distanciaMetros: 2500,
        geometriaPlanejada: 'incoerente',
        pontos: [
          { tipo: 'ORIGEM' as const, ordem: null, endereco: 'Sede', coordenadas: { latitude: -10.9, longitude: -37.05 } },
        ],
      },
      alteracoes: [],
      versaoUtilizada: 1,
      estadoEvidencias: 'DESCARTADO' as const,
      evidencias: [ponto],
      proximoCursor: 'abc',
      dadoReservado: ponto.descricao,
    }));
    const resultado = await consultarHistoricoGeografico(
      { operacao: 'ADMINISTRATIVA', id: '11' },
      motorista,
      ler,
    );
    expect(ler).toHaveBeenCalledWith(trx, motorista, { ...adm, limite: 20 });
    expect(resultado).toMatchObject({
      ...adm,
      evidencias: [],
      segmentos: [],
      proximoCursor: null,
      roteiroOriginal: { geometriaPlanejada: null, origemDados: 'PLANEJAMENTO' },
    });
    expect(resultado).not.toHaveProperty('dadoReservado');

    await expect(consultarHistoricoGeografico(svo, motorista, ler)).rejects.toMatchObject({ statusCode: 403 });
    expect(ler).toHaveBeenCalledOnce();

    // Dado corrompido retornado pelo leitor interno não vira 400 com detalhes de schema.
    await expect(
      consultarHistoricoGeografico(adm, motorista, async () => ({
        roteiroOriginal: null,
        alteracoes: [],
        versaoUtilizada: null,
        estadoEvidencias: 'DISPONIVEL',
        evidencias: [{ ...ponto, capturadoEm: 'sem-offset' }],
        proximoCursor: null,
      })),
    ).rejects.toMatchObject({ statusCode: 500, codigo: 'HISTORICO_DADOS_INCONSISTENTES' });
  });
});
