'use strict';

/**
 * SCRUM-418 + PR #328: registra no catálogo RBAC as capacidades de edição e exclusão lógica
 * de abastecimentos, preservando equivalência legítima das classes predefinidas sem conceder
 * permissões automaticamente a classes personalizadas, somente leitura ou vazias.
 *
 * @param {import('knex').Knex} knex
 */
exports.up = async function up(knex) {
  const { rows: [{ schema }] } = await knex.raw('SELECT current_schema() AS schema');
  const s = knex.ref(schema).toQuery();

  const perfisRows = await knex('perfis_acesso')
    .whereNotNull('codigo_legado')
    .select('id', 'codigo_legado');
  const perfilId = new Map(perfisRows.map((p) => [p.codigo_legado, Number(p.id)]));

  const ADM = 'ADMINISTRADOR';
  const GF = 'GESTOR_FROTA';
  const MF = 'MOTORISTA_FROTA';
  const MS = 'MOTORISTA_SVO';

  const esc = (operacao, alcance) => ({ operacao, alcance });
  const admOp = esc('ADM', 'OPERACAO');
  const admVi = esc('ADM', 'VINCULADO');
  const svoOp = esc('SVO', 'OPERACAO');
  const svoUn = esc('SVO', 'UNIDADES');
  const svoVi = esc('SVO', 'VINCULADO');

  const capacidades = [
    {
      codigo: 'abastecimentos.editar',
      modulo: 'abastecimentos',
      nome: 'Editar abastecimento',
      descricao: 'Editar abastecimento existente (PATCH /abastecimentos/:id).',
      escopos: [admOp, admVi, svoOp, svoUn, svoVi],
      concessoes: {
        [ADM]: [admOp, svoOp],
        [GF]: [admOp],
        [MF]: [admVi],
        [MS]: [svoVi],
      },
    },
    {
      codigo: 'abastecimentos.excluir',
      modulo: 'abastecimentos',
      nome: 'Excluir logicamente abastecimento',
      descricao: 'Excluir logicamente abastecimento com motivo (DELETE /abastecimentos/:id).',
      escopos: [admOp, admVi, svoOp, svoUn, svoVi],
      concessoes: {
        [ADM]: [admOp, svoOp],
        [GF]: [admOp],
        [MF]: [admVi],
        [MS]: [svoVi],
      },
    },
  ];

  await knex.raw(`ALTER TABLE ${s}.perfil_permissoes DISABLE TRIGGER rbac_proteger_concessao`);
  try {
    for (const item of capacidades) {
      const existente = await knex('permissoes').where({ codigo: item.codigo }).first('id');
      let id = existente?.id;
      if (!id) {
        const [inserida] = await knex('permissoes')
          .insert({
            codigo: item.codigo,
            modulo: item.modulo,
            nome: item.nome,
            descricao: item.descricao,
            sensivel: false,
            reservada: false,
            bloqueada: false,
          })
          .returning('id');
        id = inserida.id;
      }

      await knex('permissao_escopos')
        .insert(item.escopos.map((e) => ({ permissao_id: id, operacao: e.operacao, alcance: e.alcance })))
        .onConflict(['permissao_id', 'operacao', 'alcance'])
        .ignore();

      const linhas = Object.entries(item.concessoes).flatMap(([codigoLegado, lista]) => {
        const pid = perfilId.get(codigoLegado);
        if (!pid) return [];
        return lista.map((e) => ({
          perfil_acesso_id: pid,
          permissao_id: id,
          operacao: e.operacao,
          alcance: e.alcance,
        }));
      });

      if (linhas.length) {
        await knex('perfil_permissoes')
          .insert(linhas)
          .onConflict(['perfil_acesso_id', 'permissao_id', 'operacao'])
          .merge(['alcance']);
      }
    }
  } finally {
    await knex.raw(`ALTER TABLE ${s}.perfil_permissoes ENABLE TRIGGER rbac_proteger_concessao`);
  }
};

exports.down = async function down() {
  throw new Error(
    'SCRUM-418: preserve as capacidades de edição e exclusão de abastecimentos no catálogo RBAC. Utilize roll-forward.',
  );
};
