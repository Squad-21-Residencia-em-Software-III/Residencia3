import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import jwt from 'jsonwebtoken';
import knex, { type Knex } from 'knex';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../app';
import { db } from '../config/database';
import { env } from '../config/env';
import { carregarRecursosOperacionais } from '../config/recursosOperacionais';
import { LISTA_PERFIS, PERFIS, tipoUsuarioDoPerfil, type Perfil } from '../constants/perfis';

const habilitada = process.env.LOCALIZACAO_UNIDADE_POSTGRES_TESTS === '1';
const recursosOriginais = env.recursosOperacionais;
const tabelaAuditoria = 'auditorias_localizacao_unidade';

function tokenPara(usuario: { id: number; versao_sessao: number; versao_autorizacao: number }, perfil: Perfil) {
  const token = jwt.sign({
    typ: 'access', perfil, sv: usuario.versao_sessao, av: usuario.versao_autorizacao,
    sessao_exp: Math.floor(Date.now() / 1000) + 3600,
  }, env.jwtSecret, {
    algorithm: 'HS256', issuer: 'fsph-frotas-api', audience: 'fsph-frotas-web',
    subject: String(usuario.id), expiresIn: 1800,
  });
  return 'Bearer ' + token;
}

async function conta(perfil: Perfil) {
  const [usuario] = await db('usuarios').insert({
    nome: 'Pessoa sintética', email: `${randomUUID()}@testes.invalid`, senha: 'hash-de-teste',
    perfil, ativo: true, tipo_usuario: tipoUsuarioDoPerfil(perfil),
  }).returning<{ id: number; versao_sessao: number; versao_autorizacao: number }[]>(
    ['id', 'versao_sessao', 'versao_autorizacao'],
  );
  return { id: usuario.id, token: tokenPara(usuario, perfil) };
}

