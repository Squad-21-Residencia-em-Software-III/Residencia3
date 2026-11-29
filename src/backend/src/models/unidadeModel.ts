import type { Knex } from 'knex';
import { db } from '../config/database';
import type { NomeUnidade, TipoUnidade } from '../constants/unidades';

export interface Unidade {
  id: number;
  nome: NomeUnidade;
  tipo: TipoUnidade;
  endereco?: string | null;
  latitude?: number | null;
  longitude?: number | null;
}

export interface LocalizacaoUnidade {
  id: number;
  nome: NomeUnidade;
  tipo: TipoUnidade;
  endereco: string | null;
  latitude: number | null;
  longitude: number | null;
}

export interface DadosAtualizacaoLocalizacao {
  endereco: string | null;
  latitude: number | null;
  longitude: number | null;
}

const COLUNAS_UNIDADE = ['id', 'nome', 'tipo', 'endereco', 'latitude', 'longitude'] as const;

export interface GestorAssociado {
  id: number;
  nome: string;
  email: string;
  ativo: boolean;
}

export interface UnidadeComGestores extends Unidade {
  gestores: GestorAssociado[];
}

function normalizarLocalizacao(linha: Unidade): LocalizacaoUnidade {
  return {
    id: linha.id,
    nome: linha.nome,
    tipo: linha.tipo,
    endereco: linha.endereco ?? null,
    latitude: linha.latitude != null ? Number(linha.latitude) : null,
    longitude: linha.longitude != null ? Number(linha.longitude) : null,
  };
}

export const unidadeModel = {
  async listar(conexao: Knex = db): Promise<Unidade[]> {
    return conexao<Unidade>('unidades').select(...COLUNAS_UNIDADE).orderBy('id');
  },

  async listarComGestores(conexao: Knex = db): Promise<UnidadeComGestores[]> {
    const [unidades, associacoes] = await Promise.all([
      this.listar(conexao),
      conexao('gestores_unidades as gu')
        .join('usuarios as u', 'u.id', 'gu.usuario_id')
        .select('gu.unidade_id', 'u.id', 'u.nome', 'u.email', 'u.ativo')
        .orderBy('u.nome'),
    ]);

    return unidades.map((unidade) => ({
      ...unidade,
      gestores: associacoes
        .filter((a: { unidade_id: number }) => a.unidade_id === unidade.id)
        .map(({ id, nome, email, ativo }: GestorAssociado) => ({ id, nome, email, ativo })),
    }));
  },

  async buscarPorId(id: number, conexao: Knex = db): Promise<Unidade | undefined> {
    return conexao<Unidade>('unidades').select(...COLUNAS_UNIDADE).where({ id }).first();
  },

  async buscarComGestores(id: number, conexao: Knex = db): Promise<UnidadeComGestores | undefined> {
    const unidades = await this.listarComGestores(conexao);
    return unidades.find((unidade) => unidade.id === id);
  },

  async buscarLocalizacaoPorId(id: number, conexao: Knex = db): Promise<LocalizacaoUnidade | undefined> {
    const linha = await conexao<Unidade>('unidades').select(...COLUNAS_UNIDADE).where({ id }).first();
    return linha ? normalizarLocalizacao(linha) : undefined;
  },

  async buscarParaAtualizarLocalizacao(
    id: number,
    conexao: Knex.Transaction
  ): Promise<LocalizacaoUnidade | undefined> {
    const consulta = conexao<Unidade>('unidades').select(...COLUNAS_UNIDADE).where({ id });
    if (typeof consulta.forUpdate === 'function') {
      consulta.forUpdate();
    }

    const linha = await consulta.first();
    return linha ? normalizarLocalizacao(linha) : undefined;
  },

  async atualizarLocalizacao(
    id: number,
    dados: DadosAtualizacaoLocalizacao,
    conexao: Knex.Transaction
  ): Promise<LocalizacaoUnidade | undefined> {
    const atualizadas = await conexao('unidades')
      .where({ id })
      .update({
        endereco: dados.endereco,
        latitude: dados.latitude,
        longitude: dados.longitude,
      });

    if (!atualizadas) return undefined;

    return this.buscarLocalizacaoPorId(id, conexao);
  },

  async estaAssociado(unidadeId: number, usuarioId: number, conexao: Knex = db): Promise<boolean> {
    const encontrado = await conexao('gestores_unidades')
      .select('unidade_id')
      .where({ unidade_id: unidadeId, usuario_id: usuarioId })
      .first();
    return Boolean(encontrado);
  },

  async estaAssociadoPorNome(nome: string, usuarioId: number, conexao: Knex = db, travar = false): Promise<boolean> {
    const consulta = conexao('gestores_unidades as gu')
      .join('unidades as u', 'u.id', 'gu.unidade_id')
      .select('gu.unidade_id')
      .where({ 'u.nome': nome, 'gu.usuario_id': usuarioId });
    if (travar) consulta.forShare('gu', 'u');
    return Boolean(await consulta.first());
  },

  async idsDasUnidadesDoGestor(usuarioId: number, conexao: Knex = db): Promise<number[]> {
    const linhas = await conexao('gestores_unidades').select('unidade_id').where({ usuario_id: usuarioId });
    return linhas.map((linha: { unidade_id: number }) => linha.unidade_id);
  },

  async associar(unidadeId: number, usuarioId: number, conexao: Knex = db): Promise<void> {
    await conexao('gestores_unidades').insert({ unidade_id: unidadeId, usuario_id: usuarioId });
  },

  async desassociar(unidadeId: number, usuarioId: number, conexao: Knex = db): Promise<boolean> {
    const removidas = await conexao('gestores_unidades')
      .where({ unidade_id: unidadeId, usuario_id: usuarioId })
      .delete();
    return removidas > 0;
  },

  async removerAssociacoesInvalidas(
    usuarioId: number,
    nomesPermitidos: NomeUnidade[],
    conexao: Knex = db
  ): Promise<number> {
    return conexao('gestores_unidades')
      .where({ usuario_id: usuarioId })
      .modify((q) => {
        if (nomesPermitidos.length > 0) {
          q.whereNotIn('unidade_id', conexao('unidades').select('id').whereIn('nome', nomesPermitidos));
        }
      })
      .delete();
  },
};