import { z } from 'zod';
import { LISTA_STATUS_SOLICITACAO_VIAGEM } from '../constants/solicitacoesViagem';
import { arredondarCoordenada, coordenadasSchema, MAXIMO_PARADAS_ADM } from './mapasSchemas';

const coordenadaLat = z.number().min(-90).max(90).transform(arredondarCoordenada);
const coordenadaLng = z.number().min(-180).max(180).transform(arredondarCoordenada);

const paradaInicialSchema = z.strictObject({
  endereco: z.string().trim().min(1).max(255),
  coordenadas: coordenadasSchema
    .transform((c) => ({ latitude: arredondarCoordenada(c.latitude), longitude: arredondarCoordenada(c.longitude) }))
    .nullish(),
});

export const criarSolicitacaoViagemSchema = z.object({
  // Unidade escolhida pelo solicitante: define quem analisa a solicitação
  unidade_id: z
    .number({ error: 'Informe a unidade da solicitação' })
    .int('A unidade deve ser um número inteiro')
    .positive('A unidade deve ser positiva'),

  origem: z.string().trim().min(1, 'Informe a origem').max(255),
  origem_lat: coordenadaLat.nullish(),
  origem_lng: coordenadaLng.nullish(),

  destino: z.string().trim().min(1, 'Informe o destino').max(255),
  destino_lat: coordenadaLat.nullish(),
  destino_lng: coordenadaLng.nullish(),

  finalidade: z.string().trim().min(1, 'Informe a finalidade'),
  material_sensivel: z.boolean().optional(),

  data_saida_desejada: z.string().datetime({
    offset: true,
  }),

  data_chegada_desejada: z.string().datetime({
    offset: true,
  }).nullish(),

  roteiro: z.strictObject({
    paradas: z.array(paradaInicialSchema).max(MAXIMO_PARADAS_ADM),
    retornarOrigem: z.boolean().default(false),
  }).optional(),
}).superRefine((dados, ctx) => {
  if ((dados.origem_lat != null) !== (dados.origem_lng != null)) {
    ctx.addIssue({ code: 'custom', path: ['origem_lat'], message: 'Informe latitude e longitude da origem em conjunto.' });
  }
  if ((dados.destino_lat != null) !== (dados.destino_lng != null)) {
    ctx.addIssue({ code: 'custom', path: ['destino_lat'], message: 'Informe latitude e longitude do destino em conjunto.' });
  }
});

export const recusarSolicitacaoViagemSchema = z.object({
  // Justificativa obrigatória; limitada para caber no campo de ação da auditoria (255 caracteres)
  motivo: z
    .string({ error: 'Informe o motivo da recusa' })
    .trim()
    .min(1, 'Informe o motivo da recusa')
    .max(200, 'O motivo deve ter no máximo 200 caracteres'),
});

export const TAMANHO_MINIMO_MOTIVO_EXCLUSAO_SOLICITACAO = 5;
export const TAMANHO_MAXIMO_MOTIVO_EXCLUSAO_SOLICITACAO = 200;

export const excluirSolicitacaoViagemSchema = z.strictObject(
  {
    motivo: z
      .string({ error: 'Informe o motivo da exclusão' })
      .trim()
      .min(
        TAMANHO_MINIMO_MOTIVO_EXCLUSAO_SOLICITACAO,
        `O motivo da exclusão deve ter no mínimo ${TAMANHO_MINIMO_MOTIVO_EXCLUSAO_SOLICITACAO} caracteres`,
      )
      .max(
        TAMANHO_MAXIMO_MOTIVO_EXCLUSAO_SOLICITACAO,
        `O motivo da exclusão deve ter no máximo ${TAMANHO_MAXIMO_MOTIVO_EXCLUSAO_SOLICITACAO} caracteres`,
      )
      .refine((valor) => !/[\u0000-\u001f\u007f]/.test(valor), 'O motivo da exclusão contém caracteres inválidos'),
  },
  { error: 'Campo não permitido na exclusão da solicitação' },
);

export const listarSolicitacoesViagemSchema = z.object({
  pagina: z.coerce.number().int().min(1, 'A página deve ser maior ou igual a 1').default(1),
  limite: z.coerce.number().int().min(1).max(100, 'O limite máximo é 100').default(20),
  status: z
    .enum(LISTA_STATUS_SOLICITACAO_VIAGEM, {
      error: `Status inválido. Valores aceitos: ${LISTA_STATUS_SOLICITACAO_VIAGEM.join(', ')}`,
    })
    .optional(),
});

export type ListarSolicitacoesViagemInput = z.infer<typeof listarSolicitacoesViagemSchema>;

export type CriarSolicitacaoViagemInput = z.infer<
  typeof criarSolicitacaoViagemSchema
>;

export type RecusarSolicitacaoViagemInput = z.infer<
  typeof recusarSolicitacaoViagemSchema
>;

export type ExcluirSolicitacaoViagemInput = z.infer<
  typeof excluirSolicitacaoViagemSchema
>;
