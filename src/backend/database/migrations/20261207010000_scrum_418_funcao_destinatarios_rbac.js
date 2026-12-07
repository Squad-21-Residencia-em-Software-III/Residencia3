'use strict';

const ASSINATURA = 'rbac_usuarios_com_capacidade(text, text, text[], integer[], text[], boolean)';

async function schemaAtual(knex) {
  const { rows } = await knex.raw('SELECT current_schema() AS schema');
  return rows[0]?.schema || 'public';
}

function ident(knex, valor) {
  return knex.ref(valor).toQuery();
}

async function concederSeRoleExiste(knex, schema, role) {
  if (!role) return;
  const existente = await knex('pg_roles').where({ rolname: role }).first('rolname');
  if (!existente) return;
  await knex.raw(`GRANT EXECUTE ON FUNCTION ??.${ASSINATURA} TO ??`, [schema, role]);
}

/**
 * SCRUM-418: função SQL de mínimo privilégio para seleção de destinatários autorizados (incluindo
 * cron de expiração A4 sem conceder SELECT em colunas administrativas ou tabelas RBAC).
 * Retorna exclusivamente usuario_id integer (sem PII, credenciais ou estrutura administrativa).
 */
exports.up = async function up(knex) {
  const schema = await schemaAtual(knex);
  const s = ident(knex, schema);

  await knex.raw(`
    CREATE OR REPLACE FUNCTION ${s}.rbac_usuarios_com_capacidade(
      p_codigo text,
      p_operacao text,
      p_alcances text[] DEFAULT NULL,
      p_somente_ids integer[] DEFAULT NULL,
      p_excluir_codigo_legado text[] DEFAULT NULL,
      p_exigir_unidade_svo boolean DEFAULT false
    )
    RETURNS TABLE (usuario_id integer)
    LANGUAGE plpgsql
    STABLE
    SECURITY DEFINER
    SET search_path = pg_catalog
    AS $$
    BEGIN
      IF p_somente_ids IS NOT NULL AND pg_catalog.cardinality(p_somente_ids) = 0 THEN
        RETURN;
      END IF;
      IF p_alcances IS NOT NULL AND pg_catalog.cardinality(p_alcances) = 0 THEN
        RETURN;
      END IF;

      RETURN QUERY
      SELECT DISTINCT u.id::integer
      FROM ${s}.usuarios u
      JOIN ${s}.perfis_acesso pa ON pa.id = u.perfil_acesso_id
      JOIN ${s}.perfil_permissoes pp ON pp.perfil_acesso_id = pa.id
      JOIN ${s}.permissoes p ON p.id = pp.permissao_id
      WHERE u.ativo = true
        AND u.removido_em IS NULL
        AND pa.estado = 'ATIVO'
        AND p.codigo = p_codigo
        AND pp.operacao = p_operacao
        AND p.bloqueada = false
        AND (p.reservada = false OR pa.codigo_legado = 'ADMINISTRADOR')
        AND (p_alcances IS NULL OR pp.alcance = ANY(p_alcances))
        AND (p_somente_ids IS NULL OR u.id = ANY(p_somente_ids))
        AND (
          p_excluir_codigo_legado IS NULL
          OR pg_catalog.cardinality(p_excluir_codigo_legado) = 0
          OR pa.codigo_legado IS NULL
          OR NOT (pa.codigo_legado = ANY(p_excluir_codigo_legado))
        )
        AND (
          NOT COALESCE(p_exigir_unidade_svo, false)
          OR pp.alcance <> 'UNIDADES'
          OR EXISTS (
            SELECT 1
            FROM ${s}.gestores_unidades gu
            JOIN ${s}.unidades un ON un.id = gu.unidade_id
            WHERE gu.usuario_id = u.id
              AND un.nome = 'SVO'
          )
        )
      ORDER BY u.id::integer;
    END;
    $$;
  `);

  await knex.raw(`REVOKE ALL ON FUNCTION ??.${ASSINATURA} FROM PUBLIC`, [schema]);
  await concederSeRoleExiste(knex, schema, process.env.POSTGRES_APP_USER || process.env.DB_APP_USER);
  await concederSeRoleExiste(knex, schema, process.env.FSPH_CRON_EXPIRACAO_USER || 'frotas_cron_expiracao');
};

exports.down = async function down(knex) {
  const schema = await schemaAtual(knex);
  await knex.raw(`DROP FUNCTION IF EXISTS ??.${ASSINATURA}`, [schema]);
};
