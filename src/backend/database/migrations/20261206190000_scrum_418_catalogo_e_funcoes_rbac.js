/**
 * SCRUM-418: completa o catálogo de capacidades reais (SCRUM-317, 322, 400, 402, 407, 408),
 * ajusta escopos de equivalência legítima (D25), desbloqueia capacidades operacionais migradas
 * e atualiza as funções SQL de guarda GPS (SCRUM-287) para ler concessões dinâmicas.
 *
 * @param {import('knex').Knex} knex
 */
exports.up = async (knex) => {
  const { rows: [{ schema }] } = await knex.raw('SELECT current_schema() AS schema');
  const s = knex.ref(schema).toQuery();

  const perfisRows = await knex('perfis_acesso')
    .whereNotNull('codigo_legado')
    .select('id', 'codigo_legado');
  const perfilId = new Map(perfisRows.map((p) => [p.codigo_legado, Number(p.id)]));

  const ADM = 'ADMINISTRADOR';
  const GF = 'GESTOR_FROTA';
  const GS = 'GESTOR_SVO';
  const SOL = 'SOLICITANTE';
  const MF = 'MOTORISTA_FROTA';
  const MS = 'MOTORISTA_SVO';
  const IS = 'INTEGRANTE_SVO';

  const esc = (operacao, alcance) => ({ operacao, alcance });
  const admOp = esc('ADM', 'OPERACAO');
  const admUn = esc('ADM', 'UNIDADES');
  const admPr = esc('ADM', 'PROPRIO');
  const admVi = esc('ADM', 'VINCULADO');
  const svoOp = esc('SVO', 'OPERACAO');
  const svoUn = esc('SVO', 'UNIDADES');
  const svoVi = esc('SVO', 'VINCULADO');
  const glb = esc('GLOBAL', 'GLOBAL');

  async function garantirEscopos(permissaoId, escopos) {
    if (!escopos.length) return;
    await knex('permissao_escopos')
      .insert(escopos.map((e) => ({ permissao_id: permissaoId, operacao: e.operacao, alcance: e.alcance })))
      .onConflict(['permissao_id', 'operacao', 'alcance'])
      .ignore();
  }

  async function garantirConcessoes(permissaoId, mapa) {
    const linhas = Object.entries(mapa).flatMap(([codigoLegado, lista]) => {
      const id = perfilId.get(codigoLegado);
      if (!id) return [];
      return lista.map((e) => ({
        perfil_acesso_id: id,
        permissao_id: permissaoId,
        operacao: e.operacao,
        alcance: e.alcance,
      }));
    });
    if (!linhas.length) return;
    await knex('perfil_permissoes')
      .insert(linhas)
      .onConflict(['perfil_acesso_id', 'permissao_id', 'operacao'])
      .merge(['alcance']);
  }

  await knex.raw(`ALTER TABLE ${s}.perfil_permissoes DISABLE TRIGGER rbac_proteger_concessao`);
  try {
    // 1. Novas capacidades reais integradas após o snapshot inicial da SCRUM-416
    const novasPermissoes = [
      {
        codigo: 'solicitacoes_adm.excluir',
        modulo: 'solicitacoes_adm',
        nome: 'Excluir logicamente solicitação administrativa',
        descricao: 'Excluir logicamente solicitação administrativa elegível (DELETE /solicitacoes-viagem/:id).',
        sensivel: false, reservada: false,
        escopos: [admOp, admUn, admPr],
        concessoes: { [ADM]: [admOp], [GF]: [admOp], [SOL]: [admPr], [GS]: [admPr] },
      },
      {
        codigo: 'solicitacoes_adm.consultar_proprias_motorista',
        modulo: 'solicitacoes_adm',
        nome: 'Visualizar motorista nas solicitações próprias',
        descricao: 'Exibir identificação do motorista nas próprias solicitações administrativas (GET /solicitacoes-viagem/minhas).',
        sensivel: false, reservada: false,
        escopos: [admPr],
        concessoes: { [ADM]: [admPr], [GF]: [admPr], [SOL]: [admPr], [MF]: [admPr], [MS]: [admPr], [IS]: [admPr] },
      },
      {
        codigo: 'solicitacoes_svo.excluir',
        modulo: 'solicitacoes_svo',
        nome: 'Excluir logicamente solicitação interna SVO',
        descricao: 'Excluir logicamente solicitação interna SVO elegível (DELETE /solicitacoes-svo/:id).',
        sensivel: false, reservada: false,
        escopos: [svoOp, svoUn],
        concessoes: { [ADM]: [svoOp], [GS]: [svoUn] },
      },
      {
        codigo: 'solicitacoes_svo.emitir_recuperacao_acesso',
        modulo: 'solicitacoes_svo',
        nome: 'Emitir código assistido de recuperação externa SVO',
        descricao: 'Emitir código de uso único para recuperação assistida de acesso externo (POST /solicitacoes-svo/:id/recuperacao-acesso/emitir).',
        sensivel: true, reservada: false,
        escopos: [svoOp, svoUn],
        concessoes: { [ADM]: [svoOp], [GS]: [svoUn] },
      },
      {
        codigo: 'veiculos.inativar',
        modulo: 'veiculos',
        nome: 'Inativar veículo',
        descricao: 'Inativar veículo sem compromissos operacionais (PATCH /veiculos/:id/inativar).',
        sensivel: false, reservada: false,
        escopos: [admOp, svoOp, svoUn],
        concessoes: { [ADM]: [admOp, svoOp], [GF]: [admOp], [GS]: [svoUn] },
      },
      {
        codigo: 'veiculos.reativar',
        modulo: 'veiculos',
        nome: 'Reativar veículo',
        descricao: 'Reativar veículo inativo (PATCH /veiculos/:id/reativar).',
        sensivel: false, reservada: false,
        escopos: [admOp, svoOp, svoUn],
        concessoes: { [ADM]: [admOp, svoOp], [GF]: [admOp], [GS]: [svoUn] },
      },
      {
        codigo: 'documentos.consultar_veiculo',
        modulo: 'documentos',
        nome: 'Consultar documentos de veículo',
        descricao: 'Consultar documentos cadastrados de um veículo (GET /documentos/veiculos/:veiculoId).',
        sensivel: false, reservada: false,
        escopos: [admOp, svoOp, svoUn],
        concessoes: { [ADM]: [admOp, svoOp], [GF]: [admOp] },
      },
      {
        codigo: 'documentos.criar_veiculo',
        modulo: 'documentos',
        nome: 'Cadastrar documento de veículo',
        descricao: 'Cadastrar documento de um veículo (POST /documentos/veiculos/:veiculoId).',
        sensivel: false, reservada: false,
        escopos: [admOp, svoOp, svoUn],
        concessoes: { [ADM]: [admOp, svoOp], [GF]: [admOp] },
      },
      {
        codigo: 'documentos.renovar_veiculo',
        modulo: 'documentos',
        nome: 'Renovar documento de veículo',
        descricao: 'Renovar vencimento de documento de um veículo (PUT /documentos/veiculos/:veiculoId/:id).',
        sensivel: false, reservada: false,
        escopos: [admOp, svoOp, svoUn],
        concessoes: { [ADM]: [admOp, svoOp], [GF]: [admOp] },
      },
      {
        codigo: 'usuarios.remover',
        modulo: 'usuarios',
        nome: 'Avaliar elegibilidade e remover definitivamente usuário',
        descricao: 'Avaliar e executar remoção/arquivamento definitivo de conta de usuário (GET /:id/elegibilidade-remocao e DELETE /usuarios/:id).',
        sensivel: true, reservada: true,
        escopos: [glb],
        concessoes: { [ADM]: [glb] },
      },
    ];

    for (const item of novasPermissoes) {
      const existente = await knex('permissoes').where({ codigo: item.codigo }).first('id');
      let id = existente?.id;
      if (!id) {
        const [inserida] = await knex('permissoes').insert({
          codigo: item.codigo,
          modulo: item.modulo,
          nome: item.nome,
          descricao: item.descricao,
          sensivel: item.sensivel,
          reservada: item.reservada,
          bloqueada: false,
        }).returning('id');
        id = inserida.id;
      }
      await garantirEscopos(id, item.escopos);
      await garantirConcessoes(id, item.concessoes);
    }

    const permMap = new Map(
      (await knex('permissoes').select('id', 'codigo')).map((p) => [p.codigo, Number(p.id)]),
    );

    // 2. Dashboard SVO (SCRUM-400)
    const dashId = permMap.get('dashboard.indicadores');
    if (dashId) {
      await garantirEscopos(dashId, [svoOp, svoUn]);
      await garantirConcessoes(dashId, { [ADM]: [svoOp], [GS]: [svoUn] });
    }

    // 3. Histórico geográfico ADM do Gestor de Frota exige vínculo com a unidade (SCRUM-293 / D25)
    for (const cod of ['historico_gps.consultar', 'historico_gps.exportar']) {
      const pid = permMap.get(cod);
      if (pid) {
        await garantirEscopos(pid, [admUn]);
        await garantirConcessoes(pid, { [GF]: [admUn] });
      }
    }

    // 5. Permitir SVO/UNIDADES no catálogo para módulos gerenciais com suporte a ambas as frotas
    const comSvoUnidades = [
      'abastecimentos.consultar', 'abastecimentos.criar',
      'manutencoes.consultar', 'manutencoes.criar', 'manutencoes.editar', 'manutencoes.mudar_status', 'manutencoes.excluir',
      'multas.consultar', 'multas.consultar_resumo', 'multas.consultar_candidatos', 'multas.consultar_vinculo',
      'multas.vincular_motorista', 'multas.consultar_fontes', 'multas.consultar_conferencias',
      'multas.registrar_conferencia', 'multas.criar', 'multas.editar', 'multas.excluir',
      'documentos.consultar_vencimentos',
      'relatorios.consultar', 'relatorios.exportar_viagens', 'relatorios.exportar_abastecimentos',
      'relatorios.exportar_manutencoes', 'relatorios.exportar_multas',
    ];
    for (const cod of comSvoUnidades) {
      const pid = permMap.get(cod);
      if (pid) await garantirEscopos(pid, [svoUn]);
    }

    // 6. Desbloquear capacidades operacionais migradas e aplicar concessões equivalentes
    const desbloqueios = [
      ['solicitacoes_adm.consultar_roteiro', [admOp, admUn, admPr, admVi], {
        [ADM]: [admOp], [GF]: [admUn], [SOL]: [admPr], [GS]: [admPr], [MF]: [admVi],
      }],
      ['solicitacoes_adm.consultar_versoes', [admOp, admUn], { [ADM]: [admOp], [GF]: [admUn] }],
      ['solicitacoes_adm.editar_roteiro', [admOp, admUn], { [ADM]: [admOp], [GF]: [admUn] }],
      ['coletas_svo.consultar_sede', [svoOp, svoUn], { [ADM]: [svoOp], [GS]: [svoUn] }],
      ['coletas_svo.consultar_roteiro', [svoOp, svoUn, svoVi], {
        [ADM]: [svoOp], [GS]: [svoUn], [MS]: [svoVi], [IS]: [svoVi],
      }],
      ['coletas_svo.publicar_roteiro', [svoOp, svoUn], { [ADM]: [svoOp], [GS]: [svoUn] }],
      ['coletas_svo.consultar_versoes', [svoOp, svoUn], { [ADM]: [svoOp], [GS]: [svoUn] }],
      ['coletas_svo.consultar_correcoes', [svoOp, svoUn, svoVi], { [ADM]: [svoOp], [GS]: [svoUn], [MS]: [svoVi] }],
      ['coletas_svo.solicitar_correcao', [svoVi], { [MS]: [svoVi] }],
      ['coletas_svo.decidir_correcao', [svoOp, svoUn], { [ADM]: [svoOp], [GS]: [svoUn] }],
      ['coletas_svo.finalizar_deslocamento', [svoVi], { [MS]: [svoVi] }],
      ['gps.consultar_politica', [admOp, admUn, admVi, svoOp, svoUn, svoVi], {
        [ADM]: [admOp, svoOp], [GF]: [admUn], [GS]: [svoUn], [MF]: [admVi], [MS]: [svoVi],
      }],
      ['gps.consultar_dispensa', [admOp, admUn, admVi, svoOp, svoUn, svoVi], {
        [ADM]: [admOp, svoOp], [GF]: [admUn], [GS]: [svoUn], [MF]: [admVi], [MS]: [svoVi],
      }],
      ['gps.solicitar_dispensa', [admVi, svoVi], { [MF]: [admVi], [MS]: [svoVi] }],
      ['gps.decidir_dispensa', [admOp, admUn, svoOp, svoUn], { [ADM]: [admOp, svoOp], [GF]: [admUn], [GS]: [svoUn] }],
      ['gps.revogar_dispensa', [admOp, admUn, svoOp, svoUn], { [ADM]: [admOp, svoOp], [GF]: [admUn], [GS]: [svoUn] }],
      ['gps.consultar_emergencias', [admOp, admUn, svoOp, svoUn], { [ADM]: [admOp, svoOp], [GF]: [admUn], [GS]: [svoUn] }],
      ['gps.decidir_emergencia', [admOp, admUn, svoOp, svoUn], { [ADM]: [admOp, svoOp], [GF]: [admUn], [GS]: [svoUn] }],
      ['paradas_adm.consultar_proximidade', [admVi], { [MF]: [admVi] }],
      ['paradas_adm.solicitar_confirmacao', [admOp, admUn, admVi], { [ADM]: [admOp], [GF]: [admUn], [MF]: [admVi] }],
      ['paradas_adm.decidir_confirmacao', [admVi], { [MF]: [admVi] }],
      ['paradas_adm.avaliar_permanencia', [admOp, admUn, admVi], { [ADM]: [admOp], [GF]: [admUn], [MF]: [admVi] }],
    ];

    for (const [codigo, escopos, concessoes] of desbloqueios) {
      const pid = permMap.get(codigo);
      if (!pid) continue;
      await knex('permissoes').where({ id: pid }).update({ bloqueada: false });
      await garantirEscopos(pid, escopos);
      await garantirConcessoes(pid, concessoes);
    }
  } finally {
    await knex.raw(`ALTER TABLE ${s}.perfil_permissoes ENABLE TRIGGER rbac_proteger_concessao`);
  }

  // 7. Atualizar funções SQL de integridade GPS (SCRUM-287) para ler concessões dinâmicas e identidade operacional (D36/D45)
  await knex.raw(`
    CREATE OR REPLACE FUNCTION ${s}.autor_gps_competente(autor integer, tipo varchar, viagem integer)
    RETURNS boolean LANGUAGE sql STABLE SET search_path FROM CURRENT AS $$
      SELECT EXISTS (
        SELECT 1
        FROM ${s}.usuarios u
        JOIN ${s}.perfis_acesso pa ON pa.id = u.perfil_acesso_id
        WHERE u.id = autor
          AND u.ativo
          AND u.removido_em IS NULL
          AND pa.estado = 'ATIVO'
          AND (
            pa.codigo_legado = 'ADMINISTRADOR'
            OR EXISTS (
              SELECT 1
              FROM ${s}.perfil_permissoes pp
              JOIN ${s}.permissoes p ON p.id = pp.permissao_id
              WHERE pp.perfil_acesso_id = pa.id
                AND NOT p.bloqueada
                AND (NOT p.reservada OR pa.codigo_legado = 'ADMINISTRADOR')
                AND p.codigo IN ('gps.decidir_dispensa', 'gps.decidir_emergencia', 'gps.consultar_politica', 'paradas_adm.solicitar_confirmacao')
                AND pp.operacao = CASE WHEN tipo = 'SVO' THEN 'SVO' ELSE 'ADM' END
                AND (
                  pp.alcance = 'OPERACAO'
                  OR (
                    pp.alcance = 'UNIDADES'
                    AND tipo = 'ADMINISTRATIVA'
                    AND EXISTS (
                      SELECT 1
                      FROM ${s}.viagens_frota v
                      JOIN ${s}.solicitacoes_viagem s ON s.id = v.solicitacao_id
                      JOIN ${s}.gestores_unidades g ON g.unidade_id = s.unidade_id
                      WHERE v.id = viagem AND g.usuario_id = autor
                    )
                  )
                  OR (
                    pp.alcance = 'UNIDADES'
                    AND tipo = 'SVO'
                    AND EXISTS (
                      SELECT 1
                      FROM ${s}.gestores_unidades g
                      JOIN ${s}.unidades un ON un.id = g.unidade_id
                      WHERE un.nome = 'SVO' AND g.usuario_id = autor
                    )
                  )
                )
            )
          )
      );
    $$;

    CREATE OR REPLACE FUNCTION ${s}.motorista_gps_designado(ator integer, tipo varchar, viagem integer, deslocamento integer)
    RETURNS boolean LANGUAGE sql STABLE SET search_path FROM CURRENT AS $$
      SELECT EXISTS (
        SELECT 1
        FROM ${s}.motoristas m
        JOIN ${s}.usuarios u ON u.id = m.usuario_id
        JOIN ${s}.perfis_acesso pa ON pa.id = u.perfil_acesso_id
        WHERE m.usuario_id = ator
          AND u.ativo
          AND u.removido_em IS NULL
          AND pa.estado = 'ATIVO'
          AND (
            (tipo = 'ADMINISTRATIVA' AND m.tipo_motorista = 'FROTA' AND EXISTS (
              SELECT 1 FROM ${s}.viagens_frota v WHERE v.id = viagem AND v.motorista_id = m.id
            ))
            OR (tipo = 'SVO' AND m.tipo_motorista = 'SVO' AND EXISTS (
              SELECT 1 FROM ${s}.deslocamentos_svo d WHERE d.id = deslocamento AND d.motorista_id = m.id
            ))
          )
      );
    $$;
  `);
};

exports.down = async () => {
  throw new Error('SCRUM-418: preserve o catálogo RBAC e as funções GPS dinâmicas. Utilize roll-forward.');
};
