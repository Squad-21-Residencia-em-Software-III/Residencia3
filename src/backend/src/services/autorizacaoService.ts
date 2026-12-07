import type { Knex } from 'knex';
import { UNIDADES } from '../constants/unidades';
import { unidadeModel } from '../models/unidadeModel';
import { db } from '../config/database';
import { AppError } from '../errors/AppError';
import {
  lerContextoSessao,
  obterEstadoContextoSessao,
  type ContextoSessaoAutenticada,
} from './contextoSessao';
import {
  classesAcessoModel,
  type AlcanceRBAC,
  type AtorRBAC,
  type ConcessaoRBAC,
  type ConexaoRBAC,
  type OperacaoRBAC,
} from '../models/classesAcessoModel';

export const ADMIN_ORIGINAL = 'ADMINISTRADOR';

export interface AutorizacaoAtual extends AtorRBAC {
  administradorOriginal: boolean;
  concessoes: ConcessaoRBAC[];
}

// Os vínculos vêm de consultas do domínio sobre o recurso persistido.
export interface RecursoAutorizavel {
  operacao: OperacaoRBAC;
  titularId?: number;
  vinculado?: boolean;
  unidadeAssociada?: boolean;
}

export async function carregarAutorizacao(id: number, conn: ConexaoRBAC): Promise<AutorizacaoAtual> {
  const ator = await classesAcessoModel.buscarAtor(id, conn);
  if (!ator?.ativo || ator.estadoClasse !== 'ATIVO') {
    throw new AppError('Usuário não autorizado', 403);
  }

  const administradorOriginal = ator.codigoLegado === ADMIN_ORIGINAL;
  const concessoes = await classesAcessoModel.buscarConcessoes(ator.perfilAcessoId, conn);
  return {
    ...ator,
    administradorOriginal,
    concessoes: concessoes.filter((item) => !item.bloqueada && (!item.reservada || administradorOriginal)),
  };
}

export interface OpcoesAutorizacaoTravada {
  sessao?: ContextoSessaoAutenticada;
  token?: string;
}

async function resolverSessaoDaRequisicao(
  id: number,
  trx: Knex.Transaction,
  opcoes?: OpcoesAutorizacaoTravada,
): Promise<ContextoSessaoAutenticada | undefined> {
  let sessao = opcoes?.sessao;
  if (!sessao && opcoes?.token) {
    const { authService } = await import('./authService.js');
    sessao = lerContextoSessao(await authService.usuarioDoToken(opcoes.token, trx, false));
  }
  const estado = obterEstadoContextoSessao();
  if (!sessao) sessao = estado?.sessao;
  if (!sessao && estado?.http && !estado.autenticacaoSimulada) {
    throw new AppError('Token inválido ou expirado', 401);
  }
  if (sessao) {
    if (sessao.usuarioId !== id || sessao.sessaoExp <= Math.floor(Date.now() / 1000)) {
      throw new AppError('Token inválido ou expirado', 401);
    }
  }
  return sessao;
}

export async function carregarAutorizacaoDaSessao(token: string, trx: Knex.Transaction, bloquear = true) {
  const { authService } = await import('./authService.js');
  const usuario = await authService.usuarioDoToken(token, trx, false);
  const sessao = lerContextoSessao(usuario);
  if (bloquear && typeof classesAcessoModel.travarAutorParaAutorizacao === 'function') {
    return carregarAutorizacaoTravada(usuario.id, trx, sessao ? { sessao } : undefined);
  }
  return carregarAutorizacao(usuario.id, trx);
}

// Revalida a autoridade vigente dentro da mutação. Trava a classe antes da conta, a mesma ordem das
// edições administrativas, garante consistência da classe e valida a versão da sessão sob trava.
export async function carregarAutorizacaoTravada(
  id: number,
  trx: Knex.Transaction,
  opcoes?: OpcoesAutorizacaoTravada,
): Promise<AutorizacaoAtual> {
  const sessao = await resolverSessaoDaRequisicao(id, trx, opcoes);
  await classesAcessoModel.travarAutorParaAutorizacao(id, trx, sessao);
  return carregarAutorizacao(id, trx);
}

export async function autorizarNaTransacao(
  trx: Knex.Transaction,
  usuarioId: number,
  codigo: string,
  recurso: RecursoAutorizavel,
  mensagem?: string,
): Promise<AutorizacaoAtual> {
  const ator = await carregarAutorizacaoTravada(usuarioId, trx);
  exigirCapacidade(ator, codigo, recurso, mensagem);
  return ator;
}

