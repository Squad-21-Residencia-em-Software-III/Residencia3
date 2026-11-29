import { describe, expect, it, vi } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const migration = require('../../database/migrations/20261129020000_scrum_280_paradas_versoes_roteiro_adm.js') as {
  up: (knex: unknown) => Promise<void>;
  down: (knex: unknown) => Promise<void>;
};

function criarKnexMock(opcoes?: { temParadas?: boolean; temVersoes?: boolean }) {
  const sqls: string[] = [];
  const knexFn = vi.fn((tabela: string) => ({
    first: async () => {
      if (tabela === 'solicitacoes_viagem_paradas' && opcoes?.temParadas) return { id: 1 };
      if (tabela === 'solicitacoes_viagem_roteiro_versoes' && opcoes?.temVersoes) return { id: 1 };
      return undefined;
    },
  }));
  const raw = vi.fn(async (sql: string) => {
    sqls.push(sql);
    return { rows: sql === 'SELECT current_schema() AS schema' ? [{ schema: 'public' }] : [] };
  });
  return { knex: Object.assign(knexFn, { raw }), sqls };
}

describe('Migration de paradas e versões de roteiro administrativo (SCRUM-280)', () => {
  it('cria colunas em solicitacoes_viagem, tabelas de paradas/versões e trigger de proteção de parada decidida', async () => {
    const { knex, sqls } = criarKnexMock();
    await migration.up(knex);

    const ddl = sqls.join('\n');
    expect(ddl).toContain('ADD COLUMN retornar_origem boolean NOT NULL DEFAULT false');
    expect(ddl).toContain('ADD COLUMN versao_roteiro integer NULL');
    expect(ddl).toContain('DEFERRABLE INITIALLY DEFERRED');
    expect(ddl).toContain('CREATE TABLE solicitacoes_viagem_paradas');
    expect(ddl).toContain('CHECK (ordem >= 1 AND ordem <= 8)');
    expect(ddl).toContain('trg_proteger_parada_decidida_adm');
    expect(ddl).toContain('CREATE TABLE solicitacoes_viagem_roteiro_versoes');
    expect(ddl).toContain('uq_solicitacoes_viagem_roteiro_versoes');
  });

  it('bloqueia rollback quando existem paradas ou versões persistidas', async () => {
    const { knex: k1 } = criarKnexMock({ temParadas: true });
    await expect(migration.down(k1)).rejects.toThrow(/Rollback bloqueado/);

    const { knex: k2 } = criarKnexMock({ temVersoes: true });
    await expect(migration.down(k2)).rejects.toThrow(/Rollback bloqueado/);
  });

  it('permite rollback limpo quando não há paradas nem versões persistidas', async () => {
    const { knex, sqls } = criarKnexMock();
    await migration.down(knex);
    const ddl = sqls.join('\n');
    expect(ddl).toContain('DROP TABLE IF EXISTS solicitacoes_viagem_roteiro_versoes');
    expect(ddl).toContain('DROP TABLE IF EXISTS solicitacoes_viagem_paradas');
  });
});
