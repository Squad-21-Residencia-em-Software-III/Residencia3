import { randomInt } from 'node:crypto';
import knex, { type Knex } from 'knex';
import knexConfig = require('../../knexfile');
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../app';
import { db } from '../config/database';
import { env } from '../config/env';
import { PERFIS, tipoUsuarioDoPerfil, type Perfil } from '../constants/perfis';
import { multaService } from '../services/multaService';

const executar = process.env.MULTAS_POSTGRES_TESTS === '1';
const { criarConfigKnex } = knexConfig as Knex.Config & {
  criarConfigKnex: (origem: NodeJS.ProcessEnv) => Knex.Config;
};

describe.skipIf(!executar)('Multas por HTTP com PostgreSQL e role restrita', () => {
  const atores = new Map<Perfil, { id: number; token: string }>();
  let veiculo: number;
  let veiculoSvo: number;
  let motorista: number;
  let motoristaSvo: number;

  const vinculoManual = {
    origem_evidencia: 'MANUAL',
    motivo: 'Decisão manual do gestor registrada em teste',
  } as const;

  beforeAll(async () => {
    if (process.env.POSTGRES_HOST !== '127.0.0.1' || process.env.POSTGRES_DB !== 'frotas_pr263') {
      throw new Error('A suíte exige PostgreSQL descartável em 127.0.0.1/frotas_pr263');
    }
    const { rows: [role] } = await db.raw(`
      SELECT rolsuper, has_table_privilege('multas', 'TRUNCATE') AS truncate
      FROM pg_roles WHERE rolname = current_user
    `);
    expect(role).toEqual({ rolsuper: false, truncate: false });
    for (const perfil of [PERFIS.ADMINISTRADOR, PERFIS.GESTOR_FROTA, PERFIS.GESTOR_SVO, PERFIS.SOLICITANTE]) {
      const [usuario] = await db('usuarios').insert({
        nome: 'Usuário sintético', email: `scrum311-${perfil}-${Date.now()}@testes.invalid`,
        senha: 'hash-sintetico', perfil, tipo_usuario: tipoUsuarioDoPerfil(perfil),
      }).returning(['id', 'versao_sessao']);
      const token = jwt.sign({
        typ: 'access', perfil, sv: usuario.versao_sessao,
        sessao_exp: Math.floor(Date.now() / 1000) + 3600,
      }, env.jwtSecret, {
        issuer: 'fsph-frotas-api', audience: 'fsph-frotas-web',
        subject: String(usuario.id), expiresIn: 1800,
      });
      atores.set(perfil, { id: usuario.id, token });
    }
    const prefixo = Array.from({ length: 3 }, () => String.fromCharCode(65 + randomInt(26))).join('');
    const veiculos = await db('veiculos').insert([
      { placa: `${prefixo}3A11`, modelo: 'Sintético', tipo_frota: 'ADMINISTRATIVA', capacidade_maxima: 4 },
      { placa: `${prefixo}3A12`, modelo: 'Sintético', tipo_frota: 'SVO', capacidade_maxima: 4 },
    ]).returning('id');
    veiculo = veiculos[0].id;
    veiculoSvo = veiculos[1].id;
    const motoristas = await db('motoristas').insert([
      { numero_cnh: String(randomInt(10 ** 10, 10 ** 11)), categoria_cnh: 'B', validade_cnh: '2030-12-31', tipo_motorista: 'FROTA' },
      { numero_cnh: String(randomInt(10 ** 10, 10 ** 11)), categoria_cnh: 'B', validade_cnh: '2030-12-31', tipo_motorista: 'SVO' },
    ]).returning('id');
    motorista = motoristas[0].id;
    motoristaSvo = motoristas[1].id;
  });

  afterAll(async () => {
    await db.destroy();
  });

  function dados() {
    return { veiculo_id: veiculo, data_infracao: '2026-11-20', valor: 120.11, pontos: 101 };
  }

  function api(metodo: 'post' | 'put' | 'delete' | 'get', perfil: Perfil, id?: number) {
    return request(app)[metodo](id === undefined ? '/api/multas' : `/api/multas/${id}`)
      .set('Authorization', `Bearer ${atores.get(perfil)!.token}`);
  }

  it('mantém o dia civil no timestamp, vencimento e pagamento parcial', async () => {
    const gestor = PERFIS.GESTOR_FROTA;
    const criada = await api('post', gestor).send({
      ...dados(), data_vencimento: '2026-11-20',
    }).expect(201);
    expect(criada.body.data_infracao).toBe('2026-11-20T03:00:00.000Z');
    expect(criada.body.data_vencimento).toBe('2026-11-20');
    await api('put', gestor, criada.body.id).send({ status_pagamento: 'PAGO' }).expect(200);
    await api('put', gestor, criada.body.id).send({ data_infracao: '2026-11-21T03:00:00Z' }).expect(400);
    await api('put', gestor, criada.body.id).send({ data_vencimento: '2026-11-19' }).expect(400);
    const alterada = await api('put', gestor, criada.body.id).send({
      data_infracao: '2026-11-21T02:59:30Z',
    }).expect(200);
    expect(alterada.body.data_infracao).toBe('2026-11-21T02:59:30.000Z');
    await api('put', gestor, criada.body.id).send({ data_vencimento: null }).expect(200);
  });

  it('serializa o mesmo auto no índice definitivo (órgão+auto+placa), preserva placa histórica e sinaliza suspeitas', async () => {
    const admin = PERFIS.ADMINISTRADOR;
    const { rows: [indice] } = await db.raw("SELECT to_regclass('uq_multas_orgao_id_infracao_placa') AS nome");
    expect(indice.nome).toBe('uq_multas_orgao_id_infracao_placa');

    const forte = { ...dados(), valor: 205.12, orgao_autuador: `DETRAN-SE-${veiculo}`, id_infracao: '00Ab-4' };
    const resultados = await Promise.all([api('post', admin).send(forte), api('post', admin).send(forte)]);
    expect(resultados.map(({ status }) => status).sort()).toEqual([201, 409]);
    expect(resultados.find(({ status }) => status === 409)?.body.codigo).toBe('MULTA_DUPLICADA');
    const criadaForte = resultados.find(({ status }) => status === 201)!.body;
    expect(criadaForte.placa_veiculo_origem).toBe('CADASTRO');

    // Mesmo órgão e auto em veículo com placa distinta é permitido
    await api('post', admin).send({ ...forte, veiculo_id: veiculoSvo }).expect(201);

    // Mesmo após marcar como PAGO, duplicidade continua bloqueada com 409
    await api('put', admin, criadaForte.id).send({ status_pagamento: 'PAGO' }).expect(200);
    await api('post', admin).send(forte).expect(409);

    const outro = await api('post', admin).send({ ...forte, id_infracao: '00ab-4' }).expect(201);
    await api('post', admin).send({ ...forte, orgao_autuador: `SMTT-${veiculo}` }).expect(201);
    await api('put', admin, outro.body.id).send({ id_infracao: forte.id_infracao }).expect(409);
    const segunda = await api('post', admin).send({ ...forte, id_infracao: '00AB-4' }).expect(201);
    const concorrentes = await Promise.all([outro, segunda].map(({ body }) =>
      api('put', admin, body.id).send({ id_infracao: '00Ab-5' })));
    expect(concorrentes.map(({ status }) => status).sort()).toEqual([200, 409]);

    // Placa arbitrária divergente na role app é bloqueada pela trigger (23514)
    await expect(
      db('multas').insert({ ...forte, placa_veiculo: 'FAKE999', id_infracao: '00Ab-99' })
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      db('multas').where({ id: criadaForte.id }).update({ placa_veiculo: 'FAKE999' })
    ).rejects.toMatchObject({ code: '23514' });

    // Alteração posterior de veiculos.placa preserva placa_veiculo histórica da multa
    const placaOriginal = criadaForte.placa_veiculo as string;
    const novaPlaca = `Z${placaOriginal.slice(1)}`;
    await db('veiculos').where({ id: veiculo }).update({ placa: novaPlaca });
    try {
      const lista = await api('get', admin).expect(200);
      const encontrada = lista.body.find((item: { id: number }) => item.id === criadaForte.id);
      expect(encontrada.placa_veiculo).toBe(placaOriginal);
    } finally {
      await db('veiculos').where({ id: veiculo }).update({ placa: placaOriginal });
    }

    const ficouFraca = await api('put', admin, outro.body.id).send({ id_infracao: null }).expect(200);
    expect(ficouFraca.body.aviso_duplicidade).toBe(true);
    const novo = { ...dados(), valor: 501.23, data_infracao: '2026-11-21T03:20:00+01:00' };
    const fraca = await api('post', admin).send(novo).expect(201);
    const mesma = await api('put', admin, fraca.body.id).send({ valor: novo.valor }).expect(200);
    expect(mesma.body.aviso_duplicidade).toBeUndefined();
    const suspeita = await api('post', admin).send({ ...novo, data_infracao: '2026-11-20' }).expect(201);
    expect(suspeita.body.aviso_duplicidade).toBe(true);
  });

  it('verifica competência e os dois vínculos mesmo quando a edição omite motorista', async () => {
    const gestor = PERFIS.GESTOR_FROTA;
    const admin = PERFIS.ADMINISTRADOR;
    for (const perfil of [PERFIS.GESTOR_SVO, PERFIS.SOLICITANTE]) {
      await api('get', perfil).expect(403);
      await expect(multaService.criar(dados(), atores.get(perfil)!.id, admin)).rejects.toMatchObject({ statusCode: 403 });
    }
    await api('post', gestor).send({ ...dados(), veiculo_id: veiculoSvo }).expect(403);
    await api('post', gestor).send({ ...dados(), motorista_id: motoristaSvo, vinculo: vinculoManual }).expect(403);
    await api('post', admin).send({ ...dados(), motorista_id: motoristaSvo, vinculo: vinculoManual }).expect(400);
    const svo = await api('post', admin).send({
      ...dados(), veiculo_id: veiculoSvo, motorista_id: motoristaSvo, vinculo: vinculoManual,
    }).expect(201);
    await api('put', gestor, svo.body.id).send({ veiculo_id: veiculo }).expect(403);
    // O vínculo era válido quando registrado; uma alteração posterior reproduz a incompatibilidade histórica.
    const [condutorHistorico] = await db('motoristas').insert({
      numero_cnh: String(randomInt(10 ** 10, 10 ** 11)), categoria_cnh: 'B',
      validade_cnh: '2030-12-31', tipo_motorista: 'FROTA',
    }).returning('id');
    const legado = await multaService.criar({
      ...dados(), motorista_id: condutorHistorico.id, vinculo: vinculoManual,
    }, atores.get(admin)!.id, admin);
    await db('motoristas').where({ id: condutorHistorico.id }).update({ tipo_motorista: 'SVO' });
    const lista = await api('get', gestor).expect(200);
    expect(lista.body.find((item: { id: number }) => item.id === legado.id))
      .toMatchObject({ somente_leitura: true, motorista_id: null });
    expect(lista.body.some((item: { id: number }) => item.id === svo.body.id)).toBe(false);
    await api('put', gestor, legado.id).send({ status_pagamento: 'PAGO' }).expect(403);
    await api('put', gestor, legado.id).send({ motorista_id: null }).expect(403);
    await api('delete', gestor, legado.id).expect(403);
    await api('put', admin, legado.id).send({ status_pagamento: 'PAGO' }).expect(400);

    // A troca do motorista legado só é feita pela decisão auditada do vínculo.
    const { versao_vinculo: versaoLegado } = await db('multas').where({ id: legado.id }).first('versao_vinculo');
    const corrigida = await multaService.decidirVinculo(legado.id, {
      origem_evidencia: 'MANUAL',
      motivo: 'Correção do motorista legado em teste',
      motorista_id: motorista,
      versao_vinculo: versaoLegado,
    }, atores.get(admin)!.id, admin);
    expect(corrigida.motorista_id).toBe(motorista);

    await api('put', gestor, legado.id).send({ veiculo_id: veiculoSvo }).expect(403);
    // Com histórico de vínculo gravado, a multa não pode mais ser excluída.
    await api('delete', gestor, legado.id).expect(409);
  });

  it('reverte criação, edição e exclusão quando o PostgreSQL rejeita a auditoria', async () => {
    const admin = PERFIS.ADMINISTRADOR;
    const autorId = atores.get(admin)!.id;
    const proprietario = knex(criarConfigKnex({ ...process.env, DB_ROLE: 'migration' }));
    const multa = await api('post', admin).send({ ...dados(), valor: 251.11 }).expect(201);
    const filtro = { veiculo_id: veiculo, valor: 251.11 };
    const auditoriasAntes = await db('auditorias').where({ usuario_id: autorId, modulo: 'MULTAS' }).count('* as total').first();
    try {
      await proprietario.raw(`
        ALTER TABLE auditorias ADD CONSTRAINT teste_scrum311_falha_auditoria
        CHECK (modulo <> 'MULTAS') NOT VALID
      `);
      await api('post', admin).send({ ...dados(), valor: 251.11 }).expect(500);
      await api('put', admin, multa.body.id).send({ status_pagamento: 'PAGO' }).expect(500);
      await api('delete', admin, multa.body.id).expect(500);
      expect(await db('multas').where(filtro).select('id', 'status_pagamento')).toEqual([
        { id: multa.body.id, status_pagamento: 'PENDENTE' },
      ]);
      expect(await db('auditorias').where({ usuario_id: autorId, modulo: 'MULTAS' }).count('* as total').first())
        .toEqual(auditoriasAntes);
    } finally {
      try {
        await proprietario.raw('ALTER TABLE auditorias DROP CONSTRAINT IF EXISTS teste_scrum311_falha_auditoria');
      } finally {
        await proprietario.destroy();
      }
    }
  });

  async function esperarTrava(tabela: string) {
    await expect.poll(async () => {
      const { rows: [linha] } = await db.raw(`
        SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND query LIKE ?
        ) AS aguardando
      `, [`%from "${tabela}"%for share%`]);
      return linha.aguardando;
    }, { timeout: 3000 }).toBe(true);
  }

  it('revalida motorista omitido após alteração concorrente do vínculo', async () => {
    const gestor = PERFIS.GESTOR_FROTA;
    const multa = await api('post', gestor).send({
      ...dados(), motorista_id: motorista, vinculo: vinculoManual,
    }).expect(201);
    const trx = await db.transaction();
    try {
      await trx('motoristas').where({ id: motorista }).update({ tipo_motorista: 'SVO' });
      const tentativa = multaService.atualizar(multa.body.id, { status_pagamento: 'PAGO' }, atores.get(gestor)!.id, gestor);
      const negada = expect(tentativa).rejects.toMatchObject({ statusCode: 403, codigo: 'ESCOPO_MOTORISTA_NAO_AUTORIZADO' });
      await esperarTrava('motoristas');
      await trx.commit();
      await negada;
      expect((await db('multas').where({ id: multa.body.id }).first()).status_pagamento).toBe('PENDENTE');
    } finally {
      if (!trx.isCompleted()) await trx.rollback();
      await db('motoristas').where({ id: motorista }).update({ tipo_motorista: 'FROTA' });
    }
  });

  it('revalida o autor depois de uma revogação concorrente', async () => {
    const perfil = PERFIS.GESTOR_FROTA;
    const { id } = atores.get(perfil)!;
    const trx = await db.transaction();
    try {
      await trx('usuarios').where({ id }).update({ ativo: false });
      const tentativa = multaService.criar(dados(), id, perfil);
      const negada = expect(tentativa).rejects.toMatchObject({ statusCode: 403 });
      await esperarTrava('usuarios');
      await trx.commit();
      await negada;
    } finally {
      if (!trx.isCompleted()) await trx.rollback();
      await db('usuarios').where({ id }).update({ ativo: true });
    }
  });
});