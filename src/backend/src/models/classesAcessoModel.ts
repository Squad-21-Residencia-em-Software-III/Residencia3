import type { Knex } from 'knex';
import { tipoUsuarioDoPerfil, type Perfil } from '../constants/perfis';
import { db } from '../config/database';
import { AppError } from '../errors/AppError';
import type { ContextoSessaoAutenticada } from '../services/contextoSessao';

export type EstadoClasseAcesso = 'ATIVO' | 'DESATIVADO' | 'ARQUIVADO';
export type OperacaoRBAC = 'ADM' | 'SVO' | 'GLOBAL';
export type AlcanceRBAC = 'OPERACAO' | 'PROPRIO' | 'VINCULADO' | 'UNIDADES' | 'GLOBAL';
export type ConexaoRBAC = Knex | Knex.Transaction;

export interface ConcessaoRBAC {
  permissao_id: number;
  codigo: string;
  modulo: string;
  operacao: OperacaoRBAC;
  alcance: AlcanceRBAC;
  sensivel: boolean;
  reservada: boolean;
  bloqueada: boolean;
}

export interface AtorRBAC {
  id: number;
  nome: string;
  perfilLegado: string;
  perfilAcessoId: number;
  nomeClasse: string;
  ativo: boolean;
  codigoLegado: string | null;
  estadoClasse: EstadoClasseAcesso;
  versaoPermissoes: number;
  versaoAutorizacao?: number;
}

export interface PerfilAcessoRBAC {
  id: number;
  codigo_legado: Perfil | null;
  nome: string;
  descricao: string;
  estado: EstadoClasseAcesso;
  versao_permissoes: number;
  criado_em: Date;
  atualizado_em: Date;
  usuarios_vinculados?: number;
}

export interface UsuarioVinculadoRBAC {
  id: number;
  nome: string;
  email: string;
  ativo: boolean;
  removido_em: Date | string | null;
}

const PERFIL_COLUNAS = [
  'id', 'codigo_legado', 'nome', 'descricao', 'estado',
  'versao_permissoes', 'criado_em', 'atualizado_em',
];

