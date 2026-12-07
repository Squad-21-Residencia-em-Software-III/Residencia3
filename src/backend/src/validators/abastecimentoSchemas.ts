
import { z } from 'zod';

const valorDecimalDeDuasCasas = (mensagem: string) =>
  z.number().finite().positive().max(99999999.99).refine(
    (valor) => Math.abs(valor * 100 - Math.round(valor * 100)) < 1e-7,
    mensagem,
  );

export const criarAbastecimentoSchema = z.object({
  veiculo_id: z.number().int().positive(),

  motorista_id: z.number().int().positive(),

  data_abastecimento: z.iso.date(),

  quilometragem: z.number().int().nonnegative(),

  litros: valorDecimalDeDuasCasas('Informe até duas casas decimais'),

  valor_total: valorDecimalDeDuasCasas('Informe até duas casas decimais'),

  posto_combustivel: z
    .string()
    .trim()
    .min(1, 'Informe o nome do posto utilizado')
    .max(150),
}).strict();

export type CriarAbastecimentoInput =
  z.infer<typeof criarAbastecimentoSchema>;

// O veículo não é editável: para trocar o veículo, exclui-se o registro e lança-se de novo.
// motorista_id só é aceito do gestor; o motorista não troca o condutor.
export const atualizarAbastecimentoSchema = z
  .strictObject({
    motorista_id: z.number().int().positive().max(2147483647).optional(),
    data_abastecimento: z.iso.date().optional(),
    quilometragem: z.number().int().nonnegative().max(2147483647).optional(),
    litros: valorDecimalDeDuasCasas('Informe até duas casas decimais').optional(),
    valor_total: valorDecimalDeDuasCasas('Informe até duas casas decimais').optional(),
    posto_combustivel: z
      .string()
      .trim()
      .min(1, 'Informe o nome do posto utilizado')
      .max(150)
      .optional(),
  })
  .refine((dados) => Object.values(dados).some((valor) => valor !== undefined), {
    message: 'Informe ao menos um campo para alterar',
  });

export type AtualizarAbastecimentoInput = z.infer<typeof atualizarAbastecimentoSchema>;

export const TAMANHO_MINIMO_MOTIVO_EXCLUSAO_ABASTECIMENTO = 5;
export const TAMANHO_MAXIMO_MOTIVO_EXCLUSAO_ABASTECIMENTO = 200;

export const excluirAbastecimentoSchema = z.strictObject({
  motivo: z
    .string({ error: 'Informe o motivo da exclusão' })
    .trim()
    .min(
      TAMANHO_MINIMO_MOTIVO_EXCLUSAO_ABASTECIMENTO,
      `O motivo da exclusão deve ter no mínimo ${TAMANHO_MINIMO_MOTIVO_EXCLUSAO_ABASTECIMENTO} caracteres`,
    )
    .max(
      TAMANHO_MAXIMO_MOTIVO_EXCLUSAO_ABASTECIMENTO,
      `O motivo da exclusão deve ter no máximo ${TAMANHO_MAXIMO_MOTIVO_EXCLUSAO_ABASTECIMENTO} caracteres`,
    )
    .refine((valor) => !/[\u0000-\u001f\u007f]/.test(valor), 'O motivo da exclusão contém caracteres inválidos'),
});
