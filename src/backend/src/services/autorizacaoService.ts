import type { Knex } from 'knex';
import { UNIDADES } from '../constants/unidades';
import { unidadeModel } from '../models/unidadeModel';
import { db } from '../config/database';
import { AppError } from '../errors/AppError';
import {
  classesAcessoModel,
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
interface RecursoAutorizavel {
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

export async function carregarAutorizacaoDaSessao(token: string, trx: Knex.Transaction, bloquear = true) {
  const { authService } = await import('./authService.js');
  const usuario = await authService.usuarioDoToken(token, trx, bloquear);
  return carregarAutorizacao(usuario.id, trx);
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

export function vinculacaoUnidadeSvo(ator: AutorizacaoAtual, conexao: ConexaoRBAC, travar = false): Promise<boolean> {
  return unidadeModel.estaAssociadoPorNome(UNIDADES.SVO, ator.id, conexao, travar);
}
