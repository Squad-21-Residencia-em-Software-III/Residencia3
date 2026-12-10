import { z } from 'zod';
import type { Perfil } from '../constants/perfis';
import { AppError } from '../errors/AppError';
import { MOTIVOS_LACUNA_GPS } from './capturaPeriodicaGpsSchemas';
import { coordenadasSchema } from './mapasSchemas';
import { tipoOperacaoSchema, type TipoOperacao } from './viagemSchemas';

const MAX_INT4 = 2_147_483_647;

const inteiroPositivoEstrito = z.union([
  z.number().int().positive().max(MAX_INT4),
  z
    .string()
    .regex(/^[1-9]\d{0,9}$/, 'Identificador inválido.')
    .transform(Number)
    .pipe(z.number().int().positive().max(MAX_INT4)),
]);

const limiteHistoricoSchema = z.union([
  z.number().int().min(1).max(100),
  z
    .string()
    .regex(/^[1-9]\d{0,2}$/, 'Limite inválido.')
    .transform(Number)
    .pipe(z.number().int().min(1).max(100)),
]);

export const cursorHistoricoSchema = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9_-]+$/, 'Cursor inválido.');

const operacaoBase = {
  operacao: tipoOperacaoSchema,
  id: inteiroPositivoEstrito,
};

export const referenciaHistoricoSchema = z.strictObject(operacaoBase);
export type ReferenciaHistorico = z.infer<typeof referenciaHistoricoSchema>;
export type AutorHistorico = { id: number; perfil: Perfil };

export const queryHistoricoSchema = z.strictObject({
  cursor: cursorHistoricoSchema.optional(),
  limite: limiteHistoricoSchema.default(20),
});

export const consultaHistoricoSchema = z.strictObject({
  ...operacaoBase,
  cursor: cursorHistoricoSchema.optional(),
  limite: limiteHistoricoSchema.default(20),
});
export type ConsultaHistorico = z.infer<typeof consultaHistoricoSchema>;

const cursorPayloadSchema = z.strictObject({
  v: z.literal(1),
  o: tipoOperacaoSchema,
  r: z.number().int().positive().max(MAX_INT4),
  t: z.iso.datetime({ offset: true }),
  k: z.union([z.literal(0), z.literal(1)]),
  i: z.number().int().positive(),
});

export type CursorHistoricoPayload = z.infer<typeof cursorPayloadSchema>;

export function codificarCursorHistorico(payload: Omit<CursorHistoricoPayload, 'v'>): string {
  const validado = cursorPayloadSchema.parse({ v: 1, ...payload });
  return Buffer.from(JSON.stringify(validado), 'utf8').toString('base64url');
}

export function decodificarCursorHistorico(
  cursor: string,
  operacaoEsperada: TipoOperacao,
  registroEsperado: number,
): CursorHistoricoPayload {
  const invalido = () =>
    new AppError('Cursor de paginação inválido para esta operação.', 400, 'HISTORICO_CURSOR_INVALIDO');
  if (!cursorHistoricoSchema.safeParse(cursor).success) throw invalido();
  let bruto: unknown;
  try {
    bruto = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw invalido();
  }
  const analisado = cursorPayloadSchema.safeParse(bruto);
  if (!analisado.success) throw invalido();
  if (analisado.data.o !== operacaoEsperada || analisado.data.r !== registroEsperado) {
    throw invalido();
  }
  return analisado.data;
}

export const estadoEvidenciasSchema = z.enum(['DISPONIVEL', 'SEM_DADOS', 'INDISPONIVEL', 'DESCARTADO']);
export type EstadoEvidenciasHistorico = z.infer<typeof estadoEvidenciasSchema>;

export const origemCheckpointHistoricoSchema = z.enum([
  'GPS',
  'DISPENSA',
  'REGISTRO_ADMINISTRATIVO',
  'EMERGENCIA',
]);

