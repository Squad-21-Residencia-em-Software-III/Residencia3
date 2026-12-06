import type { Knex } from 'knex';
import { db } from '../config/database';
import { sqlCnhCanonica, sqlFinalCnh, sqlNumeroCnhEstrutural } from '../constants/cnh';
import type { ListarMotoristasFiltros } from '../validators/motoristaSchemas';

export type StatusMotorista = 'DISPONIVEL' | 'EM_VIAGEM' | 'INATIVO' | 'AFASTADO' | 'DESIGNADO';
export type TipoMotorista = 'FROTA' | 'SVO';

export interface Motorista {
  id: number;
  usuario_id: number;
  numero_cnh: string;
  categoria_cnh: string;
  validade_cnh: string;
  tipo_motorista: TipoMotorista;
  status: StatusMotorista;
  /** Sobe a cada edição de número, categoria ou validade (SCRUM-310). */
  revisao_cnh: number;
}

/** Detalhe lido sob a competência do autor (SCRUM-308/310). */
export interface MotoristaComNome extends Motorista {
  nome: string;
  /**
   * Dia civil (Brasília) em que a revisão atual da CNH começou. null na revisão 1, cuja data de
   * cadastro não é conhecida para registros anteriores à SCRUM-310 (não é inventada).
   */
  cnh_revisada_em: string | null;
}

/** Item da lista: o número da CNH sai só com os 4 dígitos finais (SCRUM-308). */
export interface MotoristaResumo extends Omit<MotoristaComNome, 'numero_cnh' | 'cnh_revisada_em'> {
  cnh_final: string;
}

/** Linha da lista como lida do banco: a checagem estrutural do número é feita no SQL (SCRUM-309). */
export interface MotoristaResumoBruto extends MotoristaResumo {
  numero_estrutural: boolean;
  cnh_cobre_periodo?: boolean | null;
}

export type MotoristaIdentificacao = Pick<MotoristaComNome, 'id' | 'nome'>;

export interface UsuarioElegivel {
  id: number;
  nome: string;
  perfil: string;
}

export interface UsuarioParaMotorista {
  id: number;
  perfil: string;
}

export interface DadosNovoMotorista {
  usuario_id: number;
  numero_cnh: string;
  categoria_cnh: string;
  validade_cnh: string;
  tipo_motorista: TipoMotorista;
}

export type AlteracoesCnh = Partial<Pick<Motorista, 'numero_cnh' | 'categoria_cnh' | 'validade_cnh'>>;

const PERFIL_DO_TIPO: Record<TipoMotorista, string> = { FROTA: 'MOTORISTA_FROTA', SVO: 'MOTORISTA_SVO' };

function colunasDetalhe(conexao: Knex | Knex.Transaction) {
  return [
    'm.id',
    'm.usuario_id',
    'u.nome',
    'm.numero_cnh',
    'm.categoria_cnh',
    // Mantém a data no formato AAAA-MM-DD, sem conversão de fuso
    conexao.raw("coalesce(to_char(m.validade_cnh, 'YYYY-MM-DD'), m.validade_cnh::text) as validade_cnh"),
    'm.tipo_motorista',
    'm.status',
    'm.revisao_cnh',
    conexao.raw("to_char(m.cnh_revisada_em AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD') as cnh_revisada_em"),
  ];
}

/** Vínculo cadastral compatível com o tipo: o mesmo critério do detalhe (SCRUM-308). */
function noEscopo(q: Knex.QueryBuilder, tipos: TipoMotorista[]): void {
  q.where((w) => {
    for (const tipo of tipos) w.orWhere({ 'm.tipo_motorista': tipo, 'u.perfil': PERFIL_DO_TIPO[tipo] });
  }).whereIn('m.tipo_motorista', tipos);
}

