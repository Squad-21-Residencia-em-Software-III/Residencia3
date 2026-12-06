import { z } from 'zod';
import type { AlcanceRBAC, OperacaoRBAC } from '../models/classesAcessoModel';

const nomeClasseSchema = z.string().trim().min(1, 'O nome é obrigatório').max(100, 'O nome deve ter no máximo 100 caracteres')
  .refine((nome) => !/[\u0000-\u001f\u007f]/.test(nome), 'O nome não pode conter caracteres de controle');
const descricaoClasseSchema = z.string().trim().max(1000, 'A descrição deve ter no máximo 1000 caracteres');
const concessaoSchema = z.strictObject({
  codigo: z.string().regex(/^[a-z0-9_]+\.[a-z0-9_]+$/, 'Código de capacidade inválido').max(100),
  operacao: z.enum(['ADM', 'SVO', 'GLOBAL']),
  alcance: z.enum(['OPERACAO', 'PROPRIO', 'VINCULADO', 'UNIDADES', 'GLOBAL']),
}).superRefine((concessao, ctx) => {
  const alcanceGlobal = concessao.alcance === 'GLOBAL';
  const operacaoGlobal = concessao.operacao === 'GLOBAL';
  if (alcanceGlobal && !operacaoGlobal) {
    ctx.addIssue({ code: 'custom', message: 'GLOBAL só pode ser combinado com GLOBAL' });
  }
});

const listaConcessoesSchema = z.array(concessaoSchema).max(300, 'A classe excede o limite técnico de concessões')
  .superRefine((concessoes, ctx) => {
    const chaves = new Set<string>();
    concessoes.forEach((concessao, index) => {
      const chave = concessao.codigo + '|' + concessao.operacao + '|' + concessao.alcance;
      if (chaves.has(chave)) {
        ctx.addIssue({ code: 'custom', path: [index], message: 'Concessão duplicada para a mesma operação' });
      }
      chaves.add(chave);
    });
  });

const versaoEsperadaSchema = z.number().int().positive('A versão esperada é inválida');

export const filtrosClassesAcessoSchema = z.strictObject({
  pagina: z.coerce.number().int().min(1).default(1),
  limite: z.coerce.number().int().min(1).max(100).default(20),
  busca: z.string().trim().min(1).max(100).optional(),
  estado: z.enum(['ATIVO', 'DESATIVADO', 'ARQUIVADO']).optional(),
});

export const criarClasseAcessoSchema = z.strictObject({
  nome: nomeClasseSchema,
  descricao: descricaoClasseSchema.optional(),
  concessoes: listaConcessoesSchema.optional(),
});

export const duplicarClasseAcessoSchema = z.strictObject({
  nome: nomeClasseSchema,
  descricao: descricaoClasseSchema.optional(),
});

export const atualizarClasseAcessoSchema = z.strictObject({
  nome: nomeClasseSchema.optional(),
  descricao: descricaoClasseSchema.optional(),
  concessoes: listaConcessoesSchema.optional(),
  versaoEsperada: versaoEsperadaSchema.optional(),
}).superRefine((dados, ctx) => {
  if (Object.keys(dados).length === 0) {
    ctx.addIssue({ code: 'custom', message: 'Informe ao menos um campo para atualizar' });
  }
  if (dados.concessoes !== undefined && dados.versaoEsperada === undefined) {
    ctx.addIssue({ code: 'custom', path: ['versaoEsperada'], message: 'Informe a versão atual da classe ao alterar concessões' });
  }
});

export const estadoClasseAcessoSchema = z.strictObject({
  estado: z.enum(['DESATIVADO', 'ARQUIVADO']),
});

export const atribuicaoClasseAcessoSchema = z.strictObject({
  perfil_acesso_id: z.coerce.number().int().positive('ID da classe inválido'),
});

export const delegacaoClasseAcessoSchema = z.strictObject({
  capacidades: z.array(z.enum([
    'classes.consultar_catalogo', 'classes.consultar', 'classes.criar',
    'classes.duplicar', 'classes.editar', 'classes.arquivar', 'classes.atribuir',
  ])).max(7),
  versaoEsperada: versaoEsperadaSchema,
}).superRefine(({ capacidades }, ctx) => {
  const unicas = new Set(capacidades);
  if (unicas.size !== capacidades.length) {
    ctx.addIssue({ code: 'custom', path: ['capacidades'], message: 'Capacidade administrativa duplicada' });
  }
});

export const paginacaoImpactoClasseAcessoSchema = z.strictObject({
  pagina: z.coerce.number().int().min(1).default(1),
  limite: z.coerce.number().int().min(1).max(100).default(20),
});

export type CriarClasseAcessoInput = z.infer<typeof criarClasseAcessoSchema>;
export type DuplicarClasseAcessoInput = z.infer<typeof duplicarClasseAcessoSchema>;
export type AtualizarClasseAcessoInput = z.infer<typeof atualizarClasseAcessoSchema>;
export type AtribuicaoClasseAcessoInput = z.infer<typeof atribuicaoClasseAcessoSchema>;
export type DelegacaoClasseAcessoInput = z.infer<typeof delegacaoClasseAcessoSchema>;
export type FiltrosClassesAcesso = z.infer<typeof filtrosClassesAcessoSchema>;
export type PaginacaoImpactoClasseAcesso = z.infer<typeof paginacaoImpactoClasseAcessoSchema>;
export type EscopoConcessaoInput = {
  codigo: string;
  operacao: OperacaoRBAC;
  alcance: AlcanceRBAC;
};