// Autoriza uma ação da operação SVO com a associação vigente à unidade quando o alcance exige.
// Em transação, trava classe e conta antes de decidir.
export async function autorizarOperacaoSvo(
  conn: ConexaoRBAC,
  usuarioId: number,
  codigo: string,
  mensagem?: string,
  tokenOperacional?: string,
): Promise<AutorizacaoAtual> {
  const emTransacao = typeof (conn as Knex.Transaction).commit === 'function';
  const ator = emTransacao
    ? await carregarAutorizacaoTravada(usuarioId, conn as Knex.Transaction, tokenOperacional ? { token: tokenOperacional } : undefined)
    : await carregarAutorizacao(usuarioId, conn);
  const concessao = concessaoDaOperacao(ator, codigo, 'SVO');
  const unidadeAssociada = concessao?.alcance === 'UNIDADES'
    ? await vinculacaoUnidadeSvo(ator, conn, emTransacao)
    : undefined;
  if (concessao?.alcance === 'UNIDADES' && !unidadeAssociada) {
    throw new AppError('Você não está associado à unidade SVO', 403);
  }
  exigirCapacidade(ator, codigo, { operacao: 'SVO', unidadeAssociada }, mensagem);
  return ator;
}

export function consultarComAutorizacao<T>(
  token: string,
  consultar: (ator: AutorizacaoAtual, trx: Knex.Transaction) => Promise<T>,
): Promise<T> {
  return db.transaction(async (trx) => {
    const ator = await carregarAutorizacaoDaSessao(token, trx, false);
    return consultar(ator, trx);
  }, { isolationLevel: 'repeatable read', readOnly: true });
}

export function permiteCapacidade(
  ator: AutorizacaoAtual,
  codigo: string,
  recurso: RecursoAutorizavel,
): boolean {
  if (!ator.ativo || ator.estadoClasse !== 'ATIVO') return false;
  const operacaoDeFrota = recurso.operacao === 'ADM' || recurso.operacao === 'SVO';
  if (!operacaoDeFrota && recurso.operacao !== 'GLOBAL') return false;
  const concessao = ator.concessoes.find((item) => item.codigo === codigo && item.operacao === recurso.operacao);
  if (!concessao || concessao.bloqueada || (concessao.reservada && !ator.administradorOriginal)) return false;

  switch (concessao.alcance) {
    case 'GLOBAL': return recurso.operacao === 'GLOBAL';
    case 'OPERACAO': return operacaoDeFrota;
    case 'PROPRIO': return recurso.titularId === ator.id;
    case 'VINCULADO': return operacaoDeFrota && recurso.vinculado === true;
    case 'UNIDADES': return operacaoDeFrota && recurso.unidadeAssociada === true;
    default: return false;
  }
}

const NEGATIVA = 'Você não tem permissão para acessar este recurso';

// Operações de frota (ADM/SVO) em que a classe do ator tem alguma concessão da ação.
export function operacoesConcedidas(ator: AutorizacaoAtual, codigo: string): ('ADM' | 'SVO')[] {
  const operacoes = ator.concessoes
    .filter((c) => c.codigo === codigo && (c.operacao === 'ADM' || c.operacao === 'SVO'))
    .map((c) => c.operacao as 'ADM' | 'SVO');
  return [...new Set(operacoes)];
}

export function possuiConcessao(ator: AutorizacaoAtual, codigo: string): boolean {
  return ator.concessoes.some((c) => c.codigo === codigo);
}

export function concessaoDaOperacao(ator: AutorizacaoAtual, codigo: string, operacao: OperacaoRBAC): ConcessaoRBAC | undefined {
  return ator.concessoes.find((c) => c.codigo === codigo && c.operacao === operacao);
}

// Negação por padrão: lança 403 sem revelar a configuração da classe.
export function exigirCapacidade(
  ator: AutorizacaoAtual,
  codigo: string,
  recurso: RecursoAutorizavel,
  mensagem: string = NEGATIVA,
): void {
  if (!permiteCapacidade(ator, codigo, recurso)) throw new AppError(mensagem, 403);
}

export function operacaoDaFrota(tipoFrota: string): 'ADM' | 'SVO' | null {
  return tipoFrota === 'ADMINISTRATIVA' ? 'ADM' : tipoFrota === 'SVO' ? 'SVO' : null;
}

// Autoriza uma ação ligada a uma frota persistida (ADMINISTRATIVA -> ADM, SVO -> SVO).
export async function autorizarNaFrota(
  conn: ConexaoRBAC,
  usuarioId: number,
  codigo: string,
  tipoFrota: string,
  mensagem: string = NEGATIVA,
): Promise<AutorizacaoAtual> {
  const operacao = operacaoDaFrota(tipoFrota);
  if (!operacao) throw new AppError(mensagem, 403);
  const emTransacao = typeof (conn as Knex.Transaction).commit === 'function';
  const ator = emTransacao
    ? await carregarAutorizacaoTravada(usuarioId, conn as Knex.Transaction)
    : await carregarAutorizacao(usuarioId, conn);
  const concessao = concessaoDaOperacao(ator, codigo, operacao);
  const unidadeAssociada = operacao === 'SVO' && concessao?.alcance === 'UNIDADES'
    ? await vinculacaoUnidadeSvo(ator, conn, emTransacao)
    : undefined;
  if (operacao === 'SVO' && concessao?.alcance === 'UNIDADES' && !unidadeAssociada) {
    throw new AppError('Você não está associado à unidade SVO', 403);
  }
  exigirCapacidade(ator, codigo, { operacao, unidadeAssociada }, mensagem);
  return ator;
}

