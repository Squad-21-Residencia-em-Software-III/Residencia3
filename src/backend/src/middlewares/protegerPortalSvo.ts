import { createHmac } from 'node:crypto';
import type { Request, RequestHandler, Response } from 'express';
import { ipKeyGenerator } from 'express-rate-limit';
import { db } from '../config/database';
import { env } from '../config/env';
import { AppError } from '../errors/AppError';
import { logFalha } from './logRequisicao';

const TABELA = 'limites_portal_svo';
type Operacao = 'geocodificar' | 'cadastrar' | 'acompanhar' | 'recuperar';

// Tetos por IP (rajada 10 s e minuto) ficam bem abaixo dos tetos globais compartilhados
// para que uma única origem abusiva nunca bloqueie hospitais legítimos em outros IPs/NATs.
export const COTAS_PORTAL_SVO: Record<
  Operacao,
  { rajadaPorIp: number; porIp: number; rajadaGlobal: number; porOperacao: number; simultaneas: number }
> = {
  geocodificar: { rajadaPorIp: 6, porIp: 12, rajadaGlobal: 80, porOperacao: 60, simultaneas: 2 },
  cadastrar: { rajadaPorIp: 6, porIp: 12, rajadaGlobal: 36, porOperacao: 120, simultaneas: 4 },
  acompanhar: { rajadaPorIp: 16, porIp: 20, rajadaGlobal: 80, porOperacao: 120, simultaneas: 4 },
  recuperar: { rajadaPorIp: 8, porIp: 15, rajadaGlobal: 80, porOperacao: 90, simultaneas: 4 },
};
const TETO_AUXILIAR_RAJADA = 80;
const TETO_AUXILIAR_MINUTO = 240;
const INTERVALO_LIMPEZA_MS = 30_000;

export interface OpcoesProtecaoPortalSvo {
  /**
   * Checagem síncrona barata (honeypot ou estrutura mínima de entrada, sem I/O).
   * Quando retorna true, apenas as cotas por IP são cobradas (nunca os contadores globais compartilhados),
   * impedindo que tráfego inválido de um único IP esgote o orçamento de outros hospitais.
   */
  entradaInvalida?: (req: Request) => boolean;
}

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

let proximaLimpezaMs = 0;
let limpezaEmAndamento = false;

export async function executarLimpezaCotasExpiradas(agora?: number): Promise<void> {
  if (limpezaEmAndamento) return;
  limpezaEmAndamento = true;
  try {
    // Limpeza em transação curta separada da linha quente das cotas e fora da vaga de concorrência,
    // pulando linhas bloqueadas para não serializar requisições ativas.
    await db.transaction(async (trx) => {
      const referencia =
        agora ??
        (
          await trx.raw<{ rows: { agora: number }[] }>(
            'SELECT floor(extract(epoch FROM transaction_timestamp()))::double precision AS agora',
          )
        ).rows[0]!.agora;
      const expiradas = trx(TABELA)
        .select('expira_em', 'escopo')
        .where('expira_em', '<=', referencia - 60)
        .orderBy('expira_em')
        .limit(50)
        .forUpdate()
        .skipLocked();
      await trx(TABELA).whereIn(['expira_em', 'escopo'], expiradas).delete();
    });
  } catch {
    // Limpeza oportunista em segundo plano não marca uma resposta já bem-sucedida como ERRO_INTERNO.
  } finally {
    limpezaEmAndamento = false;
  }
}

function agendarLimpezaCotasExpiradas(agora: number): void {
  const agoraMs = Date.now();
  if (limpezaEmAndamento || agoraMs < proximaLimpezaMs) return;
  proximaLimpezaMs = agoraMs + INTERVALO_LIMPEZA_MS;
  setImmediate(() => {
    void executarLimpezaCotasExpiradas(agora);
  });
}

async function consumirCota(operacao: Operacao, ip: string, apenasPorIp: boolean): Promise<number> {
  return db.transaction(async (trx) => {
    // Hora do PostgreSQL para que réplicas usem a mesma janela.
    const { rows: [{ agora }] } = await trx.raw<{ rows: { agora: number }[] }>(
      'SELECT floor(extract(epoch FROM transaction_timestamp()))::double precision AS agora',
    );
    const cotas = COTAS_PORTAL_SVO[operacao];
    const chaveIp = createHmac('sha256', env.jwtSecret).update('portal-svo:' + ipKeyGenerator(ip)).digest('hex');

    // Escopos por IP são validados primeiro: um IP excedido falha antes de adquirir lock nas linhas globais.
    const janelas: Array<{ escopo: string; duracao: number; limite: number }> = [
      { escopo: operacao + ':rajada:' + chaveIp, duracao: 10, limite: cotas.rajadaPorIp },
      { escopo: operacao + ':' + chaveIp, duracao: 60, limite: cotas.porIp },
    ];

    if (!apenasPorIp) {
      // Cadastro possui orçamento global reservado (rajada + minuto) isolado das rotas auxiliares.
      if (operacao === 'cadastrar') {
        janelas.push(
          { escopo: 'cadastrar:rajada', duracao: 10, limite: cotas.rajadaGlobal },
          { escopo: 'cadastrar', duracao: 60, limite: cotas.porOperacao },
        );
      } else {
        janelas.push(
          { escopo: 'portal:auxiliar:rajada', duracao: 10, limite: TETO_AUXILIAR_RAJADA },
          { escopo: 'portal:auxiliar:minuto', duracao: 60, limite: TETO_AUXILIAR_MINUTO },
          { escopo: operacao, duracao: 60, limite: cotas.porOperacao },
        );
      }
    }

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

async function reservar(
  operacao: Operacao,
  req: Request,
  res: Response,
  apenasPorIp: boolean,
): Promise<(() => void) | undefined> {
  if (emCurso[operacao] >= COTAS_PORTAL_SVO[operacao].simultaneas) {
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
    const agora = await consumirCota(
      operacao,
      req.ip ?? req.socket.remoteAddress ?? 'desconhecido',
      apenasPorIp,
    );
    agendarLimpezaCotasExpiradas(agora);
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
  opcoes?: OpcoesProtecaoPortalSvo,
): RequestHandler {
  return async (req, res) => {
    const apenasPorIp = opcoes?.entradaInvalida ? opcoes.entradaInvalida(req) : false;
    const liberar = await reservar(operacao, req, res, apenasPorIp);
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