export const pontoSnapshotHistoricoSchema = z.object({
  tipo: z.enum(['ORIGEM', 'PARADA', 'COLETA', 'ENTREGA', 'DESTINO']),
  ordem: z.number().int().positive().nullable().default(null),
  endereco: z.string().min(1).max(255),
  coordenadas: coordenadasSchema.nullable(),
  estado: z.enum(['PENDENTE', 'REALIZADA', 'NAO_REALIZADA']).nullable().optional(),
  realizadaEm: z.iso.datetime({ offset: true }).nullable().optional(),
  paradaId: z.number().int().positive().nullable().optional(),
  ordemSvoId: z.number().int().positive().nullable().optional(),
  estadoLocal: z.enum(['DISPONIVEL', 'DESCARTADO_RETENCAO']).optional(),
});

export const evidenciaGeograficaSchema = z
  .object({
    id: z.string().min(1).max(64),
    tipo: z.enum(['CHECKPOINT', 'PONTO_PERIODICO', 'LACUNA']),
    marco: z.enum(['SAIDA', 'PARADA', 'CHEGADA', 'ENTREGA', 'FINAL']).nullable(),
    origem: origemCheckpointHistoricoSchema.nullable().default(null),
    versaoRoteiro: z.number().int().positive().nullable().default(null),
    paradaId: z.number().int().positive().nullable().default(null),
    ordemSvoId: z.number().int().positive().nullable().default(null),
    baixaPrecisao: z.boolean().default(false),
    ocorridoEm: z.iso.datetime({ offset: true }).nullable().default(null),
    capturadoEm: z.iso.datetime({ offset: true }).nullable(),
    recebidoEm: z.iso.datetime({ offset: true }).nullable(),
    lacunaInicioEm: z.iso.datetime({ offset: true }).nullable().default(null),
    lacunaFimEm: z.iso.datetime({ offset: true }).nullable().default(null),
    lacunaMotivo: z.enum(MOTIVOS_LACUNA_GPS).nullable().default(null),
    coordenadas: coordenadasSchema.nullable(),
    precisaoMetros: z.number().finite().nonnegative().nullable(),
  })
  .transform((ponto) => {
    if (ponto.tipo === 'LACUNA') {
      return {
        ...ponto,
        marco: null,
        origem: null,
        versaoRoteiro: null,
        paradaId: null,
        ordemSvoId: null,
        baixaPrecisao: false,
        ocorridoEm: null,
        coordenadas: null,
        precisaoMetros: null,
      };
    }
    if (ponto.tipo === 'CHECKPOINT' && ponto.origem !== null && ponto.origem !== 'GPS') {
      return {
        ...ponto,
        coordenadas: null,
        precisaoMetros: null,
        baixaPrecisao: false,
        lacunaInicioEm: null,
        lacunaFimEm: null,
        lacunaMotivo: null,
      };
    }
    return {
      ...ponto,
      lacunaInicioEm: null,
      lacunaFimEm: null,
      lacunaMotivo: null,
    };
  });

export type EvidenciaGeografica = z.infer<typeof evidenciaGeograficaSchema>;

export const revisaoHistoricoSchema = z
  .object({
    versao: z.number().int().nonnegative(),
    origemDados: z.literal('PLANEJAMENTO').default('PLANEJAMENTO'),
    metodo: z.enum(['OSRM', 'HAVERSINE_APROXIMADO', 'INDISPONIVEL']),
    distanciaMetros: z.number().int().nonnegative().nullable(),
    geometriaPlanejada: z.string().nullable(),
    retornarOrigem: z.boolean().optional(),
    pontos: z.array(pontoSnapshotHistoricoSchema).default([]),
  })
  .transform((dado) => (dado.metodo === 'OSRM' ? dado : { ...dado, geometriaPlanejada: null }));

export const segmentoHistoricoSchema = z.discriminatedUnion('classificacao', [
  z.object({
    classificacao: z.literal('LIGACAO_VISUAL'),
    provaDePresenca: z.literal(false),
    inicioEm: z.iso.datetime({ offset: true }),
    fimEm: z.iso.datetime({ offset: true }),
    origem: coordenadasSchema,
    destino: coordenadasSchema,
  }),
  z.object({
    classificacao: z.literal('LACUNA'),
    provaDePresenca: z.literal(false),
    motivo: z.enum([...MOTIVOS_LACUNA_GPS, 'INTERVALO_EXCEDIDO', 'CONTINUIDADE_INDETERMINADA']),
    inicioEm: z.iso.datetime({ offset: true }),
    fimEm: z.iso.datetime({ offset: true }),
  }),
  z.object({
    classificacao: z.literal('ESTIMADO'),
    provaDePresenca: z.literal(false),
    metodologia: z.literal('RECONSTRUCAO_APROXIMADA_NAO_PROBATORIA'),
    inicioEm: z.iso.datetime({ offset: true }),
    fimEm: z.iso.datetime({ offset: true }),
    origem: coordenadasSchema,
    destino: coordenadasSchema,
  }),
]);

