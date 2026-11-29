import { describe, expect, it, vi } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const migration = require('../../database/migrations/20261129010000_scrum_274_coordenadas_enderecos.js') as {
  up: (knex: unknown) => Promise<void>;
  down: (knex: unknown) => Promise<void>;
  COORDENADAS_INICIAIS_UNIDADES: Array<{
    nome: string;
    endereco: string;
    latitude: number;
    longitude: number;
  }>;
};

function criarKnexMock(opcoes?: {
  temDadosViagem?: boolean;
  temDadosSvo?: boolean;
  unidadeEditada?: boolean;
}) {
  const sqls: string[] = [];
  const updatesUnidades: Array<{ nome: string; colunasWhereNull: string[]; valores: Record<string, unknown> }> = [];

  const knexFn = vi.fn((tabela: string) => {
    if (tabela === 'unidades') {
      return {
        select: async () =>
          opcoes?.unidadeEditada
            ? [{ nome: 'SVO', endereco: 'Endereco Editado pelo Admin', latitude: -10.91, longitude: -37.09 }]
            : migration.COORDENADAS_INICIAIS_UNIDADES,
        where: (filtro: { nome: string }) => {
          const colunasWhereNull: string[] = [];
          const encadear = {
            whereNull: (col: string) => {
              colunasWhereNull.push(col);
              return encadear;
            },
            update: async (valores: Record<string, unknown>) => {
              updatesUnidades.push({ nome: filtro.nome, colunasWhereNull, valores });
              return 1;
            },
          };
          return encadear;
        },
      };
    }

    if (tabela === 'solicitacoes_viagem') {
      return {
        whereNotNull: () => ({
          orWhereNotNull: () => ({
            orWhereNotNull: () => ({
              first: async () => (opcoes?.temDadosViagem ? { id: 1 } : undefined),
            }),
          }),
        }),
      };
    }

    if (tabela === 'solicitacoes_svo') {
      return {
        whereNotNull: () => ({
          orWhereNotNull: () => ({
            orWhereNotNull: () => ({
              first: async () => (opcoes?.temDadosSvo ? { id: 1 } : undefined),
            }),
          }),
        }),
      };
    }

    throw new Error(`Tabela inesperada: ${tabela}`);
  });

  const raw = vi.fn(async (sql: string) => {
    sqls.push(sql);
    return { rows: [] };
  });

  return {
    knex: Object.assign(knexFn, { raw }),
    sqls,
    updatesUnidades,
  };
}

describe('Migration de coordenadas e endereços estruturados (SCRUM-274)', () => {
  it('adiciona colunas e constraints em unidades, solicitacoes_viagem e solicitacoes_svo e popula unidades fixas', async () => {
    const { knex, sqls, updatesUnidades } = criarKnexMock();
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

    expect(updatesUnidades.map((u) => u.nome)).toEqual(['HEMOSE', 'SVO', 'LACEN']);
    for (const u of updatesUnidades) {
      expect(u.colunasWhereNull).toEqual(['endereco', 'latitude', 'longitude']);
    }
    for (const u of migration.COORDENADAS_INICIAIS_UNIDADES) {
      expect(u.latitude).toBeGreaterThanOrEqual(-90);
      expect(u.latitude).toBeLessThanOrEqual(90);
      expect(u.longitude).toBeGreaterThanOrEqual(-180);
      expect(u.longitude).toBeLessThanOrEqual(180);
    }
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
