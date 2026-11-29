const UNIDADES = 'unidades';
const SOLICITACOES_VIAGEM = 'solicitacoes_viagem';
const SOLICITACOES_SVO = 'solicitacoes_svo';

const COORDENADAS_INICIAIS_UNIDADES = [
  {
    nome: 'HEMOSE',
    endereco: 'Av. Prof. José Bonifácio Fortes Neto, 400 - Capucho, Aracaju - SE, 49095-000',
    latitude: -10.9095,
    longitude: -37.0928,
  },
  {
    nome: 'SVO',
    endereco: 'Av. Prof. José Bonifácio Fortes Neto, 400 - Capucho, Aracaju - SE, 49095-000',
    latitude: -10.9098,
    longitude: -37.0931,
  },
  {
    nome: 'LACEN',
    endereco: 'Rua Campo do Brito, 551 - São José, Aracaju - SE, 49020-380',
    latitude: -10.9234,
    longitude: -37.0566,
  },
];

async function bloquearEscritas(knex) {
  await knex.raw('LOCK TABLE ??, ??, ?? IN ACCESS EXCLUSIVE MODE', [
    UNIDADES,
    SOLICITACOES_VIAGEM,
    SOLICITACOES_SVO,
  ]);
}

exports.up = async (knex) => {
  await bloquearEscritas(knex);

  await knex.raw(`
    ALTER TABLE unidades
      ADD COLUMN IF NOT EXISTS endereco varchar(255) NULL,
      ADD COLUMN IF NOT EXISTS latitude double precision NULL,
      ADD COLUMN IF NOT EXISTS longitude double precision NULL;

    ALTER TABLE unidades
      DROP CONSTRAINT IF EXISTS chk_unidades_endereco,
      DROP CONSTRAINT IF EXISTS chk_unidades_coordenadas,
      ADD CONSTRAINT chk_unidades_endereco CHECK (
        endereco IS NULL OR length(btrim(endereco)) >= 3
      ),
      ADD CONSTRAINT chk_unidades_coordenadas CHECK (
        (latitude IS NULL AND longitude IS NULL)
        OR (
          latitude IS NOT NULL AND longitude IS NOT NULL
          AND latitude >= -90 AND latitude <= 90
          AND longitude >= -180 AND longitude <= 180
        )
      );

    ALTER TABLE solicitacoes_viagem
      ADD COLUMN IF NOT EXISTS origem_lat double precision NULL,
      ADD COLUMN IF NOT EXISTS origem_lng double precision NULL,
      ADD COLUMN IF NOT EXISTS destino_lat double precision NULL,
      ADD COLUMN IF NOT EXISTS destino_lng double precision NULL,
      ADD COLUMN IF NOT EXISTS distancia_estimada_metros integer NULL;

    ALTER TABLE solicitacoes_viagem
      DROP CONSTRAINT IF EXISTS chk_solicitacoes_viagem_origem_coordenadas,
      DROP CONSTRAINT IF EXISTS chk_solicitacoes_viagem_destino_coordenadas,
      DROP CONSTRAINT IF EXISTS chk_solicitacoes_viagem_distancia_estimada,
      ADD CONSTRAINT chk_solicitacoes_viagem_origem_coordenadas CHECK (
        (origem_lat IS NULL AND origem_lng IS NULL)
        OR (
          origem_lat IS NOT NULL AND origem_lng IS NOT NULL
          AND origem_lat >= -90 AND origem_lat <= 90
          AND origem_lng >= -180 AND origem_lng <= 180
        )
      ),
      ADD CONSTRAINT chk_solicitacoes_viagem_destino_coordenadas CHECK (
        (destino_lat IS NULL AND destino_lng IS NULL)
        OR (
          destino_lat IS NOT NULL AND destino_lng IS NOT NULL
          AND destino_lat >= -90 AND destino_lat <= 90
          AND destino_lng >= -180 AND destino_lng <= 180
        )
      ),
      ADD CONSTRAINT chk_solicitacoes_viagem_distancia_estimada CHECK (
        distancia_estimada_metros IS NULL OR distancia_estimada_metros >= 0
      );

    ALTER TABLE solicitacoes_svo
      ADD COLUMN IF NOT EXISTS local_lat double precision NULL,
      ADD COLUMN IF NOT EXISTS local_lng double precision NULL,
      ADD COLUMN IF NOT EXISTS destino varchar(255) NULL,
      ADD COLUMN IF NOT EXISTS destino_lat double precision NULL,
      ADD COLUMN IF NOT EXISTS destino_lng double precision NULL;

    ALTER TABLE solicitacoes_svo
      DROP CONSTRAINT IF EXISTS chk_solicitacoes_svo_local_coordenadas,
      DROP CONSTRAINT IF EXISTS chk_solicitacoes_svo_destino_texto,
      DROP CONSTRAINT IF EXISTS chk_solicitacoes_svo_destino_coordenadas,
      ADD CONSTRAINT chk_solicitacoes_svo_local_coordenadas CHECK (
        (local_lat IS NULL AND local_lng IS NULL)
        OR (
          local_lat IS NOT NULL AND local_lng IS NOT NULL
          AND local_lat >= -90 AND local_lat <= 90
          AND local_lng >= -180 AND local_lng <= 180
        )
      ),
      ADD CONSTRAINT chk_solicitacoes_svo_destino_texto CHECK (
        destino IS NULL OR length(btrim(destino)) >= 3
      ),
      ADD CONSTRAINT chk_solicitacoes_svo_destino_coordenadas CHECK (
        (destino_lat IS NULL AND destino_lng IS NULL)
        OR (
          destino_lat IS NOT NULL AND destino_lng IS NOT NULL
          AND destino_lat >= -90 AND destino_lat <= 90
          AND destino_lng >= -180 AND destino_lng <= 180
        )
      );
  `);

  // Backfill inicial das unidades fixas sem sobrescrever enderecos/coordenadas ja editados
  for (const unidade of COORDENADAS_INICIAIS_UNIDADES) {
    await knex(UNIDADES)
      .where({ nome: unidade.nome })
      .whereNull('endereco')
      .whereNull('latitude')
      .whereNull('longitude')
      .update({
        endereco: unidade.endereco,
        latitude: unidade.latitude,
        longitude: unidade.longitude,
      });
  }
};

