import { describe, expect, it, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';
import { errorHandler } from '../middlewares/errorHandler';

describe('classificação de incompatibilidades do schema', () => {
  const respostaPara = (erro: unknown, path = '/api/solicitacoes-viagem', operacaoViagem?: 'ADM' | 'SVO', method?: string) => {
    const json = vi.fn();
    const res = { headersSent: false, locals: { requestId: 'teste', operacaoViagem }, status: vi.fn().mockReturnValue({ json }) } as unknown as Response;
    const requestMethod = method ?? (/^\/api\/viagens\/\d+\/(?:iniciar|finalizar|cancelar)$/.test(path) ? 'PATCH' : 'GET');
    errorHandler(erro, { path, method: requestMethod } as Request, res, vi.fn() as NextFunction);
    return { status: res.status, json };
  };

  it('identifica material_sensivel pelos metadados do PostgreSQL', () => {
    const { status, json } = respostaPara({
      code: '42703',
      table: 'solicitacoes_viagem',
      column: 'material_sensivel',
      message: 'select material_sensivel, criado_em from solicitacoes_viagem - column does not exist',
    });
    expect(status).toHaveBeenCalledWith(503);
    expect(json).toHaveBeenCalledWith({ erro: 'O registro de material sensível ainda não está disponível: o banco precisa ser atualizado.' });
  });

  it('não classifica criado_em como falha de material sensível quando a SQL contém ambas as colunas', () => {
    const { status, json } = respostaPara({
      message: 'Knex query failed',
      cause: {
        code: '42703',
        table: 'solicitacoes_viagem',
        column: 'criado_em',
        message: 'select material_sensivel, criado_em from solicitacoes_viagem - column does not exist',
      },
    });
    expect(status).toHaveBeenCalledWith(503);
    expect(json).toHaveBeenCalledWith({ erro: 'A estrutura de solicitações ainda precisa ser atualizada pelo procedimento de banco de dados.' });
    expect(json.mock.calls.flat().join(' ')).not.toContain('material sensível');
  });

  it('usa o diagnóstico PostgreSQL canônico na rota administrativa quando o driver não preenche table e column', () => {
    const { status, json } = respostaPara({
      code: '42703',
      routine: 'errorMissingColumn',
      position: '28',
      message: 'column criado_em does not exist',
      sql: 'select material_sensivel, criado_em from solicitacoes_viagem',
    });
    expect(status).toHaveBeenCalledWith(503);
    expect(json).toHaveBeenCalledWith({ erro: 'A estrutura de solicitações ainda precisa ser atualizada pelo procedimento de banco de dados.' });
  });

  it('lê o diagnóstico PostgreSQL no sufixo que o Knex acrescenta à consulta', () => {
    const casos = [
      [{ code: '42703', routine: 'errorMissingColumn', message: 'select material_sensivel, criado_em from solicitacoes_viagem - column "criado_em" does not exist' }, '/api/solicitacoes-viagem'],
      [{ code: '42703', routine: 'errorMissingColumn', message: 'select material_sensivel from solicitacoes_viagem - column "material_sensivel" does not exist' }, '/api/solicitacoes-viagem'],
      [{ code: '42703', routine: 'errorMissingColumn', message: 'select o.liberada_em from ordens_svo o - column o.liberada_em does not exist' }, '/api/viagens/ordens-svo/pendentes'],
      [{ code: '42P01', routine: 'parserOpenTable', message: 'select * from alertas_atraso_svo - relation "alertas_atraso_svo" does not exist' }, '/api/viagens/ordens-svo/alertas'],
    ] as const;

    for (const [erro, path] of casos) {
      const { status } = respostaPara(erro, path);
      expect(status).toHaveBeenCalledWith(503);
    }
  });

  it('não mascara erro 42703 sem diagnóstico ou em rota alheia às solicitações', () => {
    for (const [erro, path] of [
      [{ code: '42703', message: 'select material_sensivel, criado_em from solicitacoes_viagem' }, '/api/solicitacoes-viagem'],
      [{ code: '42703', routine: 'errorMissingColumn', message: 'column criado_em does not exist' }, '/api/usuarios'],
      [{ code: '42703', routine: 'errorMissingColumn', message: 'column alias_incorreto does not exist' }, '/api/solicitacoes-viagem'],
    ] as const) {
      const { status, json } = respostaPara(erro, path);
      expect(status).toHaveBeenCalledWith(500);
      expect(json).toHaveBeenCalledWith({ erro: 'Erro interno do servidor' });
    }
  });

  it('percorre cause com referência circular sem classificar erro desconhecido', () => {
    const erro: { code: string; cause?: unknown } = { code: 'XX000' };
    erro.cause = erro;
    const { status } = respostaPara(erro);
    expect(status).toHaveBeenCalledWith(500);
  });

  it.each([
    { code: '42703', table: 'usuarios', column: 'criado_em', routine: 'errorMissingColumn', message: 'column criado_em does not exist' },
    { code: '42703', table: 'solicitacoes_viagem', column: 'outra_coluna', message: 'select material_sensivel, criado_em from solicitacoes_viagem' },
    { code: '42703', message: 'select material_sensivel, criado_em from solicitacoes_viagem - column does not exist' },
  ])('mantém diagnóstico genérico para erro sem metadados que confirmem a coluna administrativa', (erro) => {
    const { status, json } = respostaPara(erro);
    expect(status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith({ erro: 'Erro interno do servidor' });
    expect(json.mock.calls.flat().join(' ')).not.toMatch(/material_sensivel|criado_em|select/i);
  });

  it('não aceita alias desconhecido nem diagnóstico conflitante como confirmação de schema', () => {
    for (const erro of [
      { code: '42703', routine: 'errorMissingColumn', message: 'column inesperado.criado_em does not exist' },
      { code: '42703', table: 'solicitacoes_viagem', routine: 'errorMissingColumn', message: 'column criado_em of relation usuarios does not exist' },
    ]) {
      const { status } = respostaPara(erro);
      expect(status).toHaveBeenCalledWith(500);
    }
  });

  it('não expõe detalhes quando a role do banco não tem privilégio (42501)', () => {
    const { status, json } = respostaPara({
      code: '42501',
      message: 'permission denied for table solicitacoes_viagem; query select finalidade from solicitacoes_viagem',
    });
    expect(status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith({ erro: 'Erro interno do servidor' });
    expect(json.mock.calls.flat().join(' ')).not.toMatch(/permission|finalidade|select/i);
  });
  it.each([
    [{ code: '42703', table: 'ordens_svo', column: 'liberada_em', routine: 'errorMissingColumn', message: 'select o.liberada_em from ordens_svo' }, '/api/viagens/ordens-svo/pendentes'],
    [{ code: '42P01', message: 'relation "alertas_atraso_svo" does not exist', routine: 'parserOpenTable' }, '/api/viagens/ordens-svo/alertas'],
    [{ code: '42P01', table: 'ordens_svo_integrantes', message: 'Knex query failed' }, '/api/viagens/ordens-svo/12/designacoes'],
  ] as const)('explica a dependência SVO identificada sem expor SQL', (erro, path) => {
    const json = vi.fn();
    const res = { headersSent: false, locals: { requestId: 'teste' }, status: vi.fn().mockReturnValue({ json }) } as unknown as Response;
    errorHandler(erro, { path } as Request, res, vi.fn() as NextFunction);
    expect(res.status).toHaveBeenCalledWith(503);
    expect(json).toHaveBeenCalledWith({
      erro: 'A agenda SVO ainda não está disponível: a estrutura do banco precisa ser atualizada pela equipe responsável.',
    });
  });

  it('usa o alias da consulta SVO somente com diagnóstico canônico da coluna prevista', () => {
    const { status } = respostaPara({
      code: '42703',
      routine: 'errorMissingColumn',
      message: 'column o.liberada_em does not exist',
    }, '/api/viagens/ordens-svo/pendentes');
    expect(status).toHaveBeenCalledWith(503);
  });

  it('classifica schemas SVO em rotas SVO elegíveis fora do prefixo ordens-svo', () => {
    const casos = [
      [{ code: '42703', routine: 'errorMissingColumn', message: 'column o.liberada_em does not exist' }, '/api/viagens/12/finalizar', 'SVO'],
      [{ code: '42P01', routine: 'parserOpenTable', message: 'relation "ordens_svo_integrantes" does not exist' }, '/api/viagens/coletas-svo/minhas'],
      [{ code: '42P01', routine: 'parserOpenTable', message: 'relation "alertas_atraso_svo" does not exist' }, '/api/viagens/12/finalizar', 'SVO'],
    ] as const;

    for (const [erro, path, operacao] of casos) {
      const { status, json } = respostaPara(erro, path, operacao);
      expect(status).toHaveBeenCalledWith(503);
      expect(json.mock.calls.flat().join(' ')).not.toMatch(/select|relation|liberada_em/i);
    }
  });

  it('preserva 500 para erro de schema SVO em rota compartilhada ADM/SVO', () => {
    const { status, json } = respostaPara({
      code: '42P01', table: 'alertas_atraso_svo', routine: 'parserOpenTable',
      message: 'relation "alertas_atraso_svo" does not exist',
    }, '/api/viagens/12/finalizar');
    expect(status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith({ erro: 'Erro interno do servidor' });
    const contextoSvo = respostaPara({
      code: '42P01', table: 'alertas_atraso_svo', routine: 'parserOpenTable',
      message: 'relation "alertas_atraso_svo" does not exist',
    }, '/api/viagens/12/finalizar', 'SVO');
    expect(contextoSvo.status).toHaveBeenCalledWith(503);
  });

  it('classifica a alocação SVO em POST /api/viagens somente com contexto autorizado', () => {
    const erro = {
      code: '42703', table: 'ordens_svo', column: 'liberada_em', routine: 'errorMissingColumn',
      message: 'column liberada_em of relation ordens_svo does not exist',
    };
    expect(respostaPara(erro, '/api/viagens', 'SVO', 'POST').status).toHaveBeenCalledWith(503);
    expect(respostaPara(erro, '/api/viagens', 'ADM', 'POST').status).toHaveBeenCalledWith(500);
    expect(respostaPara(erro, '/api/viagens', undefined, 'POST').status).toHaveBeenCalledWith(500);
    expect(respostaPara(erro, '/api/viagens', 'SVO', 'GET').status).toHaveBeenCalledWith(500);
  });

  it('classifica a decisão de cancelamento externo somente após autorização SVO', () => {
    const erro = {
      code: '42P01', table: 'alertas_atraso_svo', routine: 'parserOpenTable',
      message: 'relation "alertas_atraso_svo" does not exist',
    };
    const path = '/api/solicitacoes-svo/12/pedido-cancelamento/decidir';
    expect(respostaPara(erro, path, 'SVO', 'PATCH').status).toHaveBeenCalledWith(503);
    expect(respostaPara(erro, path, undefined, 'PATCH').status).toHaveBeenCalledWith(500);
    expect(respostaPara(erro, path, 'SVO', 'GET').status).toHaveBeenCalledWith(500);
  });

  it.each([
    [{ code: '42703', routine: 'errorMissingColumn', message: 'column outra_coluna does not exist', sql: 'select o.liberada_em from ordens_svo o' }, '/api/viagens/ordens-svo/pendentes'],
    [{ code: '42P01', message: 'select * from alertas_atraso_svo' }, '/api/viagens/ordens-svo/alertas'],
    [{ code: '42P01', routine: 'parserOpenTable', message: 'relation "tabela_incorreta" does not exist' }, '/api/viagens/ordens-svo/alertas'],
  ] as const)('mantém 500 quando a falha SVO não identifica a estrutura prevista', (erro, path) => {
    const { status, json } = respostaPara(erro, path);
    expect(status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith({ erro: 'Erro interno do servidor' });
  });

  it('não classifica coluna SVO quando o diagnóstico textual diverge dos metadados', () => {
    const { status } = respostaPara({
      code: '42703', table: 'ordens_svo', column: 'liberada_em', routine: 'errorMissingColumn',
      message: 'column liberada_em of relation outra_tabela does not exist',
    }, '/api/viagens/ordens-svo/pendentes');
    expect(status).toHaveBeenCalledWith(500);
  });
});
