import { randomInt } from 'node:crypto';
import jwt from 'jsonwebtoken';
import knex, { type Knex } from 'knex';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../app';
import { db } from '../config/database';
import { env } from '../config/env';
import { PERFIS, tipoUsuarioDoPerfil, type Perfil } from '../constants/perfis';
import { multaModel, type Multa } from '../models/multaModel';
import knexConfig = require('../../knexfile');

const { criarConfigKnex } = knexConfig as Knex.Config & {
  criarConfigKnex: (origem: NodeJS.ProcessEnv) => Knex.Config;
};

/**
 * Conferência por órgão e acompanhamento de vencimentos com PostgreSQL real e a role restrita da
 * aplicação. Fixtures sintéticas; o banco descartável é removido ao final da homologação.
 */
describe.skipIf(process.env.MULTAS_CONFERENCIAS_POSTGRES_TESTS !== '1')('Conferência de multas em PostgreSQL', () => {
  const atores = new Map<Perfil, { id: number; token: string }>();
  let proprietario: ReturnType<typeof knex>;
  let veiculo: number;
  let veiculo2: number;
  let veiculoSvo: number;
  let sequencia = randomInt(10_000, 90_000);

  const conferencia = (versao = 1, extra: Record<string, unknown> = {}) => ({
    fonte: 'ORGAO_AUTUADOR',
    resultado: 'CORRESPONDENTE',
    situacao_fonte: 'EM_ABERTO',
    consultado_em: '2026-11-21T09:30',
    referencia: 'Protocolo sintético 77',
    versao_identificacao: versao,
    ...extra,
  });

  function api(metodo: 'get' | 'post' | 'put' | 'delete', caminho: string, perfil: Perfil = PERFIS.GESTOR_FROTA) {
    return request(app)[metodo](`/api/multas${caminho}`).set('Authorization', `Bearer ${atores.get(perfil)!.token}`);
  }

  async function novaMulta(extra: Record<string, unknown> = {}, perfil: Perfil = PERFIS.GESTOR_FROTA): Promise<Multa> {
    sequencia += 1;
    const resposta = await api('post', '', perfil).send({
      veiculo_id: veiculo,
      data_infracao: '2026-11-20T10:00:00-03:00',
      valor: 100 + (sequencia % 50),
      pontos: 4,
      orgao_autuador: 'SMTT Sintética',
      id_infracao: `CONF-${sequencia}`,
      ...extra,
    });
    expect(resposta.status).toBe(201);
    return resposta.body;
  }

  beforeAll(async () => {
    if (process.env.POSTGRES_HOST !== '127.0.0.1' || process.env.POSTGRES_DB !== 'frotas_pr263') {
      throw new Error('A suíte exige PostgreSQL descartável em 127.0.0.1/frotas_pr263');
    }
    const { rows: [role] } = await db.raw(`
      SELECT rolsuper, has_table_privilege('multas_conferencias', 'TRUNCATE') AS truncate
      FROM pg_roles WHERE rolname = current_user
    `);
    expect(role).toEqual({ rolsuper: false, truncate: false });
    proprietario = knex(criarConfigKnex({ ...process.env, DB_ROLE: 'migration' }));

    const sufixo = `${Date.now()}-${randomInt(1000, 9999)}`;
    for (const perfil of [PERFIS.ADMINISTRADOR, PERFIS.GESTOR_FROTA, PERFIS.GESTOR_SVO]) {
      const [usuario] = await db('usuarios').insert({
        nome: `Sintético ${perfil}`, email: `conferencia-${perfil}-${sufixo}@testes.invalid`,
        senha: 'hash-sintetico', perfil, tipo_usuario: tipoUsuarioDoPerfil(perfil),
      }).returning(['id', 'versao_sessao']);
      const token = jwt.sign({
        typ: 'access', perfil, sv: usuario.versao_sessao,
        sessao_exp: Math.floor(Date.now() / 1000) + 3600,
      }, env.jwtSecret, {
        issuer: 'fsph-frotas-api', audience: 'fsph-frotas-web', subject: String(usuario.id), expiresIn: 1800,
      });
      atores.set(perfil, { id: usuario.id, token });
    }
    const prefixo = Array.from({ length: 3 }, () => String.fromCharCode(65 + randomInt(26))).join('');
    const veiculos = await db('veiculos').insert([
      { placa: `${prefixo}4C01`, modelo: 'Sintético', tipo_frota: 'ADMINISTRATIVA', capacidade_maxima: 4 },
      { placa: `${prefixo}4C02`, modelo: 'Sintético', tipo_frota: 'ADMINISTRATIVA', capacidade_maxima: 4 },
      { placa: `${prefixo}4C03`, modelo: 'Sintético', tipo_frota: 'SVO', capacidade_maxima: 4 },
    ]).returning('id');
    [veiculo, veiculo2, veiculoSvo] = veiculos.map(({ id }) => id);
  });

  afterAll(async () => {
    await proprietario?.destroy();
    await db.destroy();
  });

  it('versiona os identificadores pelo banco, sem aceitar valor escolhido pela aplicação', async () => {
    const multa = await novaMulta();
    expect(multa.versao_identificacao).toBe(1);

    await api('put', `/${multa.id}`).send({ status_pagamento: 'PAGO', valor: 150.5 }).expect(200);
    await api('put', `/${multa.id}`).send({ orgao_autuador: '  SMTT Sintética \n' }).expect(200);
    expect((await multaModel.buscarPorId(multa.id))!.versao_identificacao).toBe(1);

    await db('multas').where({ id: multa.id }).update({ versao_identificacao: 99 });
    expect((await multaModel.buscarPorId(multa.id))!.versao_identificacao).toBe(1);

    await api('put', `/${multa.id}`).send({ id_infracao: `${multa.id_infracao}-B` }).expect(200);
    await api('put', `/${multa.id}`).send({ veiculo_id: veiculo2 }).expect(200);
    expect((await multaModel.buscarPorId(multa.id))!.versao_identificacao).toBe(3);
  });

  it('registra conferência manual imutável sem alterar o pagamento interno nem expor a referência na auditoria', async () => {
    const multa = await novaMulta({ status_pagamento: 'PENDENTE' });
    const resposta = await api('post', `/${multa.id}/conferencias`)
      .send(conferencia(1, { situacao_fonte: 'QUITADA' }))
      .expect(201);

    expect(resposta.body.conferencia).toMatchObject({
      fonte: 'ORGAO_AUTUADOR', canal: 'MANUAL', resultado: 'CORRESPONDENTE', situacao_fonte: 'QUITADA',
      consultado_em: '2026-11-21T12:30:00.000Z', orgao_autuador_conferido: 'SMTT Sintética',
      versao_identificacao: 1, identificacao_vigente: true, autor_id: atores.get(PERFIS.GESTOR_FROTA)!.id,
    });
    expect(resposta.body.verificacao).toMatchObject({ situacao: 'CONFERIDA_MANUALMENTE', origem: 'CONFERENCIA_MANUAL' });
    // Fonte mostra quitada, mas o pagamento interno continua pendente: nada é inferido.
    expect((await multaModel.buscarPorId(multa.id))!.status_pagamento).toBe('PENDENTE');

    const auditoria = await db('auditorias').where('acao', 'like', `Multa ${multa.id}: conferência%`).first('acao');
    expect(auditoria.acao).toBe(`Multa ${multa.id}: conferência registrada (ORGAO_AUTUADOR, CORRESPONDENTE)`);

    for (const privilegio of ['UPDATE', 'DELETE', 'TRUNCATE']) {
      const { rows: [item] } = await db.raw("SELECT has_table_privilege('multas_conferencias', ?) AS pode", [privilegio]);
      expect(item.pode).toBe(false);
    }
    await expect(proprietario('multas_conferencias').where({ multa_id: multa.id }).update({ referencia: 'x' }))
      .rejects.toMatchObject({ code: '55000' });
    await expect(proprietario('multas_conferencias').where({ multa_id: multa.id }).delete())
      .rejects.toMatchObject({ code: '55000' });

    const exclusao = await api('delete', `/${multa.id}`).expect(409);
    expect(exclusao.body.codigo).toBe('MULTA_COM_CONFERENCIA');
  });

  it('distingue fonte indisponível, ausência de correspondência e identificação alterada', async () => {
    const indisponivel = await novaMulta();
    await api('post', `/${indisponivel.id}/conferencias`)
      .send(conferencia(1, { resultado: 'FONTE_INDISPONIVEL', situacao_fonte: null }))
      .expect(201);
    const semCorrespondencia = await novaMulta();
    await api('post', `/${semCorrespondencia.id}/conferencias`)
      .send(conferencia(1, { resultado: 'SEM_CORRESPONDENCIA', situacao_fonte: null }))
      .expect(201);
    const alterada = await novaMulta();
    await api('post', `/${alterada.id}/conferencias`).send(conferencia(1)).expect(201);
    await api('put', `/${alterada.id}`).send({ orgao_autuador: 'PRF Sintética' }).expect(200);

    const desatualizada = await api('post', `/${alterada.id}/conferencias`).send(conferencia(1)).expect(409);
    expect(desatualizada.body.codigo).toBe('IDENTIFICACAO_DESATUALIZADA');

    const lista = await api('get', '?origem_verificacao=CONFERENCIA_MANUAL').expect(200);
    const porId = new Map<number, Multa>(lista.body.map((m: Multa) => [m.id, m]));
    expect(porId.get(indisponivel.id)!.verificacao).toMatchObject({
      situacao: 'INCONCLUSIVA', ultima_conferencia: { resultado: 'FONTE_INDISPONIVEL', situacao_fonte: null },
    });
    expect(porId.get(semCorrespondencia.id)!.verificacao).toMatchObject({
      situacao: 'INCONCLUSIVA', ultima_conferencia: { resultado: 'SEM_CORRESPONDENCIA' },
    });
    expect(porId.get(alterada.id)!.verificacao).toMatchObject({
      situacao: 'IDENTIFICACAO_ALTERADA', versao_identificacao: 2, ultima_conferencia: { versao_identificacao: 1 },
    });
    expect(porId.get(alterada.id)!.verificacao).not.toHaveProperty('ultima_conferencia.referencia');

    const [historico] = (await api('get', `/${alterada.id}/conferencias`).expect(200)).body;
    expect(historico).toMatchObject({ identificacao_vigente: false, orgao_autuador_conferido: 'SMTT Sintética' });

    const nova = await api('post', `/${alterada.id}/conferencias`).send(conferencia(2)).expect(201);
    expect(nova.body.verificacao.situacao).toBe('CONFERIDA_MANUALMENTE');
    expect((await api('get', `/${alterada.id}/conferencias`).expect(200)).body).toHaveLength(2);

    const naoVerificada = await novaMulta();
    const internas = await api('get', '?origem_verificacao=REGISTRO_INTERNO').expect(200);
    expect(internas.body.find((m: Multa) => m.id === naoVerificada.id)?.verificacao)
      .toEqual({ situacao: 'NAO_VERIFICADA', origem: 'REGISTRO_INTERNO', versao_identificacao: 1, ultima_conferencia: null });
  });

  it('recusa consulta fora do período e escrita direta incoerente da role da aplicação', async () => {
    const multa = await novaMulta();
    const anterior = await api('post', `/${multa.id}/conferencias`)
      .send(conferencia(1, { consultado_em: '2026-11-20T09:59' })).expect(422);
    expect(anterior.body.codigo).toBe('CONSULTA_ANTERIOR_A_INFRACAO');
    const futura = await api('post', `/${multa.id}/conferencias`)
      .send(conferencia(1, { consultado_em: '2099-01-01T10:00:00Z' })).expect(422);
    expect(futura.body.codigo).toBe('CONSULTA_NO_FUTURO');

    const autor = atores.get(PERFIS.GESTOR_FROTA)!.id;
    const linha = {
      multa_id: multa.id, fonte: 'PORTAL_MG', resultado: 'SEM_CORRESPONDENCIA', consultado_em: '2026-11-21T12:00:00Z',
      orgao_autuador_conferido: 'SMTT Sintética', versao_identificacao: 1, autor_id: autor,
    };
    await expect(db.transaction((trx) => trx('multas_conferencias').insert({ ...linha, versao_identificacao: 7 })))
      .rejects.toMatchObject({ code: '23514' });
    await expect(db.transaction((trx) => trx('multas_conferencias').insert({ ...linha, orgao_autuador_conferido: 'Outro' })))
      .rejects.toMatchObject({ code: '23514' });
    await expect(db('multas_conferencias').insert({ ...linha, canal: 'INTEGRACAO' }))
      .rejects.toMatchObject({ code: '23514', constraint: 'chk_multas_conferencias_canal_habilitado' });
    await expect(db('multas_conferencias').insert({ ...linha, fonte: 'SENATRAN_SERPRO' }))
      .rejects.toMatchObject({ code: '23514', constraint: 'chk_multas_conferencias_fonte' });
    await expect(db('multas_conferencias').insert({ ...linha, situacao_fonte: 'EM_ABERTO' }))
      .rejects.toMatchObject({ code: '23514', constraint: 'chk_multas_conferencias_situacao_coerente' });
  });

  it('serializa a conferência com a troca de identificação sem gravar versão obsoleta', async () => {
    const multa = await novaMulta();
    const [troca, conf] = await Promise.all([
      api('put', `/${multa.id}`).send({ id_infracao: `${multa.id_infracao}-X` }),
      api('post', `/${multa.id}/conferencias`).send(conferencia(1)),
    ]);
    expect(troca.status).toBe(200);
    expect([201, 409]).toContain(conf.status);
    const lista = (await api('get', '').expect(200)).body as Multa[];
    const atual = lista.find((m) => m.id === multa.id)!;
    expect(atual.verificacao!.situacao).toBe(conf.status === 201 ? 'IDENTIFICACAO_ALTERADA' : 'NAO_VERIFICADA');
  });

  it('aplica o escopo por perfil e frota também na API', async () => {
    const svo = await novaMulta({ veiculo_id: veiculoSvo }, PERFIS.ADMINISTRADOR);
    await api('post', `/${svo.id}/conferencias`).send(conferencia(1)).expect(403);
    await api('get', `/${svo.id}/conferencias`).expect(403);
    await api('post', `/${svo.id}/conferencias`, PERFIS.GESTOR_SVO).send(conferencia(1)).expect(403);
    await api('get', '/resumo', PERFIS.GESTOR_SVO).expect(403);
    await api('post', `/${svo.id}/conferencias`, PERFIS.ADMINISTRADOR).send(conferencia(1)).expect(201);

    const gestor = (await api('get', '').expect(200)).body as Multa[];
    expect(gestor.some((m) => m.id === svo.id)).toBe(false);
    const resumoGestor = (await api('get', '/resumo').expect(200)).body;
    const resumoAdmin = (await api('get', '/resumo', PERFIS.ADMINISTRADOR).expect(200)).body;
    expect(resumoAdmin.total).toBeGreaterThan(resumoGestor.total);
  });

  it('calcula vencimentos no limite do dia civil, com legado sem data e pagamento encerrado', async () => {
    const hoje = '2026-11-25';
    const casos: [string | null, string, string][] = [
      ['2026-11-24', 'PENDENTE', 'VENCIDA'],
      ['2026-11-25', 'PENDENTE', 'VENCE_HOJE'],
      ['2026-12-02', 'PENDENTE', 'PROXIMA'],
      ['2026-12-03', 'PENDENTE', 'NO_PRAZO'],
      [null, 'PENDENTE', 'SEM_VENCIMENTO'],
      ['2026-11-24', 'PAGO', 'ENCERRADA'],
      ['2026-11-24', 'CANCELADO', 'ENCERRADA'],
    ];
    const ids: number[] = [];
    for (const [vencimento, status] of casos) {
      ids.push((await novaMulta({ veiculo_id: veiculo2, data_vencimento: vencimento, status_pagamento: status })).id);
    }
    const situacoes = new Map((await multaModel.listar(200, true, {}, hoje)).map((m) => [m.id, m.situacao_vencimento]));
    expect(ids.map((id) => situacoes.get(id))).toEqual(casos.map(([, , esperado]) => esperado));

    const vencidas = await multaModel.listar(200, true, { situacao_vencimento: 'VENCIDA' }, hoje);
    expect(vencidas.filter((m) => ids.includes(m.id)).map((m) => m.id)).toEqual([ids[0]]);

    const resumo = await multaModel.resumo(true, { situacao_vencimento: 'VENCE_HOJE' }, hoje);
    expect(resumo.data_referencia).toBe(hoje);
    expect(resumo.total_filtrado).toBe(
      (await multaModel.listar(200, true, { situacao_vencimento: 'VENCE_HOJE' }, hoje)).length
    );

    const porVencimento = (await multaModel.listar(200, true, { ordenar: 'vencimento_asc' }, hoje))
      .filter((m) => ids.includes(m.id)).map((m) => m.data_vencimento ?? null);
    expect(porVencimento.at(-1)).toBeNull();
    expect(porVencimento.slice(0, -1)).toEqual([...porVencimento.slice(0, -1)].sort());
  });

  it('filtra a data da infração pelo dia civil de Brasília com limites inclusivos', async () => {
    const fimDoDia = await novaMulta({ data_infracao: '2026-10-19T23:59:59-03:00' });
    const inicioDoDia = await novaMulta({ data_infracao: '2026-10-20T00:00:00-03:00' });
    const ids = (r: { body: Multa[] }) => r.body.map((m) => m.id).filter((id) => [fimDoDia.id, inicioDoDia.id].includes(id));

    expect(ids(await api('get', '?de=2026-10-20&ate=2026-10-20').expect(200))).toEqual([inicioDoDia.id]);
    expect(ids(await api('get', '?de=2026-10-19&ate=2026-10-19').expect(200))).toEqual([fimDoDia.id]);
    expect(ids(await api('get', '?de=2026-10-19&ate=2026-10-20&ordenar=infracao_asc').expect(200)))
      .toEqual([fimDoDia.id, inicioDoDia.id]);
  });
});
