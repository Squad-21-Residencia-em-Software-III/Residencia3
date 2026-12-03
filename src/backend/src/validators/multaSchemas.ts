import { z } from 'zod';
import { ORIGENS_EVIDENCIA } from '../services/sugestaoMotoristaMulta';
import { dataCivilInfracao } from '../utils/dataMulta';
import { STATUS_PAGAMENTO_MULTA } from '../models/multaModel';
import {
  FONTES_CONFERENCIA_MANUAL,
  ORDENACOES_MULTAS,
  ORIGENS_VERIFICACAO,
  RESULTADOS_CONFERENCIA,
  RESULTADOS_LOCALIZADOS,
  SITUACOES_FONTE,
  SITUACOES_VENCIMENTO,
  SITUACOES_VERIFICACAO,
  contemDocumentoPessoal,
} from '../constants/conferenciaMulta';

export const VALOR_MAXIMO_MULTA = 99999999.99; // DECIMAL(10, 2) no PostgreSQL
export const INTEIRO_MAXIMO_MULTA = 2147483647; // INTEGER no PostgreSQL

function ehDataCivilValida(valor: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(valor);
  if (!match) return false;
  const ano = Number(match[1]);
  const mes = Number(match[2]);
  const dia = Number(match[3]);
  const d = new Date(valor + 'T00:00:00Z');
  return (
    ano > 0 && d.getUTCFullYear() === ano &&
    d.getUTCMonth() === mes - 1 &&
    d.getUTCDate() === dia
  );
}

function ehDataOuTimestampValido(valor: string): boolean {
  const limpo = valor.trim();
  if (ehDataCivilValida(limpo)) return true;
  const matchIso = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})?$/.exec(limpo);
  if (!matchIso) return false;
  if (!ehDataCivilValida(matchIso[1]!)) return false;
  const hora = Number(matchIso[2]);
  const min = Number(matchIso[3]);
  const seg = Number(matchIso[4] ?? '0');
  if (hora > 23 || min > 59 || seg > 59) return false;
  return Number.isFinite(Date.parse(matchIso[5] ? limpo : limpo + 'Z'));
}

function temAteDuasCasasDecimais(valor: number): boolean {
  return Number(valor.toFixed(2)) === valor;
}

const textoPostgres = z.string().refine((valor) => !valor.includes('\0'), 'O texto contém um caractere inválido');

export function normalizarIdentificacaoMulta(valor: string): string {
  const espacos = ' \t\n\r\f\v';
  let inicio = 0;
  let fim = valor.length;
  while (inicio < fim && espacos.includes(valor[inicio]!)) inicio++;
  while (fim > inicio && espacos.includes(valor[fim - 1]!)) fim--;
  return valor.slice(inicio, fim);
}

