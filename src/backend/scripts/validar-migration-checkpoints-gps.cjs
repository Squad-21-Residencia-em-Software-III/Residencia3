const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../../../.env'), quiet: true });
const knex = require('knex');
const knexConfig = require('../knexfile');
const migration = require('../database/migrations/20261129030000_scrum_287_checkpoints_excecoes_percurso_gps');
const integridade = require('../database/migrations/20261129050000_scrum_287_integridade_gps');

async function criarSchemaLegado(trx, schema) {
  await trx.raw('CREATE SCHEMA ??', [schema]);
  await trx.raw('SET LOCAL search_path TO ??', [schema]);

  await trx.raw(`
    CREATE TABLE usuarios (
      id SERIAL PRIMARY KEY,
      nome VARCHAR(255) NOT NULL,
      email VARCHAR(255) NOT NULL UNIQUE,
      senha VARCHAR(255) NOT NULL,
      tipo_usuario VARCHAR(50) NOT NULL,
      perfil VARCHAR(50) NOT NULL,
      ativo boolean NOT NULL DEFAULT true
    );
    CREATE TABLE unidades (id integer PRIMARY KEY, nome text NOT NULL);
    CREATE TABLE gestores_unidades (unidade_id integer NOT NULL, usuario_id integer NOT NULL);
    CREATE TABLE motoristas (id integer PRIMARY KEY, usuario_id integer NOT NULL REFERENCES usuarios(id));
    CREATE TABLE solicitacoes_viagem (
      id integer PRIMARY KEY, unidade_id integer NOT NULL, versao_roteiro integer NOT NULL DEFAULT 1
    );
    CREATE TABLE solicitacoes_viagem_paradas (
      id integer PRIMARY KEY, solicitacao_id integer NOT NULL REFERENCES solicitacoes_viagem(id)
    );
    CREATE TABLE solicitacoes_viagem_roteiro_versoes (
      solicitacao_id integer NOT NULL REFERENCES solicitacoes_viagem(id),
      versao integer NOT NULL, snapshot_paradas jsonb NOT NULL, PRIMARY KEY (solicitacao_id, versao)
    );
    CREATE TABLE viagens_frota (
      id SERIAL PRIMARY KEY, solicitacao_id integer REFERENCES solicitacoes_viagem(id), motorista_id integer REFERENCES motoristas(id)
    );
    CREATE TABLE deslocamentos_svo (id SERIAL PRIMARY KEY, motorista_id integer REFERENCES motoristas(id));
    CREATE TABLE ordens_svo (id SERIAL PRIMARY KEY);
    CREATE TABLE deslocamentos_svo_ordens (
      id SERIAL PRIMARY KEY,
      deslocamento_svo_id INTEGER NOT NULL REFERENCES deslocamentos_svo(id) ON DELETE RESTRICT,
      ordem_svo_id INTEGER NOT NULL REFERENCES ordens_svo(id) ON DELETE RESTRICT,
      CONSTRAINT uq_deslocamentos_svo_ordens_par UNIQUE (deslocamento_svo_id, ordem_svo_id)
    );

    INSERT INTO usuarios (id, nome, email, senha, tipo_usuario, perfil)
    VALUES
      (1, 'Gestor', 'gestor@exemplo.invalid', 'hash', 'GESTOR_FROTA', 'GESTOR_FROTA'),
      (2, 'Motorista', 'motorista@exemplo.invalid', 'hash', 'MOTORISTA', 'MOTORISTA_FROTA'),
      (3, 'Motorista SVO', 'motorista-svo@exemplo.invalid', 'hash', 'MOTORISTA', 'MOTORISTA_SVO');
    INSERT INTO unidades VALUES (1, 'HEMOSE'), (2, 'SVO'), (3, 'LACEN');
    INSERT INTO gestores_unidades VALUES (1, 1);
    INSERT INTO motoristas VALUES (20, 2), (30, 3);
    INSERT INTO solicitacoes_viagem (id, unidade_id) VALUES (1, 1), (2, 3);
    INSERT INTO solicitacoes_viagem_paradas VALUES (1, 1), (2, 2), (3, 1);
    INSERT INTO solicitacoes_viagem_roteiro_versoes VALUES
      (1, 1, '[{"id": 1}]'), (1, 2, '[{"id": 1}, {"id": 3}]'), (2, 1, '[{"id": 2}]');
    INSERT INTO viagens_frota (id, solicitacao_id, motorista_id) VALUES (1, 1, 20), (2, 2, 20);
    INSERT INTO deslocamentos_svo (id, motorista_id) VALUES (1, 30);
    INSERT INTO ordens_svo (id) VALUES (1), (2);
    INSERT INTO deslocamentos_svo_ordens (deslocamento_svo_id, ordem_svo_id) VALUES (1, 1);
  `);
}

