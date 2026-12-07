import { z } from 'zod';
import { pontoForaDoRetanguloDeSergipe } from '../config/areaCoberturaSvo';
import { versaoAvisoPrivacidadeReconhecida } from '../config/avisoPrivacidadeSvo';
import {
  cnpjValido,
  cpfValido,
  normalizarCnpj,
  normalizarCpf,
} from '../utils/documentosSvo';
import {
  CABECALHO_CHAVE_IDEMPOTENCIA,
  CABECALHO_PROVA_TENTATIVA,
  REGEX_CHAVE_IDEMPOTENCIA_CRIACAO,
  REGEX_PROVA_TENTATIVA_CRIACAO,
  chaveIdempotenciaCriacaoSchema,
} from './acompanhamentoExternoSvoSchemas';
export {
  CABECALHO_CHAVE_IDEMPOTENCIA,
  CABECALHO_PROVA_TENTATIVA,
  cnpjValido,
  cpfValido,
  normalizarCnpj,
  normalizarCpf,
};

/**
 * Contrato de entrada do formulário público do SVO (SCRUM-264).
 * Espelha os limites da migration da SCRUM-263 (solicitacoes_svo + solicitacoes_svo_dados_externos).
 * Canal, registrante, protocolo, status e demais campos operacionais são definidos só no servidor:
 * qualquer campo fora desta lista é rejeitado (strictObject).
 * As mensagens de erro nunca repetem o valor enviado, para não vazar dado pessoal em respostas e logs.
 */

export const TIPOS_SOLICITANTE_EXTERNO = ['PESSOA_FISICA', 'INSTITUICAO'] as const;

export const LIMITES_SOLICITACAO_EXTERNA = {
  nomeSolicitante: { min: 2, max: 150 },
  nomeInstituicao: { min: 2, max: 180 },
  telefone: { min: 8, max: 30 },
  email: { min: 5, max: 255 },
  nomeFalecido: { min: 2, max: 150 },
  documentoFalecido: { max: 60 },
  endereco: { min: 3, max: 255 },
  numeroImovel: { max: 30 },
  complemento: { max: 120 },
  pontoReferencia: { max: 255 },
  descricao: { min: 5, max: 2000 },
  informacoesMedicas: { max: 2000 },
  versaoAviso: { max: 40 },
} as const;