const baseMultaSchema = z.object({
  veiculo_id: z
    .number({ error: 'O veículo é obrigatório' })
    .int('O veículo deve possuir um identificador válido')
    .positive('O veículo deve possuir um identificador válido')
    .max(INTEIRO_MAXIMO_MULTA),

  motorista_id: z
    .number()
    .int('O motorista deve possuir um identificador válido')
    .positive('O motorista deve possuir um identificador válido')
    .max(INTEIRO_MAXIMO_MULTA)
    .nullable()
    .optional(),

  data_infracao: z
    .string({ error: 'A data da infração é obrigatória' })
    .trim()
    .min(1, 'A data da infração é obrigatória')
    .refine(ehDataOuTimestampValido, {
      message: 'A data da infração deve ser uma data ou timestamp ISO válido',
    }),

  valor: z
    .number({ error: 'O valor da multa é obrigatório' })
    .refine(Number.isFinite, { message: 'O valor da multa deve ser finito' })
    .positive('O valor da multa deve ser maior que zero')
    .max(VALOR_MAXIMO_MULTA, `O valor da multa não pode ultrapassar ${VALOR_MAXIMO_MULTA}`)
    .refine(temAteDuasCasasDecimais, {
      message: 'O valor da multa deve ter no máximo duas casas decimais',
    }),

  descricao: textoPostgres.transform((valor) => valor.trim()).optional().nullable(),

  pontos: z
    .number({ error: 'A pontuação é obrigatória' })
    .int('A pontuação deve ser um número inteiro')
    .nonnegative('A pontuação não pode ser negativa')
    .max(INTEIRO_MAXIMO_MULTA),

  status_pagamento: z
    .enum(STATUS_PAGAMENTO_MULTA, {
      error: `Status de pagamento inválido. Aceitos: ${STATUS_PAGAMENTO_MULTA.join(', ')}`,
    })
    .optional(),

  data_vencimento: z
    .string()
    .trim()
    .refine((v) => v === '' || ehDataCivilValida(v), {
      message: 'A data de vencimento deve estar no formato válido YYYY-MM-DD',
    })
    .transform((v) => (v === '' ? null : v))
    .optional()
    .nullable(),

  // Preserva zeros a esquerda e formato original do orgao (nunca converte para numero)
  id_infracao: textoPostgres
    .transform(normalizarIdentificacaoMulta)
    .refine((valor) => Array.from(valor).length <= 255, 'O identificador do auto de infração deve ter no máximo 255 caracteres')
    .transform((v) => (v === '' ? null : v))
    .optional()
    .nullable(),

  orgao_autuador: textoPostgres
    .transform(normalizarIdentificacaoMulta)
    .refine((valor) => Array.from(valor).length <= 255, 'O órgão autuador deve ter no máximo 255 caracteres')
    .transform((v) => (v === '' ? null : v))
    .optional()
    .nullable(),
});

/** Justificativa da decisão de vínculo (texto livre, até 500 caracteres, sem dados de terceiros). */
const motivoVinculoSchema = z
  .string()
  .trim()
  .max(500, 'O motivo deve ter no máximo 500 caracteres')
  .nullable()
  .optional();

const origemEvidenciaSchema = z.enum(ORIGENS_EVIDENCIA, {
  error: `Origem da evidência inválida. Aceitas: ${ORIGENS_EVIDENCIA.join(', ')}`,
});

/** Evidência que sustenta o vínculo: registro do sistema (origem + id) ou decisão manual. */
const evidenciaVinculoSchema = z.object({
  origem_evidencia: origemEvidenciaSchema,
  evidencia_id: z.number().int().positive().max(INTEIRO_MAXIMO_MULTA).nullable().optional(),
  motivo: motivoVinculoSchema,
}).strict();

type EvidenciaVinculoEntrada = z.infer<typeof evidenciaVinculoSchema>;

/** Registro do sistema exige o id; decisão manual não tem id de registro. */
interface ContextoValidacao {
  addIssue: (problema: { code: 'custom'; path: (string | number)[]; message: string }) => void;
}

function validarEvidencia(
  dados: EvidenciaVinculoEntrada,
  ctx: ContextoValidacao,
  caminho: (string | number)[] = []
): void {
  const temId = dados.evidencia_id != null;
  if (dados.origem_evidencia === 'MANUAL' && temId) {
    ctx.addIssue({
      code: 'custom',
      path: [...caminho, 'evidencia_id'],
      message: 'Decisão manual não possui registro de evidência',
    });
  }
  if (dados.origem_evidencia !== 'MANUAL' && !temId) {
    ctx.addIssue({
      code: 'custom',
      path: [...caminho, 'evidencia_id'],
      message: 'Informe o registro (viagem ou ordem) que sustenta o vínculo',
    });
  }
}

export const criarMultaSchema = baseMultaSchema.extend({ vinculo: evidenciaVinculoSchema.optional() }).strict().superRefine((dados, ctx) => {
  if (dados.motorista_id != null && !dados.vinculo) {
    ctx.addIssue({ code: 'custom', path: ['vinculo'], message: 'Informe a origem da evidência para vincular o motorista' });
  }
  if (dados.vinculo) {
    validarEvidencia(dados.vinculo, ctx, ['vinculo']);
    if (dados.motorista_id == null && dados.vinculo.origem_evidencia !== 'MANUAL') {
      ctx.addIssue({ code: 'custom', path: ['vinculo'], message: 'Sem motorista, a decisão é manual' });
    }
  }
  if (dados.data_vencimento && dados.data_vencimento < dataCivilInfracao(dados.data_infracao)) {
    ctx.addIssue({
      code: 'custom',
      path: ['data_vencimento'],
      message: 'A data de vencimento não pode ser anterior à data da infração',
    });
  }
});

