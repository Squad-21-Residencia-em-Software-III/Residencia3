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

export const correcaoLocalTriagemSchema = z.strictObject({
  versao: z.number().int().positive().max(2147483646),
  local_ocorrencia: z.string().trim().min(1).max(255),
  coordenadas: coordenadasSchema.nullable(),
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
      const dados = await trx('solicitacoes_svo_dados_externos').where({ solicitacao_id: id })
        .first('tipo_solicitante', 'nome_instituicao', 'data_hora_ocorrencia', 'numero_imovel',
          'sem_numero_imovel', 'complemento_ocorrencia', 'ponto_referencia', 'versao_dados', 'expurgado_em');
      if (!dados || dados.expurgado_em) throw new AppError('Dados externos indisponíveis', 404);
      await auditoriaModel.registrar({ usuario_id: autor.id, modulo: MODULOS_AUDITORIA.SOLICITACOES_SVO,
        acao: `CONSULTOU_DETALHES_EXTERNOS_SVO id=${id}` }, trx);
      const { expurgado_em: _expurgado, ...projecao } = dados;
      return projecao;
    });
  },

  async registrarVerificacao(id: number, autor: Autor) {
    return db.transaction(async (trx) => {
      await verificarAcesso(trx, autor);
      const solicitacao = await solicitacaoSvoModel.buscarParaAtualizar(id, trx);
      if (!solicitacao || solicitacao.canal_origem !== 'EXTERNA') throw new AppError('Solicitação externa não encontrada', 404);
      if (solicitacao.status !== 'EM_TRIAGEM') throw new AppError('A solicitação não está em triagem', 409);
      await auditoriaModel.registrar({ usuario_id: autor.id, modulo: MODULOS_AUDITORIA.SOLICITACOES_SVO,
        acao: `REGISTROU_VERIFICACAO_MANUAL_AUTENTICIDADE_SVO id=${id}` }, trx);
      return { solicitacao_id: id, registrada: true };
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
        .first('versao_dados', 'expurgado_em');
      if (!externo || externo.expurgado_em) throw new AppError('Dados externos indisponíveis', 404);
      if (externo.versao_dados !== dados.versao) throw new AppError('A solicitação foi atualizada. Consulte novamente.', 409, 'VERSAO_DESATUALIZADA');
      const latitude = dados.coordenadas?.latitude ?? null;
      const longitude = dados.coordenadas?.longitude ?? null;
      await trx('solicitacoes_svo').where({ id }).update({ local_ocorrencia: dados.local_ocorrencia, local_lat: latitude, local_lng: longitude });
      await trx('solicitacoes_svo_dados_externos').where({ solicitacao_id: id, versao_dados: dados.versao }).update({
        latitude_ocorrencia: latitude, longitude_ocorrencia: longitude,
        ...(latitude !== null && longitude !== null && pontoForaDoRetanguloDeSergipe(latitude, longitude) ? { fora_area_cobertura: true } : {}),
        versao_dados: dados.versao + 1, atualizado_em: trx.raw('GREATEST(atualizado_em, clock_timestamp())'),
      });
      await auditoriaModel.registrar({ usuario_id: autor.id, modulo: MODULOS_AUDITORIA.SOLICITACOES_SVO,
        acao: `CORRIGIU_LOCAL_TRIAGEM_SVO id=${id} versao=${dados.versao}->${dados.versao + 1}` }, trx);
      return { solicitacao_id: id, versao_dados: dados.versao + 1 };
    });
  },
};
