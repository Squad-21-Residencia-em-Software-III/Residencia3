import { db } from '../config/database';
import { podeGerirUnidade } from '../constants/unidades';
import { AppError } from '../errors/AppError';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import {
  unidadeModel,
  type LocalizacaoUnidade,
  type Unidade,
  type UnidadeComGestores,
} from '../models/unidadeModel';
import { usuarioModel } from '../models/usuarioModel';
import type { AtualizarLocalizacaoUnidadeInput } from '../validators/unidadeSchemas';

const CHAVE_DUPLICADA = '23505';
const JA_ASSOCIADO = 'Este gestor já está associado a esta unidade';

export interface LocalizacaoUnidadeComVersao extends LocalizacaoUnidade {
  versao: number;
}

function calcularVersaoLocalizacao(loc: Pick<LocalizacaoUnidade, 'endereco' | 'latitude' | 'longitude'>): number {
  const payload = JSON.stringify({
    endereco: loc.endereco ?? null,
    latitude: loc.latitude ?? null,
    longitude: loc.longitude ?? null,
  });

  let hash = 2166136261;
  for (let i = 0; i < payload.length; i += 1) {
    hash ^= payload.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function anexarVersao(loc: LocalizacaoUnidade): LocalizacaoUnidadeComVersao {
  return {
    ...loc,
    versao: calcularVersaoLocalizacao(loc),
  };
}

export const unidadeService = {
  async listar(): Promise<Unidade[]> {
    return unidadeModel.listar();
  },

  async listarComGestores(): Promise<UnidadeComGestores[]> {
    return unidadeModel.listarComGestores();
  },

  async buscarLocalizacao(unidadeId: number): Promise<LocalizacaoUnidadeComVersao> {
    const localizacao = await unidadeModel.buscarLocalizacaoPorId(unidadeId);
    if (!localizacao) {
      throw new AppError('Unidade não encontrada', 404);
    }
    return anexarVersao(localizacao);
  },

  async atualizarLocalizacao(
    unidadeId: number,
    dados: AtualizarLocalizacaoUnidadeInput,
    autorId: number
  ): Promise<LocalizacaoUnidadeComVersao> {
    return db.transaction(async (trx) => {
      const atual = await unidadeModel.buscarParaAtualizarLocalizacao(unidadeId, trx);
      if (!atual) {
        throw new AppError('Unidade não encontrada', 404);
      }

      const versaoAtual = calcularVersaoLocalizacao(atual);
      if (dados.versao_esperada !== undefined && dados.versao_esperada !== versaoAtual) {
        throw new AppError('Conflito de versão ao atualizar localização da unidade', 409);
      }

      const proximoEndereco = dados.endereco !== undefined ? dados.endereco : atual.endereco;
      const proximaLatitude = dados.latitude !== undefined ? dados.latitude : atual.latitude;
      const proximaLongitude = dados.longitude !== undefined ? dados.longitude : atual.longitude;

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
        throw new AppError('Não foi possível atualizar a localização da unidade', 409);
      }

      const antes = anexarVersao(atual);
      const depois = anexarVersao(atualizada);

      const resumoAuditoria = JSON.stringify({
        unidade_id: unidadeId,
        nome: atual.nome,
        tipo: atual.tipo,
        antes: {
          endereco: antes.endereco,
          latitude: antes.latitude,
          longitude: antes.longitude,
          versao: antes.versao,
        },
        depois: {
          endereco: depois.endereco,
          latitude: depois.latitude,
          longitude: depois.longitude,
          versao: depois.versao,
        },
      });

      await auditoriaModel.registrar(
        {
          usuario_id: autorId,
          acao: `ATUALIZOU_LOCALIZACAO_UNIDADE unidade=${atual.nome} ${resumoAuditoria}`,
          modulo: MODULOS_AUDITORIA.UNIDADES,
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
      if (!gestor) {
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