async function executarValidacaoCheckpointsGps() {
  const db = knex(knexConfig.criarConfigKnex({ ...process.env, DB_ROLE: 'migration' }));
  const schema = `val_gps_${Date.now()}`;
  const relatorio = [];

  try {
    await db.transaction(async (trx) => {
      await criarSchemaLegado(trx, schema);
      await migration.up(trx);
      const [emergenciaLegada] = await trx('checkpoints_gps')
        .insert({
          operacao: 'ADMINISTRATIVA', viagem_frota_id: 2, etapa: 'FINAL', origem: 'EMERGENCIA',
          motivo: 'Registro anterior à correção', autor_id: 2, revisao_pendente: true,
        }).returning('id');
      await trx('gestores_unidades').insert({ unidade_id: 3, usuario_id: 1 });
      await integridade.up(trx);
      assert.equal(Number((await trx('viagens_frota').count('* as total').first()).total), 2);

      const falha = async (fn, code = '23514') => {
        await trx.raw('SAVEPOINT sp_gps');
        try {
          await assert.rejects(fn, typeof code === 'function' ? code : { code });
        } finally {
          await trx.raw('ROLLBACK TO SAVEPOINT sp_gps');
        }
      };

      // Emergência continua indisponível mesmo com revisão pendente.
      await falha(() =>
        trx('checkpoints_gps').insert({
          operacao: 'ADMINISTRATIVA', viagem_frota_id: 1, etapa: 'SAIDA', origem: 'EMERGENCIA',
          motivo: 'Emergência', autor_id: 2, revisao_pendente: true,
        })
      );
      await falha(
        () =>
          trx('checkpoints_gps').insert({
            operacao: 'SVO', deslocamento_svo_id: 1, ordem_svo_id: 2, etapa: 'CHEGADA', origem: 'GPS',
            latitude: 0, longitude: 0, precisao_metros: 10, autor_id: 3, capturado_em: trx.fn.now(),
          }),
        '23503'
      );

      // 2. Autorizacao de FOTO nao pode dispensar GPS; autorizacao GPS valida e consumida uma unica vez
      const [{ id: authFoto }] = await trx('excecoes_gps_autorizacoes')
        .insert({
          operacao: 'ADMINISTRATIVA', viagem_frota_id: 1, etapa: 'FINAL', motorista_id: 2,
          evidencia: 'FOTO', motivo: 'Camera danificada', autorizado_por: 1,
          expira_em: trx.raw("CURRENT_TIMESTAMP + interval '2 hours'"),
        })
        .returning('id');
      await falha(() =>
        trx('checkpoints_gps').insert({
          operacao: 'ADMINISTRATIVA', viagem_frota_id: 1, etapa: 'FINAL', origem: 'DISPENSA',
          motivo: 'Tentativa com auth FOTO', autorizacao_excecao_id: authFoto, autor_id: 2,
        })
      );

      const [{ id: authGps }] = await trx('excecoes_gps_autorizacoes')
        .insert({
          operacao: 'ADMINISTRATIVA', viagem_frota_id: 1, etapa: 'FINAL', motorista_id: 2,
          evidencia: 'GPS', motivo: 'Area sem sinal de GPS', autorizado_por: 1,
          expira_em: trx.raw("CURRENT_TIMESTAMP + interval '2 hours'"),
        })
        .returning('id');

      const [cpGps] = await trx('checkpoints_gps')
        .insert({
          operacao: 'ADMINISTRATIVA', viagem_frota_id: 1, etapa: 'SAIDA', origem: 'GPS',
          latitude: -10.9095, longitude: -37.0928, precisao_metros: 180,
          autor_id: 2, capturado_em: trx.fn.now(),
        })
        .returning('*');
      assert.equal(cpGps.baixa_precisao, true);

      // Imutabilidade de checkpoint original
      await falha(() =>
        trx('checkpoints_gps').where({ id: cpGps.id }).update({ latitude: -10.0 })
      );

      const revisar = (extra) => trx('checkpoints_gps').where(emergenciaLegada)
        .update({ revisao_pendente: false, revisado_em: trx.fn.now(), revisado_por: 1, ...extra });
      await falha(() => revisar({}));
      await falha(() => revisar({ revisado_por: 2, justificativa_revisao: 'Análise de evidência' }));
      await revisar({ justificativa_revisao: 'Análise de evidência' });
      await falha(() => revisar({ justificativa_revisao: 'Reescrita da decisão' }));

      await trx('checkpoints_gps').insert({
        operacao: 'ADMINISTRATIVA', viagem_frota_id: 1, etapa: 'FINAL', origem: 'DISPENSA',
        motivo: 'Area sem sinal de GPS', autorizacao_excecao_id: authGps, autor_id: 2,
      });
      const authConsumida = await trx('excecoes_gps_autorizacoes').where({ id: authGps }).first();
      assert.ok(authConsumida.consumida_em);
      await falha(() => trx('excecoes_gps_autorizacoes').where({ id: authGps }).update({ consumida_em: null }));
      await falha(() => trx('excecoes_gps_autorizacoes').where({ id: authGps }).update({ etapa: 'SAIDA' }));

      // Reuso da mesma autorização também colide com a identidade do marco.
      await falha(() =>
        trx('checkpoints_gps').insert({
          operacao: 'ADMINISTRATIVA', viagem_frota_id: 1, etapa: 'FINAL', origem: 'DISPENSA',
          motivo: 'Reuso indevido', autorizacao_excecao_id: authGps, autor_id: 2,
        }), '23505'
      );

      const [lote] = await trx('lotes_percurso_gps').insert({
        deslocamento_svo_id: 1, motorista_id: 3, chave: randomUUID(), hash_conteudo: Buffer.alloc(32),
      }).returning('id');
      const amostra = { lote_id: lote.id, geracao: randomUUID(), sequencia: 1 };
      // LACUNA com precisão ou motivo desconhecido é rejeitada.
      await falha(() =>
        trx('pontos_percurso_gps').insert({
          ...amostra,
          operacao: 'SVO', deslocamento_svo_id: 1, tipo: 'LACUNA', precisao_metros: 10,
          capturado_em: trx.fn.now(),
          lacuna_inicio_em: trx.raw("CURRENT_TIMESTAMP - interval '5 minutes'"),
          lacuna_fim_em: trx.fn.now(),
          lacuna_motivo: 'GPS_INDISPONIVEL',
        })
      );

      await trx('pontos_percurso_gps').insert({
        ...amostra,
        operacao: 'SVO', deslocamento_svo_id: 1, tipo: 'LACUNA',
        capturado_em: trx.fn.now(),
        lacuna_inicio_em: trx.raw("CURRENT_TIMESTAMP - interval '5 minutes'"),
        lacuna_fim_em: trx.fn.now(),
        lacuna_motivo: 'GPS_INDISPONIVEL',
      });
      const gps = {
        ...amostra, operacao: 'SVO', deslocamento_svo_id: 1, tipo: 'PONTO', capturado_em: trx.fn.now(),
        latitude: 0, longitude: 0, precisao_metros: 10,
      };
      await falha(() => trx('pontos_percurso_gps').insert(gps), '23505');
      await falha(() => trx('pontos_percurso_gps').insert({
        ...gps, operacao: 'ADMINISTRATIVA', viagem_frota_id: 1, deslocamento_svo_id: null, sequencia: 2,
      }), '23503');
      await trx('pontos_percurso_gps').insert([{ ...gps, sequencia: 2 }, { ...gps, sequencia: 3 }]);

      const ponto = {
        operacao: 'ADMINISTRATIVA', viagem_frota_id: 1, etapa: 'PARADA', origem: 'GPS',
        latitude: 0, longitude: 0, precisao_metros: 150, autor_id: 2, capturado_em: trx.fn.now(),
        parada_id: 1, versao_roteiro: 1,
      };
      const gravar = (extra) => trx('checkpoints_gps').insert({ ...ponto, ...extra }).returning('*');
      await falha(() => gravar({ parada_id: 99 }), '23503');
      await falha(() => gravar({ parada_id: 2 }), '23503');
      await falha(() => gravar({ parada_id: 3 }), '23503');
      await falha(() => gravar({ versao_roteiro: 2 }));
      await falha(() => gravar({ latitude: null }));
      await falha(() => gravar({ precisao_metros: 'NaN' }));
      await falha(() => gravar({ precisao_metros: 'Infinity' }));
      const [check] = await gravar({});
      assert.equal(check.baixa_precisao, false);
      await trx('solicitacoes_viagem').where({ id: 1 }).update({ versao_roteiro: 2 });
      await falha(() => gravar({ versao_roteiro: 2 }), '23505');
      await falha(() => trx('solicitacoes_viagem_paradas').where({ id: 1 }).delete(),
        (erro) => ['23503', '23001'].includes(erro.code) && erro.constraint === 'fk_gps_parada_adm');
      assert.equal((await trx('checkpoints_gps').where({ id: check.id }).first()).versao_roteiro, 1);

      const saidaSvo = {
        operacao: 'SVO', deslocamento_svo_id: 1, etapa: 'SAIDA', origem: 'GPS',
        latitude: 0, longitude: 0, precisao_metros: 10, autor_id: 3, capturado_em: trx.fn.now(),
      };
      await falha(() => trx('checkpoints_gps').insert({ ...saidaSvo, ordem_svo_id: 1 }));
      await trx('checkpoints_gps').insert(saidaSvo);
      await falha(() => trx('checkpoints_gps').insert(saidaSvo), '23505');
      relatorio.push('1. Legado, FKs ADM/SVO, unicidade de marco, precisão, dispensa, imutabilidade e lacuna: OK');

      await assert.rejects(() => migration.down(trx), /Rollback bloqueado/);
      await assert.rejects(() => trx.transaction((sp) => integridade.down(sp)), /roll-forward/);
      relatorio.push('2. Bloqueio de rollback com dados GPS persistidos e estratégia roll-forward: OK');

      if (process.env.POSTGRES_APP_USER) {
        const role = process.env.POSTGRES_APP_USER;
        await trx.raw('GRANT USAGE ON SCHEMA ?? TO ??', [schema, role]);
        await trx.raw('GRANT SELECT ON ALL TABLES IN SCHEMA ?? TO ??', [schema, role]);
        await trx.raw('GRANT INSERT ON checkpoints_gps, excecoes_gps_autorizacoes TO ??', [role]);
        await trx.raw('GRANT USAGE ON ALL SEQUENCES IN SCHEMA ?? TO ??', [schema, role]);
        await trx.raw('GRANT UPDATE (id) ON viagens_frota TO ??', [role]);
        await trx.raw('GRANT UPDATE (id) ON solicitacoes_viagem TO ??', [role]);
      }
    });

    const executar = (fn) => db.transaction(async (trx) => {
      await trx.raw('SET LOCAL search_path TO ??', [schema]);
      if (process.env.POSTGRES_APP_USER) {
        await trx.raw('SET LOCAL ROLE ??', [process.env.POSTGRES_APP_USER]);
      }
      return fn(trx);
    });
    const baseAuth = {
      operacao: 'ADMINISTRATIVA', viagem_frota_id: 1, parada_id: 3, versao_roteiro: 2,
      etapa: 'PARADA', motorista_id: 2, evidencia: 'AMBAS', motivo: 'Aparelho indisponível', autorizado_por: 1,
    };
    const [autorizacao] = await executar((trx) => trx('excecoes_gps_autorizacoes')
      .insert({ ...baseAuth, expira_em: trx.raw("clock_timestamp() + interval '1 minute'") }).returning('id'));
    const dispensa = {
      operacao: baseAuth.operacao, viagem_frota_id: 1, etapa: 'PARADA', parada_id: 3, versao_roteiro: 2,
      origem: 'DISPENSA', motivo: baseAuth.motivo, autor_id: 2, autorizacao_excecao_id: autorizacao.id,
    };
    const [revogada] = await executar(async (trx) => {
      const rows = await trx('excecoes_gps_autorizacoes')
        .insert({ ...baseAuth, expira_em: trx.raw("clock_timestamp() + interval '1 minute'") }).returning('id');
      await trx('excecoes_gps_autorizacoes').where({ id: rows[0].id }).update({
        revogada_em: trx.fn.now(), revogada_por: 1, motivo_revogacao: 'Aparelho recuperado',
      });
      return rows;
    });
    await assert.rejects(executar((trx) => trx('checkpoints_gps')
      .insert({ ...dispensa, autorizacao_excecao_id: revogada.id })), { code: '23514' });
    const [vencida] = await executar(async (trx) => {
      const rows = await trx('excecoes_gps_autorizacoes')
        .insert({ ...baseAuth, expira_em: trx.raw("clock_timestamp() + interval '100 milliseconds'") })
        .returning(['id', 'autorizado_em']);
      await trx.raw('SELECT pg_sleep(0.15)');
      return rows;
    });
    await assert.rejects(executar((trx) => trx('checkpoints_gps').insert({
      ...dispensa, autorizacao_excecao_id: vencida.id, recebido_em: vencida.autorizado_em,
    })), { code: '23514' });

    const concorrentes = await Promise.allSettled([1, 2].map(() =>
      executar((trx) => trx('checkpoints_gps').insert(dispensa))));
    assert.equal(concorrentes.filter((item) => item.status === 'fulfilled').length, 1);
    assert.equal(concorrentes.find((item) => item.status === 'rejected').reason.code, '23505');
    relatorio.push('3. Revogação, relógio do servidor e consumo concorrente em transações distintas: OK');

    const [outraAutorizacao] = await executar((trx) => trx('excecoes_gps_autorizacoes')
      .insert({ ...baseAuth, expira_em: trx.raw("clock_timestamp() + interval '1 minute'") }).returning('id'));
    await assert.rejects(executar((trx) => trx('checkpoints_gps')
      .insert({ ...dispensa, autorizacao_excecao_id: outraAutorizacao.id })), { code: '23505' });
    await executar((trx) => trx('checkpoints_gps')
      .insert({ ...dispensa, autorizacao_excecao_id: outraAutorizacao.id }).onConflict().ignore());
    const outra = await executar((trx) => trx('excecoes_gps_autorizacoes').where(outraAutorizacao).first());
    assert.equal(outra.consumida_em, null);

    const saidas = await Promise.allSettled([1, 2].map(() => executar((trx) => trx('checkpoints_gps').insert({
      operacao: 'ADMINISTRATIVA', viagem_frota_id: 2, etapa: 'SAIDA', origem: 'GPS',
      latitude: 0, longitude: 0, precisao_metros: 10, autor_id: 2, capturado_em: trx.fn.now(),
    }))));
    assert.equal(saidas.filter((item) => item.status === 'fulfilled').length, 1);
    assert.equal(saidas.find((item) => item.status === 'rejected').reason.code, '23505');
    relatorio.push('4. Corrida por marco e rollback do consumo quando o checkpoint colide: OK');

    if (process.env.POSTGRES_APP_USER) {
      const app = knex(knexConfig.criarConfigKnex({ ...process.env, DB_ROLE: 'app' }));
      try {
        const { rows: [usuario] } = await app.raw('SELECT current_user AS nome');
        assert.equal(usuario.nome, process.env.POSTGRES_APP_USER);
        for (const tabela of ['checkpoints_gps', 'pontos_percurso_gps', 'excecoes_gps_autorizacoes', 'lotes_percurso_gps']) {
          await assert.rejects(app(tabela).whereRaw('FALSE').delete(), { code: '42501' });
          const coluna = tabela === 'excecoes_gps_autorizacoes' ? 'motivo' : 'recebido_em';
          await assert.rejects(app(tabela).whereRaw('FALSE').update({ [coluna]: app.ref(coluna) }), { code: '42501' });
        }
        const { rows: [permissoes] } = await app.raw(`
          SELECT
            has_column_privilege('public.checkpoints_gps', 'revisado_por', 'UPDATE') AS revisar,
            has_column_privilege('public.excecoes_gps_autorizacoes', 'revogada_por', 'UPDATE') AS revogar,
            has_column_privilege('public.excecoes_gps_autorizacoes', 'consumida_em', 'UPDATE') AS consumir
        `);
        assert.deepEqual(permissoes, { revisar: true, revogar: true, consumir: false });
        if (await app.schema.hasTable('pedidos_dispensa_gps')) {
          for (const tabela of ['politica_emergencia_gps', 'recibos_marcos_gps', 'pedidos_dispensa_gps']) {
            await assert.rejects(app(tabela).whereRaw('FALSE').delete(), { code: '42501' });
          }
          await assert.rejects(app('politica_emergencia_gps').whereRaw('FALSE').update({ autorizada: true }), { code: '42501' });
          if (await app.schema.hasColumn('checkpoints_gps', 'ocorrido_em')) {
            await assert.rejects(app('checkpoints_gps').whereRaw('FALSE').update({ ocorrido_em: app.fn.now() }), { code: '42501' });
          }
          for (const coluna of ['motivo', 'solicitada_em', 'viagem_frota_id', 'solicitada_por']) {
            await assert.rejects(app('pedidos_dispensa_gps').whereRaw('FALSE').update({ [coluna]: app.ref(coluna) }), { code: '42501' });
          }
        }
        relatorio.push('5. Privilégios efetivos com login da aplicação restrita: OK');
      } finally {
        await app.destroy();
      }
    }

    console.log('=== VALIDACAO POSTGRES CHECKPOINTS E PERCURSO GPS (SCRUM-287) CONCLUIDA COM SUCESSO ===');
    for (const item of relatorio) console.log(`- ${item}`);
  } finally {
    await db.raw('DROP SCHEMA IF EXISTS ?? CASCADE', [schema]);
    await db.destroy();
  }
}

if (require.main === module) {
  executarValidacaoCheckpointsGps().catch((erro) => {
    console.error('Falha na validacao de checkpoints GPS:', erro);
    process.exit(1);
  });
}

module.exports = { executarValidacaoCheckpointsGps };
