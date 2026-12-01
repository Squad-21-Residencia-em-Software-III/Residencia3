const assert = require('node:assert/strict');
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../../../.env'), quiet: true });
const knex = require('knex');
const knexConfig = require('../knexfile');
const migrationCoordenadas = require('../database/migrations/20261129010000_scrum_274_coordenadas_enderecos');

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
      perfil VARCHAR(50) NOT NULL
    );

    CREATE TABLE unidades (
      id SERIAL PRIMARY KEY,
      nome VARCHAR(50) NOT NULL UNIQUE,
      tipo VARCHAR(30) NOT NULL,
      CONSTRAINT chk_unidades_nome CHECK (nome IN ('SVO', 'HEMOSE', 'LACEN'))
    );

    CREATE TABLE solicitacoes_viagem (
      id SERIAL PRIMARY KEY,
      solicitante_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
      unidade_id INTEGER NULL REFERENCES unidades(id) ON DELETE RESTRICT,
      origem VARCHAR(255) NOT NULL,
      destino VARCHAR(255) NOT NULL,
      finalidade TEXT NOT NULL,
      data_saida_desejada TIMESTAMPTZ NOT NULL DEFAULT now(),
      data_chegada_desejada TIMESTAMPTZ NULL,
      status VARCHAR(30) NOT NULL DEFAULT 'PENDENTE'
    );

    CREATE TABLE solicitacoes_svo (
      id SERIAL PRIMARY KEY,
      registrante_id INTEGER NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
      canal_origem VARCHAR(20) NOT NULL DEFAULT 'INTERNA',
      protocolo VARCHAR(64) NULL UNIQUE,
      dados_solicitante TEXT NOT NULL,
      local_ocorrencia VARCHAR(255) NOT NULL,
      material_sensivel BOOLEAN NOT NULL DEFAULT false,
      status VARCHAR(30) NOT NULL DEFAULT 'EM_TRIAGEM',
      criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    INSERT INTO usuarios (id, nome, email, senha, tipo_usuario, perfil)
    VALUES (1, 'Admin', 'admin@exemplo.invalid', 'hash', 'ADMINISTRADOR', 'ADMINISTRADOR');

    INSERT INTO unidades (id, nome, tipo)
    VALUES
      (1, 'HEMOSE', 'ADMINISTRATIVA'),
      (2, 'SVO', 'SVO'),
      (3, 'LACEN', 'ADMINISTRATIVA');

    INSERT INTO solicitacoes_viagem (id, solicitante_id, unidade_id, origem, destino, finalidade)
    VALUES (1, 1, 1, 'HEMOSE - Aracaju', 'LACEN - Aracaju', 'Transporte legado');

    INSERT INTO solicitacoes_svo (id, registrante_id, dados_solicitante, local_ocorrencia)
    VALUES (1, 1, 'Hospital legado', 'Rua Legada, 10 - Aracaju/SE');

    SELECT setval(pg_get_serial_sequence('solicitacoes_viagem', 'id'), 1, true);
    SELECT setval(pg_get_serial_sequence('solicitacoes_svo', 'id'), 1, true);
  `);
}

async function executarValidacaoCoordenadasEnderecos() {
  const db = knex(knexConfig.criarConfigKnex({ ...process.env, DB_ROLE: 'migration' }));
  const schema = `val_coord_${Date.now()}`;
  const relatorio = [];

  try {
    await db.transaction(async (trx) => {
      await criarSchemaLegado(trx, schema);
      await migrationCoordenadas.up(trx);

      const unidades = await trx('unidades').orderBy('nome');
      assert.equal(unidades.length, 3);
      for (const u of unidades) {
        assert.equal(u.endereco, null);
        assert.equal(u.latitude, null);
        assert.equal(u.longitude, null);
      }
      relatorio.push('1. Unidades sem localizacao homologada preservadas: OK');

      // 2. Preserva registros legados com coordenadas nulas
      const solViagemLegada = await trx('solicitacoes_viagem').where({ id: 1 }).first();
      assert.equal(solViagemLegada.origem, 'HEMOSE - Aracaju');
      assert.equal(solViagemLegada.origem_lat, null);
      assert.equal(solViagemLegada.distancia_estimada_metros, null);

      const solSvoLegada = await trx('solicitacoes_svo').where({ id: 1 }).first();
      assert.equal(solSvoLegada.local_ocorrencia, 'Rua Legada, 10 - Aracaju/SE');
      assert.equal(solSvoLegada.local_lat, null);
      assert.equal(solSvoLegada.destino, null);
      relatorio.push('2. Preservacao integral dos registros legados sem coordenadas: OK');

      // 3. Rejeicoes de constraints (pares incompletos, fora de faixa, NaN, distancia negativa, texto curto)
      const falha = async (fn) => {
        await trx.raw('SAVEPOINT sp_teste');
        try {
          await assert.rejects(fn, { code: '23514' });
        } finally {
          await trx.raw('ROLLBACK TO SAVEPOINT sp_teste');
        }
      };

      await falha(() => trx('unidades').where({ nome: 'SVO' }).update({ latitude: -10.9, longitude: null }));
      await falha(() => trx('unidades').where({ nome: 'SVO' }).update({ latitude: 95, longitude: -37.0 }));
      await falha(() => trx('unidades').where({ nome: 'SVO' }).update({ latitude: 'NaN', longitude: -37.0 }));
      await falha(() => trx('unidades').where({ nome: 'SVO' }).update({ latitude: -10.9, longitude: 'Infinity' }));
      await falha(() => trx('unidades').where({ nome: 'SVO' }).update({ endereco: '  ' }));
      await falha(() =>
        trx('solicitacoes_viagem').insert({
          solicitante_id: 1, unidade_id: 1, origem: 'A', destino: 'B', finalidade: 'Teste',
          origem_lat: -10.9, origem_lng: null,
        })
      );
      await falha(() =>
        trx('solicitacoes_viagem').insert({
          solicitante_id: 1, unidade_id: 1, origem: 'A', destino: 'B', finalidade: 'Teste',
          destino_lat: -10.9, destino_lng: 200,
        })
      );
      await falha(() =>
        trx('solicitacoes_viagem').insert({
          solicitante_id: 1, unidade_id: 1, origem: 'A', destino: 'B', finalidade: 'Teste',
          distancia_estimada_metros: -5,
        })
      );
      await falha(() =>
        trx('solicitacoes_svo').insert({
          registrante_id: 1, dados_solicitante: 'Teste', local_ocorrencia: 'Rua X',
          local_lat: -10.9, local_lng: null,
        })
      );
      await falha(() =>
        trx('solicitacoes_svo').insert({
          registrante_id: 1, dados_solicitante: 'Teste', local_ocorrencia: 'Rua X',
          destino: 'AB',
        })
      );
      await falha(() => trx('unidades').insert({ nome: 'OUTRA', tipo: 'SVO' }));
      const trecho = { origem_lat: -10.9, origem_lng: -37, destino_lat: -10.8, destino_lng: -37.1 };
      const editarViagem = (dados) => trx('solicitacoes_viagem').where({ id: 1 }).update(dados);
      await falha(() => editarViagem({
        metodo_calculo_distancia: 'OSRM', distancia_estimada_metros: 5000,
      }));
      await falha(() => editarViagem({
        ...trecho, metodo_calculo_distancia: 'HAVERSINE_APROXIMADO', distancia_estimada_metros: 6000,
        geometria_roteiro: '????',
      }));
      await editarViagem({ ...trecho, metodo_calculo_distancia: 'OSRM', distancia_estimada_metros: 5000, geometria_roteiro: '????' });
      await falha(() => editarViagem({ destino_lat: null, destino_lng: null }));
      await editarViagem({
        origem_lat: null, origem_lng: null, destino_lat: null, destino_lng: null,
        metodo_calculo_distancia: 'INDISPONIVEL', distancia_estimada_metros: null, geometria_roteiro: null,
      });
      assert.equal((await trx('solicitacoes_viagem').where({ id: 1 }).first()).destino, 'LACEN - Aracaju');
      await editarViagem({ metodo_calculo_distancia: null });

      const editarSvo = (dados) => trx('solicitacoes_svo').where({ id: 1 }).update(dados);
      await editarSvo({ local_lat: -10.9, local_lng: -37 });
      await falha(() => editarSvo({ canal_origem: 'EXTERNA' }));
      await editarSvo({ canal_origem: 'EXTERNA', local_lat: null, local_lng: null });
      await falha(() => editarSvo({ local_lat: -10.9, local_lng: -37 }));
      relatorio.push('3. Pares, finitude, metodo, geometria, remocao e fonte externa unica: OK');

      // 4. Rollback limpo quando ha somente legado (sem coordenadas em solicitacoes)
      await migrationCoordenadas.down(trx);
      assert.equal(await trx.schema.withSchema(schema).hasColumn('unidades', 'latitude'), false);
      assert.equal(await trx.schema.withSchema(schema).hasColumn('solicitacoes_viagem', 'origem_lat'), false);
      assert.equal(await trx.schema.withSchema(schema).hasColumn('solicitacoes_svo', 'destino_lat'), false);

      // Reaplicacao + insercao de dados reais + bloqueio de rollback
      await migrationCoordenadas.up(trx);
      await trx('unidades').where({ nome: 'SVO' }).update({ endereco: 'Local de teste' });
      await assert.rejects(() => migrationCoordenadas.down(trx), /Rollback bloqueado/);
      assert.equal((await trx('unidades').where({ nome: 'SVO' }).first()).endereco, 'Local de teste');
      await trx('unidades').where({ nome: 'SVO' }).update({ endereco: null });
      await trx('solicitacoes_viagem').insert({
        solicitante_id: 1, unidade_id: 1,
        origem: 'HEMOSE', origem_lat: -10.9095, origem_lng: -37.0928,
        destino: 'LACEN', destino_lat: -10.9234, destino_lng: -37.0566,
        distancia_estimada_metros: 5400, metodo_calculo_distancia: 'OSRM', finalidade: 'Entrega de amostras',
      });
      await assert.rejects(() => migrationCoordenadas.down(trx), /Rollback bloqueado/);
      relatorio.push('4. Rollback limpo com legado, reaplicacao e bloqueio com dados novos: OK');
    });

    console.log('=== VALIDACAO POSTGRES COORDENADAS E ENDERECOS (SCRUM-274) CONCLUIDA COM SUCESSO ===');
    for (const item of relatorio) console.log(`- ${item}`);
  } finally {
    await db.raw('DROP SCHEMA IF EXISTS ?? CASCADE', [schema]);
    await db.destroy();
  }
}

if (require.main === module) {
  executarValidacaoCoordenadasEnderecos().catch((erro) => {
    console.error('Falha na validacao de coordenadas e enderecos:', erro);
    process.exit(1);
  });
}

module.exports = { executarValidacaoCoordenadasEnderecos };
