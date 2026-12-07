import { describe, expect, it } from 'vitest';

const privilegios = require('../../database/privilegiosRbac417.cjs') as {
  aplicar: (conexao: { raw: (sql: string, bindings?: unknown[]) => Promise<unknown> }, schema: string, role?: string) => Promise<void>;
  reverter: (conexao: { raw: (sql: string, bindings?: unknown[]) => Promise<unknown> }, schema: string, role?: string) => Promise<void>;
};

function conexaoDeTeste() {
  const chamadas: Array<{ sql: string; bindings: unknown[] }> = [];
  return {
    chamadas,
    conexao: {
      raw: async (sql: string, bindings: unknown[] = []) => {
        chamadas.push({ sql, bindings });
        return undefined;
      },
    },
  };
}

describe('privilégios mínimos da API de classes', () => {
  it('não emite grants se a role da aplicação não estiver configurada', async () => {
    const teste = conexaoDeTeste();
    await privilegios.aplicar(teste.conexao, 'public');
    expect(teste.chamadas).toHaveLength(0);
  });

  it('concede SELECT, escrita por coluna e sequência somente para o necessário', async () => {
    const teste = conexaoDeTeste();
    await privilegios.aplicar(teste.conexao, 'public', 'api_app');

    expect(teste.chamadas.filter((c) => c.sql.startsWith('GRANT SELECT'))).toHaveLength(4);
    expect(teste.chamadas.some((c) =>
      c.sql.includes('GRANT INSERT (nome, descricao) ON TABLE ??.perfis_acesso TO ??'),
    )).toBe(true);
    expect(teste.chamadas.some((c) =>
      c.sql.includes('GRANT UPDATE (nome, descricao, estado, versao_permissoes, atualizado_em)'),
    )).toBe(true);
    expect(teste.chamadas.some((c) =>
      c.sql.includes('GRANT INSERT, DELETE ON TABLE ??.perfil_permissoes TO ??'),
    )).toBe(true);
    expect(teste.chamadas.some((c) => c.sql.includes('GRANT USAGE ON SEQUENCE ??.perfis_acesso_id_seq TO ??'))).toBe(true);
    expect(teste.chamadas.some((c) => /GRANT .* ON TABLE \?\?\.(permissoes|permissao_escopos)/.test(c.sql))).toBe(false);
    expect(teste.chamadas.some((c) => c.sql.includes('GRANT USAGE ON SEQUENCE ??.permissoes_id_seq'))).toBe(false);
  });

  it('rollback remove somente os grants de escrita adicionados pela 417', async () => {
    const teste = conexaoDeTeste();
    await privilegios.reverter(teste.conexao, 'public', 'api_app');

    expect(teste.chamadas).toHaveLength(4);
    expect(teste.chamadas.some((c) => c.sql.includes('REVOKE INSERT (nome, descricao)'))).toBe(true);
    expect(teste.chamadas.some((c) => c.sql.includes('REVOKE UPDATE (nome, descricao, estado, versao_permissoes, atualizado_em)'))).toBe(true);
    expect(teste.chamadas.some((c) => c.sql.includes('REVOKE INSERT, DELETE ON TABLE ??.perfil_permissoes'))).toBe(true);
    expect(teste.chamadas.some((c) => c.sql.includes('REVOKE USAGE ON SEQUENCE ??.perfis_acesso_id_seq'))).toBe(true);
  });
});