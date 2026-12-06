import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../config/database';
import { PERFIS } from '../constants/perfis';
import { veiculoService } from '../services/veiculoService';

const temBancoTeste = Boolean(process.env.DATABASE_URL || process.env.PGHOST);
const describePg = temBancoTeste ? describe : describe.skip;

describePg('Concorrência de edição de veículo vs alocação SVO em PostgreSQL', () => {
  let veiculoId = 0;
  let motoristaId = 0;
  let usuarioAdminId = 0;
  let unidadeSvoId = 0;

  beforeAll(async () => {
    await db.raw('SELECT 1');
  });

  beforeEach(async () => {
    await db.transaction(async (trx) => {
      const [unidade] = await trx('unidades')
        .insert({ nome: `SVO_PG_${Date.now()}`, tipo: 'SVO', ativo: true })
        .returning('id');
      unidadeSvoId = unidade.id;

      const [usuario] = await trx('usuarios')
        .insert({
          nome: 'Gestor PG',
          email: `gestor.pg.${Date.now()}@teste.local`,
          senha_hash: 'hash_teste',
          perfil: PERFIS.ADMINISTRADOR,
          unidade_id: unidadeSvoId,
          ativo: true,
        })
        .returning('id');
      usuarioAdminId = usuario.id;

      const [veiculo] = await trx('veiculos')
        .insert({
          placa: `PG${String(Date.now()).slice(-5)}`,
          modelo: 'Furgão SVO PG',
          tipo_frota: 'SVO',
          capacidade_maxima: 4,
          lotacao_cabine: 3,
          km_atual: 500,
          status: 'DISPONIVEL',
        })
        .returning('id');
      veiculoId = veiculo.id;

      const [motorista] = await trx('motoristas')
        .insert({
          usuario_id: usuarioAdminId,
          tipo_motorista: 'SVO',
          status: 'ATIVO',
          unidade_id: unidadeSvoId,
        })
        .returning('id');
      motoristaId = motorista.id;
    });
  });

  afterAll(async () => {
    if (veiculoId > 0) {
      await db('ordens_svo').where({ veiculo_id: veiculoId }).del();
      await db('veiculos').where({ id: veiculoId }).del();
    }
    if (motoristaId > 0) {
      await db('motoristas').where({ id: motoristaId }).del();
    }
    if (usuarioAdminId > 0) {
      await db('usuarios').where({ id: usuarioAdminId }).del();
    }
    if (unidadeSvoId > 0) {
      await db('unidades').where({ id: unidadeSvoId }).del();
    }
  });

  it('evita corrida/deadlock ao concorrer edição de veículo com alocação SVO', async () => {
    const [ordem] = await db('ordens_svo')
      .insert({
        status: 'PENDENTE',
        unidade_id: unidadeSvoId,
        capacidade_utilizada: 2,
        inicio_previsto: new Date(Date.now() + 3600_000),
        fim_previsto: new Date(Date.now() + 7200_000),
      })
      .returning('id');

   const resultados = await Promise.allSettled([
      veiculoService.atualizar(
        veiculoId,
        { capacidade_maxima: 1 },
        usuarioAdminId,
        PERFIS.ADMINISTRADOR
      ),
      db.transaction(async (trx) => {
        await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?))', ['agenda_svo']);
        const veiculoTrx = await trx('veiculos').where({ id: veiculoId }).forUpdate().first();
        if (!veiculoTrx) {
          throw new Error('Veículo não encontrado');
        }
        const ocupacaoAtual = Number(veiculoTrx.capacidade_utilizada ?? 0);
        if (ocupacaoAtual + 2 > Number(veiculoTrx.capacidade_maxima)) {
          throw new Error('Capacidade insuficiente para alocar ordem SVO');
        }
        await trx('ordens_svo')
          .where({ id: ordem.id })
          .update({
            veiculo_id: veiculoId,
            motorista_id: motoristaId,
            capacidade_utilizada: 2,
            status: 'ALOCADA',
          });
        await trx('veiculos')
          .where({ id: veiculoId })
          .update({ status: 'RESERVADO' });
      }),
    ]);

    const rejeicoes = resultados.filter((r) => r.status === 'rejected');
    expect(rejeicoes.length).toBeGreaterThanOrEqual(1);

    const veiculoFinal = await db('veiculos').where({ id: veiculoId }).first();
    const ordemFinal = await db('ordens_svo').where({ id: ordem.id }).first();

    // Nunca pode ficar com capacidade_maxima menor que a ocupação alocada no veículo
    if (ordemFinal?.veiculo_id === veiculoId && ordemFinal?.status !== 'PENDENTE') {
      expect(Number(veiculoFinal.capacidade_maxima)).toBeGreaterThanOrEqual(2);
    }

    await db('ordens_svo').where({ id: ordem.id }).del();
  });
});