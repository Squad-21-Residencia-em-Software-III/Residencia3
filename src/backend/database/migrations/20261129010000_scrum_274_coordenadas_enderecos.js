const UNIDADES = 'unidades';
const SOLICITACOES_VIAGEM = 'solicitacoes_viagem';
const SOLICITACOES_SVO = 'solicitacoes_svo';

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
      ADD COLUMN endereco varchar(255) NULL,
      ADD COLUMN latitude double precision NULL,
      ADD COLUMN longitude double precision NULL;

    ALTER TABLE unidades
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
      ADD COLUMN origem_lat double precision NULL,
      ADD COLUMN origem_lng double precision NULL,
      ADD COLUMN destino_lat double precision NULL,
      ADD COLUMN destino_lng double precision NULL,
      ADD COLUMN distancia_estimada_metros integer NULL,
      ADD COLUMN metodo_calculo_distancia varchar(24) NULL,
      ADD COLUMN geometria_roteiro text NULL;

    ALTER TABLE solicitacoes_viagem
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
        (CASE metodo_calculo_distancia
          WHEN 'OSRM' THEN
            origem_lat IS NOT NULL AND destino_lat IS NOT NULL
            AND distancia_estimada_metros IS NOT NULL AND distancia_estimada_metros >= 0
            AND (geometria_roteiro IS NULL OR (
              length(geometria_roteiro) BETWEEN 4 AND 262144
              AND geometria_roteiro COLLATE "C" ~ '^[?-~]+$'
            ))
          WHEN 'HAVERSINE_APROXIMADO' THEN
            origem_lat IS NOT NULL AND destino_lat IS NOT NULL
            AND distancia_estimada_metros IS NOT NULL AND distancia_estimada_metros >= 0
            AND geometria_roteiro IS NULL
          WHEN 'INDISPONIVEL' THEN distancia_estimada_metros IS NULL AND geometria_roteiro IS NULL
          ELSE metodo_calculo_distancia IS NULL
            AND distancia_estimada_metros IS NULL AND geometria_roteiro IS NULL
        END) IS TRUE
      );

    ALTER TABLE solicitacoes_svo
      ADD COLUMN local_lat double precision NULL,
      ADD COLUMN local_lng double precision NULL,
      ADD COLUMN destino varchar(255) NULL,
      ADD COLUMN destino_lat double precision NULL,
      ADD COLUMN destino_lng double precision NULL;

    ALTER TABLE solicitacoes_svo
      ADD CONSTRAINT chk_solicitacoes_svo_local_coordenadas CHECK (
        (local_lat IS NULL AND local_lng IS NULL)
        OR (
          local_lat IS NOT NULL AND local_lng IS NOT NULL
          AND local_lat >= -90 AND local_lat <= 90
          AND local_lng >= -180 AND local_lng <= 180
        )
      ),
      ADD CONSTRAINT chk_solicitacoes_svo_ocorrencia_externa_canonica CHECK (
        canal_origem <> 'EXTERNA' OR (local_lat IS NULL AND local_lng IS NULL)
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
};

exports.down = async (knex) => {
  await bloquearEscritas(knex);

  const temDadosViagem = await knex(SOLICITACOES_VIAGEM)
    .whereNotNull('origem_lat')
    .orWhereNotNull('destino_lat')
    .orWhereNotNull('metodo_calculo_distancia')
    .first('id');

  const temDadosSvo = await knex(SOLICITACOES_SVO)
    .whereNotNull('local_lat')
    .orWhereNotNull('destino')
    .orWhereNotNull('destino_lat')
    .first('id');

  const unidadeEditada = await knex(UNIDADES)
    .whereNotNull('endereco')
    .orWhereNotNull('latitude')
    .orWhereNotNull('longitude')
    .first('id');

  if (temDadosViagem || temDadosSvo || unidadeEditada) {
    throw new Error(
      'Rollback bloqueado: existem coordenadas, destinos ou edições de unidades persistidos. Utilize roll-forward.'
    );
  }

  await knex.raw(`
    ALTER TABLE solicitacoes_svo
      DROP CONSTRAINT IF EXISTS chk_solicitacoes_svo_destino_coordenadas,
      DROP CONSTRAINT IF EXISTS chk_solicitacoes_svo_destino_texto,
      DROP CONSTRAINT IF EXISTS chk_solicitacoes_svo_ocorrencia_externa_canonica,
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
      DROP COLUMN IF EXISTS geometria_roteiro,
      DROP COLUMN IF EXISTS metodo_calculo_distancia,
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
