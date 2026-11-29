import { z } from 'zod';
import { STATUS_PAGAMENTO_MULTA } from '../models/multaModel';

export const VALOR_MAXIMO_MULTA = 99999999.99; // DECIMAL(10, 2) no PostgreSQL
export const PONTOS_MAXIMOS_MULTA = 100;

function ehDataCivilValida(valor: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(valor);
  if (!match) return false;
  const ano = Number(match[1]);
  const mes = Number(match[2]);
  const dia = Number(match[3]);
  const d = new Date(Date.UTC(ano, mes - 1, dia));
  return (
    d.getUTCFullYear() === ano &&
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
  return Number.isFinite(Date.parse(limpo));
}

function extrairDataCivil(valor: string): string {
  return valor.trim().slice(0, 10);
}

function temAteDuasCasasDecimais(valor: number): boolean {
  return Math.abs(Math.round(valor * 100) - valor * 100) < 1e-6;
}

const baseMultaSchema = z.object({
  veiculo_id: z
    .number({ error: 'O veículo é obrigatório' })
    .int('O veículo deve possuir um identificador válido')
    .positive('O veículo deve possuir um identificador válido'),

  motorista_id: z
    .number()
    .int('O motorista deve possuir um identificador válido')
    .positive('O motorista deve possuir um identificador válido')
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

  descricao: z.string().trim().max(1000, 'A descrição deve ter no máximo 1000 caracteres').optional().nullable(),

  pontos: z
    .number({ error: 'A pontuação é obrigatória' })
    .int('A pontuação deve ser um número inteiro')
    .nonnegative('A pontuação não pode ser negativa')
    .max(PONTOS_MAXIMOS_MULTA, `A pontuação não pode ultrapassar ${PONTOS_MAXIMOS_MULTA}`),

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
  id_infracao: z
    .string()
    .trim()
    .max(100, 'O identificador do auto de infração deve ter no máximo 100 caracteres')
    .transform((v) => (v === '' ? null : v))
    .optional()
    .nullable(),

  orgao_autuador: z
    .string()
    .trim()
    .max(100, 'O órgão autuador deve ter no máximo 100 caracteres')
    .transform((v) => (v === '' ? null : v))
    .optional()
    .nullable(),
});

export const criarMultaSchema = baseMultaSchema.superRefine((dados, ctx) => {
  if (dados.data_vencimento && extrairDataCivil(dados.data_vencimento) < extrairDataCivil(dados.data_infracao)) {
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
  .refine((dados) => Object.keys(dados).length > 0, {
    message: 'Ao menos um campo deve ser informado para atualização',
  })
  .superRefine((dados, ctx) => {
    if (
      dados.data_infracao &&
      dados.data_vencimento &&
      extrairDataCivil(dados.data_vencimento) < extrairDataCivil(dados.data_infracao)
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
