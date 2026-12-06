import { z } from 'zod';
import { dataCivilValida } from '../constants/cnh';

// SCRUM-402: documentos do veículo na tabela existente documentos_veiculo (tipo + vencimento).
export const VENCIMENTO_MINIMO = '2000-01-01';
export const VENCIMENTO_MAXIMO = '2100-12-31';

const tipoDocumento = z
  .string({ error: 'Informe o tipo do documento' })
  .transform((valor) => valor.replace(/\s+/g, ' ').trim())
  .pipe(z.string().min(2, 'O tipo do documento deve ter ao menos 2 caracteres').max(100, 'O tipo do documento deve ter até 100 caracteres'));

const dataVencimento = z
  .string({ error: 'Informe o vencimento no formato AAAA-MM-DD' })
  .refine(dataCivilValida, { error: 'Vencimento inválido (use AAAA-MM-DD com uma data existente)' })
  .refine((valor) => valor >= VENCIMENTO_MINIMO && valor <= VENCIMENTO_MAXIMO, {
    error: `O vencimento deve estar entre ${VENCIMENTO_MINIMO} e ${VENCIMENTO_MAXIMO}`,
  });

const idPositivo = z.coerce.number({ error: 'ID inválido' }).int('ID inválido').positive('ID inválido').max(2147483647, 'ID inválido');

export const veiculoDocumentoParamsSchema = z.object({ veiculoId: idPositivo });
export const documentoParamsSchema = z.object({ veiculoId: idPositivo, id: idPositivo });

export const criarDocumentoVeiculoSchema = z.strictObject({ tipo: tipoDocumento, data_vencimento: dataVencimento });
// Renovação: muda o vencimento; o tipo pode ser corrigido junto
export const renovarDocumentoVeiculoSchema = z.strictObject({ data_vencimento: dataVencimento, tipo: tipoDocumento.optional() });

export type CriarDocumentoVeiculoInput = z.infer<typeof criarDocumentoVeiculoSchema>;
export type RenovarDocumentoVeiculoInput = z.infer<typeof renovarDocumentoVeiculoSchema>;
