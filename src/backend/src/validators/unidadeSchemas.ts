import { z } from 'zod';

const idSchema = (campo: string) =>
  z.coerce
    .number({ error: `O campo ${campo} é obrigatório` })
    .int(`O campo ${campo} deve ser um número inteiro`)
    .positive(`O campo ${campo} deve ser positivo`);

export const associarGestorSchema = z.object({
  gestor_id: idSchema('gestor_id'),
});

export const gestorUnidadeParamSchema = z.object({
  id: idSchema('id'),
  gestorId: idSchema('gestorId'),
});

export const auditoriaLocalizacaoParamSchema = z.object({
  id: idSchema('id'),
  auditoriaId: idSchema('auditoriaId'),
});

const enderecoSchema = z.preprocess(
  (valor) => (typeof valor === 'string' ? valor.trim() : valor),
  z.string().min(3, 'Endereço muito curto').max(255, 'Endereço muito longo').nullable()
);

const latitudeSchema = z
  .number({ error: 'Latitude inválida' })
  .min(-90, 'Latitude deve estar entre -90 e 90')
  .max(90, 'Latitude deve estar entre -90 e 90')
  .nullable();

const longitudeSchema = z
  .number({ error: 'Longitude inválida' })
  .min(-180, 'Longitude deve estar entre -180 e 180')
  .max(180, 'Longitude deve estar entre -180 e 180')
  .nullable();

export const atualizarLocalizacaoUnidadeSchema = z
  .strictObject({
    endereco: enderecoSchema.optional(),
    latitude: latitudeSchema.optional(),
    longitude: longitudeSchema.optional(),
    versao_esperada: z
      .number({ error: 'O campo versao_esperada é obrigatório' })
      .int('O campo versao_esperada deve ser um número inteiro')
      .positive('O campo versao_esperada deve ser positivo'),
  })
  .refine(
    (dados) =>
      dados.endereco !== undefined ||
      dados.latitude !== undefined ||
      dados.longitude !== undefined,
    {
      message: 'Informe ao menos um campo de localização para atualizar',
      path: ['endereco'],
    }
  )
  .refine(
    (dados) => {
      const temLat = dados.latitude !== undefined;
      const temLng = dados.longitude !== undefined;
      return temLat === temLng;
    },
    {
      message: 'Informe latitude e longitude juntas',
      path: ['longitude'],
    }
  )
  .refine(
    (dados) => {
      if (dados.latitude === undefined && dados.longitude === undefined) return true;
      if (dados.latitude === null && dados.longitude === null) return true;
      return (
        typeof dados.latitude === 'number' &&
        Number.isFinite(dados.latitude) &&
        typeof dados.longitude === 'number' &&
        Number.isFinite(dados.longitude)
      );
    },
    {
      message: 'Latitude e longitude devem ser ambas numéricas ou ambas nulas',
      path: ['longitude'],
    }
  );

export type AtualizarLocalizacaoUnidadeInput = z.infer<typeof atualizarLocalizacaoUnidadeSchema>;
