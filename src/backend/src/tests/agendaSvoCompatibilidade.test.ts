import { describe, expect, it, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';
import { errorHandler } from '../middlewares/errorHandler';

describe('classificação de incompatibilidades do schema', () => {
  const respostaPara = (erro: unknown) => {
    const json = vi.fn();
    const res = { headersSent: false, locals: { requestId: 'teste' }, status: vi.fn().mockReturnValue({ json }) } as unknown as Response;
    errorHandler(erro, {} as Request, res, vi.fn() as NextFunction);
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

  it.each([
    { code: '42703', table: 'usuarios', column: 'criado_em', message: 'select material_sensivel, criado_em from usuarios' },
    { code: '42703', table: 'solicitacoes_viagem', column: 'outra_coluna', message: 'select material_sensivel, criado_em from solicitacoes_viagem' },
    { code: '42703', message: 'select material_sensivel, criado_em from solicitacoes_viagem - column does not exist' },
  ])('mantém diagnóstico genérico para erro sem metadados que confirmem a coluna administrativa', (erro) => {
    const { status, json } = respostaPara(erro);
    expect(status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith({ erro: 'Erro interno do servidor' });
    expect(json.mock.calls.flat().join(' ')).not.toMatch(/material_sensivel|criado_em|select/i);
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
    { code: '42703', message: 'column o.liberada_em does not exist' },
    { code: '42P01', message: 'relation "alertas_atraso_svo" does not exist' },
  ])('explica a dependência sem expor a consulta SQL', (erro) => {
    const json = vi.fn();
    const res = { headersSent: false, status: vi.fn().mockReturnValue({ json }) } as unknown as Response;
    errorHandler(erro, {} as Request, res, vi.fn() as NextFunction);
    expect(res.status).toHaveBeenCalledWith(503);
    expect(json).toHaveBeenCalledWith({
      erro: 'A agenda SVO ainda não está disponível: a estrutura do banco precisa ser atualizada pela equipe responsável.',
    });
  });
});
