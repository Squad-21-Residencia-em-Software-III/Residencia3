import { describe, expect, it, vi } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const migration = require('../../database/migrations/20261129030000_scrum_287_checkpoints_excecoes_percurso_gps.js') as {
  up: (knex: unknown) => Promise<void>;
  down: (knex: unknown) => Promise<void>;
};

function criarKnexMock(temDados = false) {
  const sqls: string[] = [];
  const knexFn = vi.fn(() => ({
    first: async () => (temDados ? { id: 1 } : undefined),
  }));
  const raw = vi.fn(async (sql: string) => {
    sqls.push(sql);
    return { rows: [] };
  });
  return { knex: Object.assign(knexFn, { raw }), sqls };
}

describe('Migration de checkpoints, exceções e percurso GPS (SCRUM-287)', () => {
  it('cria excecoes_gps_autorizacoes, checkpoints_gps e pontos_percurso_gps com constraints e índices', async () => {
    const { knex, sqls } = criarKnexMock();
    await migration.up(knex);
    const ddl = sqls.join('\n');
    expect(ddl).toContain('CREATE TABLE excecoes_gps_autorizacoes');
    expect(ddl).toContain('CREATE TABLE checkpoints_gps');
    expect(ddl).toContain('CREATE TABLE pontos_percurso_gps');
    expect(ddl).toContain('chk_checkpoints_gps_origem_dados');
    expect(ddl).toContain('chk_pontos_percurso_gps_dados');
  });

  it('bloqueia rollback quando existem dados GPS persistidos e permite rollback limpo quando vazio', async () => {
    const { knex: kDados } = criarKnexMock(true);
    await expect(migration.down(kDados)).rejects.toThrow(/Rollback bloqueado/);

    const { knex: kVazio, sqls } = criarKnexMock(false);
    await migration.down(kVazio);
    expect(sqls.join('\n')).toContain('DROP TABLE IF EXISTS pontos_percurso_gps');
  });
});
