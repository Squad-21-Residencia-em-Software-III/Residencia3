import type { Knex } from 'knex';
import { db } from '../config/database';
import { PERFIS } from '../constants/perfis';
import { podeGerirUnidade } from '../constants/unidades';
import { AppError } from '../errors/AppError';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import {
  unidadeModel,
  type AuditoriaLocalizacaoUnidade,
  type LocalizacaoUnidade,
  type Unidade,
  type UnidadeComGestores,
} from '../models/unidadeModel';
import { usuarioModel } from '../models/usuarioModel';
import type { AtualizarLocalizacaoUnidadeInput } from '../validators/unidadeSchemas';
import { authService } from './authService';

const CHAVE_DUPLICADA = '23505';
const JA_ASSOCIADO = 'Este gestor já está associado a esta unidade';

export interface LocalizacaoUnidadeComVersao extends LocalizacaoUnidade {
  versao: number;
}

function anexarVersao(loc: LocalizacaoUnidade): LocalizacaoUnidadeComVersao {
  return {
    ...loc,
    versao: loc.versao_localizacao,
  };
}

export const unidadeService = {
  // Opções para o solicitante escolher a unidade, sem dados dos gestores.
  async listar(conexao: Knex): Promise<Unidade[]> {
    return unidadeModel.listar(conexao);
  },

  async listarComGestores(conexao: Knex): Promise<UnidadeComGestores[]> {
    return unidadeModel.listarComGestores(conexao);
  },

  async buscarLocalizacao(unidadeId: number, conexao: Knex): Promise<LocalizacaoUnidadeComVersao> {
    const localizacao = await unidadeModel.buscarLocalizacaoPorId(unidadeId, conexao);
    if (!localizacao) {
      throw new AppError('Unidade não encontrada', 404);
    }
    return anexarVersao(localizacao);
  },

  async buscarAuditoriaLocalizacao(unidadeId: number, auditoriaId: number, conexao: Knex): Promise<AuditoriaLocalizacaoUnidade> {
    const auditoria = await unidadeModel.buscarDetalheAuditoriaLocalizacao(unidadeId, auditoriaId, conexao);
    if (!auditoria) throw new AppError('Auditoria de localização não encontrada', 404);
    return auditoria;
  },

  async atualizarLocalizacao(
    unidadeId: number,
    dados: AtualizarLocalizacaoUnidadeInput,
    token: string
  ): Promise<LocalizacaoUnidadeComVersao> {
    return db.transaction(async (trx) => {
      // O bloqueio da sessão protege a autorização até o commit.
      const autor = await authService.usuarioDoToken(token, trx);
      if (autor.perfil !== PERFIS.ADMINISTRADOR) {
        throw new AppError('Apenas administradores podem atualizar a localização da unidade', 403);
      }

      const atual = await unidadeModel.buscarParaAtualizarLocalizacao(unidadeId, trx);
      if (!atual) {
        throw new AppError('Unidade não encontrada', 404);
      }

      if (dados.versao_esperada !== atual.versao_localizacao) {
        throw new AppError(
          'Conflito de versão ao atualizar localização da unidade',
          409,
          'CONFLITO_VERSAO_LOCALIZACAO'
        );
      }

      const proximoEndereco = dados.endereco !== undefined ? dados.endereco : atual.endereco;
      const proximaLatitude = dados.latitude !== undefined ? dados.latitude : atual.latitude;
      const proximaLongitude = dados.longitude !== undefined ? dados.longitude : atual.longitude;

      const houveMudanca =
        proximoEndereco !== atual.endereco ||
        proximaLatitude !== atual.latitude ||
        proximaLongitude !== atual.longitude;

      if (!houveMudanca) {
        return anexarVersao(atual);
      }

      const atualizada = await unidadeModel.atualizarLocalizacao(
        unidadeId,
        {
          endereco: proximoEndereco,
          latitude: proximaLatitude,
          longitude: proximaLongitude,
        },
        trx
      );

      if (!atualizada) {
        throw new AppError(
          'Não foi possível atualizar a localização da unidade',
          409,
          'CONFLITO_VERSAO_LOCALIZACAO'
        );
      }

      const antes = anexarVersao(atual);
      const depois = anexarVersao(atualizada);
      if (depois.versao === antes.versao) return depois;

      const auditoriaId = await auditoriaModel.registrarComId(
        {
          usuario_id: autor.id,
          acao: `ATUALIZOU_LOCALIZACAO_UNIDADE unidade=${atual.nome} v${antes.versao}->v${depois.versao}`,
          modulo: MODULOS_AUDITORIA.UNIDADES,
        },
        trx
      );

      await unidadeModel.registrarDetalheAuditoriaLocalizacao(
        {
          auditoria_id: auditoriaId,
          unidade_id: unidadeId,
          versao_anterior: antes.versao,
          versao_nova: depois.versao,
          estado_antes: {
            id: antes.id,
            nome: antes.nome,
            tipo: antes.tipo,
            endereco: antes.endereco,
            latitude: antes.latitude,
            longitude: antes.longitude,
            versao: antes.versao,
          },
          estado_depois: {
            id: depois.id,
            nome: depois.nome,
            tipo: depois.tipo,
            endereco: depois.endereco,
            latitude: depois.latitude,
            longitude: depois.longitude,
            versao: depois.versao,
          },
        },
        trx
      );

      return depois;
    });
  },

  async associarGestor(unidadeId: number, gestorId: number, autorId: number): Promise<UnidadeComGestores> {
    return db.transaction(async (trx) => {
      const unidade = await unidadeModel.buscarPorId(unidadeId, trx);
      if (!unidade) {
        throw new AppError('Unidade não encontrada', 404);
      }

      const gestor = await usuarioModel.buscarPorId(gestorId, trx);
      if (!gestor || gestor.removido_em) {
        throw new AppError('Usuário não encontrado', 404);
      }

      if (!gestor.ativo) {
        throw new AppError('Usuário inativo não pode ser associado a uma unidade', 400);
      }

      if (!podeGerirUnidade(gestor.perfil, unidade.nome)) {
        throw new AppError(`O perfil ${gestor.perfil} não pode gerir a unidade ${unidade.nome}`, 400);
      }

      if (await unidadeModel.estaAssociado(unidadeId, gestorId, trx)) {
        throw new AppError(JA_ASSOCIADO, 409);
      }

      try {
        await unidadeModel.associar(unidadeId, gestorId, trx);
      } catch (erro) {
        // Duas associações simultâneas do mesmo par.
        if ((erro as { code?: string }).code === CHAVE_DUPLICADA) {
          throw new AppError(JA_ASSOCIADO, 409);
        }
        throw erro;
      }

      await auditoriaModel.registrar(
        {
          usuario_id: autorId,
          acao: `ASSOCIOU_GESTOR_UNIDADE unidade=${unidade.nome} gestor=${gestorId}`,
          modulo: MODULOS_AUDITORIA.UNIDADES,
        },
        trx
      );

      return (await unidadeModel.buscarComGestores(unidadeId, trx)) as UnidadeComGestores;
    });
  },

  async removerGestor(unidadeId: number, gestorId: number, autorId: number): Promise<void> {
    await db.transaction(async (trx) => {
      const unidade = await unidadeModel.buscarPorId(unidadeId, trx);
      if (!unidade) {
        throw new AppError('Unidade não encontrada', 404);
      }

      if (!(await unidadeModel.desassociar(unidadeId, gestorId, trx))) {
        throw new AppError('Este gestor não está associado a esta unidade', 404);
      }

      await auditoriaModel.registrar(
        {
          usuario_id: autorId,
          acao: `REMOVEU_GESTOR_UNIDADE unidade=${unidade.nome} gestor=${gestorId}`,
          modulo: MODULOS_AUDITORIA.UNIDADES,
        },
        trx
      );
    });
  },
};
