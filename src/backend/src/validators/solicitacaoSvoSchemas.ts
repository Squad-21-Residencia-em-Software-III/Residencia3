import { z } from 'zod';
import { STATUS_SOLICITACAO_SVO } from '../models/solicitacaoSvoModel';
import { coordenadasSchema } from './mapasSchemas';

export const TAMANHO_MAXIMO_MOTIVO_RECUSA_SVO = 500;
export const TAMANHO_MINIMO_MOTIVO_EXCLUSAO_SVO = 5;
export const TAMANHO_MAXIMO_MOTIVO_EXCLUSAO_SVO = 200;

const textoMotivoSchema = z
  .string({ error: 'O motivo da recusa é obrigatório' })
  .trim()
  .min(1, 'O motivo da recusa é obrigatório')
  .max(
    TAMANHO_MAXIMO_MOTIVO_RECUSA_SVO,
    `O motivo da recusa deve ter no máximo ${TAMANHO_MAXIMO_MOTIVO_RECUSA_SVO} caracteres`,
  );

// status e registrante_id são definidos pelo servidor; campos extras são rejeitados
export const criarSolicitacaoSvoSchema = z.strictObject(
  {
    dados_solicitante: z
      .string({ error: 'Os dados do solicitante são obrigatórios' })
      .trim()
      .min(1, 'Os dados do solicitante são obrigatórios')
      .max(2000, 'Os dados do solicitante devem ter no máximo 2000 caracteres'),

    local_ocorrencia: z
      .string({ error: 'O local da ocorrência é obrigatório' })
      .trim()
      .min(1, 'O local da ocorrência é obrigatório')
      .max(255, 'O local da ocorrência deve ter no máximo 255 caracteres'),

    local_lat: coordenadasSchema.shape.latitude.nullish(),
    local_lng: coordenadasSchema.shape.longitude.nullish(),
    destino: z.string().trim().min(3).max(255).nullish(),
    destino_lat: coordenadasSchema.shape.latitude.nullish(),
    destino_lng: coordenadasSchema.shape.longitude.nullish(),

    material_sensivel: z
      .boolean({ error: 'O campo material sensível deve ser verdadeiro ou falso' })
      .optional()
      .default(false),
  },
  { error: 'Campo não permitido na solicitação SVO' },
).superRefine((dados, ctx) => {
  for (const [latitude, longitude] of [['local_lat', 'local_lng'], ['destino_lat', 'destino_lng']] as const) {
    if ((dados[latitude] == null) !== (dados[longitude] == null)) {
      ctx.addIssue({ code: 'custom', path: [latitude], message: 'Informe latitude e longitude juntas.' });
    }
  }
  if (dados.destino_lat != null && dados.destino == null) {
    ctx.addIssue({ code: 'custom', path: ['destino'], message: 'Informe o endereço do destino para usar coordenadas.' });
  }
});

export const listarSolicitacoesSvoQuerySchema = z.object({
  pagina: z.coerce.number().int().min(1).default(1),
  limite: z.coerce.number().int().min(1).max(100).default(20),
  status: z
    .enum(STATUS_SOLICITACAO_SVO, {
      error: `Status inválido. Aceitos: ${STATUS_SOLICITACAO_SVO.join(', ')}`,
    })
    .optional(),
});

// Estado, autor e data da confirmação são definidos exclusivamente no servidor
export const confirmarSolicitacaoSvoSchema = z.strictObject(
  {},
  { error: 'A confirmação não aceita campos no corpo da requisição' },
);

// Texto público explicitamente redigido pelo gestor, nunca derivado do motivo interno.
export const textoJustificativaPublicaSvoSchema = z.string().trim().min(5).max(500)
  .refine((valor) => !/[\u0000-\u001f\u007f]/.test(valor), 'Texto público contém caracteres inválidos');

export const decisaoCancelamentoExternoSvoSchema = z.strictObject({
  decisao: z.enum(['ACEITO', 'NEGADO']),
  justificativa_interna: z.string().trim().min(5).max(500)
    .refine((valor) => !/[\u0000-\u001f\u007f]/.test(valor), 'Justificativa contém caracteres inválidos'),
  mensagem_publica: textoJustificativaPublicaSvoSchema.optional(),
}).refine((dados) => dados.mensagem_publica !== dados.justificativa_interna, {
  path: ['mensagem_publica'], message: 'Redija a mensagem pública separadamente da justificativa interna',
});

export type DecisaoCancelamentoExternoSvoInput = z.infer<typeof decisaoCancelamentoExternoSvoSchema>;

// Aceita motivo_recusa (contrato SVO) ou motivo (padrão compartilhado), normalizando em motivo_recusa
export const recusarSolicitacaoSvoSchema = z
  .strictObject(
    {
      motivo_recusa: textoMotivoSchema.optional(),
      motivo: textoMotivoSchema.optional(),
      // A obrigatoriedade depende do canal persistido e é validada no serviço sob lock.
      motivo_recusa_publico: textoJustificativaPublicaSvoSchema.optional(),
    },
    { error: 'Campo não permitido na recusa da solicitação SVO' },
  )
  .superRefine((dados, ctx) => {
    if (!dados.motivo_recusa && !dados.motivo) {
      ctx.addIssue({
        code: 'custom',
        path: ['motivo_recusa'],
        message: 'O motivo da recusa é obrigatório',
      });
    }
    if (dados.motivo_recusa && dados.motivo && dados.motivo_recusa !== dados.motivo) {
      ctx.addIssue({
        code: 'custom',
        path: ['motivo_recusa'],
        message: 'Informe apenas um campo de motivo da recusa',
      });
    }
  })
  .refine((dados) => dados.motivo_recusa_publico === undefined || dados.motivo_recusa_publico !== (dados.motivo_recusa ?? dados.motivo), {
    path: ['motivo_recusa_publico'], message: 'Redija a justificativa pública separadamente da interna',
  })
  .transform((dados) => ({
    motivo_recusa: (dados.motivo_recusa ?? dados.motivo)!,
    ...(dados.motivo_recusa_publico === undefined ? {} : { motivo_recusa_publico: dados.motivo_recusa_publico }),
  }));

export const excluirSolicitacaoSvoSchema = z.strictObject(
  {
    motivo: z
      .string({ error: 'Informe o motivo da exclusão' })
      .trim()
      .min(
        TAMANHO_MINIMO_MOTIVO_EXCLUSAO_SVO,
        `O motivo da exclusão deve ter no mínimo ${TAMANHO_MINIMO_MOTIVO_EXCLUSAO_SVO} caracteres`,
      )
      .max(
        TAMANHO_MAXIMO_MOTIVO_EXCLUSAO_SVO,
        `O motivo da exclusão deve ter no máximo ${TAMANHO_MAXIMO_MOTIVO_EXCLUSAO_SVO} caracteres`,
      )
      .refine((valor) => !/[\u0000-\u001f\u007f]/.test(valor), 'O motivo da exclusão contém caracteres inválidos'),
  },
  { error: 'Campo não permitido na exclusão da solicitação SVO' },
);

export type CriarSolicitacaoSvoInput = z.infer<typeof criarSolicitacaoSvoSchema>;
export type ListarSolicitacoesSvoInput = z.infer<typeof listarSolicitacoesSvoQuerySchema>;
export type RecusarSolicitacaoSvoInput = z.infer<typeof recusarSolicitacaoSvoSchema>;
export type ExcluirSolicitacaoSvoInput = z.infer<typeof excluirSolicitacaoSvoSchema>;