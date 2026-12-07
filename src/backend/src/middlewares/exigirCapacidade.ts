import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { db } from '../config/database';
import { AppError } from '../errors/AppError';
import {
  carregarAutorizacao,
  operacaoDaFrota,
  permiteCapacidade,
  vinculacaoUnidadeSvo,
  type AutorizacaoAtual,
  type RecursoAutorizavel,
} from '../services/autorizacaoService';
import { usuarioAutenticado } from './autenticar';

/** Autorização vigente da requisição: classe e concessões lidas no servidor, nunca do JWT. */
export interface AutorizacaoRequisicao {
  ator: AutorizacaoAtual;
  associadoSvo: boolean;
  associadoSvoVerificado?: boolean;
}

export async function autorizacaoDaRequisicao(req: Request, exigirVerificacaoSvo = false): Promise<AutorizacaoRequisicao> {
  if (!req.autorizacao) {
    const ator = await carregarAutorizacao(usuarioAutenticado(req).id, db);
    req.autorizacao = { ator, associadoSvo: false, associadoSvoVerificado: false };
  }
  if (exigirVerificacaoSvo && !req.autorizacao.associadoSvoVerificado) {
    const precisaUnidade = req.autorizacao.ator.concessoes.some((c) => c.operacao === 'SVO' && c.alcance === 'UNIDADES');
    req.autorizacao.associadoSvo = precisaUnidade ? await vinculacaoUnidadeSvo(req.autorizacao.ator, db) : false;
    req.autorizacao.associadoSvoVerificado = true;
  }
  return req.autorizacao;
}

// A associação à unidade SVO só vale para a operação SVO; os demais vínculos vêm do recurso.
export function permiteNaRequisicao(autorizacao: AutorizacaoRequisicao, codigo: string, recurso: RecursoAutorizavel): boolean {
  return permiteCapacidade(autorizacao.ator, codigo, {
    ...recurso,
    unidadeAssociada: recurso.unidadeAssociada ?? (recurso.operacao === 'SVO' ? autorizacao.associadoSvo : undefined),
  });
}

/** Alguma concessão efetiva de uma das ações, com a associação SVO exigida pelo alcance UNIDADES. */
export function possuiConcessaoEfetiva(autorizacao: AutorizacaoRequisicao, ...codigos: string[]): boolean {
  return autorizacao.ator.concessoes.some((c) => codigos.includes(c.codigo)
    && !(c.operacao === 'SVO' && c.alcance === 'UNIDADES' && !autorizacao.associadoSvo));
}

/**
 * Porta de entrada da rota: nega por padrão quando a classe efetiva não possui nenhuma das ações.
 * O recurso persistido (frota, titularidade, vínculo) continua sendo decidido pelo serviço de domínio.
 */
export function exigirCapacidade(...codigos: string[]): RequestHandler {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const base = await autorizacaoDaRequisicao(req, false);
    const precisaSvo = base.ator.concessoes.some(
      (c) => codigos.includes(c.codigo) && c.operacao === 'SVO' && c.alcance === 'UNIDADES',
    );
    const autorizacao = precisaSvo ? await autorizacaoDaRequisicao(req, true) : base;
    if (!possuiConcessaoEfetiva(autorizacao, ...codigos)) {
      const faltaUnidade = autorizacao.ator.concessoes.some((c) => codigos.includes(c.codigo)
        && c.operacao === 'SVO' && c.alcance === 'UNIDADES');
      throw new AppError(
        faltaUnidade ? 'Você não está associado à unidade SVO' : 'Você não tem permissão para acessar este recurso',
        403,
      );
    }
    next();
  };
}

/**
 * Porta de entrada da rota restrita a uma operação específica (ADM ou SVO).
 */
export function exigirCapacidadeNaOperacao(codigo: string, operacao: 'ADM' | 'SVO'): RequestHandler {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const base = await autorizacaoDaRequisicao(req, false);
    const concessao = base.ator.concessoes.find((c) => c.codigo === codigo && c.operacao === operacao);
    if (!concessao) {
      throw new AppError('Você não tem permissão para acessar este recurso', 403);
    }
    if (operacao === 'SVO' && concessao.alcance === 'UNIDADES') {
      const autorizacao = await autorizacaoDaRequisicao(req, true);
      if (!autorizacao.associadoSvo) {
        throw new AppError('Você não está associado à unidade SVO', 403);
      }
    }
    next();
  };
}

type OrigemFrota = 'veiculo-param' | 'veiculo-body' | 'veiculo-query' | 'multa';

/**
 * Defesa em profundidade na borda da rota: pré-verifica a frota do veículo/multa usando as
 * concessões efetivas da classe (o serviço ainda revalida sob FOR UPDATE contra concorrência).
 */
export function restringirFrotaPorCapacidade(codigo: string, origem: OrigemFrota): RequestHandler {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const autorizacao = await autorizacaoDaRequisicao(req, false);
    const precisaSvo = autorizacao.ator.concessoes.some(
      (c) => c.codigo === codigo && c.operacao === 'SVO' && c.alcance === 'UNIDADES',
    );
    if (precisaSvo) await autorizacaoDaRequisicao(req, true);
    const podeAdm = permiteNaRequisicao(autorizacao, codigo, { operacao: 'ADM' });
    const podeSvo = permiteNaRequisicao(autorizacao, codigo, { operacao: 'SVO' });
    if (podeAdm && podeSvo) return next();

    const ids: number[] = [];
    if (origem === 'veiculo-param') ids.push(Number(req.params.veiculoId));
    if (origem === 'veiculo-body' && req.body?.veiculo_id != null) ids.push(Number(req.body.veiculo_id));
    if (origem === 'veiculo-query' && req.query?.veiculo_id != null) ids.push(Number(req.query.veiculo_id));
    if (origem === 'multa') {
      const id = Number(req.params.id);
      if (Number.isInteger(id) && id > 0 && id <= 2147483647) {
        const registro = await db('multas').where({ id }).first('veiculo_id');
        if (registro) ids.push(Number(registro.veiculo_id));
      }
      if (req.body?.veiculo_id != null) ids.push(Number(req.body.veiculo_id));
    }
    for (const id of ids) {
      if (!Number.isInteger(id) || id <= 0 || id > 2147483647) continue;
      const veiculo = await db('veiculos').where({ id }).first('tipo_frota');
      if (!veiculo) throw new AppError('Veículo não encontrado', 404);
      const op = operacaoDaFrota(veiculo.tipo_frota);
      if (!op || !permiteNaRequisicao(autorizacao, codigo, { operacao: op })) {
        throw new AppError(
          veiculo.tipo_frota === 'SVO' ? 'Acesso não autorizado a veículo SVO' : 'Acesso não autorizado a veículo administrativo',
          403,
        );
      }
    }
    next();
  };
}