export const estadoRetencaoHistoricoSchema = z.object({
  checkpoints: z.enum(['DISPONIVEL', 'NAO_REGISTRADO', 'DESCARTADO_RETENCAO']),
  pontosIntermediarios: z.enum(['DISPONIVEL', 'NAO_REGISTRADO', 'DESCARTADO_RETENCAO']),
  permiteEstimativaDeLacuna: z.boolean(),
  descartadoEm: z.iso.datetime({ offset: true }).nullable(),
});

export const execucaoEtapaHistoricoSchema = z.object({
  tipo: z.enum(['PARADA', 'COLETA', 'ENTREGA']),
  paradaId: z.number().int().positive().nullable().optional(),
  ordemSvoId: z.number().int().positive().nullable().optional(),
  estadoOperacional: z.enum(['PENDENTE', 'REALIZADA', 'NAO_REALIZADA']),
  realizadaEm: z.iso.datetime({ offset: true }).nullable(),
  versaoExecucao: z.number().int().positive().nullable(),
  vinculoExecucao: z.enum(['CHECKPOINT', 'SNAPSHOT', 'INDETERMINADO', 'NAO_APLICAVEL']),
  estadoLocal: z.enum(['DISPONIVEL', 'DESCARTADO_RETENCAO']).optional(),
});

export type ExecucaoEtapaHistorico = z.infer<typeof execucaoEtapaHistoricoSchema>;

const reconstrucaoRodoviariaSchema = z.object({
  estado: z.enum(['DESATIVADO', 'RETENCAO', 'CONTINUIDADE_INDETERMINADA', 'SEM_EVIDENCIAS', 'SEM_CORRESPONDENCIA', 'PARCIAL', 'DISPONIVEL'])
    .default('DESATIVADO'),
  trechos: z.array(z.object({
    id: z.string().min(1).max(96),
    classificacao: z.enum(['RECONSTRUIDO', 'ESTIMADO']),
    origemEstimativa: z.enum(['AMOSTRAS_DENSAS', 'EVIDENCIAS_ESPARSAS', 'LACUNA']),
    metodo: z.enum(['OSRM_MATCH', 'OSRM_ROUTE']),
    inicioEm: z.iso.datetime({ offset: true }),
    fimEm: z.iso.datetime({ offset: true }),
    distanciaMetros: z.number().int().nonnegative(),
    confianca: z.number().min(0).max(1).nullable(),
    geometria: z.string().min(4).max(256 * 1024),
  })).max(100).default([]),
});

export const detalheHistoricoSchema = z
  .object({
    deslocamentoId: z.number().int().positive().nullable().optional(),
    roteiroOriginal: revisaoHistoricoSchema.nullable(),
    alteracoes: z.array(revisaoHistoricoSchema),
    versaoUtilizada: z.number().int().nonnegative().nullable(),
    execucaoEtapas: z.array(execucaoEtapaHistoricoSchema).optional(),
    estadoEvidencias: estadoEvidenciasSchema,
    estadoRetencao: estadoRetencaoHistoricoSchema.optional(),
    evidencias: z.array(evidenciaGeograficaSchema).max(100),
    segmentos: z.array(segmentoHistoricoSchema).default([]),
    reconstrucaoRodoviaria: reconstrucaoRodoviariaSchema.default({ estado: 'DESATIVADO', trechos: [] }),
    proximoCursor: cursorHistoricoSchema.nullable(),
  })
  .transform((dado) =>
    dado.estadoEvidencias === 'DISPONIVEL'
      ? dado
      : { ...dado, evidencias: [], segmentos: [], reconstrucaoRodoviaria: { estado: 'SEM_EVIDENCIAS', trechos: [] }, proximoCursor: null },
  );

export type DetalheHistorico = z.infer<typeof detalheHistoricoSchema>;
