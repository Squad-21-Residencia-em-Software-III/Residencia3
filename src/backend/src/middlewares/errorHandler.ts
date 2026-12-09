import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { AppError } from '../errors/AppError';
import { logFalha } from './logRequisicao';

const VIOLACAO_UNIQUE_POSTGRES = '23505';
// statement_timeout atingido: o PostgreSQL cancelou a consulta
const CONSULTA_CANCELADA_POSTGRES = '57014';

const OPERACAO_DEMORADA = 'A operação demorou mais que o permitido. Tente novamente.';

function colunaSolicitacaoAusente(err: unknown, colunaEsperada: string): boolean {
  const visitados = new Set<object>();
  let atual = err;

  while (typeof atual === 'object' && atual !== null && !visitados.has(atual)) {
    visitados.add(atual);
    if (
      'code' in atual && atual.code === '42703' &&
      'table' in atual && atual.table === 'solicitacoes_viagem' &&
      'column' in atual && atual.column === colunaEsperada
    ) {
      return true;
    }
    atual = 'cause' in atual ? atual.cause : undefined;
  }

  return false;
}

function tempoEsgotadoNoBanco(err: object): string | undefined {
  if ('code' in err && err.code === CONSULTA_CANCELADA_POSTGRES) return OPERACAO_DEMORADA;
  // query_timeout do driver pg (lado do cliente)
  if (err instanceof Error && err.message === 'Query read timeout') return OPERACAO_DEMORADA;
  // Nenhuma conexão livre no pool dentro de acquireTimeoutMillis
  if (err instanceof Error && err.name === 'KnexTimeoutError') return 'Banco de dados ocupado. Tente novamente em instantes.';
  return undefined;
}

export function rotaNaoEncontrada(_req: Request, res: Response): void {
  res.status(404).json({ erro: 'Rota não encontrada' });
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  // A resposta já foi enviada (ex.: tempo limite da requisição); não há o que responder
  if (res.headersSent) {
    return;
  }

  if (err instanceof AppError) {
    // 503 é indisponibilidade prevista (ex.: armazenamento das fotos não configurado): a mensagem é para o usuário
    if (err.statusCode >= 500 && err.statusCode !== 503) {
      logFalha(res, 'ERRO_INTERNO');
      res.status(err.statusCode).json({ erro: 'Erro interno do servidor' });
      return;
    }
    res.status(err.statusCode).json({
      erro: err.message,
      ...(err.codigo ? { codigo: err.codigo } : {}),
      ...(err.contexto === undefined ? {} : { contexto: err.contexto }),
    });
    return;
  }

  if (err instanceof ZodError) {
    res.status(400).json({
      erro: 'Dados inválidos',
      detalhes: err.issues.map((issue) => ({
        campo: issue.code === 'unrecognized_keys' ? issue.keys.join(', ') : issue.path.join('.'),
        mensagem: issue.message,
      })),
    });
    return;
  }

  // Use os campos de diagnóstico do PostgreSQL, não a mensagem/SQL montada pelo Knex.
  if (colunaSolicitacaoAusente(err, 'material_sensivel')) {
    res.status(503).json({ erro: 'O registro de material sensível ainda não está disponível: o banco precisa ser atualizado.' });
    return;
  }
  if (colunaSolicitacaoAusente(err, 'criado_em')) {
    res.status(503).json({ erro: 'A estrutura de solicitações ainda precisa ser atualizada pelo procedimento de banco de dados.' });
    return;
  }
  if (typeof err === 'object' && err !== null && 'code' in err && 'message' in err &&
      ((err.code === '42703' && String(err.message).includes('liberada_em')) ||
       (err.code === '42P01' && /alertas_atraso_svo|ordens_svo_integrantes/.test(String(err.message))))) {
    res.status(503).json({ erro: 'A agenda SVO ainda não está disponível: a estrutura do banco precisa ser atualizada pela equipe responsável.' });
    return;
  }

  if (typeof err === 'object' && err !== null && 'type' in err && err.type === 'entity.parse.failed') {
    res.status(400).json({ erro: 'JSON inválido no corpo da requisição' });
    return;
  }

  // Corpo acima do limite do express.json (100 KB)
  if (typeof err === 'object' && err !== null && 'type' in err && err.type === 'entity.too.large') {
    res.status(413).json({ erro: 'O corpo da requisição excede o limite de 100 KB' });
    return;
  }

  if (typeof err === 'object' && err !== null && 'code' in err && err.code === VIOLACAO_UNIQUE_POSTGRES) {
    res.status(409).json({ erro: 'Registro duplicado: já existe um cadastro com estes dados' });
    return;
  }

  if (typeof err === 'object' && err !== null && 'code' in err && ['23503', '23514'].includes(String(err.code)) &&
      'constraint' in err && err.constraint === 'usuario_disponivel_para_vinculo') {
    res.status(409).json({ erro: 'A conta não está disponível para novos vínculos.', codigo: 'USUARIO_INDISPONIVEL' });
    return;
  }

  const tempoEsgotado = typeof err === 'object' && err !== null ? tempoEsgotadoNoBanco(err) : undefined;
  if (tempoEsgotado) {
    logFalha(res, 'BANCO_TIMEOUT');
    res.set('Retry-After', '5').status(503).json({ erro: tempoEsgotado });
    return;
  }

  logFalha(res, 'ERRO_INTERNO');
  res.status(500).json({ erro: 'Erro interno do servidor' });
}
