import { z } from 'zod';
import { STATUS_PAGAMENTO_MULTA } from '../models/multaModel';
import { classificarInstante, ORIGENS_EVIDENCIA } from '../services/sugestaoMotoristaMulta';

const multaBaseSchema = z.object({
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
    .min(1, 'A data da infração é obrigatória'),

  valor: z
    .number({ error: 'O valor da multa é obrigatório' })
    .positive('O valor da multa deve ser maior que zero'),

  descricao: z.string().trim().optional().nullable(),

  pontos: z
    .number({ error: 'A pontuação é obrigatória' })
    .int('A pontuação deve ser um número inteiro')
    .nonnegative('A pontuação não pode ser negativa'),

  status_pagamento: z
    .enum(STATUS_PAGAMENTO_MULTA, {
      error: `Status de pagamento inválido. Aceitos: ${STATUS_PAGAMENTO_MULTA.join(', ')}`,
    })
    .optional(),

  data_vencimento: z.string().optional().nullable(),

  id_infracao: z.string().trim().optional().nullable(),

  orgao_autuador: z.string().trim().optional().nullable(),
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
  evidencia_id: z.number().int().positive().nullable().optional(),
  motivo: motivoVinculoSchema,
});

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

export const criarMultaSchema = multaBaseSchema
  .extend({
    /** Obrigatório quando já se informa o motorista no registro da multa. */
    vinculo: evidenciaVinculoSchema.optional(),
  })
  .superRefine((dados, ctx) => {
    if (dados.motorista_id != null && !dados.vinculo) {
      ctx.addIssue({
        code: 'custom',
        path: ['vinculo'],
        message: 'Informe a origem da evidência (e o motivo, quando manual) para vincular o motorista',
      });
    }
    if (dados.motorista_id == null && dados.vinculo) {
      ctx.addIssue({
        code: 'custom',
        path: ['vinculo'],
        message: 'Os dados de vínculo só se aplicam quando um motorista é informado',
      });
    }
    if (dados.vinculo) validarEvidencia(dados.vinculo, ctx, ['vinculo']);
  });

/**
 * Atualização dos dados da multa. O motorista não é alterado por aqui: mudar o vínculo exige
 * decisão auditada (`decidirVinculoSchema`).
 */
export const atualizarMultaSchema = multaBaseSchema
  .partial()
  .strict()
  .refine((dados) => Object.keys(dados).length > 0, {
    message: 'Ao menos um campo deve ser informado para atualização',
  });

/** Consulta de candidatos: horário civil (sem fuso) ou absoluto (Z/offset). */
export const consultaCandidatosSchema = z.object({
  veiculo_id: z.coerce
    .number({ error: 'O veículo é obrigatório' })
    .int('O veículo deve possuir um identificador válido')
    .positive('O veículo deve possuir um identificador válido'),
  data_infracao: z
    .string({ error: 'A data da infração é obrigatória' })
    .trim()
    .refine((valor) => classificarInstante(valor) !== null, {
      message: 'Data e hora da infração inválidas. Use AAAA-MM-DDTHH:mm',
    }),
});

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

export type EvidenciaVinculoInput = EvidenciaVinculoEntrada;
export type ConsultaCandidatosInput = z.infer<typeof consultaCandidatosSchema>;
export type DecidirVinculoInput = z.infer<typeof decidirVinculoSchema>;
export type CriarMultaInput = z.infer<typeof criarMultaSchema>;
export type AtualizarMultaInput = z.infer<typeof atualizarMultaSchema>;