export const atualizarMultaSchema = baseMultaSchema
  .partial()
  .strict()
  .refine((dados) => Object.values(dados).some((valor) => valor !== undefined), {
    message: 'Ao menos um campo deve ser informado para atualização',
  })
  .superRefine((dados, ctx) => {
    if (
      dados.data_infracao &&
      dados.data_vencimento &&
      dados.data_vencimento < dataCivilInfracao(dados.data_infracao)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['data_vencimento'],
        message: 'A data de vencimento não pode ser anterior à data da infração',
      });
    }
  });

export const consultaCandidatosSchema = z.object({
  veiculo_id: z.coerce.number().int().positive().max(INTEIRO_MAXIMO_MULTA),
  data_infracao: baseMultaSchema.shape.data_infracao,
}).strict();

/**
 * Decisão de vínculo. `motorista_id: null` remove o vínculo ou mantém a multa sem condutor
 * (sempre decisão manual, com motivo). `versao_vinculo` é a versão que o gestor viu na tela.
 */
export const decidirVinculoSchema = evidenciaVinculoSchema
  .extend({
    motorista_id: z
      .number({ error: 'Informe o motorista ou null para manter/deixar sem vínculo' })
      .int('O motorista deve possuir um identificador válido')
      .positive('O motorista deve possuir um identificador válido')
      .nullable(),
    versao_vinculo: z
      .number({ error: 'Informe a versão da decisão exibida na tela' })
      .int()
      .positive(),
  })
  .strict()
  .superRefine((dados, ctx) => {
    if (dados.motorista_id === null && dados.origem_evidencia !== 'MANUAL') {
      ctx.addIssue({
        code: 'custom',
        path: ['origem_evidencia'],
        message: 'Sem motorista, a decisão é manual',
      });
    }
    validarEvidencia(dados, ctx);
  });

// --- Acompanhamento e conferência por órgão -------------------------------------------------

/** Parâmetro de consulta vazio (`?status=`) equivale a filtro ausente. */
const parametroOpcional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((valor) => (valor === '' ? undefined : valor), schema.optional());

const dataCivilFiltro = z.string().trim().refine(ehDataCivilValida, 'Use uma data válida no formato YYYY-MM-DD');

/**
 * Filtros opcionais de GET /multas e GET /multas/resumo. Sem filtros, a listagem é a mesma de antes
 * (mais recentes primeiro, limitada a 200). Datas são dias civis de America/Sao_Paulo, inclusivos.
 */
export const filtrosMultasSchema = z
  .object({
    busca: parametroOpcional(z.string().trim().max(120)),
    pagina: parametroOpcional(z.coerce.number().int().min(1).max(10000)),
    status_pagamento: parametroOpcional(z.enum(STATUS_PAGAMENTO_MULTA, {
      error: `Status de pagamento inválido. Aceitos: ${STATUS_PAGAMENTO_MULTA.join(', ')}`,
    })),
    situacao_vencimento: parametroOpcional(z.enum(SITUACOES_VENCIMENTO, {
      error: `Situação de vencimento inválida. Aceitas: ${SITUACOES_VENCIMENTO.join(', ')}`,
    })),
    situacao_verificacao: parametroOpcional(z.enum(SITUACOES_VERIFICACAO, {
      error: `Situação de verificação inválida. Aceitas: ${SITUACOES_VERIFICACAO.join(', ')}`,
    })),
    origem_verificacao: parametroOpcional(z.enum(ORIGENS_VERIFICACAO, {
      error: `Origem inválida. Aceitas: ${ORIGENS_VERIFICACAO.join(', ')}`,
    })),
    de: parametroOpcional(dataCivilFiltro),
    ate: parametroOpcional(dataCivilFiltro),
    ordenar: parametroOpcional(z.enum(ORDENACOES_MULTAS, {
      error: `Ordenação inválida. Aceitas: ${ORDENACOES_MULTAS.join(', ')}`,
    })),
  })
  .strict()
  .refine((f) => !f.de || !f.ate || f.de <= f.ate, {
    path: ['ate'],
    message: 'A data final não pode ser anterior à data inicial',
  });

