import { z } from 'zod';
import { LISTA_PERFIS_CONTA } from '../constants/perfis';
import { emailSchema, senhaSchema } from './comuns';

const emailDeCadastroSchema = emailSchema.refine(
  (email) => !email.endsWith('@arquivado.fsph.invalid'), 'Domínio de e-mail reservado',
);

const nomeSchema = z
  .string({ error: 'O nome é obrigatório' })
  .trim()
  .min(3, 'O nome deve ter no mínimo 3 caracteres')
  .max(255, 'O nome deve ter no máximo 255 caracteres');

const perfilSchema = z.enum(LISTA_PERFIS_CONTA, { error: `Perfil inválido. Valores aceitos: ${LISTA_PERFIS_CONTA.join(', ')}` });
const perfilAcessoIdSchema = z.coerce.number().int().positive('Classe de acesso inválida');

export const criarUsuarioSchema = z.object({
  nome: nomeSchema,
  email: emailDeCadastroSchema,
  senha: senhaSchema,
  perfil: perfilSchema.optional(),
  perfil_acesso_id: perfilAcessoIdSchema.optional(),
}).refine((d) => d.perfil !== undefined || d.perfil_acesso_id !== undefined, {
  message: 'Informe o perfil ou a classe de usuário',
  path: ['perfil'],
});

export const criarIntegranteSvoSchema = z.strictObject({
  nome: nomeSchema,
  email: emailDeCadastroSchema,
  senha: senhaSchema,
});
export const atualizarIntegranteSvoSchema = z.strictObject({ nome: nomeSchema.optional(), email: emailDeCadastroSchema.optional() })
  .refine((dados) => Object.keys(dados).length > 0, { message: 'Informe nome ou e-mail' });

export const atualizarUsuarioSchema = z
  .strictObject(
    {
      nome: nomeSchema.optional(),
      email: emailDeCadastroSchema.optional(),
      perfil: perfilSchema.optional(),
      perfil_acesso_id: perfilAcessoIdSchema.optional(),
      ativo: z.boolean({ error: 'O campo ativo deve ser true ou false' }).optional(),
    },
    {
      error: (issue) =>
        issue.code === 'unrecognized_keys'
          ? 'Campo não permitido nesta operação. Utilize a opção específica de redefinição de senha.'
          : undefined,
    },
  )
  .refine((d) => Object.keys(d).length > 0, {
    message: 'Informe ao menos um campo para atualizar',
    when: (payload) => payload.issues.length === 0,
  });

export const redefinirSenhaSchema = z.object({
  senha: senhaSchema,
});

export const ESTRATEGIAS_REMOCAO_USUARIO = [
  'AUTOMATICA',
  'EXCLUSAO_FISICA',
  'ARQUIVAMENTO_DEFINITIVO',
] as const;

export type EstrategiaRemocaoUsuario = (typeof ESTRATEGIAS_REMOCAO_USUARIO)[number];

export const removerUsuarioSchema = z.strictObject(
  {
    motivo: z
      .string({ error: 'O motivo da remoção é obrigatório' })
      .trim()
      .min(5, 'O motivo da remoção deve ter entre 5 e 200 caracteres')
      .max(200, 'O motivo da remoção deve ter entre 5 e 200 caracteres')
      .refine((v) => !/[\u0000-\u001f\u007f]/.test(v), 'O motivo da remoção contém caracteres inválidos'),
    estrategia: z
      .enum(ESTRATEGIAS_REMOCAO_USUARIO, {
        error: 'Estratégia de remoção inválida',
      })
      .default('AUTOMATICA'),
  },
  { error: 'Campo não permitido na remoção de usuário' },
);

export const listarUsuariosSchema = z.object({
  pagina: z.coerce.number().int().min(1, 'A página deve ser maior ou igual a 1').default(1),
  limite: z.coerce.number().int().min(1).max(100, 'O limite máximo é 100').default(20),
  busca: z.string().trim().min(1).optional(),
  perfil: perfilSchema.optional(),
  ativo: z
    .enum(['true', 'false'], { error: 'O filtro ativo deve ser true ou false' })
    .transform((v) => v === 'true')
    .optional(),
  somente_removidos: z
    .enum(['true', 'false'], { error: 'O filtro somente_removidos deve ser true ou false' })
    .transform((v) => v === 'true')
    .optional(),
});

export type CriarUsuarioInput = z.infer<typeof criarUsuarioSchema>;
export type AtualizarUsuarioInput = z.infer<typeof atualizarUsuarioSchema>;
export type ListarUsuariosInput = z.infer<typeof listarUsuariosSchema>;
export type RemoverUsuarioInput = z.infer<typeof removerUsuarioSchema>;
