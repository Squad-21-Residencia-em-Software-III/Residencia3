import { createHmac } from 'node:crypto';
import type { Request, RequestHandler, Response } from 'express';
import { ipKeyGenerator } from 'express-rate-limit';
import { db } from '../config/database';
import { env } from '../config/env';
import { AppError } from '../errors/AppError';
import { logFalha } from './logRequisicao';

const TABELA = 'limites_portal_svo';
type Operacao = 'geocodificar' | 'cadastrar' | 'acompanhar' | 'recuperar';
const COTAS: Record<Operacao, { porIp: number; porOperacao: number; simultaneas: number }> = {
  geocodificar: { porIp: 12, porOperacao: 18, simultaneas: 2 },
  cadastrar: { porIp: 12, porOperacao: 40, simultaneas: 4 },
  acompanhar: { porIp: 20, porOperacao: 40, simultaneas: 4 },
  recuperar: { porIp: 15, porOperacao: 30, simultaneas: 4 },
};

class CotaExcedida extends Error {
  constructor(readonly segundos: number) {
    super('Cota do portal excedida');
  }
}

function excedida(res: Response, segundos: number): void {
  res.set('Retry-After', String(segundos)).status(429).json({
    erro: 'Muitas requisições ao portal. Aguarde e tente novamente.',
    codigo: 'PORTAL_LIMITE',
  });
}

async function limparCotasExpiradas(agora: number, res: Response): Promise<void> {
  try {
    // Limpeza em transação curta separada da transação quente das cotas, pulando linhas bloqueadas.
    await db.transaction(async (trx) => {
      const expiradas = trx(TABELA)
        .select('expira_em', 'escopo')
        .where('expira_em', '<=', agora - 60)
        .orderBy('expira_em')
        .limit(50)
        .forUpdate()
        .skipLocked();
      await trx(TABELA).whereIn(['expira_em', 'escopo'], expiradas).delete();
    });
  } catch {
    logFalha(res, 'ERRO_INTERNO');
  }
}

async function consumirCota(operacao: Operacao, ip: string): Promise<number> {
  return db.transaction(async (trx) => {
    // Hora do PostgreSQL para que réplicas usem a mesma janela.
    const { rows: [{ agora }] } = await trx.raw<{ rows: { agora: number }[] }>(
      'SELECT floor(extract(epoch FROM transaction_timestamp()))::double precision AS agora',
    );
    const cotas = COTAS[operacao];
    const chaveIp = createHmac('sha256', env.jwtSecret).update('portal-svo:' + ipKeyGenerator(ip)).digest('hex');
    // Cadastro possui orçamento reservado (rajada + minuto + operação + IP) isolado das rotas auxiliares,
    // impedindo que saturação em acompanhamento, recuperação ou mapas bloqueie o registro de óbito.
    const janelas = operacao === 'cadastrar'
      ? [
          { escopo: 'cadastrar:rajada', duracao: 10, limite: 12 },
          { escopo: 'cadastrar', duracao: 60, limite: cotas.porOperacao },
          { escopo: 'cadastrar:' + chaveIp, duracao: 60, limite: cotas.porIp },
        ]
      : [
          { escopo: 'portal:auxiliar:rajada', duracao: 10, limite: 16 },
          { escopo: 'portal:auxiliar:minuto', duracao: 60, limite: 40 },
          { escopo: operacao, duracao: 60, limite: cotas.porOperacao },
          { escopo: operacao + ':' + chaveIp, duracao: 60, limite: cotas.porIp },
        ];
    for (const { escopo, duracao, limite } of janelas) {
      const expira = agora - agora % duracao + duracao;
      const { rowCount } = await trx.raw<{ rowCount: number }>(
        `INSERT INTO ?? (expira_em, escopo, total) VALUES (?, ?, 1)
           ON CONFLICT (expira_em, escopo) DO UPDATE SET total = ??.total + 1
             WHERE ??.total < ?`,
        [TABELA, expira, escopo, TABELA, TABELA, limite],
      );
      if (rowCount === 0) throw new CotaExcedida(expira - agora);
    }
    return agora;
  });
}

const emCurso: Record<Operacao, number> = {
  geocodificar: 0, cadastrar: 0, acompanhar: 0, recuperar: 0,
};

async function reservar(operacao: Operacao, req: Request, res: Response): Promise<(() => void) | undefined> {
  if (emCurso[operacao] >= COTAS[operacao].simultaneas) {
    excedida(res, 1);
    return;
  }
  emCurso[operacao]++;
  let liberada = false;
  const liberar = () => {
    if (liberada) return;
    liberada = true;
    emCurso[operacao]--;
  };
  try {
    const agora = await consumirCota(operacao, req.ip ?? req.socket.remoteAddress ?? 'desconhecido');
    await limparCotasExpiradas(agora, res);
    if (!res.headersSent && !res.destroyed) return liberar;
  } catch (erro) {
    if (erro instanceof CotaExcedida) {
      if (!res.headersSent && !res.destroyed) excedida(res, erro.segundos);
    } else {
      logFalha(res, 'ERRO_INTERNO');
      if (!res.headersSent && !res.destroyed) {
        liberar();
        throw erro;
      }
    }
  }
  liberar();
  return undefined;
}

export function protegerTrabalhoPortalSvo(
  operacao: Operacao,
  executar: (req: Request, res: Response) => Promise<void>,
): RequestHandler {
  return async (req, res) => {
    const liberar = await reservar(operacao, req, res);
    if (!liberar) return;
    try {
      await executar(req, res);
    } finally {
      liberar();
    }
  };
}

// O campo é removido antes da validação estrita do contrato de criação.
export function validarHoneypotPortalSvo(req: Request): void {
  const campo = req.body?.website_hp;
  if (campo !== undefined && campo !== '') {
    throw new AppError('Dados inválidos.', 400, 'PORTAL_DADOS_INVALIDOS');
  }
  if (campo === '') delete req.body.website_hp;
}

export const verificarHoneypotPortalSvo: RequestHandler = (req, _res, next) => {
  validarHoneypotPortalSvo(req);
  next();
};