describe.skipIf(!habilitada)('Localização de unidades por HTTP com PostgreSQL descartável', { timeout: 30_000 }, () => {
  let owner: Knex;
  let admin: Awaited<ReturnType<typeof conta>>;
  let unidadeId: number;
  let caminho: string;
  let roleAplicacao: string;

  beforeAll(async () => {
    if (process.env.POSTGRES_HOST !== '127.0.0.1' ||
        process.env.POSTGRES_DB !== 'frotas_localizacao_teste' || !process.env.POSTGRES_APP_USER) {
      throw new Error('Use o banco descartável de localização com uma role restrita.');
    }
    roleAplicacao = process.env.POSTGRES_APP_USER;
    owner = knex({
      client: 'pg',
      connection: {
        host: process.env.POSTGRES_HOST, port: Number(process.env.POSTGRES_PORT ?? 5432),
        database: process.env.POSTGRES_DB, user: process.env.POSTGRES_USER, password: process.env.POSTGRES_PASSWORD,
      },
    });
    const { rows: [role] } = await db.raw<{ rows: { usuario: string }[] }>('SELECT current_user AS usuario');
    expect(role.usuario).toBe(roleAplicacao);
    env.recursosOperacionais = carregarRecursosOperacionais({ MAPAS_INTERNOS_ATIVOS: 'true' });
    const unidade = await db('unidades').where({ nome: 'HEMOSE' }).first<{ id: number }>('id');
    if (!unidade) throw new Error('Unidade sintética necessária.');
    unidadeId = unidade.id;
    caminho = `/api/unidades/${unidadeId}/localizacao`;
    admin = await conta(PERFIS.ADMINISTRADOR);
  });

  afterAll(async () => {
    env.recursosOperacionais = recursosOriginais;
    await owner?.destroy();
    await db.destroy();
  });

  const ler = () => request(app).get(caminho).set('Authorization', admin.token);
  const editar = (dados: object, token = admin.token) =>
    request(app).patch(caminho).set('Authorization', token).send(dados);
  const atalho = () => request(app).get('/api/mapas/buscar?unidade=HEMOSE').set('Authorization', admin.token);

  it('verifica privilégios efetivos e a proteção da versão mesmo para a role de aplicação', async () => {
    const { rows: [permissoes] } = await db.raw(`
      SELECT has_column_privilege('unidades', 'endereco', 'UPDATE') AS endereco,
             has_column_privilege('unidades', 'latitude', 'UPDATE') AS latitude,
             has_column_privilege('unidades', 'longitude', 'UPDATE') AS longitude,
             has_table_privilege('auditorias_localizacao_unidade', 'SELECT') AS ler_auditoria,
             has_table_privilege('auditorias_localizacao_unidade', 'INSERT') AS inserir_auditoria,
             has_table_privilege('auditorias_localizacao_unidade', 'UPDATE,DELETE,TRUNCATE,TRIGGER') AS alterar_auditoria
    `);
    expect(permissoes).toEqual({
      endereco: true, latitude: true, longitude: true,
      ler_auditoria: true, inserir_auditoria: true, alterar_auditoria: false,
    });
    await expect(
      db('unidades').where({ id: unidadeId }).update({ versao_localizacao: 1 })
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('preserva estados completos, autor e instante e reflete cada mudança no atalho HTTP', async () => {
    const antes = 'á'.repeat(255);
    const depois = 'ç'.repeat(255);
    const original = await ler().expect(200);
    const gestor = await conta(PERFIS.GESTOR_FROTA);
    await db('gestores_unidades').insert({ unidade_id: unidadeId, usuario_id: gestor.id });
    const solicitante = await conta(PERFIS.SOLICITANTE);
    const [solicitacao] = await db('solicitacoes_viagem').insert({
      unidade_id: unidadeId, solicitante_id: solicitante.id, origem: antes, origem_lat: 0, origem_lng: 0,
      destino: 'Destino registrado na solicitação sintética', destino_lat: 3, destino_lng: 4,
      finalidade: 'Validação do histórico', data_saida_desejada: '2099-01-01T08:00:00-03:00',
    }).returning<{ id: number }[]>('id');
    const primeiro = await editar({ endereco: antes, latitude: 0, longitude: 0, versao_esperada: original.body.versao }).expect(200);
    const [roteiro] = await db('solicitacoes_viagem_roteiro_versoes').insert({
      solicitacao_id: solicitacao.id, versao: 1, autor_id: admin.id, justificativa: 'Roteiro sintético original',
      origem: antes, origem_lat: 0, origem_lng: 0,
      destino: 'Destino registrado na solicitação sintética', destino_lat: 3, destino_lng: 4,
    }).returning('*');
    const [viagem] = await db('viagens_frota').insert({
      solicitacao_id: solicitacao.id, versao_roteiro_aprovada: roteiro.versao,
    }).returning('*');
    const quente = await atalho().expect(200).expect('Cache-Control', /no-store/);
    expect(quente.body.resultados).toEqual([{
      fonte: 'unidade', logradouro: antes, coordenadas: { latitude: 0, longitude: 0 }, estado: null,
      bairro: null, numero: null, municipio: null, cep: null, foraDeSergipe: true,
    }]);

    const segundo = await editar({ endereco: depois, latitude: 1, longitude: 2, versao_esperada: primeiro.body.versao }).expect(200);
    const atualizado = await atalho().expect(200);
    expect(atualizado.body.resultados).toEqual([expect.objectContaining({
      logradouro: depois, coordenadas: { latitude: 1, longitude: 2 },
    })]);
    await request(app).get('/api/mapas/buscar?unidade=HEMOSE')
      .set('Authorization', solicitante.token).expect(200, atualizado.body);
    const motorista = await conta(PERFIS.MOTORISTA_FROTA);
    await request(app).get('/api/mapas/buscar?unidade=HEMOSE').set('Authorization', motorista.token).expect(403);

    const registro = await db(tabelaAuditoria).where({ unidade_id: unidadeId, versao_nova: segundo.body.versao }).first();
    const resumo = await db('auditorias').where({ id: registro.auditoria_id }).first();
    expect(resumo).toMatchObject({ usuario_id: admin.id, modulo: 'UNIDADES' });
    expect(resumo.acao).toBe(`ATUALIZOU_LOCALIZACAO_UNIDADE unidade=HEMOSE v${primeiro.body.versao}->v${segundo.body.versao}`);
    const auditoria = await request(app).get(`${caminho}/auditorias/${registro.auditoria_id}`)
      .set('Authorization', admin.token).expect(200).expect('Cache-Control', /no-store/);
    const identidade = { id: unidadeId, nome: 'HEMOSE', tipo: 'ADMINISTRATIVA' };
    expect(auditoria.body).toEqual({
      auditoria_id: registro.auditoria_id, unidade_id: unidadeId, usuario_id: admin.id, data_hora: resumo.data_hora.toISOString(),
      antes: { ...identidade, endereco: antes, latitude: 0, longitude: 0, versao: primeiro.body.versao },
      depois: { ...identidade, endereco: depois, latitude: 1, longitude: 2, versao: segundo.body.versao },
    });
    await request(app).get(`${caminho}/auditorias/${registro.auditoria_id}`).set('Authorization', solicitante.token).expect(403);
    await request(app).get(`/api/unidades/${unidadeId + 1}/localizacao/auditorias/${registro.auditoria_id}`)
      .set('Authorization', admin.token).expect(404);
    const limpo = await editar({ latitude: null, longitude: null, versao_esperada: segundo.body.versao }).expect(200);
    expect(limpo.body).toMatchObject({ endereco: depois, latitude: null, longitude: null });
    const institucional = { fonte: 'unidade', numero: null, bairro: null, municipio: null, estado: null, cep: null, foraDeSergipe: null };
    // Endereço oficial sem par: o atalho devolve o texto atual e coordenadas ausentes, não lista vazia.
    await atalho().expect(200, {
      resultados: [{ ...institucional, logradouro: depois, coordenadas: null }], degradado: false,
    });
    // Par oficial sem endereço (0/0 é válido): devolve o par e nenhum endereço inventado.
    const soPar = await editar({ endereco: null, latitude: 0, longitude: 0, versao_esperada: limpo.body.versao }).expect(200);
    await atalho().expect(200, {
      resultados: [{ ...institucional, logradouro: null, coordenadas: { latitude: 0, longitude: 0 }, foraDeSergipe: true }], degradado: false,
    });
    const semNada = await editar({ latitude: null, longitude: null, versao_esperada: soPar.body.versao }).expect(200);
    expect(semNada.body).toMatchObject({ endereco: null, latitude: null, longitude: null });
    // Ausência total é legítima: lista vazia e fallback manual no cliente.
    await atalho().expect(200, { resultados: [], degradado: false });
    const novoTexto = await editar({ endereco: 'Avenida Exemplo, 150', versao_esperada: semNada.body.versao }).expect(200);
    await atalho().expect(200, {
      resultados: [{ ...institucional, logradouro: 'Avenida Exemplo, 150', coordenadas: null }], degradado: false,
    });
    await editar({ endereco: null, versao_esperada: novoTexto.body.versao }).expect(200)
      .expect(({ body }) => expect(body).toMatchObject({ endereco: null, latitude: null, longitude: null }));
    expect(await db('gestores_unidades').where({ unidade_id: unidadeId, usuario_id: gestor.id }).first()).toBeDefined();
    expect(await db('solicitacoes_viagem').where({ id: solicitacao.id }).first()).toMatchObject({
      unidade_id: unidadeId, destino: 'Destino registrado na solicitação sintética', destino_lat: 3, destino_lng: 4,
    });
    expect(await db('viagens_frota').where({ id: viagem.id }).first()).toEqual(viagem);
    expect(await db('solicitacoes_viagem_roteiro_versoes').where({ id: roteiro.id }).first()).toEqual(roteiro);
  });

  it('aceita uma só escrita concorrente e detecta A→B→A mesmo com valores iguais', async () => {
    const anterior = await editar({ endereco: 'Endereço sintético A', versao_esperada: (await ler()).body.versao }).expect(200);
    const versao = anterior.body.versao;
    const outroAdmin = await conta(PERFIS.ADMINISTRADOR);
    const concorrentes = await Promise.all([
      editar({ endereco: 'Endereço sintético B', versao_esperada: versao }),
      editar({ endereco: 'Endereço sintético C', versao_esperada: versao }, outroAdmin.token),
    ]);
    expect(concorrentes.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(concorrentes.find((resposta) => resposta.status === 409)?.body).toMatchObject({ codigo: 'CONFLITO_VERSAO_LOCALIZACAO' });
    expect(await db(tabelaAuditoria).where({ unidade_id: unidadeId, versao_anterior: versao })).toHaveLength(1);
    const restaurada = await editar({ endereco: anterior.body.endereco, versao_esperada: versao + 1 }).expect(200);
    expect(restaurada.body.versao).toBe(versao + 2);
    await editar({ endereco: anterior.body.endereco, versao_esperada: versao }).expect(409);
    await editar({ endereco: anterior.body.endereco, versao_esperada: versao + 2 }).expect(200, restaurada.body);
    expect(await db(tabelaAuditoria).where({ unidade_id: unidadeId, versao_anterior: versao + 2 })).toHaveLength(0);
  });

  it('reverte a unidade e a auditoria geral se o banco recusar o detalhe', async () => {
    const anterior = await editar({
      latitude: 5, longitude: 6, versao_esperada: (await ler().expect(200)).body.versao,
    }).expect(200);
    const atalhoAnterior = await atalho().expect(200);
    const filtroAuditoria = { usuario_id: admin.id, modulo: 'UNIDADES' };
    const auditoriasAnteriores = await db('auditorias').where(filtroAuditoria).select('id');
    await owner.raw(`ALTER TABLE auditorias_localizacao_unidade ADD CONSTRAINT qa_falha_detalhe
      CHECK ((estado_depois->>'endereco') IS DISTINCT FROM 'Endereço sintético recusado') NOT VALID`);
    try {
      await editar({ endereco: 'Endereço sintético recusado', latitude: 7, longitude: 8,
        versao_esperada: anterior.body.versao }).expect(500);
      await ler().expect(200, anterior.body);
      await atalho().expect(200, atalhoAnterior.body);
      expect(await db('auditorias').where(filtroAuditoria).select('id')).toEqual(auditoriasAnteriores);
    } finally {
      await owner.raw('ALTER TABLE auditorias_localizacao_unidade DROP CONSTRAINT qa_falha_detalhe');
    }
  });

  it('rejeita os seis perfis não administradores e anônimo', async () => {
    const anterior = await ler().expect(200);
    const dados = { endereco: 'Local que não pode ser gravado', versao_esperada: anterior.body.versao };
    await request(app).patch(caminho).send(dados).expect(401);
    for (const perfil of LISTA_PERFIS.filter((p) => p !== PERFIS.ADMINISTRADOR)) {
      const usuario = await conta(perfil);
      await editar(dados, usuario.token).expect(403);
    }
    const [classeSemLocalizacao] = await owner('perfis_acesso')
      .insert({ nome: `Sem Localizacao ${randomUUID().slice(0, 8)}`, descricao: 'Classe sem edição de unidade', estado: 'ATIVO' })
      .returning('id');
    const [contaPersonalizada] = await owner('usuarios')
      .insert({
        nome: 'Personalizado Sem Localizacao',
        email: `${randomUUID()}@testes.invalid`,
        senha: 'hash-de-teste',
        perfil: PERFIS.PERSONALIZADO,
        tipo_usuario: PERFIS.PERSONALIZADO,
        perfil_acesso_id: classeSemLocalizacao.id,
        ativo: true,
      })
      .returning<{ id: number; versao_sessao: number; versao_autorizacao: number }[]>(
        ['id', 'versao_sessao', 'versao_autorizacao'],
      );
    await editar(dados, tokenPara(contaPersonalizada, PERFIS.PERSONALIZADO)).expect(403);
  });

  it('rejeita PATCHs inválidos com o banco real e preserva a unidade', async () => {
    const anterior = await ler().expect(200);
    const versao_esperada = anterior.body.versao;
    for (const dados of [
      {}, { versao_esperada }, { endereco: 'Sem versão' }, { endereco: 'ab', versao_esperada },
      { nome: 'LACEN', endereco: 'Endereço válido', versao_esperada },
      { latitude: 1, versao_esperada }, { latitude: 0, longitude: null, versao_esperada },
      { latitude: 91, longitude: 0, versao_esperada }, { latitude: 0, longitude: -181, versao_esperada },
    ]) {
      await editar(dados).expect(400);
    }
    await ler().expect(200, anterior.body);
  });

  it.each([
    ['sessão revogada', { versao_sessao: 9999 }, 401],
    ['conta inativada', { ativo: false }, 403],
    ['perfil revogado', { perfil: PERFIS.SOLICITANTE, tipo_usuario: PERFIS.SOLICITANTE }, 401],
  ] as const)('revalida %s durante a gravação', async (caso, alteracoes, status) => {
    const anterior = await ler().expect(200);
    const dados = { endereco: 'Local que não pode ser gravado', versao_esperada: anterior.body.versao };
    const revogado = await conta(PERFIS.ADMINISTRADOR);
    const trx = await owner.transaction();
    let pendente: Promise<request.Response> | undefined;
    try {
      await trx('usuarios').where({ id: revogado.id }).update(alteracoes);
      pendente = Promise.resolve(editar(dados, revogado.token));
      let entrouNaTransacao = false;
      for (let i = 0; i < 100 && !entrouNaTransacao; i++) {
        const { rows } = await owner.raw(`
          SELECT 1 FROM pg_stat_activity
          WHERE usename = ? AND wait_event_type = 'Lock' AND query ILIKE '%for share%'
        `, [roleAplicacao]);
        entrouNaTransacao = rows.length > 0;
        if (!entrouNaTransacao) await setTimeout(20);
      }
      expect(entrouNaTransacao).toBe(true);
      await trx.commit();
      expect((await pendente).status).toBe(status);
      if (caso === 'perfil revogado') {
        const atual = await owner('usuarios').where({ id: revogado.id })
          .first('id', 'versao_sessao', 'versao_autorizacao');
        await editar(dados, tokenPara(atual, PERFIS.SOLICITANTE)).expect(403);
      }
      await ler().expect(200, anterior.body);
    } finally {
      if (!trx.isCompleted()) await trx.rollback();
      await pendente;
    }
  });
});
