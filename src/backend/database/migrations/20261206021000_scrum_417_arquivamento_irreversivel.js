exports.up = async (knex) => {
  await knex.raw(`
    CREATE FUNCTION rbac_proteger_classe_arquivada() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
    BEGIN
      IF OLD.estado = 'ARQUIVADO' AND NEW.estado IS DISTINCT FROM OLD.estado THEN
        RAISE EXCEPTION 'Uma classe arquivada não pode mudar de estado' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER rbac_proteger_classe_arquivada BEFORE UPDATE OF estado ON perfis_acesso
      FOR EACH ROW EXECUTE FUNCTION rbac_proteger_classe_arquivada();
  `);
};

exports.down = async (knex) => {
  await knex.raw(`
    DROP TRIGGER rbac_proteger_classe_arquivada ON perfis_acesso;
    DROP FUNCTION rbac_proteger_classe_arquivada();
  `);
};
