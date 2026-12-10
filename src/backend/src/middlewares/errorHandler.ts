import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { AppError } from '../errors/AppError';
import { logFalha } from './logRequisicao';

const VIOLACAO_UNIQUE_POSTGRES = '23505';
// statement_timeout atingido: o PostgreSQL cancelou a consulta
const CONSULTA_CANCELADA_POSTGRES = '57014';
const COLUNA_AUSENTE_POSTGRES = '42703';
const TABELA_AUSENTE_POSTGRES = '42P01';
const PERMISSAO_NEGADA_POSTGRES = '42501';

const OPERACAO_DEMORADA = 'A operação demorou mais que o permitido. Tente novamente.';

type DiagnosticoPostgres = {
  code?: string;
  table?: string;
  column?: string;
  routine?: string;
  message?: string;
};

function diagnosticosPostgres(err: unknown): DiagnosticoPostgres[] {
  const visitados = new Set<object>();
  let atual = err;
  const diagnosticos: DiagnosticoPostgres[] = [];

  while (typeof atual === 'object' && atual !== null && !visitados.has(atual)) {
    visitados.add(atual);
    if ('code' in atual && typeof atual.code === 'string') {
      diagnosticos.push({
        code: atual.code,
        table: 'table' in atual && typeof atual.table === 'string' ? atual.table : undefined,
        column: 'column' in atual && typeof atual.column === 'string' ? atual.column : undefined,
        routine: 'routine' in atual && typeof atual.routine === 'string' ? atual.routine : undefined,
        message: 'message' in atual && typeof atual.message === 'string' ? atual.message : undefined,
      });
    }
    atual = 'cause' in atual ? atual.cause : undefined;
  }

  return diagnosticos;
}

type IdentificadorDiagnostico = { partes: string[]; relacao?: string };

function lerIdentificador(texto: string, inicio: number): { valor: string; fim: number } | undefined {
  if (texto[inicio] === '"') {
    let valor = '';
    for (let indice = inicio + 1; indice < texto.length; indice += 1) {
      if (texto[indice] !== '"') {
        valor += texto[indice];
      } else if (texto[indice + 1] === '"') {
        valor += '"';
        indice += 1;
      } else {
        return { valor, fim: indice + 1 };
      }
    }
    return undefined;
  }

  const inicioValido = (caractere: string | undefined) => Boolean(caractere && /[A-Za-z_]/.test(caractere));
  const caractereValido = (caractere: string | undefined) => Boolean(caractere && /[A-Za-z0-9_$]/.test(caractere));
  if (!inicioValido(texto[inicio])) return undefined;
  let fim = inicio + 1;
  while (caractereValido(texto[fim])) fim += 1;
  return { valor: texto.slice(inicio, fim).toLowerCase(), fim };
}

function lerNomeQualificado(texto: string): string[] | undefined {
  const partes: string[] = [];
  let indice = 0;
  while (indice < texto.length) {
    const identificador = lerIdentificador(texto, indice);
    if (!identificador) return undefined;
    partes.push(identificador.valor);
    indice = identificador.fim;
    if (indice === texto.length) return partes;
    if (texto[indice] !== '.') return undefined;
    indice += 1;
  }
  return undefined;
}

function diagnosticoPostgresNoFim(message: string | undefined, prefixo: string, sufixo: string): string | undefined {
  if (!message) return undefined;
  if (message.startsWith(prefixo) && message.endsWith(sufixo)) return message;

  // Knex acrescenta a mensagem do PostgreSQL ao texto da consulta no formato "SQL - <diagnóstico>".
  const separador = ` - ${prefixo}`;
  const inicio = message.lastIndexOf(separador);
  if (inicio < 0) return undefined;
  const diagnostico = message.slice(inicio + 3);
  return diagnostico.endsWith(sufixo) ? diagnostico : undefined;
}

function identificarColunaNoDiagnostico(message: string | undefined): IdentificadorDiagnostico | undefined {
  const prefixo = 'column ';
  const sufixo = ' does not exist';
  const diagnostico = diagnosticoPostgresNoFim(message, prefixo, sufixo);
  if (!diagnostico) return undefined;
  const corpo = diagnostico.slice(prefixo.length, -sufixo.length);
  const marcadorRelacao = ' of relation ';
  const posicaoRelacao = corpo.indexOf(marcadorRelacao);
  const nomeColuna = posicaoRelacao < 0 ? corpo : corpo.slice(0, posicaoRelacao);
  const partes = lerNomeQualificado(nomeColuna);
  if (!partes) return undefined;
  if (posicaoRelacao < 0) return { partes };
  const relacao = lerNomeQualificado(corpo.slice(posicaoRelacao + marcadorRelacao.length));
  return relacao?.length === 1 ? { partes, relacao: relacao[0] } : undefined;
}

function identificarRelacaoAusente(message: string | undefined): string | undefined {
  const prefixo = 'relation "';
  const sufixo = '" does not exist';
  const diagnostico = diagnosticoPostgresNoFim(message, prefixo, sufixo);
  if (!diagnostico) return undefined;
  const partes = lerNomeQualificado(diagnostico.slice(prefixo.length, -sufixo.length));
  return partes?.length === 1 ? partes[0] : undefined;
}

type IncompatibilidadeSchema = 'SOLICITACOES' | 'MATERIAL_SENSIVEL' | 'SVO';

