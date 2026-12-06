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
  versao_localizacao?: number;
}

export interface LocalizacaoUnidade {
  id: number;
  nome: NomeUnidade;
  tipo: TipoUnidade;
  endereco: string | null;
  latitude: number | null;
  longitude: number | null;
  versao_localizacao: number;
}

export interface DadosAtualizacaoLocalizacao {
  endereco: string | null;
  latitude: number | null;
  longitude: number | null;
}

export interface DetalheAuditoriaLocalizacao {
  auditoria_id: number;
  unidade_id: number;
  versao_anterior: number;
  versao_nova: number;
  estado_antes: EstadoAuditoriaLocalizacao;
  estado_depois: EstadoAuditoriaLocalizacao;
}

type EstadoAuditoriaLocalizacao = Omit<LocalizacaoUnidade, 'versao_localizacao'> & { versao: number };
type LocalizacaoParaMapa = Pick<LocalizacaoUnidade, 'endereco' | 'latitude' | 'longitude'>;

export interface AuditoriaLocalizacaoUnidade {
  auditoria_id: number;
  unidade_id: number;
  usuario_id: number | null;
  data_hora: Date;
  antes: EstadoAuditoriaLocalizacao;
  depois: EstadoAuditoriaLocalizacao;
}

const COLUNAS_UNIDADE = [
  'id',
  'nome',
  'tipo',
  'endereco',
  'latitude',
  'longitude',
  'versao_localizacao',
] as const;

export interface GestorAssociado {
  id: number;
  nome: string;
  email: string;
  ativo: boolean;
}

export interface UnidadeComGestores extends Unidade {
  gestores: GestorAssociado[];
}

export const unidadeModel = {
  async listar(conexao: Knex = db): Promise<Unidade[]> {
    return conexao<Unidade>('unidades').select(...COLUNAS_UNIDADE).orderBy('id');
  },

  async listarComGestores(conexao: Knex = db): Promise<UnidadeComGestores[]> {
    const unidades = await this.listar(conexao);
    const associacoes = await conexao('gestores_unidades as gu')
      .join('usuarios as u', 'u.id', 'gu.usuario_id')
      .select('gu.unidade_id', 'u.id', 'u.nome', 'u.email', 'u.ativo')
      .orderBy('u.nome');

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
    return conexao<LocalizacaoUnidade>('unidades').select(...COLUNAS_UNIDADE).where({ id }).first();
  },

  async buscarLocalizacaoPorNome(
    nome: NomeUnidade,
    conexao: Knex = db
  ): Promise<LocalizacaoParaMapa | undefined> {
    return conexao<LocalizacaoUnidade>('unidades').where({ nome }).first('endereco', 'latitude', 'longitude');
  },

  async buscarParaAtualizarLocalizacao(
    id: number,
    conexao: Knex.Transaction
  ): Promise<LocalizacaoUnidade | undefined> {
    return conexao<LocalizacaoUnidade>('unidades')
      .select(...COLUNAS_UNIDADE)
      .where({ id })
      .forUpdate()
      .first();
  },

  async atualizarLocalizacao(
    id: number,
    dados: DadosAtualizacaoLocalizacao,
    conexao: Knex.Transaction
  ): Promise<LocalizacaoUnidade | undefined> {
    const [atualizada] = await conexao<LocalizacaoUnidade>('unidades')
      .where({ id })
      .update({
        endereco: dados.endereco,
        latitude: dados.latitude,
        longitude: dados.longitude,
      })
      .returning(COLUNAS_UNIDADE);
    return atualizada;
  },

  async registrarDetalheAuditoriaLocalizacao(
    detalhe: DetalheAuditoriaLocalizacao,
    conexao: Knex.Transaction
  ): Promise<void> {
    await conexao('auditorias_localizacao_unidade').insert({
      auditoria_id: detalhe.auditoria_id,
      unidade_id: detalhe.unidade_id,
      versao_anterior: detalhe.versao_anterior,
      versao_nova: detalhe.versao_nova,
      estado_antes: JSON.stringify(detalhe.estado_antes),
      estado_depois: JSON.stringify(detalhe.estado_depois),
    });
  },

  async buscarDetalheAuditoriaLocalizacao(
    unidadeId: number, auditoriaId: number, conexao: Knex = db,
  ): Promise<AuditoriaLocalizacaoUnidade | undefined> {
    return conexao('auditorias_localizacao_unidade as d')
      .join('auditorias as a', 'a.id', 'd.auditoria_id')
      .where({ 'd.unidade_id': unidadeId, 'd.auditoria_id': auditoriaId })
      .first<AuditoriaLocalizacaoUnidade>(
        'd.auditoria_id', 'd.unidade_id', 'a.usuario_id', 'a.data_hora',
        'd.estado_antes as antes', 'd.estado_depois as depois'
      );
  },

  async estaAssociado(unidadeId: number, usuarioId: number, conexao: Knex = db): Promise<boolean> {
    const encontrado = await conexao('gestores_unidades')
      .select('unidade_id')
      .where({ unidade_id: unidadeId, usuario_id: usuarioId })
      .first();
    return Boolean(encontrado);
  },

  // Associação do gestor a uma unidade identificada pelo nome (ex.: SVO).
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

  // Retorna se havia associação para remover.
  async desassociar(unidadeId: number, usuarioId: number, conexao: Knex = db): Promise<boolean> {
    const removidas = await conexao('gestores_unidades')
      .where({ unidade_id: unidadeId, usuario_id: usuarioId })
      .delete();
    return removidas > 0;
  },

  // Remove as associações a unidades que o perfil do usuário não pode gerir.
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