exports.down = async (knex) => {
  await bloquearEscritas(knex);

  const temDadosViagem = await knex(SOLICITACOES_VIAGEM)
    .whereNotNull('origem_lat')
    .orWhereNotNull('destino_lat')
    .orWhereNotNull('distancia_estimada_metros')
    .first('id');

  const temDadosSvo = await knex(SOLICITACOES_SVO)
    .whereNotNull('local_lat')
    .orWhereNotNull('destino')
    .orWhereNotNull('destino_lat')
    .first('id');

  if (temDadosViagem || temDadosSvo) {
    throw new Error(
      'Rollback bloqueado: existem coordenadas ou destinos estruturados persistidos em solicitacoes_viagem/solicitacoes_svo. Utilize roll-forward.'
    );
  }

  await knex.raw(`
    ALTER TABLE solicitacoes_svo
      DROP CONSTRAINT IF EXISTS chk_solicitacoes_svo_destino_coordenadas,
      DROP CONSTRAINT IF EXISTS chk_solicitacoes_svo_destino_texto,
      DROP CONSTRAINT IF EXISTS chk_solicitacoes_svo_local_coordenadas,
      DROP COLUMN IF EXISTS destino_lng,
      DROP COLUMN IF EXISTS destino_lat,
      DROP COLUMN IF EXISTS destino,
      DROP COLUMN IF EXISTS local_lng,
      DROP COLUMN IF EXISTS local_lat;

    ALTER TABLE solicitacoes_viagem
      DROP CONSTRAINT IF EXISTS chk_solicitacoes_viagem_distancia_estimada,
      DROP CONSTRAINT IF EXISTS chk_solicitacoes_viagem_destino_coordenadas,
      DROP CONSTRAINT IF EXISTS chk_solicitacoes_viagem_origem_coordenadas,
      DROP COLUMN IF EXISTS distancia_estimada_metros,
      DROP COLUMN IF EXISTS destino_lng,
      DROP COLUMN IF EXISTS destino_lat,
      DROP COLUMN IF EXISTS origem_lng,
      DROP COLUMN IF EXISTS origem_lat;

    ALTER TABLE unidades
      DROP CONSTRAINT IF EXISTS chk_unidades_coordenadas,
      DROP CONSTRAINT IF EXISTS chk_unidades_endereco,
      DROP COLUMN IF EXISTS longitude,
      DROP COLUMN IF EXISTS latitude,
      DROP COLUMN IF EXISTS endereco;
  `);
};

exports.COORDENADAS_INICIAIS_UNIDADES = COORDENADAS_INICIAIS_UNIDADES;