function classificarIncompatibilidadeSchema(err: unknown, req: Request, res: Response): IncompatibilidadeSchema | undefined {
  const caminho = req.path;
  const rotaSolicitacoes = /^\/api\/solicitacoes-viagem(?:\/|$)/.test(caminho);
  // Rotas comprovadamente SVO, incluindo consultas e roteiros que não usam o prefixo /ordens-svo.
  // Rotas genéricas de viagem ficam fora porque podem executar operações ADM ou SVO.
  const rotaSvoExclusiva = /^\/api\/viagens\/(?:ordens-svo(?:\/|$)|coletas-svo\/minhas(?:\/|$)|deslocamentos-svo(?:\/|$)|svo\/\d+\/(?:historico-geografico(?:\/|$)|ficha(?:\/|$)))/.test(caminho);
  const rotaCriacaoCompartilhada = req.method === 'POST' && /^\/api\/viagens\/?$/.test(caminho);
  const rotaAcaoCompartilhada = req.method === 'PATCH' && /^\/api\/viagens\/\d+\/(?:iniciar|finalizar|cancelar)$/.test(caminho);
  const rotaDecisaoCancelamentoSvo = req.method === 'PATCH' && /^\/api\/solicitacoes-svo\/\d+\/pedido-cancelamento\/decidir$/.test(caminho);
  const rotaCompartilhada = rotaCriacaoCompartilhada || rotaAcaoCompartilhada || rotaDecisaoCancelamentoSvo;
  const contextoSvoDaRota = rotaSvoExclusiva || (rotaCompartilhada && res.locals?.operacaoViagem === 'SVO');

  for (const diagnostico of diagnosticosPostgres(err)) {
    if (diagnostico.code === COLUNA_AUSENTE_POSTGRES) {
      const detalhe = identificarColunaNoDiagnostico(diagnostico.message);
      const coluna = diagnostico.column || detalhe?.partes.at(-1);
      const qualificador = detalhe?.partes.length && detalhe.partes.length > 1 ? detalhe.partes.slice(0, -1).join('.') : undefined;
      const tabelaConflitante = Boolean(diagnostico.table && diagnostico.table !== 'solicitacoes_viagem') ||
        Boolean(detalhe?.relacao && detalhe.relacao !== 'solicitacoes_viagem');
      const confirmacaoDeTabela = !tabelaConflitante &&
        (diagnostico.table === 'solicitacoes_viagem' || detalhe?.relacao === 'solicitacoes_viagem');
      const aliasSolicitacaoConhecido = !qualificador || qualificador === 'sv';
      const contextoSolicitacao = rotaSolicitacoes && diagnostico.routine && !tabelaConflitante && aliasSolicitacaoConhecido;
      const rotinaDeColunaAusente = ['errorMissingColumn', 'checkInsertTargets'].includes(diagnostico.routine ?? '');
      if (coluna === 'material_sensivel' && (confirmacaoDeTabela || (contextoSolicitacao && rotinaDeColunaAusente))) {
        return 'MATERIAL_SENSIVEL';
      }
      if (coluna === 'criado_em' && (confirmacaoDeTabela || (contextoSolicitacao && rotinaDeColunaAusente))) {
        return 'SOLICITACOES';
      }
      const tabelaSvoConflitante = Boolean(diagnostico.table && diagnostico.table !== 'ordens_svo') ||
        Boolean(detalhe?.relacao && detalhe.relacao !== 'ordens_svo');
      const contextoSvo = contextoSvoDaRota && rotinaDeColunaAusente && !tabelaSvoConflitante && (!qualificador || qualificador === 'o');
      if (coluna === 'liberada_em' && contextoSvo) {
        return 'SVO';
      }
    }

    if (diagnostico.code === TABELA_AUSENTE_POSTGRES) {
      const relacaoNoDiagnostico = identificarRelacaoAusente(diagnostico.message);
      if (diagnostico.table && relacaoNoDiagnostico && diagnostico.table !== relacaoNoDiagnostico) continue;
      const tabela = diagnostico.table || relacaoNoDiagnostico;
      if (['alertas_atraso_svo', 'ordens_svo_integrantes'].includes(tabela ?? '') && contextoSvoDaRota) {
        return 'SVO';
      }
    }
  }

  return undefined;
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

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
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

  const incompatibilidadeSchema = classificarIncompatibilidadeSchema(err, req, res);
  if (incompatibilidadeSchema === 'MATERIAL_SENSIVEL') {
    logFalha(res, 'SCHEMA_SOLICITACOES');
    res.status(503).json({ erro: 'O registro de material sensível ainda não está disponível: o banco precisa ser atualizado.' });
    return;
  }
  if (incompatibilidadeSchema === 'SOLICITACOES') {
    logFalha(res, 'SCHEMA_SOLICITACOES');
    res.status(503).json({ erro: 'A estrutura de solicitações ainda precisa ser atualizada pelo procedimento de banco de dados.' });
    return;
  }
  if (incompatibilidadeSchema === 'SVO') {
    logFalha(res, 'SCHEMA_SVO');
    res.status(503).json({ erro: 'A agenda SVO ainda não está disponível: a estrutura do banco precisa ser atualizada pela equipe responsável.' });
    return;
  }

  if (diagnosticosPostgres(err).some(({ code }) => code === PERMISSAO_NEGADA_POSTGRES)) {
    logFalha(res, 'BANCO_PERMISSAO_NEGADA');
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