// Caracteres de controle, exceto tabulação, quebra de linha e retorno de carro
const CONTROLES = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function normalizar(valor: string, multilinha: boolean): string {
  const nfc = valor.normalize('NFC');
  if (!multilinha) return nfc.replace(/\s+/g, ' ').trim();
  return nfc
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function texto(rotulo: string, limites: { min?: number; max: number }, multilinha = false) {
  const min = limites.min ?? 1;
  return z
    .string({ error: `${rotulo} é obrigatório` })
    .transform((valor) => normalizar(valor, multilinha))
    .pipe(
      z
        .string()
        .min(min, min === 1 ? `${rotulo} é obrigatório` : `${rotulo} deve ter no mínimo ${min} caracteres`)
        .max(limites.max, `${rotulo} deve ter no máximo ${limites.max} caracteres`)
        .refine((valor) => !CONTROLES.test(valor), `${rotulo} contém caracteres inválidos`),
    );
}

// Campo opcional: ausente, nulo ou vazio viram "não informado"
function textoOpcional(rotulo: string, max: number, multilinha = false, min = 1) {
  return z.preprocess(
    (valor) => (valor === null || (typeof valor === 'string' && valor.trim() === '') ? undefined : valor),
    texto(rotulo, { min, max }, multilinha).optional(),
  );
}

const cpfOpcionalSchema = z.preprocess(
  (valor) => (valor === null || (typeof valor === 'string' && valor.trim() === '') ? undefined : valor),
  z
    .string({ error: 'CPF inválido' })
    .transform(normalizarCpf)
    .pipe(z.string().refine(cpfValido, 'CPF inválido'))
    .optional(),
);

const cnpjOpcionalSchema = z.preprocess(
  (valor) => (valor === null || (typeof valor === 'string' && valor.trim() === '') ? undefined : valor),
  z
    .string({ error: 'CNPJ inválido' })
    .transform(normalizarCnpj)
    .pipe(z.string().refine(cnpjValido, 'CNPJ inválido'))
    .optional(),
);

const telefoneSchema = texto('O telefone', LIMITES_SOLICITACAO_EXTERNA.telefone).pipe(
  z
    .string()
    .regex(/^[0-9+() -]+$/, 'O telefone contém caracteres inválidos')
    .refine((valor) => (valor.match(/\d/g) ?? []).length >= 8, 'O telefone deve ter ao menos 8 dígitos'),
);

const emailSchema = z
  .string({ error: 'O e-mail é obrigatório' })
  .trim()
  .toLowerCase()
  .pipe(
    z
      .string()
      .min(LIMITES_SOLICITACAO_EXTERNA.email.min, 'E-mail inválido')
      .max(LIMITES_SOLICITACAO_EXTERNA.email.max, 'E-mail inválido')
      .refine((valor) => !CONTROLES.test(valor), 'E-mail inválido')
      .pipe(z.email('E-mail inválido')),
  );

const latitudeSchema = z
  .number({ error: 'A latitude deve ser um número' })
  .min(-90, 'Latitude fora do intervalo permitido')
  .max(90, 'Latitude fora do intervalo permitido');

const longitudeSchema = z
  .number({ error: 'A longitude deve ser um número' })
  .min(-180, 'Longitude fora do intervalo permitido')
  .max(180, 'Longitude fora do intervalo permitido');

// Normalizada para ISO em UTC, que serve de base estável para o digest do payload (idempotência)
function dataHoraOcorrenciaSchema(agora: () => Date) {
  return z
    .string({ error: 'A data e hora da ocorrência são obrigatórias' })
    .trim()
    .pipe(z.iso.datetime({ offset: true, error: 'Data e hora da ocorrência inválidas' }))
    .transform((valor) => new Date(valor).toISOString())
    // Sem tolerância: a documentação da SCRUM-264 rejeita datas futuras (regra a confirmar com a instituição)
    .refine((valor) => new Date(valor).getTime() <= agora().getTime(), 'A data e hora da ocorrência não podem estar no futuro');
}

export function criarSolicitacaoSvoExternaSchema(agora: () => Date = () => new Date()) {
  const L = LIMITES_SOLICITACAO_EXTERNA;
  return z
    .strictObject(
      {
        tipo_solicitante: z.enum(TIPOS_SOLICITANTE_EXTERNO, { error: 'Tipo de solicitante inválido' }),
        nome_instituicao: textoOpcional('O nome da instituição', L.nomeInstituicao.max, false, L.nomeInstituicao.min),
        nome_solicitante: texto('O nome do solicitante', L.nomeSolicitante),
        telefone_solicitante: telefoneSchema,
        email_solicitante: emailSchema,
        cpf_solicitante: cpfOpcionalSchema,
        cnpj_solicitante: cnpjOpcionalSchema,

        nome_falecido: texto('O nome do falecido', L.nomeFalecido),
        documento_falecido: textoOpcional('O documento do falecido', L.documentoFalecido.max),

        // Gravado em solicitacoes_svo.local_ocorrencia (endereço manual aceito)
        local_ocorrencia: texto('O endereço da ocorrência', L.endereco),
        numero_imovel: textoOpcional('O número do imóvel', L.numeroImovel.max),
        sem_numero_imovel: z.boolean({ error: 'Informe se o imóvel é sem número' }).default(false),
        complemento_ocorrencia: textoOpcional('O complemento', L.complemento.max),
        ponto_referencia: textoOpcional('O ponto de referência', L.pontoReferencia.max),
        latitude_ocorrencia: latitudeSchema.nullish().transform((valor) => valor ?? undefined),
        longitude_ocorrencia: longitudeSchema.nullish().transform((valor) => valor ?? undefined),
        fora_area_cobertura: z.boolean({ error: 'Valor inválido para fora da área de cobertura' }).default(false),

        descricao_ocorrencia: texto('A descrição da ocorrência', L.descricao, true),
        data_hora_ocorrencia: dataHoraOcorrenciaSchema(agora),
        informacoes_medicas: textoOpcional('As informações médicas', L.informacoesMedicas.max, true),

        ciencia_aviso_privacidade: z.literal(true, { error: 'É necessário estar ciente do aviso de privacidade' }),
        versao_aviso_privacidade: texto('A versão do aviso de privacidade', { max: L.versaoAviso.max }).refine(
          (versao) => versaoAvisoPrivacidadeReconhecida(versao),
          'Versão do aviso de privacidade não reconhecida',
        ),
      },
      { error: 'Campo não permitido na solicitação externa' },
    )
    .superRefine((dados, ctx) => {
      if (dados.tipo_solicitante === 'PESSOA_FISICA') {
        if (dados.nome_instituicao) {
          ctx.addIssue({
            code: 'custom',
            path: ['nome_instituicao'],
            message: 'O nome da instituição só se aplica a solicitante institucional',
          });
        }
        if (!dados.cpf_solicitante) {
          ctx.addIssue({
            code: 'custom',
            path: ['cpf_solicitante'],
            message: 'O CPF é obrigatório',
          });
        }
        if (dados.cnpj_solicitante) {
          ctx.addIssue({
            code: 'custom',
            path: ['cnpj_solicitante'],
            message: 'O CNPJ só se aplica a solicitante institucional',
          });
        }
      }
      if (dados.tipo_solicitante === 'INSTITUICAO') {
        if (!dados.nome_instituicao) {
          ctx.addIssue({ code: 'custom', path: ['nome_instituicao'], message: 'O nome da instituição é obrigatório' });
        }
        if (!dados.cpf_solicitante && !dados.cnpj_solicitante) {
          ctx.addIssue({
            code: 'custom',
            path: ['cnpj_solicitante'],
            message: 'Informe o CPF do representante ou o CNPJ da instituição',
          });
        }
        if (dados.cpf_solicitante && dados.cnpj_solicitante) {
          ctx.addIssue({
            code: 'custom',
            path: ['cnpj_solicitante'],
            message: 'Informe apenas o CPF do representante ou o CNPJ da instituição, não ambos',
          });
        }
      }
      if (dados.sem_numero_imovel && dados.numero_imovel) {
        ctx.addIssue({
          code: 'custom',
          path: ['numero_imovel'],
          message: 'Imóvel sem número não deve ter número informado',
        });
      }
      if (!dados.sem_numero_imovel && !dados.numero_imovel) {
        ctx.addIssue({
          code: 'custom',
          path: ['numero_imovel'],
          message: 'Informe o número do imóvel ou marque sem número',
        });
      }
      if ((dados.latitude_ocorrencia === undefined) !== (dados.longitude_ocorrencia === undefined)) {
        ctx.addIssue({
          code: 'custom',
          path: ['latitude_ocorrencia'],
          message: 'Informe latitude e longitude juntas ou nenhuma delas',
        });
      }
    })
    // fora_area_cobertura não é só do cliente: coordenadas fora do retângulo de Sergipe forçam true.
    // Sem coordenadas (endereço manual) vale o informado; nada é inventado nem rejeitado.
    .transform((dados) =>
      dados.latitude_ocorrencia !== undefined &&
      dados.longitude_ocorrencia !== undefined &&
      pontoForaDoRetanguloDeSergipe(dados.latitude_ocorrencia, dados.longitude_ocorrencia)
        ? { ...dados, fora_area_cobertura: true }
        : dados,
    );
}

export const solicitacaoSvoExternaSchema = criarSolicitacaoSvoExternaSchema();

export type CriarSolicitacaoSvoExternaInput = z.infer<typeof solicitacaoSvoExternaSchema>;

// Cabeçalhos da tentativa de criação: mesmo formato (e mesmas regex) do contrato da SCRUM-266.
// A chave identifica a tentativa; a prova de posse é gerada pelo navegador (SCRUM-265) com 256 bits
// aleatórios do CSPRNG (crypto.getRandomValues) em Base64URL e nunca é derivada da chave nem do conteúdo.
// O servidor não consegue comprovar entropia: valida só formato/tamanho e a exige no contrato.
export const cabecalhosCriacaoExternaSchema = z.object({
  [CABECALHO_CHAVE_IDEMPOTENCIA]: z
    .string({ error: 'O cabeçalho Idempotency-Key é obrigatório' })
    .trim()
    .regex(REGEX_CHAVE_IDEMPOTENCIA_CRIACAO, 'Idempotency-Key inválido'),
  [CABECALHO_PROVA_TENTATIVA]: z
    .string({ error: 'O cabeçalho X-Prova-Tentativa é obrigatório' })
    .trim()
    .regex(REGEX_PROVA_TENTATIVA_CRIACAO, 'X-Prova-Tentativa inválido'),
});

//Correções externas e pedido de cancelamento

const camposAutenticacaoExterna = {
  protocolo: z.string().max(64),
  credencial: z.string().max(256),
  versao: z.number().int().min(1).max(2147483647),
};

export const correcaoExternaSvoSchema = z
  .strictObject(
    {
      ...camposAutenticacaoExterna,

      telefone_solicitante: telefoneSchema.optional(),
      email_solicitante: emailSchema.optional(),

      local_ocorrencia: texto(
        'O endereço da ocorrência',
        LIMITES_SOLICITACAO_EXTERNA.endereco,
      ).optional(),

      numero_imovel: texto(
        'O número do imóvel',
        LIMITES_SOLICITACAO_EXTERNA.numeroImovel,
      ).optional(),

      sem_numero_imovel: z.boolean().optional(),

      complemento_ocorrencia: texto(
        'O complemento',
        LIMITES_SOLICITACAO_EXTERNA.complemento,
      ).nullable().optional(),

      ponto_referencia: texto(
        'O ponto de referência',
        LIMITES_SOLICITACAO_EXTERNA.pontoReferencia,
      ).nullable().optional(),
    },
    { error: 'Campo não permitido na correção externa' },
  )
  .superRefine((dados, ctx) => {
    const possuiCorrecao = [
      dados.telefone_solicitante,
      dados.email_solicitante,
      dados.local_ocorrencia,
      dados.numero_imovel,
      dados.sem_numero_imovel,
      dados.complemento_ocorrencia,
      dados.ponto_referencia,
    ].some((valor) => valor !== undefined);

    if (!possuiCorrecao) {
      ctx.addIssue({
        code: 'custom',
        message: 'Informe pelo menos um campo para corrigir',
      });
    }

    if (dados.sem_numero_imovel === true && dados.numero_imovel) {
      ctx.addIssue({
        code: 'custom',
        path: ['numero_imovel'],
        message: 'Imóvel sem número não deve ter número informado',
      });
    }

    if (dados.sem_numero_imovel === false && !dados.numero_imovel) {
      ctx.addIssue({
        code: 'custom',
        path: ['numero_imovel'],
        message: 'Informe o número do imóvel',
      });
    }
  });

export const pedidoCancelamentoExternoSvoSchema = z.strictObject(
  {
    ...camposAutenticacaoExterna,

    motivo: texto('O motivo do cancelamento', {
      min: 5,
      max: 500,
    }),
  },
  { error: 'Campo não permitido no pedido de cancelamento' },
);

export const cabecalhosAlteracaoExternaSvoSchema = z.object({
  [CABECALHO_CHAVE_IDEMPOTENCIA]:
    chaveIdempotenciaCriacaoSchema,
});

export type CorrecaoExternaSvoInput = z.infer<
  typeof correcaoExternaSvoSchema
>;

export type PedidoCancelamentoExternoSvoInput = z.infer<
  typeof pedidoCancelamentoExternoSvoSchema
>;
