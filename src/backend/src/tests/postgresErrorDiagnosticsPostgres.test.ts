import { randomUUID } from 'node:crypto';
import knex, { type Knex } from 'knex';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NextFunction, Request, Response } from 'express';
import { errorHandler } from '../middlewares/errorHandler';

const habilitado = process.env.PG_ERROR_DIAGNOSTICS_TESTS === '1';
const schema = `error_diag_test_${process.pid}`;
const role = `error_diag_role_${process.pid}`;
let db: Knex;
let roleCriada = false;

type Diagnostico = {
  code?: string;
  message?: string;
  detail?: string;
  hint?: string;
  position?: string;
  schema?: string;
  table?: string;
  column?: string;
  routine?: string;
};

function propriedadesPostgres(error: unknown): Diagnostico {
  const vistos = new Set<object>();
  let atual = error;
  while (typeof atual === 'object' && atual !== null && !vistos.has(atual)) {
    vistos.add(atual);
    const objeto = atual as Record<string, unknown>;
    if ('code' in objeto && typeof objeto.code === 'string') {
      const lerTexto = (chave: keyof Diagnostico) =>
        chave in objeto && typeof objeto[chave] === 'string' ? objeto[chave] as string : undefined;
      return {
        code: lerTexto('code'), message: lerTexto('message'), detail: lerTexto('detail'),
        hint: lerTexto('hint'), position: lerTexto('position'), schema: lerTexto('schema'),
        table: lerTexto('table'), column: lerTexto('column'), routine: lerTexto('routine'),
      };
    }
    atual = 'cause' in atual ? atual.cause : undefined;
  }
  throw new Error('A exceção não preservou o código PostgreSQL');
}

async function capturarErro(operacao: () => Promise<unknown>): Promise<unknown> {
  try {
    await operacao();
  } catch (error) {
    return error;
  }
  throw new Error('A consulta deveria ter falhado');
}

function respostaDaRota(error: unknown, path: string, operacaoViagem?: 'ADM' | 'SVO', method?: string) {
  let statusCode = 200;
  let body: unknown;
  const res = {
    headersSent: false,
    locals: { requestId: randomUUID(), operacaoViagem },
    status(code: number) { statusCode = code; return this; },
    json(value: unknown) { body = value; return this; },
  } as unknown as Response;
  const requestMethod = method ?? (/^\/api\/viagens\/\d+\/(?:iniciar|finalizar|cancelar)$/.test(path) ? 'PATCH' : 'GET');
  errorHandler(error, { path, method: requestMethod } as Request, res, (() => undefined) as NextFunction);
  return { statusCode, body };
}