const textoConferencia = (maximo: number, rotulo: string) =>
  textoPostgres
    .transform((valor) => valor.trim())
    .refine((valor) => Array.from(valor).length <= maximo, `${rotulo} deve ter no máximo ${maximo} caracteres`)
    .refine((valor) => !contemDocumentoPessoal(valor), `${rotulo} não pode conter CPF, CNH ou Renavam`)
    .transform((valor) => (valor === '' ? null : valor))
    .nullable()
    .optional();

/**
 * Conferência manual em fonte autorizada. `versao_identificacao` é a versão dos identificadores
 * exibida na tela: se outro gestor alterar órgão, auto ou veículo antes, a API responde 409.
 */
export const registrarConferenciaSchema = z
  .object({
    chave_idempotencia: z.uuid({ error: 'Informe uma chave de idempotência válida' }).transform((valor) => valor.toLowerCase()),
    fonte: z.enum(FONTES_CONFERENCIA_MANUAL, {
      error: `Fonte não habilitada para conferência manual. Aceitas: ${FONTES_CONFERENCIA_MANUAL.join(', ')}`,
    }),
    resultado: z.enum(RESULTADOS_CONFERENCIA, {
      error: `Resultado inválido. Aceitos: ${RESULTADOS_CONFERENCIA.join(', ')}`,
    }),
    situacao_fonte: z
      .enum(SITUACOES_FONTE, { error: `Situação na fonte inválida. Aceitas: ${SITUACOES_FONTE.join(', ')}` })
      .nullable()
      .optional(),
    consultado_em: z
      .string({ error: 'Informe a data e a hora da consulta' })
      .trim()
      .refine((valor) => valor.includes('T') && ehDataOuTimestampValido(valor), {
        message: 'A data da consulta deve ser data e hora ISO válidas',
      }),
    referencia: textoConferencia(120, 'A referência'),
    observacao: textoConferencia(500, 'A observação'),
    versao_identificacao: z
      .number({ error: 'Informe a versão da identificação exibida na tela' })
      .int()
      .positive()
      .max(INTEIRO_MAXIMO_MULTA),
  })
  .strict()
  .superRefine((dados, ctx) => {
    const localizado = RESULTADOS_LOCALIZADOS.includes(dados.resultado);
    if (localizado && !dados.situacao_fonte) {
      ctx.addIssue({ code: 'custom', path: ['situacao_fonte'], message: 'Informe a situação exibida pela fonte' });
    }
    if (!localizado && dados.situacao_fonte) {
      ctx.addIssue({
        code: 'custom',
        path: ['situacao_fonte'],
        message: 'Sem registro localizado na fonte não há situação a informar',
      });
    }
    if (dados.resultado === 'DIVERGENTE' && !dados.observacao) {
      ctx.addIssue({ code: 'custom', path: ['observacao'], message: 'Descreva a divergência encontrada' });
    }
  });

export const cursorConferenciasSchema = z.object({
  antes_em: z.iso.datetime({ offset: true }),
  antes_id: z.coerce.number().int().positive().max(INTEIRO_MAXIMO_MULTA),
}).strict();

export type FiltrosMultasInput = z.infer<typeof filtrosMultasSchema>;
export type RegistrarConferenciaInput = z.infer<typeof registrarConferenciaSchema>;
export type EvidenciaVinculoInput = EvidenciaVinculoEntrada;
export type ConsultaCandidatosInput = z.infer<typeof consultaCandidatosSchema>;
export type DecidirVinculoInput = z.infer<typeof decidirVinculoSchema>;
export type CriarMultaInput = z.infer<typeof criarMultaSchema>;
export type AtualizarMultaInput = z.infer<typeof atualizarMultaSchema>;
