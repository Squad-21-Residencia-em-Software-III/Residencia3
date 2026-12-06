import { z } from 'zod';
import type { Knex } from 'knex';
import { db } from '../config/database';
import { pontoForaDoRetanguloDeSergipe } from '../config/areaCoberturaSvo';
import { PERFIS, type Perfil } from '../constants/perfis';
import { UNIDADES } from '../constants/unidades';
import { AppError } from '../errors/AppError';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import { solicitacaoSvoModel } from '../models/solicitacaoSvoModel';
import { unidadeModel } from '../models/unidadeModel';
import {
  formatarCnpj,
  formatarCpf,
  mascararCnpj,
  mascararCpf,
  mascararDocumentoGenerico,
} from '../utils/documentosSvo';
import { authService } from './authService';
import { coordenadasSchema } from '../validators/mapasSchemas';

type Autor = { id: number; perfil: Perfil; tokenOperacional: string };

export const ESCOPOS_REVELACAO_TRIAGEM = ['DOCUMENTOS', 'INFORMACOES_MEDICAS'] as const;
export type EscopoRevelacaoTriagem = (typeof ESCOPOS_REVELACAO_TRIAGEM)[number];

export const FINALIDADES_REVELACAO_TRIAGEM = [
  'CONFERENCIA_IDENTIFICACAO',
  'VERIFICACAO_DUPLICIDADE',
  'TRIAGEM_CLINICA_SVO',
] as const;
export type FinalidadeRevelacaoTriagem = (typeof FINALIDADES_REVELACAO_TRIAGEM)[number];

export const revelarDadosExternosTriagemSchema = z.strictObject(
  {
    escopo: z.enum(ESCOPOS_REVELACAO_TRIAGEM, { error: 'Escopo de acesso protegido inválido' }),
    finalidade: z.enum(FINALIDADES_REVELACAO_TRIAGEM, { error: 'Finalidade de acesso protegido inválida' }),
  },
  { error: 'Campo não permitido na solicitação de acesso protegido' },
).superRefine((dados, ctx) => {
  if (dados.escopo === 'DOCUMENTOS' && dados.finalidade === 'TRIAGEM_CLINICA_SVO') {
    ctx.addIssue({
      code: 'custom',
      path: ['finalidade'],
      message: 'Finalidade incompatível com o escopo de documentos',
    });
  }
  if (dados.escopo === 'INFORMACOES_MEDICAS' && dados.finalidade !== 'TRIAGEM_CLINICA_SVO') {
    ctx.addIssue({
      code: 'custom',
      path: ['finalidade'],
      message: 'Acesso a informações médicas exige finalidade clínica de triagem SVO',
    });
  }
});

export type TipoDocumentoSolicitante = 'CPF' | 'CNPJ';
export type TitularDocumentoSolicitante = 'SOLICITANTE' | 'REPRESENTANTE_INSTITUICAO' | 'INSTITUICAO';

export interface DocumentoSolicitanteMascarado {
  tipo: TipoDocumentoSolicitante;
  titular: TitularDocumentoSolicitante;
  valor_mascarado: string;
}

export interface DocumentoSolicitanteRevelado {
  tipo: TipoDocumentoSolicitante;
  titular: TitularDocumentoSolicitante;
  valor: string;
  valor_formatado: string;
}

function montarDocumentoSolicitanteMascarado(
  tipoSolicitante: string,
  cpf: string | null | undefined,
  cnpj: string | null | undefined,
): DocumentoSolicitanteMascarado | null {
  const cpfLimpo = cpf?.trim();
  if (cpfLimpo) {
    return {
      tipo: 'CPF',
      titular: tipoSolicitante === 'INSTITUICAO' ? 'REPRESENTANTE_INSTITUICAO' : 'SOLICITANTE',
      valor_mascarado: mascararCpf(cpfLimpo),
    };
  }
  const cnpjLimpo = cnpj?.trim();
  if (cnpjLimpo) {
    return {
      tipo: 'CNPJ',
      titular: 'INSTITUICAO',
      valor_mascarado: mascararCnpj(cnpjLimpo),
    };
  }
  return null;
}