describe.skipIf(!habilitado)('diagnósticos reais de erros PostgreSQL/Knex', () => {
  beforeAll(async () => {
    if (process.env.POSTGRES_HOST !== '127.0.0.1' || process.env.POSTGRES_DB !== 'frotas_teste') {
      throw new Error('Teste requer exclusivamente o PostgreSQL descartável da CI');
    }
    db = knex({
      client: 'pg',
      connection: {
        host: process.env.POSTGRES_HOST,
        port: Number(process.env.POSTGRES_PORT ?? '5432'),
        database: process.env.POSTGRES_DB,
        user: process.env.POSTGRES_USER,
        password: process.env.POSTGRES_PASSWORD,
        ssl: false,
      },
      pool: { min: 0, max: 1 },
    });
    const destino = await db.raw('SELECT current_database() AS database, inet_server_addr()::text AS address');
    expect(destino.rows[0].database).toBe('frotas_teste');
    expect(destino.rows[0].address).toMatch(/^(127\.|172\.(1[6-9]|2\d|3[01])\.|10\.|192\.168\.)/);

    await db.raw(`CREATE SCHEMA "${schema}"`);
    await db.raw(`CREATE TABLE "${schema}".solicitacoes_viagem (id integer PRIMARY KEY, material_sensivel boolean)`);
    await db.raw(`CREATE TABLE "${schema}".ordens_svo (id integer PRIMARY KEY)`);
    await db.raw(`CREATE ROLE "${role}" NOLOGIN`);
    roleCriada = true;
    await db.raw(`GRANT USAGE ON SCHEMA "${schema}" TO "${role}"`);
    await db.raw(`SET search_path TO "${schema}", public`);
  });

  afterAll(async () => {
    if (db) {
      await db.raw(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      if (roleCriada) await db.raw(`DROP ROLE IF EXISTS "${role}"`);
      await db.destroy();
    }
  });

  it('reproduz SELECT e alias de coluna ausente e captura os campos PG preservados por Knex', async () => {
    for (const sql of [
      'SELECT criado_em FROM solicitacoes_viagem',
      'SELECT sv.criado_em FROM solicitacoes_viagem AS sv',
      'SELECT material_sensivel, criado_em FROM solicitacoes_viagem',
    ]) {
      const erro = await capturarErro(() => db.raw(sql));
      const diagnostico = propriedadesPostgres(erro);
      expect(diagnostico).toMatchObject({ code: '42703', routine: 'errorMissingColumn' });
      expect(diagnostico.message).toContain('criado_em');
      expect(diagnostico.position).toBeTruthy();
      expect(diagnostico.column).toBeFalsy();
      expect(diagnostico.table).toBeFalsy();
      const resposta = respostaDaRota(new Error('Knex query error', { cause: erro }), '/api/solicitacoes-viagem');
      expect(resposta).toEqual({
        statusCode: 503,
        body: { erro: 'A estrutura de solicitações ainda precisa ser atualizada pelo procedimento de banco de dados.' },
      });
    }
  });

  it('reproduz INSERT e RETURNING com coluna inexistente', async () => {
    const insercao = await capturarErro(() => db.raw(
      'INSERT INTO solicitacoes_viagem (id, criado_em) VALUES (1, now())',
    ));
    const diagnosticoInsercao = propriedadesPostgres(insercao);
    expect(diagnosticoInsercao).toMatchObject({ code: '42703', routine: 'checkInsertTargets' });
    expect(diagnosticoInsercao.message).toContain('criado_em');
    expect(respostaDaRota(insercao, '/api/solicitacoes-viagem').statusCode).toBe(503);

    const retorno = await capturarErro(() => db.raw(
      'INSERT INTO solicitacoes_viagem (id) VALUES (2) RETURNING criado_em',
    ));
    const diagnosticoRetorno = propriedadesPostgres(retorno);
    expect(diagnosticoRetorno).toMatchObject({ code: '42703', routine: 'errorMissingColumn' });
    expect(diagnosticoRetorno.message).toContain('criado_em');
    expect(respostaDaRota(retorno, '/api/solicitacoes-viagem').statusCode).toBe(503);
  });

  it('classifica a ausência real de material_sensivel sem confundi-la com criado_em', async () => {
    await db.raw('ALTER TABLE solicitacoes_viagem DROP COLUMN material_sensivel');
    const erro = await capturarErro(() => db.raw(
      'SELECT material_sensivel FROM solicitacoes_viagem',
    ));
    const diagnostico = propriedadesPostgres(erro);
    expect(diagnostico).toMatchObject({ code: '42703', routine: 'errorMissingColumn' });
    expect(diagnostico.message).toContain('material_sensivel');
    expect(respostaDaRota(erro, '/api/solicitacoes-viagem')).toEqual({
      statusCode: 503,
      body: { erro: 'O registro de material sensível ainda não está disponível: o banco precisa ser atualizado.' },
    });
  });

  it('distingue tabela SVO ausente de coluna SVO ausente', async () => {
    const coluna = await capturarErro(() => db.raw('SELECT o.liberada_em FROM ordens_svo AS o'));
    expect(propriedadesPostgres(coluna)).toMatchObject({ code: '42703', routine: 'errorMissingColumn' });
    expect(respostaDaRota(coluna, '/api/viagens/12/finalizar', 'SVO').statusCode).toBe(503);
    expect(respostaDaRota(coluna, '/api/viagens', 'SVO', 'POST').statusCode).toBe(503);
    expect(respostaDaRota(coluna, '/api/viagens', 'ADM', 'POST').statusCode).toBe(500);

    const integranteAusente = await capturarErro(() => db.raw('SELECT * FROM ordens_svo_integrantes'));
    expect(propriedadesPostgres(integranteAusente)).toMatchObject({ code: '42P01', routine: 'parserOpenTable' });
    expect(respostaDaRota(integranteAusente, '/api/viagens/coletas-svo/minhas').statusCode).toBe(503);

    for (const tabela of ['alertas_atraso_svo']) {
      const erro = await capturarErro(() => db.raw(`SELECT * FROM "${tabela}"`));
      expect(propriedadesPostgres(erro)).toMatchObject({ code: '42P01', routine: 'parserOpenTable' });
      expect(respostaDaRota(erro, '/api/viagens/12/finalizar', 'SVO').statusCode).toBe(503);
      expect(respostaDaRota(erro, '/api/solicitacoes-svo/12/pedido-cancelamento/decidir', 'SVO', 'PATCH').statusCode).toBe(503);
      expect(respostaDaRota(erro, '/api/solicitacoes-svo/12/pedido-cancelamento/decidir', undefined, 'PATCH').statusCode).toBe(500);
    }
  });

  it('mantém permission denied como erro genérico, sem classificar como migration', async () => {
    const erro = await capturarErro(() => db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL ROLE "${role}"`);
      await trx.raw('SELECT id FROM solicitacoes_viagem');
    }));
    expect(propriedadesPostgres(erro)).toMatchObject({ code: '42501' });
    expect(respostaDaRota(erro, '/api/solicitacoes-viagem')).toEqual({
      statusCode: 500,
      body: { erro: 'Erro interno do servidor' },
    });
  });
});
