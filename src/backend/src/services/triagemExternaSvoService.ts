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
import { authService } from './authService';
import { coordenadasSchema } from '../validators/mapasSchemas';

type Autor = { id: number; perfil: Perfil; tokenOperacional: string };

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
      if (!solicitacao || solicitacao.canal_origem !== 'EXTERNA') throw new AppError('Solicitação externa não encontrada', 404);
      // Projeção mínima para análise; documentos pessoais, dados médicos e credenciais não são retornados.
      const dados = await trx('solicitacoes_svo_dados_externos').where({ solicitacao_id: id }).forShare()
        .first('tipo_solicitante', 'nome_instituicao', 'data_hora_ocorrencia', 'numero_imovel',
          'sem_numero_imovel', 'complemento_ocorrencia', 'ponto_referencia', 'versao_dados', 'expurgado_em');
      if (!dados || dados.expurgado_em) throw new AppError('Dados externos indisponíveis', 404);
      const verificacao = await trx('auditorias').where({ modulo: MODULOS_AUDITORIA.SOLICITACOES_SVO,
        acao: acaoVerificacao(id, dados.versao_dados) }).first('id');
      await auditoriaModel.registrar({ usuario_id: autor.id, modulo: MODULOS_AUDITORIA.SOLICITACOES_SVO,
        acao: `CONSULTOU_DETALHES_EXTERNOS_SVO id=${id}` }, trx);
      const { expurgado_em: _expurgado, ...projecao } = dados;
      return { ...projecao, local_ocorrencia: solicitacao.local_ocorrencia,
        local_lat: solicitacao.local_lat, local_lng: solicitacao.local_lng,
        versao_conferida: verificacao ? dados.versao_dados : null };
    });
  },

  async registrarVerificacao(id: number, versao: number, autor: Autor) {
    return db.transaction(async (trx) => {
      await verificarAcesso(trx, autor);
      const solicitacao = await solicitacaoSvoModel.buscarParaAtualizar(id, trx);
      if (!solicitacao || solicitacao.canal_origem !== 'EXTERNA') throw new AppError('Solicitação externa não encontrada', 404);
      if (solicitacao.status !== 'EM_TRIAGEM') throw new AppError('A solicitação não está em triagem', 409);
      const dados = await trx('solicitacoes_svo_dados_externos').where({ solicitacao_id: id }).forUpdate()
        .first('versao_dados', 'expurgado_em');
      if (!dados || dados.expurgado_em) throw new AppError('Dados externos indisponíveis', 404);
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
      if (!solicitacao || solicitacao.canal_origem !== 'EXTERNA') throw new AppError('Solicitação externa não encontrada', 404);
      if (solicitacao.status !== 'EM_TRIAGEM' || await solicitacaoSvoModel.buscarOrdemAtiva(id, trx)) {
        throw new AppError('A solicitação não permite alteração de localização', 409);
      }
      const externo = await trx('solicitacoes_svo_dados_externos').where({ solicitacao_id: id }).forUpdate()
        .first('versao_dados', 'expurgado_em', 'numero_imovel', 'sem_numero_imovel');
      if (!externo || externo.expurgado_em) throw new AppError('Dados externos indisponíveis', 404);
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