function montarDocumentoSolicitanteRevelado(
  tipoSolicitante: string,
  cpf: string | null | undefined,
  cnpj: string | null | undefined,
): DocumentoSolicitanteRevelado | null {
  const cpfLimpo = cpf?.trim();
  if (cpfLimpo) {
    return {
      tipo: 'CPF',
      titular: tipoSolicitante === 'INSTITUICAO' ? 'REPRESENTANTE_INSTITUICAO' : 'SOLICITANTE',
      valor: cpfLimpo,
      valor_formatado: formatarCpf(cpfLimpo),
    };
  }
  const cnpjLimpo = cnpj?.trim();
  if (cnpjLimpo) {
    return {
      tipo: 'CNPJ',
      titular: 'INSTITUICAO',
      valor: cnpjLimpo,
      valor_formatado: formatarCnpj(cnpjLimpo),
    };
  }
  return null;
}

export const verificacaoTriagemSchema = z.strictObject({ versao: z.number().int().positive().max(2147483647) });
const acaoVerificacao = (id: number, versao: number) =>
  `REGISTROU_VERIFICACAO_MANUAL_AUTENTICIDADE_SVO id=${id} versao=${versao}`;

export const correcaoLocalTriagemSchema = z.strictObject({
  versao: z.number().int().positive().max(2147483646),
  local_ocorrencia: z.string().trim().min(1).max(255),
  coordenadas: coordenadasSchema.nullable(),
  numero_imovel: z.string().trim().min(1).max(30).nullable().optional(),
  sem_numero_imovel: z.boolean().optional(),
  complemento_ocorrencia: z.string().trim().min(1).max(120).nullable().optional(),
  ponto_referencia: z.string().trim().min(1).max(255).nullable().optional(),
});

async function verificarAcesso(trx: Knex.Transaction, autor: Autor) {
  // Mantém conta e associação válidas até o commit da operação protegida.
  await trx('usuarios').where({ id: autor.id }).forShare().first('id');
  const atual = await authService.usuarioDoToken(autor.tokenOperacional, trx);
  if (atual.id !== autor.id || (atual.perfil !== PERFIS.GESTOR_SVO && atual.perfil !== PERFIS.ADMINISTRADOR)) {
    throw new AppError('Você não tem permissão para analisar solicitações SVO', 403);
  }
  if (atual.perfil === PERFIS.GESTOR_SVO && !(await unidadeModel.estaAssociadoPorNome(UNIDADES.SVO, atual.id, trx, true))) {
    throw new AppError('Você não está associado à unidade SVO', 403);
  }
}

