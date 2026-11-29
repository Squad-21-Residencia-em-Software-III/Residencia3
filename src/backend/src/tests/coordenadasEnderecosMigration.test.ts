import { describe, expect, it, vi } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const migration = require('../../database/migrations/20261129010000_scrum_274_coordenadas_enderecos.js') as {
  up: (knex: unknown) => Promise<void>;
  down: (knex: unknown) => Promise<void>;
};

function criarKnexMock(opcoes?: {
  temDadosViagem?: boolean;
  temDadosSvo?: boolean;
  unidadeEditada?: boolean;
}) {
  const sqls: string[] = [];
  const knexFn = vi.fn((tabela: string) => {
    const filtro = {
      whereNotNull: () => filtro,
      orWhereNotNull: () => filtro,
      first: async () => {
        const temDados = {
          unidades: opcoes?.unidadeEditada,
          solicitacoes_viagem: opcoes?.temDadosViagem,
          solicitacoes_svo: opcoes?.temDadosSvo,
        };
        return temDados[tabela as keyof typeof temDados] ? { id: 1 } : undefined;
      },
    };
    return filtro;
  });

  const raw = vi.fn(async (sql: string) => {
    sqls.push(sql);
    return { rows: [] };
  });

  return {
    knex: Object.assign(knexFn, { raw }),
    sqls,
    knexFn,
  };
}

describe('Migration de coordenadas e endereços estruturados (SCRUM-274)', () => {
  it('adiciona colunas e constraints em unidades, solicitacoes_viagem e solicitacoes_svo sem preencher localizacoes institucionais', async () => {
    const { knex, sqls, knexFn } = criarKnexMock();
    await migration.up(knex);

    const ddl = sqls.join('\n');
    expect(ddl).toContain('LOCK TABLE ??, ??, ?? IN ACCESS EXCLUSIVE MODE');
    expect(ddl).toContain('ALTER TABLE unidades');
    expect(ddl).toContain('chk_unidades_coordenadas');
    expect(ddl).toContain('ALTER TABLE solicitacoes_viagem');
    expect(ddl).toContain('chk_solicitacoes_viagem_origem_coordenadas');
    expect(ddl).toContain('chk_solicitacoes_viagem_destino_coordenadas');
    expect(ddl).toContain('chk_solicitacoes_viagem_distancia_estimada');
    expect(ddl).toContain('ALTER TABLE solicitacoes_svo');
    expect(ddl).toContain('chk_solicitacoes_svo_local_coordenadas');
    expect(ddl).toContain('chk_solicitacoes_svo_destino_coordenadas');

    expect(ddl).not.toMatch(/UPDATE\s+unidades/i);
    expect(knexFn).not.toHaveBeenCalled();
  });

  it('bloqueia rollback quando existem coordenadas ou destinos persistidos em solicitacoes_viagem ou solicitacoes_svo', async () => {
    const { knex: knexViagem } = criarKnexMock({ temDadosViagem: true });
    await expect(migration.down(knexViagem)).rejects.toThrow(/Rollback bloqueado/);

    const { knex: knexSvo } = criarKnexMock({ temDadosSvo: true });
    await expect(migration.down(knexSvo)).rejects.toThrow(/Rollback bloqueado/);

    const { knex: knexUnidade } = criarKnexMock({ unidadeEditada: true });
    await expect(migration.down(knexUnidade)).rejects.toThrow(/Rollback bloqueado/);
  });

  it('permite rollback limpo quando não há coordenadas persistidas em solicitações', async () => {
    const { knex, sqls } = criarKnexMock();
    await migration.down(knex);
    const ddl = sqls.join('\n');
    expect(ddl).toContain('DROP COLUMN IF EXISTS destino_lng');
    expect(ddl).toContain('DROP COLUMN IF EXISTS distancia_estimada_metros');
    expect(ddl).toContain('DROP COLUMN IF EXISTS longitude');
  });
});
