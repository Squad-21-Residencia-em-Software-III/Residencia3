import { z } from 'zod';
import { dataCivilInfracao } from '../utils/dataMulta';
import { STATUS_PAGAMENTO_MULTA } from '../models/multaModel';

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
  return valor.replace(/^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$/g, '');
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

export const criarMultaSchema = baseMultaSchema.strict().superRefine((dados, ctx) => {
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

export type CriarMultaInput = z.infer<typeof criarMultaSchema>;
export type AtualizarMultaInput = z.infer<typeof atualizarMultaSchema>;