// Frotas em que a classe do ator possui acesso gerencial (OPERACAO ou UNIDADES válida).
export async function frotasGerenciaisAutorizadas(
  conn: ConexaoRBAC,
  ator: AutorizacaoAtual,
  codigo: string,
  travar = false,
): Promise<('ADMINISTRATIVA' | 'SVO')[]> {
  const frotas: ('ADMINISTRATIVA' | 'SVO')[] = [];
  if (permiteCapacidade(ator, codigo, { operacao: 'ADM' })) frotas.push('ADMINISTRATIVA');
  const precisaSvo = ator.concessoes.some((c) => c.codigo === codigo && c.operacao === 'SVO' && c.alcance === 'UNIDADES');
  const unidadeAssociada = precisaSvo ? await vinculacaoUnidadeSvo(ator, conn, travar) : undefined;
  if (permiteCapacidade(ator, codigo, { operacao: 'SVO', unidadeAssociada })) frotas.push('SVO');
  return frotas;
}

export function exigirCapacidadeGlobal(ator: AutorizacaoAtual, codigo: string): void {
  if (!permiteCapacidade(ator, codigo, { operacao: 'GLOBAL' })) {
    throw new AppError('Você não tem permissão para acessar este recurso', 403);
  }
}

export function exigirCapacidadePropria(ator: AutorizacaoAtual, codigo: string): void {
  if (!permiteCapacidade(ator, codigo, { operacao: 'GLOBAL', titularId: ator.id })) {
    throw new AppError('Você não tem permissão para acessar este recurso', 403);
  }
}

// IDs de usuários ativos (não removidos) cuja classe ativa possui a capacidade e operação informadas.
export async function usuariosComCapacidade(
  conn: ConexaoRBAC,
  codigo: string,
  operacao: OperacaoRBAC,
  opcoes?: {
    apenasAlcances?: AlcanceRBAC[];
    somenteIds?: number[];
    exigirUnidadeSvo?: boolean;
    excluirCodigoLegado?: string[];
  },
): Promise<number[]> {
  if (opcoes?.somenteIds !== undefined && opcoes.somenteIds.length === 0) return [];
  if (opcoes?.apenasAlcances !== undefined && opcoes.apenasAlcances.length === 0) return [];

  const clientePg = (conn as { client?: { config?: { client?: string } } }).client?.config?.client;
  if (clientePg === 'pg' && typeof conn.raw === 'function') {
    const { rows } = await conn.raw<{ rows: Array<{ usuario_id: number }> }>(
      'SELECT usuario_id FROM rbac_usuarios_com_capacidade(?, ?, ?, ?, ?, ?)',
      [
        codigo,
        operacao,
        opcoes?.apenasAlcances ?? null,
        opcoes?.somenteIds ?? null,
        opcoes?.excluirCodigoLegado ?? null,
        Boolean(opcoes?.exigirUnidadeSvo),
      ],
    );
    return rows.map((row) => Number(row.usuario_id));
  }

  const q = conn('usuarios as u')
    .join('perfis_acesso as pa', 'pa.id', 'u.perfil_acesso_id')
    .join('perfil_permissoes as pp', 'pp.perfil_acesso_id', 'pa.id')
    .join('permissoes as p', 'p.id', 'pp.permissao_id')
    .where({
      'u.ativo': true,
      'pa.estado': 'ATIVO',
      'p.codigo': codigo,
      'pp.operacao': operacao,
      'p.bloqueada': false,
    })
    .whereNull('u.removido_em')
    .andWhere((w) => w.where('p.reservada', false).orWhere('pa.codigo_legado', ADMIN_ORIGINAL));
  if (opcoes?.apenasAlcances?.length) q.whereIn('pp.alcance', opcoes.apenasAlcances);
  if (opcoes?.somenteIds?.length) q.whereIn('u.id', opcoes.somenteIds);
  if (opcoes?.excluirCodigoLegado?.length) {
    q.andWhere((w) => w.whereNull('pa.codigo_legado').orWhereNotIn('pa.codigo_legado', opcoes.excluirCodigoLegado!));
  }
  if (opcoes?.exigirUnidadeSvo) {
    q.andWhere((w) => w.whereNot('pp.alcance', 'UNIDADES').orWhereExists(
      conn('gestores_unidades as gu')
        .join('unidades as un', 'un.id', 'gu.unidade_id')
        .whereRaw('gu.usuario_id = u.id')
        .where('un.nome', UNIDADES.SVO),
    ));
  }
  const rows = await q.distinct('u.id').orderBy('u.id').pluck('u.id');
  return rows.map(Number);
}

export function vinculacaoUnidadeSvo(ator: AutorizacaoAtual, conexao: ConexaoRBAC, travar = false): Promise<boolean> {
  return unidadeModel.estaAssociadoPorNome(UNIDADES.SVO, ator.id, conexao, travar);
}