export const triagemExternaSvoService = {
  async detalhes(id: number, autor: Autor) {
    return db.transaction(async (trx) => {
      await verificarAcesso(trx, autor);
      const solicitacao = await solicitacaoSvoModel.buscarParaAtualizar(id, trx);
      if (!solicitacao || solicitacao.excluida_em || solicitacao.canal_origem !== 'EXTERNA') throw new AppError('Solicitação externa não encontrada', 404);
      // Projeção sob demanda para triagem (SCRUM-411): documentos ficam mascarados por padrão,
      // informações médicas só retornam indicador booleano e credenciais nunca são consultadas.
      const dados = await trx('solicitacoes_svo_dados_externos').where({ solicitacao_id: id }).forShare()
        .first(
          'tipo_solicitante', 'nome_instituicao', 'nome_solicitante',
          'telefone_solicitante', 'email_solicitante', 'cpf_solicitante', 'cnpj_solicitante',
          'nome_falecido', 'documento_falecido', 'data_hora_ocorrencia', 'descricao_ocorrencia',
          'numero_imovel', 'sem_numero_imovel', 'complemento_ocorrencia', 'ponto_referencia',
          'latitude_ocorrencia', 'longitude_ocorrencia', 'fora_area_cobertura',
          'informacoes_medicas', 'versao_aviso_privacidade', 'versao_dados',
          'anonimizado_em', 'expurgado_em',
        );
      if (!dados || dados.expurgado_em || dados.anonimizado_em) {
        throw new AppError('Dados externos indisponíveis', 404);
      }
      const verificacao = await trx('auditorias').where({ modulo: MODULOS_AUDITORIA.SOLICITACOES_SVO,
        acao: acaoVerificacao(id, dados.versao_dados) }).first('id');
      await auditoriaModel.registrar({ usuario_id: autor.id, modulo: MODULOS_AUDITORIA.SOLICITACOES_SVO,
        acao: `CONSULTOU_DETALHES_EXTERNOS_SVO id=${id}` }, trx);
      const documentoFalecidoLimpo = dados.documento_falecido?.trim() || null;
      return {
        tipo_solicitante: dados.tipo_solicitante,
        nome_instituicao: dados.nome_instituicao ?? null,
        nome_solicitante: dados.nome_solicitante ?? null,
        telefone_solicitante: dados.telefone_solicitante ?? null,
        email_solicitante: dados.email_solicitante ?? null,
        documento_solicitante: montarDocumentoSolicitanteMascarado(
          dados.tipo_solicitante,
          dados.cpf_solicitante,
          dados.cnpj_solicitante,
        ),
        nome_falecido: dados.nome_falecido ?? null,
        documento_falecido_mascarado: documentoFalecidoLimpo
          ? mascararDocumentoGenerico(documentoFalecidoLimpo)
          : null,
        possui_documento_falecido: Boolean(documentoFalecidoLimpo),
        data_hora_ocorrencia: dados.data_hora_ocorrencia,
        descricao_ocorrencia: dados.descricao_ocorrencia ?? null,
        local_ocorrencia: solicitacao.local_ocorrencia,
        local_lat: solicitacao.local_lat ?? null,
        local_lng: solicitacao.local_lng ?? null,
        latitude_ocorrencia: dados.latitude_ocorrencia ?? null,
        longitude_ocorrencia: dados.longitude_ocorrencia ?? null,
        fora_area_cobertura: Boolean(dados.fora_area_cobertura),
        numero_imovel: dados.numero_imovel ?? null,
        sem_numero_imovel: Boolean(dados.sem_numero_imovel),
        complemento_ocorrencia: dados.complemento_ocorrencia ?? null,
        ponto_referencia: dados.ponto_referencia ?? null,
        possui_informacoes_medicas: Boolean(dados.informacoes_medicas?.trim()),
        versao_aviso_privacidade: dados.versao_aviso_privacidade ?? null,
        versao_dados: dados.versao_dados,
        versao_conferida: verificacao ? dados.versao_dados : null,
      };
    });
  },

  async revelarDadosProtegidos(id: number, entrada: unknown, autor: Autor) {
    const { escopo, finalidade } = revelarDadosExternosTriagemSchema.parse(entrada);
    return db.transaction(async (trx) => {
      await verificarAcesso(trx, autor);
      const solicitacao = await solicitacaoSvoModel.buscarParaAtualizar(id, trx);
      if (!solicitacao || solicitacao.excluida_em || solicitacao.canal_origem !== 'EXTERNA') {
        throw new AppError('Solicitação externa não encontrada', 404);
      }

      if (escopo === 'DOCUMENTOS') {
        const dados = await trx('solicitacoes_svo_dados_externos').where({ solicitacao_id: id }).forShare()
          .first('tipo_solicitante', 'cpf_solicitante', 'cnpj_solicitante', 'documento_falecido', 'anonimizado_em', 'expurgado_em');
        if (!dados || dados.expurgado_em || dados.anonimizado_em) {
          throw new AppError('Dados externos indisponíveis', 404);
        }
        await auditoriaModel.registrar({
          usuario_id: autor.id,
          modulo: MODULOS_AUDITORIA.SOLICITACOES_SVO,
          acao: `REVELOU_DOCUMENTOS_EXTERNOS_SVO id=${id} finalidade=${finalidade}`,
        }, trx);
        return {
          solicitacao_id: id,
          escopo: 'DOCUMENTOS' as const,
          documento_solicitante: montarDocumentoSolicitanteRevelado(
            dados.tipo_solicitante,
            dados.cpf_solicitante,
            dados.cnpj_solicitante,
          ),
          documento_falecido: dados.documento_falecido?.trim() || null,
        };
      }

      const dados = await trx('solicitacoes_svo_dados_externos').where({ solicitacao_id: id }).forShare()
        .first('informacoes_medicas', 'anonimizado_em', 'expurgado_em');
      if (!dados || dados.expurgado_em || dados.anonimizado_em) {
        throw new AppError('Dados externos indisponíveis', 404);
      }
      await auditoriaModel.registrar({
        usuario_id: autor.id,
        modulo: MODULOS_AUDITORIA.SOLICITACOES_SVO,
        acao: `REVELOU_INFORMACOES_MEDICAS_SVO id=${id} finalidade=${finalidade}`,
      }, trx);
      return {
        solicitacao_id: id,
        escopo: 'INFORMACOES_MEDICAS' as const,
        informacoes_medicas: dados.informacoes_medicas?.trim() || null,
      };
    });
  },

  async registrarVerificacao(id: number, versao: number, autor: Autor) {
    return db.transaction(async (trx) => {
      await verificarAcesso(trx, autor);
      const solicitacao = await solicitacaoSvoModel.buscarParaAtualizar(id, trx);
      if (!solicitacao || solicitacao.excluida_em || solicitacao.canal_origem !== 'EXTERNA') throw new AppError('Solicitação externa não encontrada', 404);
      if (solicitacao.status !== 'EM_TRIAGEM') throw new AppError('A solicitação não está em triagem', 409);
      const dados = await trx('solicitacoes_svo_dados_externos').where({ solicitacao_id: id }).forUpdate()
        .first('versao_dados', 'anonimizado_em', 'expurgado_em');
      if (!dados || dados.expurgado_em || dados.anonimizado_em) throw new AppError('Dados externos indisponíveis', 404);
      if (dados.versao_dados !== versao) throw new AppError('Os dados foram atualizados. Consulte novamente.', 409, 'VERSAO_DESATUALIZADA');
      await auditoriaModel.registrar({ usuario_id: autor.id, modulo: MODULOS_AUDITORIA.SOLICITACOES_SVO,
        acao: acaoVerificacao(id, versao) }, trx);
      return { solicitacao_id: id, registrada: true, versao };
    });
  },

  async corrigirLocal(id: number, entrada: unknown, autor: Autor) {
    const dados = correcaoLocalTriagemSchema.parse(entrada);
    return db.transaction(async (trx) => {
      await verificarAcesso(trx, autor);
      const solicitacao = await solicitacaoSvoModel.buscarParaAtualizar(id, trx);
      if (!solicitacao || solicitacao.excluida_em || solicitacao.canal_origem !== 'EXTERNA') throw new AppError('Solicitação externa não encontrada', 404);
      if (solicitacao.status !== 'EM_TRIAGEM' || await solicitacaoSvoModel.buscarOrdemAtiva(id, trx)) {
        throw new AppError('A solicitação não permite alteração de localização', 409);
      }
      const externo = await trx('solicitacoes_svo_dados_externos').where({ solicitacao_id: id }).forUpdate()
        .first('versao_dados', 'anonimizado_em', 'expurgado_em', 'numero_imovel', 'sem_numero_imovel');
      if (!externo || externo.expurgado_em || externo.anonimizado_em) throw new AppError('Dados externos indisponíveis', 404);
      if (externo.versao_dados !== dados.versao) throw new AppError('A solicitação foi atualizada. Consulte novamente.', 409, 'VERSAO_DESATUALIZADA');
      const { numero_imovel, sem_numero_imovel, complemento_ocorrencia, ponto_referencia } = dados;
      const numero = numero_imovel === undefined ? externo.numero_imovel : numero_imovel;
      const semNumero = sem_numero_imovel ?? externo.sem_numero_imovel;
      if ((semNumero && numero !== null) || (!semNumero && numero === null)) {
        throw new AppError('Informe o número do imóvel ou marque que o imóvel é sem número.', 400);
      }
      if (dados.local_ocorrencia !== solicitacao.local_ocorrencia &&
          [numero_imovel, sem_numero_imovel, complemento_ocorrencia, ponto_referencia].includes(undefined)) {
        throw new AppError('Revise o número, o complemento e a referência para o novo endereço.', 400);
      }
      const latitude = dados.coordenadas?.latitude ?? null;
      const longitude = dados.coordenadas?.longitude ?? null;
      await trx('solicitacoes_svo').where({ id }).update({ local_ocorrencia: dados.local_ocorrencia, local_lat: latitude, local_lng: longitude });
      await trx('solicitacoes_svo_dados_externos').where({ solicitacao_id: id, versao_dados: dados.versao }).update({
        latitude_ocorrencia: latitude, longitude_ocorrencia: longitude,
        numero_imovel, sem_numero_imovel, complemento_ocorrencia, ponto_referencia,
        ...(latitude !== null && longitude !== null && pontoForaDoRetanguloDeSergipe(latitude, longitude) ? { fora_area_cobertura: true } : {}),
        versao_dados: dados.versao + 1, atualizado_em: trx.raw('GREATEST(atualizado_em, clock_timestamp())'),
      });
      await auditoriaModel.registrar({ usuario_id: autor.id, modulo: MODULOS_AUDITORIA.SOLICITACOES_SVO,
        acao: `CORRIGIU_LOCAL_TRIAGEM_SVO id=${id} versao=${dados.versao}->${dados.versao + 1}` }, trx);
      return { solicitacao_id: id, versao_dados: dados.versao + 1 };
    });
  },
};