export const motoristaModel = {
  async listar(filtros: ListarMotoristasFiltros, ultimoDia?: string): Promise<MotoristaResumoBruto[]> {
    const consulta = db('motoristas as m')
      .leftJoin('usuarios as u', 'u.id', 'm.usuario_id')
      .whereNull('u.removido_em')
      .select(
        'm.id',
        'm.usuario_id',
        db.raw("coalesce(u.nome, 'Motorista sem vínculo') as nome"),
        db.raw(`${sqlFinalCnh('m.numero_cnh')} as cnh_final`),
        db.raw(`${sqlNumeroCnhEstrutural('m.numero_cnh')} as numero_estrutural`),
        'm.categoria_cnh',
        db.raw("coalesce(to_char(m.validade_cnh, 'YYYY-MM-DD'), m.validade_cnh::text) as validade_cnh"),
        'm.tipo_motorista',
        'm.status',
        'm.revisao_cnh'
      )
      .orderBy('u.nome', 'asc');

    if (ultimoDia) consulta.select(db.raw('COALESCE(isfinite(m.validade_cnh) AND m.validade_cnh >= ?::date, false) as cnh_cobre_periodo', [ultimoDia]));

    if (filtros.status) {
      consulta.where('m.status', filtros.status);
    }
    if (filtros.tipo_motorista) {
      consulta.where('m.tipo_motorista', filtros.tipo_motorista);
    }

    return consulta;
  },

  buscarPorId(id: number, trx?: Knex.Transaction): Promise<Motorista | undefined> {
    const conexao = trx || db;
    return conexao('motoristas').where({ id }).first();
  },

  /** Escopo e vínculo são parte da consulta, inclusive antes de adquirir travas. */
  buscarDetalhe(id: number, tipos: TipoMotorista[], trx: Knex.Transaction, travar = false): Promise<MotoristaComNome | undefined> {
    const linha = trx('motoristas as m')
      .join('usuarios as u', 'u.id', 'm.usuario_id')
      .select(colunasDetalhe(trx))
      .where('m.id', id)
      .modify(noEscopo, tipos)
      .first();

    return travar ? linha.forUpdate('u', 'm') : linha;
  },

  /** Dos ids informados, só os que o autor pode consultar pela política do detalhe (SCRUM-310). */
  async idsNoEscopo(ids: number[], tipos: TipoMotorista[], trx: Knex.Transaction): Promise<number[]> {
    if (!ids.length || !tipos.length) return [];
    const linhas: { id: number }[] = await trx('motoristas as m')
      .join('usuarios as u', 'u.id', 'm.usuario_id')
      .select('m.id')
      .whereIn('m.id', ids)
      .modify(noEscopo, tipos);
    return linhas.map((l) => Number(l.id));
  },

  buscarPorUsuarioId(usuarioId: number): Promise<MotoristaIdentificacao | undefined> {
    return db('motoristas as m')
      .join('usuarios as u', 'u.id', 'm.usuario_id')
      .select('m.id', 'u.nome')
      .where('m.usuario_id', usuarioId)
      .first();
  },

  async travarAutorAtivo(id: number, perfil: string, trx: Knex.Transaction): Promise<boolean> {
    return Boolean(await trx('usuarios').where({ id, perfil, ativo: true }).forShare().first('id'));
  },

  /** Serializa cadastros concorrentes da mesma pessoa apenas dentro do escopo do autor. */
  travarUsuarioElegivel(id: number, tipos: TipoMotorista[], trx: Knex.Transaction): Promise<UsuarioParaMotorista | undefined> {
    return trx('usuarios').select('id', 'perfil').where({ id, ativo: true })
      .whereIn('perfil', tipos.map((tipo) => PERFIL_DO_TIPO[tipo])).forUpdate().first();
  },

  async tipoCadastradoParaUsuario(usuarioId: number, trx: Knex.Transaction): Promise<TipoMotorista | undefined> {
    const motorista = await trx('motoristas').where({ usuario_id: usuarioId }).first('tipo_motorista');
    return motorista?.tipo_motorista;
  },

  /** Serializa, até o fim da transação, gravações que usem o mesmo número canônico. */
  async travarNumeroCnh(canonico: string, trx: Knex.Transaction): Promise<void> {
    await trx.raw("SELECT pg_advisory_xact_lock(hashtext('motoristas.cnh:' || ?))", [canonico]);
  },

  async existeCnhCanonica(canonico: string, trx: Knex.Transaction, ignorarId?: number): Promise<boolean> {
    const consulta = trx('motoristas').whereRaw(`${sqlCnhCanonica()} = ?`, [canonico]).first('id');
    if (ignorarId !== undefined) consulta.whereNot({ id: ignorarId });
    return Boolean(await consulta);
  },

  async criar(dados: DadosNovoMotorista, trx: Knex.Transaction): Promise<number> {
    const [linha] = await trx('motoristas').insert({ ...dados, status: 'DISPONIVEL' }).returning<{ id: number }[]>('id');
    return linha.id;
  },

  async atualizarCnh(id: number, alteracoes: AlteracoesCnh, trx: Knex.Transaction): Promise<void> {
    // A revisão torna não aplicável a conferência feita sobre os dados anteriores; a data marca o início
    // da nova revisão para recusar observações anteriores a ela (SCRUM-310)
    await trx('motoristas').where({ id }).update({
      ...alteracoes,
      revisao_cnh: trx.raw('revisao_cnh + 1'),
      cnh_revisada_em: trx.fn.now(),
    });
  },

  /** Usuários ativos com perfil de motorista do tipo permitido e ainda sem registro em motoristas. */
  listarUsuariosElegiveis(tipos: TipoMotorista[], conexao: Knex = db): Promise<UsuarioElegivel[]> {
    return conexao('usuarios as u')
      .leftJoin('motoristas as m', 'm.usuario_id', 'u.id')
      .select('u.id', 'u.nome', 'u.perfil')
      .where('u.ativo', true)
      .whereIn('u.perfil', tipos.map((tipo) => PERFIL_DO_TIPO[tipo]))
      .whereNull('m.id')
      .orderBy('u.nome', 'asc');
  },

  async atualizarStatus(id: number, status: StatusMotorista, trx?: Knex.Transaction): Promise<void> {
    const conexao = trx || db;
    await conexao('motoristas').where({ id }).update({ status });
  },
};
