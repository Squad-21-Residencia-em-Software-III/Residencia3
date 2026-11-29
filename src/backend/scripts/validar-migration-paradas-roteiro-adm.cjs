const assert = require('node:assert/strict');
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../../../.env'), quiet: true });
require('tsx/cjs');
const knex = require('knex');
const knexConfig = require('../knexfile');
const migration = require('../database/migrations/20261129020000_scrum_280_paradas_versoes_roteiro_adm');
const { roteiroAdministrativoModel } = require('../src/models/roteiroAdministrativoModel.ts');

const PARADAS = 'solicitacoes_viagem_paradas';
const VERSOES = 'solicitacoes_viagem_roteiro_versoes';
const VINCULOS = 'solicitacoes_viagem_roteiro_paradas';

async function prepararLegado(trx, schema, role) {
  await trx.raw('CREATE SCHEMA ??', [schema]);
  await trx.raw('SET LOCAL search_path TO ??', [schema]);
  await trx.raw(`
    CREATE TABLE usuarios (id integer PRIMARY KEY);
    CREATE TABLE solicitacoes_viagem (
      id integer PRIMARY KEY, origem varchar(255) NOT NULL, destino varchar(255) NOT NULL
    );
    CREATE TABLE viagens_frota (
      id integer PRIMARY KEY, solicitacao_id integer REFERENCES solicitacoes_viagem(id),
      status varchar(20) NOT NULL, versao_programacao integer NOT NULL,
      inicio_previsto timestamptz, fim_previsto timestamptz
    );

    INSERT INTO usuarios VALUES (1);
    INSERT INTO solicitacoes_viagem VALUES (1, 'Origem legada', 'Destino legado'), (2, 'A', 'B');
    INSERT INTO viagens_frota VALUES (1, 1, 'AGENDADA', 3, '2026-12-01T11:00Z', '2026-12-01T12:00Z');
  `);
  await trx.raw('GRANT USAGE ON SCHEMA ?? TO ??', [schema, role]);
  await trx.raw('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ?? TO ??', [schema, role]);
  await trx.raw('ALTER DEFAULT PRIVILEGES IN SCHEMA ?? GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ??', [schema, role]);
  await trx.raw('ALTER DEFAULT PRIVILEGES IN SCHEMA ?? GRANT USAGE ON SEQUENCES TO ??', [schema, role]);

  await migration.up(trx);
  assert.equal((await trx('solicitacoes_viagem').where({ id: 1 }).first()).versao_roteiro, null);
  assert.equal(await trx(VERSOES).first('id'), undefined);
  await migration.down(trx);
  await migration.up(trx);
  assert.equal((await trx('viagens_frota').where({ id: 1 }).first()).versao_programacao, 3);
}