export const classesAcessoModel = {
  async travarAutorParaAutorizacao(
    id: number,
    trx: Knex.Transaction,
    sessao?: ContextoSessaoAutenticada,
  ): Promise<void> {
    const inicial = await trx('usuarios')
      .where({ id })
      .first<{ perfil_acesso_id: number } | undefined>('perfil_acesso_id');
    if (!inicial) throw new AppError(sessao ? 'Token inválido ou expirado' : 'Usuário não autorizado', sessao ? 401 : 403);
    // Ordem canônica anti-deadlock: trava a classe (perfis_acesso) antes da conta (usuarios).
    await trx('perfis_acesso').where({ id: inicial.perfil_acesso_id }).forShare().first('id');
    const travada = await trx('usuarios')
      .where({ id })
      .forShare()
      .first<{
        perfil_acesso_id: number;
        ativo: boolean;
        removido_em: Date | string | null;
        versao_sessao: number;
        versao_autorizacao: number;
      } | undefined>('perfil_acesso_id', 'ativo', 'removido_em', 'versao_sessao', 'versao_autorizacao');
    if (!travada) throw new AppError(sessao ? 'Token inválido ou expirado' : 'Usuário não autorizado', sessao ? 401 : 403);
    if (sessao) {
      if (
        travada.removido_em ||
        Number(travada.versao_sessao) !== sessao.versaoSessao ||
        (sessao.versaoAutorizacao !== undefined && Number(travada.versao_autorizacao ?? 1) !== sessao.versaoAutorizacao)
      ) {
        throw new AppError('Token inválido ou expirado', 401);
      }
      if (!travada.ativo) {
        throw new AppError('Usuário inativo. Procure o administrador do sistema.', 403, 'USUARIO_INATIVO');
      }
    }
    if (Number(travada.perfil_acesso_id) !== Number(inicial.perfil_acesso_id)) {
      throw new AppError(
        'A classe de acesso da conta foi alterada durante a operação. Tente novamente.',
        409,
        'AUTORIZACAO_CONCORRENTE',
      );
    }
  },

  async buscarAtor(id: number, conn: ConexaoRBAC = db): Promise<AtorRBAC | undefined> {
    const row = await conn('usuarios as u')
      .join('perfis_acesso as c', 'c.id', 'u.perfil_acesso_id')
      .select({
        id: 'u.id',
        nome: 'u.nome',
        perfilLegado: 'u.perfil',
        perfilAcessoId: 'u.perfil_acesso_id',
        nomeClasse: 'c.nome',
        ativo: 'u.ativo',
        codigoLegado: 'c.codigo_legado',
        estadoClasse: 'c.estado',
        versaoPermissoes: 'c.versao_permissoes',
        versaoAutorizacao: 'u.versao_autorizacao',
      })
      .where('u.id', id)
      .whereNull('u.removido_em')
      .first() as AtorRBAC | undefined;
    if (!row) return undefined;
    return {
      ...row,
      id: Number(row.id),
      perfilAcessoId: Number(row.perfilAcessoId),
      versaoPermissoes: Number(row.versaoPermissoes),
      versaoAutorizacao: Number(row.versaoAutorizacao ?? 1),
    };
  },

  async buscarUsuario(id: number, conn: ConexaoRBAC = db) {
    const row = await conn('usuarios')
      .select('id', 'nome', 'perfil', 'perfil_acesso_id', 'ativo', 'versao_autorizacao', 'removido_em')
      .where({ id }).first() as {
      id: number; nome: string; perfil: Perfil; perfil_acesso_id: number; ativo: boolean; versao_autorizacao: number; removido_em: Date | null;
    } | undefined;
    return row ? {
      ...row, id: Number(row.id), perfil_acesso_id: Number(row.perfil_acesso_id),
    } : undefined;
  },

  async buscarPerfil(id: number, conn: ConexaoRBAC = db): Promise<PerfilAcessoRBAC | undefined> {
    const row = await conn('perfis_acesso').select(PERFIL_COLUNAS).where({ id }).first() as
      (PerfilAcessoRBAC & { usuarios_vinculados?: string }) | undefined;
    return row ? { ...row, id: Number(row.id), versao_permissoes: Number(row.versao_permissoes) } : undefined;
  },

  async buscarPerfilLegado(codigo: string, conn: ConexaoRBAC = db): Promise<PerfilAcessoRBAC | undefined> {
    const row = await conn('perfis_acesso').select(PERFIL_COLUNAS).where({ codigo_legado: codigo }).first() as
      PerfilAcessoRBAC | undefined;
    return row ? { ...row, id: Number(row.id), versao_permissoes: Number(row.versao_permissoes) } : undefined;
  },

  async bloquearPerfis(ids: number[], trx: Knex.Transaction): Promise<PerfilAcessoRBAC[]> {
    const unicos = [...new Set(ids)].sort((a, b) => a - b);
    if (unicos.length === 0) return [];
    const rows = await trx('perfis_acesso')
      .select(PERFIL_COLUNAS)
      .whereIn('id', unicos)
      .orderBy('id')
      .forUpdate() as PerfilAcessoRBAC[];
    return rows.map((row) => ({ ...row, id: Number(row.id), versao_permissoes: Number(row.versao_permissoes) }));
  },

  async bloquearUsuarios(ids: number[], trx: Knex.Transaction) {
    const unicos = [...new Set(ids)].sort((a, b) => a - b);
    if (unicos.length === 0) return [];
    return trx('usuarios')
      .select('id', 'nome', 'perfil', 'perfil_acesso_id', 'ativo', 'versao_autorizacao', 'removido_em')
      .whereIn('id', unicos)
      .orderBy('id')
      .forNoKeyUpdate() as Promise<Array<{
        id: number; nome: string; perfil: Perfil; perfil_acesso_id: number; ativo: boolean; versao_autorizacao: number; removido_em: Date | null;
      }>>;
  },

  async buscarCatalogo(conn: ConexaoRBAC = db): Promise<Array<{
    id: number; codigo: string; modulo: string; nome: string; descricao: string;
    sensivel: boolean; reservada: boolean; bloqueada: boolean;
    escopos: Array<{ operacao: OperacaoRBAC; alcance: AlcanceRBAC }>;
  }>> {
    const rows = await conn('permissoes as p')
      .leftJoin('permissao_escopos as e', 'e.permissao_id', 'p.id')
      .select(
        'p.id', 'p.codigo', 'p.modulo', 'p.nome', 'p.descricao',
        'p.sensivel', 'p.reservada', 'p.bloqueada',
        'e.operacao', 'e.alcance',
      )
      .orderBy('p.modulo')
      .orderBy('p.codigo')
      .orderBy('e.operacao')
      .orderBy('e.alcance') as Array<{
        id: number; codigo: string; modulo: string; nome: string; descricao: string;
        sensivel: boolean; reservada: boolean; bloqueada: boolean;
        operacao: OperacaoRBAC | null; alcance: AlcanceRBAC | null;
      }>;

    const porCodigo = new Map<string, {
      id: number; codigo: string; modulo: string; nome: string; descricao: string;
      sensivel: boolean; reservada: boolean; bloqueada: boolean;
      escopos: Array<{ operacao: OperacaoRBAC; alcance: AlcanceRBAC }>;
    }>();
    for (const row of rows) {
      const item = porCodigo.get(row.codigo) ?? {
        id: Number(row.id), codigo: row.codigo, modulo: row.modulo, nome: row.nome,
        descricao: row.descricao, sensivel: row.sensivel, reservada: row.reservada,
        bloqueada: row.bloqueada, escopos: [],
      };
      if (row.operacao && row.alcance) item.escopos.push({ operacao: row.operacao, alcance: row.alcance });
      porCodigo.set(row.codigo, item);
    }
    return [...porCodigo.values()];
  },

  async buscarConcessoes(perfilAcessoId: number, conn: ConexaoRBAC = db): Promise<ConcessaoRBAC[]> {
    const rows = await conn('perfil_permissoes as g')
      .join('permissoes as p', 'p.id', 'g.permissao_id')
      .select(
        'p.id as permissao_id', 'p.codigo', 'p.modulo', 'p.sensivel', 'p.reservada', 'p.bloqueada',
        'g.operacao', 'g.alcance',
      )
      .where('g.perfil_acesso_id', perfilAcessoId)
      .orderBy('p.codigo')
      .orderBy('g.operacao')
      .orderBy('g.alcance') as ConcessaoRBAC[];
    return rows.map((row) => ({ ...row, permissao_id: Number(row.permissao_id) }));
  },

  async buscarConcessoesPorPerfis(ids: number[], conn: ConexaoRBAC = db): Promise<Map<number, ConcessaoRBAC[]>> {
    const resultado = new Map<number, ConcessaoRBAC[]>();
    if (ids.length === 0) return resultado;
    const rows = await conn('perfil_permissoes as g')
      .join('permissoes as p', 'p.id', 'g.permissao_id')
      .select(
        'g.perfil_acesso_id', 'p.id as permissao_id', 'p.codigo', 'p.modulo',
        'p.sensivel', 'p.reservada', 'p.bloqueada', 'g.operacao', 'g.alcance',
      )
      .whereIn('g.perfil_acesso_id', ids)
      .orderBy('p.codigo')
      .orderBy('g.operacao') as Array<ConcessaoRBAC & { perfil_acesso_id: number }>;
    for (const row of rows) {
      const id = Number(row.perfil_acesso_id);
      const concessao = { ...row, permissao_id: Number(row.permissao_id) };
      delete (concessao as Partial<typeof concessao>).perfil_acesso_id;
      resultado.set(id, [...(resultado.get(id) ?? []), concessao]);
    }
    return resultado;
  },

  async listar(filtros: {
    pagina: number; limite: number; busca?: string; estado?: EstadoClasseAcesso;
  }, conn: ConexaoRBAC = db): Promise<{ dados: PerfilAcessoRBAC[]; total: number }> {
    const filtrar = (query: Knex.QueryBuilder) => {
      if (filtros.busca) query.whereILike('c.nome', '%' + filtros.busca + '%');
      if (filtros.estado) query.where('c.estado', filtros.estado);
    };
    const contagem = await conn('perfis_acesso as c')
      .modify(filtrar)
      .countDistinct<{ total: string }[]>({ total: 'c.id' })
      .first();
    const dados = await conn('perfis_acesso as c')
      .modify(filtrar)
      .select(
        'c.id', 'c.codigo_legado', 'c.nome', 'c.descricao', 'c.estado',
        'c.versao_permissoes', 'c.criado_em', 'c.atualizado_em',
        conn.raw('(SELECT count(*)::int FROM usuarios u WHERE u.perfil_acesso_id = c.id) AS usuarios_vinculados'),
      )
      .orderBy('c.nome')
      .orderBy('c.id')
      .limit(filtros.limite)
      .offset((filtros.pagina - 1) * filtros.limite) as Array<PerfilAcessoRBAC>;
    return {
      dados: dados.map((row) => ({
        ...row,
        id: Number(row.id),
        versao_permissoes: Number(row.versao_permissoes),
        usuarios_vinculados: Number(row.usuarios_vinculados ?? 0),
      })),
      total: Number(contagem?.total ?? 0),
    };
  },

  async contarUsuariosVinculados(perfilAcessoId: number, conn: ConexaoRBAC = db): Promise<number> {
    const contagem = await conn('usuarios').where({ perfil_acesso_id: perfilAcessoId })
      .count<{ total: string }[]>({ total: '*' }).first();
    return Number(contagem?.total ?? 0);
  },

  async listarUsuariosVinculados(perfilAcessoId: number, pagina: number, limite: number, conn: ConexaoRBAC = db):
    Promise<{ dados: UsuarioVinculadoRBAC[]; total: number }> {
    const contagem = await conn('usuarios').where({ perfil_acesso_id: perfilAcessoId })
      .count<{ total: string }[]>({ total: '*' }).first();
    const dados = await conn('usuarios')
      .select('id', 'nome', 'email', 'ativo', 'removido_em')
      .where({ perfil_acesso_id: perfilAcessoId })
      .orderBy('nome')
      .orderBy('id')
      .limit(limite)
      .offset((pagina - 1) * limite) as UsuarioVinculadoRBAC[];
    return {
      dados: dados.map((row) => ({ ...row, id: Number(row.id) })),
      total: Number(contagem?.total ?? 0),
    };
  },

  async criarPerfil(dados: { nome: string; descricao: string }, trx: Knex.Transaction): Promise<PerfilAcessoRBAC> {
    const [row] = await trx('perfis_acesso').insert(dados).returning(PERFIL_COLUNAS) as PerfilAcessoRBAC[];
    return { ...row, id: Number(row.id), versao_permissoes: Number(row.versao_permissoes) };
  },

  async inserirConcessoes(
    perfilAcessoId: number,
    concessoes: Array<{ permissao_id: number; operacao: OperacaoRBAC; alcance: AlcanceRBAC }>,
    trx: Knex.Transaction,
  ): Promise<void> {
    if (concessoes.length === 0) return;
    await trx('perfil_permissoes').insert(concessoes.map((concessao) => ({
      perfil_acesso_id: perfilAcessoId,
      ...concessao,
    })));
  },

  async substituirConcessoesOperacionais(
    perfilAcessoId: number,
    concessoes: Array<{ permissao_id: number; operacao: OperacaoRBAC; alcance: AlcanceRBAC }>,
    trx: Knex.Transaction,
  ): Promise<void> {
    const ids = trx('permissoes').select('id').whereNot('modulo', 'classes');
    await trx('perfil_permissoes').where({ perfil_acesso_id: perfilAcessoId }).whereIn('permissao_id', ids).delete();
    await this.inserirConcessoes(perfilAcessoId, concessoes, trx);
  },

  async substituirDelegacao(
    perfilAcessoId: number,
    concessoes: Array<{ permissao_id: number; operacao: OperacaoRBAC; alcance: AlcanceRBAC }>,
    trx: Knex.Transaction,
  ): Promise<void> {
    const ids = trx('permissoes').select('id').where('modulo', 'classes').whereNot('codigo', 'classes.delegar');
    await trx('perfil_permissoes').where({ perfil_acesso_id: perfilAcessoId }).whereIn('permissao_id', ids).delete();
    await this.inserirConcessoes(perfilAcessoId, concessoes, trx);
  },

  async atualizarPerfil(id: number, alteracoes: Partial<Pick<PerfilAcessoRBAC,
    'nome' | 'descricao' | 'estado' | 'atualizado_em'>>, trx: Knex.Transaction): Promise<PerfilAcessoRBAC | undefined> {
    const [row] = await trx('perfis_acesso').where({ id }).update(alteracoes).returning(PERFIL_COLUNAS) as
      PerfilAcessoRBAC[];
    return row ? { ...row, id: Number(row.id), versao_permissoes: Number(row.versao_permissoes) } : undefined;
  },

  async incrementarVersaoEInvalidarUsuarios(
    id: number,
    trx: Knex.Transaction,
  ): Promise<{ quantidade: number; usuarios: Array<{ id: number; nome: string }> }> {
    await trx('perfis_acesso').where({ id }).update({
      versao_permissoes: trx.raw('versao_permissoes + 1'),
      atualizado_em: trx.fn.now(),
    });
    const afetados = await trx('usuarios').where({ perfil_acesso_id: id }).whereNull('removido_em')
      .update({ versao_sessao: trx.raw('versao_sessao + 1') })
      .returning(['id', 'nome']) as Array<{ id: number; nome: string }>;
    return {
      quantidade: afetados.length,
      usuarios: afetados.map((usuario) => ({ id: Number(usuario.id), nome: usuario.nome })),
    };
  },
  async reatribuirUsuario(
    usuarioId: number,
    perfil: Perfil,
    perfilAcessoId: number,
    trx: Knex.Transaction,
  ) {
    const [row] = await trx('usuarios').where({ id: usuarioId })
      .update({ perfil, perfil_acesso_id: perfilAcessoId, tipo_usuario: tipoUsuarioDoPerfil(perfil) })
      .returning(['id', 'nome', 'perfil', 'perfil_acesso_id', 'versao_autorizacao']) as Array<{
        id: number; nome: string; perfil: string; perfil_acesso_id: number; versao_autorizacao: number;
      }>;
    return row ? {
      ...row, id: Number(row.id), perfil_acesso_id: Number(row.perfil_acesso_id),
      versao_autorizacao: Number(row.versao_autorizacao),
     } : undefined;
  },
};