async function executarValidacaoParadasRoteiroAdm() {
  const role = process.env.POSTGRES_APP_USER;
  assert.ok(role && process.env.POSTGRES_HOST === '127.0.0.1', 'Informe a role restrita e o PostgreSQL descartável local');
  const db = knex(knexConfig.criarConfigKnex({ ...process.env, DB_ROLE: 'migration' }));
  const schema = 'val_paradas_adm_' + Date.now();

  const executar = (fn, comoApp = true) => db.transaction(async (trx) => {
    await trx.raw('SET LOCAL search_path TO ??', [schema]);
    if (comoApp) await trx.raw('SET LOCAL ROLE ??', [role]);
    return fn(trx);
  });
  const salvar = (esperada, dados) => executar((trx) => roteiroAdministrativoModel.salvarVersao(1, esperada, dados, trx));

  try {
    await db.transaction((trx) => prepararLegado(trx, schema, role));

    const plano = {
      autor_id: 1, justificativa: 'Planejamento inicial', retornar_origem: false,
      origem: 'Origem legada', origem_lat: null, origem_lng: null,
      destino: 'Destino legado', destino_lat: null, destino_lng: null,
      distancia_estimada_metros: null, metodo_calculo_distancia: null, geometria_roteiro: null,
      viagem_frota_id: null, paradas: [],
    };

    const original = await salvar(0, plano);
    assert.equal(original.versao, 1);
    assert.deepEqual(original.snapshot_paradas, []);
    await executar((trx) => trx('viagens_frota').where({ id: 1 }).update({ versao_roteiro_aprovada: 1 }));

    const paradas = Array.from({ length: 8 }, (_, indice) => ({
      ordem: indice + 1, endereco: 'Parada ' + (indice + 1), latitude: null, longitude: null,
    }));
    const revisao = { ...plano, origem: 'Origem revisada', destino: 'Destino revisado', retornar_origem: true, paradas };
    await assert.rejects(() => salvar(1, { ...revisao, paradas: [...paradas, { ...paradas[0], ordem: 9 }] }), { statusCode: 400 });
    await assert.rejects(() => salvar(1, {
      ...revisao, origem_lat: -10, origem_lng: -37, destino_lat: -10, destino_lng: -36,
      metodo_calculo_distancia: 'OSRM', distancia_estimada_metros: 10,
    }), { code: '23514' });

    const tentativas = await Promise.allSettled([salvar(1, revisao), salvar(1, revisao)]);
    const sucesso = tentativas.find((r) => r.status === 'fulfilled');
    const conflito = tentativas.find((r) => r.status === 'rejected');
    assert.equal(sucesso.value.versao, 2);
    assert.equal(conflito.reason.statusCode, 409);
    assert.equal(sucesso.value.snapshot_paradas.length, 8);

    const [p1, p2, ...resto] = sucesso.value.snapshot_paradas;
    const reordenadas = [{ ...p1, ordem: 2 }, { ...p2, ordem: 1 }, ...resto];
    const reordenacao = await salvar(2, { ...revisao, paradas: reordenadas });
    assert.deepEqual(reordenacao.snapshot_paradas.slice(0, 2).map((p) => p.id), [p2.id, p1.id]);

    const editarParada = (dados) => executar((trx) => trx(PARADAS).where({ id: p2.id }).update(dados).returning('*'));
    const decisao = { estado: 'NAO_REALIZADA', decidido_em: new Date(), decidido_por: 1 };
    await assert.rejects(() => editarParada(decisao), { code: '23514' });
    const [decidida] = await editarParada({ ...decisao, justificativa_decisao: 'Unidade fechada' });
    assert.ok(new Date(decidida.atualizado_em) >= new Date(p2.atualizado_em));
    await assert.rejects(() => editarParada({ justificativa_decisao: 'Reescrita' }), { code: '23514' });
    await assert.rejects(() => editarParada({
      estado: 'PENDENTE', decidido_em: null, decidido_por: null, justificativa_decisao: null,
    }), { code: '23514' });
    await assert.rejects(() => salvar(3, { ...revisao, paradas: reordenadas.filter((p) => p.id !== p2.id) }), { statusCode: 409 });
    await assert.rejects(() => executar((trx) => trx(PARADAS).where({ id: p2.id }).del()), { code: '23514' });
    await assert.rejects(() => executar((trx) => trx(PARADAS).where({ id: p1.id }).update({ endereco: 'Sem revisão' })), { code: '23514' });

    await executar((trx) => trx('viagens_frota').where({ id: 1 }).update({
      status: 'EM_ANDAMENTO', versao_roteiro_inicio: 3,
    }));
    const remanejada = await salvar(3, {
      ...revisao, viagem_frota_id: 1, paradas: reordenadas.filter((p) => p.id !== p1.id),
    });
    assert.equal(remanejada.snapshot_paradas[0].estado, 'NAO_REALIZADA');
    assert.equal(remanejada.snapshot_paradas[0].justificativa_decisao, 'Unidade fechada');

    await executar(async (trx) => {
      assert.equal((await trx.raw('SELECT current_user AS papel')).rows[0].papel, role);
      const vigente = await trx('solicitacoes_viagem').where({ id: 1 }).first();
      assert.equal(vigente.versao_roteiro, 4);
      assert.equal(vigente.retornar_origem, true);
      const a6 = await trx('viagens_frota').where({ id: 1 }).first();
      assert.equal(a6.versao_programacao, 3);
      assert.equal(a6.inicio_previsto.toISOString(), '2026-12-01T11:00:00.000Z');
      assert.equal(a6.versao_roteiro_aprovada, 1);
      assert.equal(a6.versao_roteiro_inicio, 3);
      const [usada, anterior, revisaoDois, inicial] = await roteiroAdministrativoModel.listarVersoesPorSolicitacao(1, trx);
      assert.equal(usada.viagem_frota_id, 1);
      assert.equal(anterior.snapshot_paradas[0].estado, 'PENDENTE');
      assert.equal(revisaoDois.snapshot_paradas[0].id, p1.id);
      assert.equal(inicial.origem, 'Origem legada');
      assert.equal(inicial.destino, 'Destino legado');
      assert.ok(await trx(VINCULOS).where({ solicitacao_id: 1, versao: 2, parada_id: p1.id }).first());
      assert.equal(await trx(VINCULOS).where({ solicitacao_id: 1, versao: 4, parada_id: p1.id }).first(), undefined);
    });
    await executar((trx) => trx.raw(`
      CREATE TABLE checkpoint_teste (
        viagem_id integer NOT NULL, solicitacao_id integer NOT NULL, versao integer NOT NULL, parada_id integer NOT NULL,
        FOREIGN KEY (viagem_id, solicitacao_id, versao)
          REFERENCES viagens_frota_roteiro_usos (viagem_frota_id, solicitacao_id, versao),
        FOREIGN KEY (solicitacao_id, versao, parada_id)
          REFERENCES solicitacoes_viagem_roteiro_paradas (solicitacao_id, versao, parada_id)
      );
    `), false);
    await executar((trx) => trx('checkpoint_teste').insert({ viagem_id: 1, solicitacao_id: 1, versao: 3, parada_id: p1.id }), false);
    await assert.rejects(() => executar((trx) =>
      trx('checkpoint_teste').insert({ viagem_id: 1, solicitacao_id: 1, versao: 2, parada_id: p1.id }), false), { code: '23503' });
    await assert.rejects(() => executar((trx) =>
      trx('checkpoint_teste').insert({ viagem_id: 1, solicitacao_id: 1, versao: 4, parada_id: p1.id }), false), { code: '23503' });
    await assert.rejects(() => executar((trx) =>
      trx('checkpoint_teste').insert({ viagem_id: 1, solicitacao_id: 2, versao: 2, parada_id: p1.id }), false), { code: '23503' });

    await assert.rejects(() => executar((trx) => trx(VERSOES).where({ id: original.id }).update({ origem: 'Reescrita' })), { code: '42501' });
    await assert.rejects(() => executar((trx) => trx(VERSOES).where({ id: original.id }).del()), { code: '42501' });
    await assert.rejects(() => executar((trx) => trx(VERSOES).where({ id: original.id }).del(), false), { code: '23514' });
    await assert.rejects(() => executar((trx) => trx('solicitacoes_viagem').where({ id: 1 }).update({ versao_roteiro: 2 })), { code: '23514' });
    await assert.rejects(() => executar((trx) => migration.down(trx), false), /Rollback bloqueado/);
    console.log('SCRUM-280 PostgreSQL: upgrade legado e A6, rollback e reaplicação, 0/8/9 paradas, reordenação, concorrência 409, decisões, snapshots e FKs, privilégios antes de reprovisionar e rollback bloqueado: OK.');
  } finally {
    await db.raw('DROP SCHEMA IF EXISTS ?? CASCADE', [schema]);
    await db.destroy();
  }
}

if (require.main === module) {
  executarValidacaoParadasRoteiroAdm().catch((erro) => {
    console.error('Falha na validação de paradas e versões de roteiro:', erro);
    process.exit(1);
  });
}

module.exports = { executarValidacaoParadasRoteiroAdm };
