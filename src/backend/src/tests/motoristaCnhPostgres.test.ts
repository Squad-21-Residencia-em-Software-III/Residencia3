import { randomBytes, randomInt } from 'node:crypto';
import jwt from 'jsonwebtoken';
import knex, { type Knex } from 'knex';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../app';
import { db } from '../config/database';
import { env } from '../config/env';
import { configMotoristas } from '../config/motoristas';
import { normalizarCnh, sqlCnhCanonica } from '../constants/cnh';
import { classesAcessoModel } from '../models/classesAcessoModel';
import { motoristaModel } from '../models/motoristaModel';
import { tipoUsuarioDoPerfil, type Perfil } from '../constants/perfis';
import { auditoriaModel } from '../models/auditoriaModel';
import { usarBancoComExclusividade } from './exclusividadeNoBanco';

// SCRUM-308 em PostgreSQL descartável:
// MOTORISTAS_CNH_POSTGRES_TESTS=1 POSTGRES_HOST=127.0.0.1 POSTGRES_DB=frotas_teste npx vitest run src/tests/motoristaCnhPostgres.test.ts
const habilitado = process.env.MOTORISTAS_CNH_POSTGRES_TESTS === '1';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const migracao = require('../../database/migrations/20261128120000_scrum_308_unicidade_cnh_motoristas.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const knexfile = require('../../knexfile');
const corretiva = require('../../database/migrations/20261128120100_scrum_308_cnh_canonica_independente_locale.js');
const { inventariar } = require('../../scripts/inventariar-cnh-motoristas.cjs');

interface Conta { id: number; token: string }
const nonce = () => randomBytes(4).toString('hex');

async function conta(perfil: Perfil): Promise<Conta> {
  const [u] = await db('usuarios').insert({ nome: `Sintético ${nonce()}`, email: `${nonce()}@testes.invalid`,
    senha: 'hash-de-teste', perfil, ativo: true, tipo_usuario: tipoUsuarioDoPerfil(perfil) }).returning(['id', 'versao_sessao']);
  const token = jwt.sign({ typ: 'access', perfil, sv: u.versao_sessao, sessao_exp: Math.floor(Date.now() / 1000) + 3600 },
    env.jwtSecret, { algorithm: 'HS256', issuer: 'fsph-frotas-api', audience: 'fsph-frotas-web', subject: String(u.id), expiresIn: 1800 });
  return { id: u.id, token: `Bearer ${token}` };
}

/** 11 dígitos com zero à esquerda, sem repetir todos os dígitos. */
function cnhSintetica(): string {
  return `0${String(randomInt(1_000_000_000, 9_999_999_999))}`;
}
const formatada = (c: string) => `${c.slice(0, 3)}.${c.slice(3, 6)}.${c.slice(6, 9)}-${c.slice(9)}`;
const canonicas = (c: string) => db('motoristas').whereRaw(sqlCnhCanonica() + ' = ?', [c]);

describe.skipIf(!habilitado)('SCRUM-308 cadastro de CNH em PostgreSQL descartável', { timeout: 60000 }, () => {
  usarBancoComExclusividade();
  let admin: Conta, gestorFrota: Conta, gestorSvo: Conta;

  const criar = (autor: Conta, corpo: object) => request(app).post('/api/motoristas').set('Authorization', autor.token).send(corpo);
  const editar = (autor: Conta, id: number, corpo: object) =>
    request(app).patch(`/api/motoristas/${id}`).set('Authorization', autor.token).send(corpo);
  const buscar = (autor: Conta, id: number) => request(app).get('/api/motoristas/' + id).set('Authorization', autor.token);
  const editarComVersao = async (autor: Conta, id: number, corpo: object) => {
    const detalhe = await buscar(autor, id);
    expect(detalhe.status).toBe(200);
    return editar(autor, id, corpo).set('X-Versao-CNH', detalhe.body.versao_cnh);
  };
  const corpo = async (perfil: Perfil = 'MOTORISTA_FROTA', numero = cnhSintetica()) => ({
    usuario_id: (await conta(perfil)).id, numero_cnh: numero, categoria_cnh: 'B', validade_cnh: '2030-12-31',
  });

  beforeAll(async () => {
    if (process.env.POSTGRES_HOST !== '127.0.0.1' || process.env.POSTGRES_DB !== 'frotas_teste') throw new Error('Banco descartável obrigatório');
    const { rows: [papel] } = await db.raw(
      'SELECT current_user AS nome, rolsuper, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = current_user',
    );
    expect(process.env.POSTGRES_APP_USER).toBeTruthy();
    expect(papel).toEqual({ nome: process.env.POSTGRES_APP_USER, rolsuper: false, rolcreatedb: false, rolcreaterole: false });
    [admin, gestorFrota, gestorSvo] = await Promise.all([conta('ADMINISTRADOR'), conta('GESTOR_FROTA'), conta('GESTOR_SVO')]);
    const svo = await db('unidades').where({ nome: 'SVO' }).first('id');
    await db('gestores_unidades').insert({ unidade_id: svo.id, usuario_id: gestorSvo.id });
  });
  beforeEach(() => { configMotoristas.escritaAtiva = true; vi.restoreAllMocks(); });
  afterAll(async () => { configMotoristas.escritaAtiva = false; await db.destroy(); });

  it('grava do HTTP ao banco com zeros preservados, audita sem o número e mascara as listas', async () => {
    const dados = await corpo('MOTORISTA_FROTA', cnhSintetica());
    const res = await criar(admin, { ...dados, numero_cnh: formatada(dados.numero_cnh) });

    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).not.toHaveProperty('numero_cnh');
    expect(res.body).toMatchObject({ tipo_motorista: 'FROTA', status: 'DISPONIVEL', cnh_vencida: false });
    const linha = await db('motoristas').where({ id: res.body.id }).first();
    expect(linha.numero_cnh).toBe(dados.numero_cnh);
    expect(linha.numero_cnh.startsWith('0')).toBe(true);
    const [{ validade }] = (await db.raw("SELECT to_char(validade_cnh, 'YYYY-MM-DD') AS validade FROM motoristas WHERE id = ?", [res.body.id])).rows;
    expect(validade).toBe('2030-12-31');

    const auditoria = await db('auditorias').where({ modulo: 'MOTORISTAS' }).whereLike('acao', `CADASTROU_MOTORISTA id=${res.body.id} %`);
    expect(auditoria).toHaveLength(1);
    expect(auditoria[0].usuario_id).toBe(admin.id);

    const lista = await request(app).get('/api/motoristas').set('Authorization', admin.token);
    const motorista = await conta('MOTORISTA_FROTA');
    const proprio = (await criar(admin, { ...dados, usuario_id: motorista.id, numero_cnh: cnhSintetica() })).body;
    const me = await request(app).get('/api/motoristas/me').set('Authorization', motorista.token);
    expect(me.status).toBe(200);
    expect(me.body).toEqual({ id: proprio.id, nome: proprio.nome });
    expect(me.headers['cache-control']).toBe('no-store');
    const detalhe = await buscar(admin, res.body.id);
    expect(detalhe.body.numero_cnh).toBe(dados.numero_cnh);
    expect(detalhe.headers['cache-control']).toBe('no-store');
    const vencimentos = await request(app).get('/api/documentos/vencimentos').set('Authorization', admin.token);
    const auditorias = await request(app).get('/api/auditorias').set('Authorization', admin.token);
    expect(lista.body.find((m: { id: number }) => m.id === res.body.id)).toMatchObject({ cnh_final: dados.numero_cnh.slice(-4) });
    for (const resposta of [lista, vencimentos, auditorias]) {
      expect(resposta.status).toBe(200);
      expect(JSON.stringify(resposta.body)).not.toContain(dados.numero_cnh);
    }
    expect(JSON.stringify(await db('auditorias').where({ modulo: 'MOTORISTAS' }))).not.toContain(dados.numero_cnh);
  });

  it('aceita CNH vencida como condição distinta', async () => {
    const res = await criar(admin, { ...(await corpo()), validade_cnh: '2001-01-01' });

    expect(res.status).toBe(201);
    expect(res.body.cnh_vencida).toBe(true);
  });

  it('dois cadastros concorrentes com representação equivalente deixam no máximo um registro', async () => {
    const numero = cnhSintetica();
    const [a, b] = await Promise.all([corpo('MOTORISTA_FROTA', numero), corpo('MOTORISTA_FROTA', numero)]);

    const respostas = await Promise.all([
      criar(admin, { ...a, numero_cnh: formatada(numero).replace('.', '\u00a0').replace('-', '\u2007') }),
      criar(gestorFrota, { ...b, numero_cnh: numero }),
    ]);

    expect(respostas.map((r) => r.status).sort()).toEqual([201, 409]);
    const conflito = respostas.find((r) => r.status === 409)!;
    expect(conflito.body).toEqual({ erro: 'Já existe um motorista cadastrado com esta CNH', codigo: 'CNH_DUPLICADA' });
    expect(await canonicas(numero)).toHaveLength(1);
  });

  it('o índice canônico barra a corrida mesmo sem a pré-checagem da aplicação', async () => {
    const numero = cnhSintetica();
    const usuario = await conta('MOTORISTA_FROTA');
    await db('motoristas').insert({ usuario_id: usuario.id, numero_cnh: formatada(numero), categoria_cnh: 'B', validade_cnh: '2030-12-31', tipo_motorista: 'FROTA' });

    await expect(db('motoristas').insert({ usuario_id: (await conta('MOTORISTA_FROTA')).id, numero_cnh: numero, categoria_cnh: 'B', validade_cnh: '2030-12-31', tipo_motorista: 'FROTA' }))
      .rejects.toMatchObject({ code: '23505', constraint: 'uq_motoristas_numero_cnh_canonico' });
  });

  it('a mesma pessoa cadastrada duas vezes ao mesmo tempo gera um único registro', async () => {
    const usuario = await conta('MOTORISTA_SVO');
    const base = { usuario_id: usuario.id, categoria_cnh: 'D', validade_cnh: '2031-05-05' };

    const respostas = await Promise.all([
      criar(admin, { ...base, numero_cnh: cnhSintetica() }),
      criar(gestorSvo, { ...base, numero_cnh: cnhSintetica() }),
    ]);

    expect(respostas.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(respostas.find((r) => r.status === 409)!.body.codigo).toBe('MOTORISTA_JA_CADASTRADO');
    expect(await db('motoristas').where({ usuario_id: usuario.id })).toHaveLength(1);
  });

  it('edição preserva os campos omitidos e audita só os nomes', async () => {
    const criado = await criar(admin, { ...(await corpo()), categoria_cnh: 'AB' });
    const antes = criado.body;

    const res = await editarComVersao(gestorFrota, antes.id, { validade_cnh: '2032-02-29' });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).not.toHaveProperty('numero_cnh');
    expect(res.body).toMatchObject({ categoria_cnh: 'AB', validade_cnh: '2032-02-29', usuario_id: antes.usuario_id, tipo_motorista: 'FROTA' });
    const auditoria = await db('auditorias').where({ modulo: 'MOTORISTAS', acao: `ATUALIZOU_MOTORISTA id=${antes.id} campos=validade_cnh` });
    expect(auditoria).toHaveLength(1);
  });

  it('edição para CNH equivalente de outro motorista responde 409 e não altera nada', async () => {
    const dadosPrimeiro = await corpo();
    const primeiro = (await criar(admin, dadosPrimeiro)).body;
    const dadosSegundo = await corpo();
    const segundo = (await criar(admin, dadosSegundo)).body;

    const res = await editarComVersao(admin, segundo.id, { numero_cnh: formatada(dadosPrimeiro.numero_cnh) });

    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).not.toMatch(new RegExp(`${primeiro.id}|${primeiro.usuario_id}|${primeiro.nome}`));
    expect((await db('motoristas').where({ id: segundo.id }).first()).numero_cnh).toBe(dadosSegundo.numero_cnh);
  });

  it('fora da operação equivale a inexistente em consulta, edição e cadastro', async () => {
    const dados = await corpo('MOTORISTA_SVO');
    const svo = (await criar(admin, dados)).body;
    const inexistente = 2_147_483_647;

    const consultas = await Promise.all([buscar(gestorFrota, svo.id), buscar(gestorFrota, inexistente)]);
    const edicoes = await Promise.all([svo.id, inexistente].map((id) => editar(gestorFrota, id, { categoria_cnh: 'E' })));
    const cadastros = await Promise.all([dados.usuario_id, inexistente].map((usuario_id) => criar(gestorFrota, { ...dados, usuario_id })));

    for (const [res, ausente] of [consultas, edicoes, cadastros]) {
      expect(res.status).toBe(ausente.status);
      expect(res.body).toEqual(ausente.body);
      expect(res.headers['cache-control']).toBe('no-store');
    }
    expect(consultas[0].status).toBe(404);
    expect(edicoes[0].status).toBe(404);
    expect(cadastros[0].status).toBe(422);
    expect((await db('motoristas').where({ id: svo.id }).first()).categoria_cnh).toBe('B');
  });

  it('aceita cadastro e edição SVO com associação e não confunde um vínculo antigo de outra operação', async () => {
    const dados = await corpo('MOTORISTA_SVO');
    const criado = await criar(gestorSvo, dados);
    expect(criado.status).toBe(201);
    expect((await editarComVersao(gestorSvo, criado.body.id, { categoria_cnh: 'D' })).status).toBe(200);
    await db('usuarios').where({ id: dados.usuario_id }).update({ perfil: 'MOTORISTA_FROTA' });
    expect((await buscar(gestorFrota, criado.body.id)).status).toBe(404);
    expect((await criar(gestorFrota, dados)).status).toBe(422);
  });

  it('preserva CNH legada com separadores equivalentes ou formato inválido e audita só as alterações', async () => {
    for (const numero of [formatada(cnhSintetica()), cnhSintetica() + '/']) {
      const dados = await corpo();
      const [legado] = await db('motoristas').insert({ ...dados, numero_cnh: numero, categoria_cnh: 'b ', tipo_motorista: 'FROTA' }).returning('id');
      const { id } = legado;
      const alteracoes = { categoria_cnh: 'B', ...(numero.endsWith('/') ? {} : { numero_cnh: normalizarCnh(numero) }) };
      expect((await editarComVersao(admin, id, alteracoes)).status).toBe(200);
      expect((await db('motoristas').where({ id }).first()).numero_cnh).toBe(numero);
      expect(await db('auditorias').where('acao', 'ATUALIZOU_MOTORISTA id=' + id + ' campos=categoria_cnh')).toHaveLength(1);
      expect((await editarComVersao(admin, id, alteracoes)).status).toBe(200);
      expect(await db('auditorias').whereLike('acao', 'ATUALIZOU_MOTORISTA id=' + id + ' %')).toHaveLength(1);
    }
  });

  it('trata data infinita do PostgreSQL como legado a revisar em edição parcial', async () => {
    const dados = await corpo();
    const [legado] = await db('motoristas').insert({ ...dados, validade_cnh: '-infinity', tipo_motorista: 'FROTA' }).returning('id');
    const detalhe = await buscar(admin, legado.id);
    expect(detalhe.body).toMatchObject({ validade_cnh: '-infinity', cnh_vencida: false });
    expect((await editarComVersao(admin, legado.id, { categoria_cnh: 'C' })).status).toBe(200);
    expect((await buscar(admin, legado.id)).body.validade_cnh).toBe('-infinity');
    const vencimentos = await request(app).get('/api/documentos/vencimentos').set('Authorization', admin.token);
    expect(vencimentos.status).toBe(200);
    expect(vencimentos.body.itens).toContainEqual(expect.objectContaining({
      tipo_documento: 'CNH', referencia_id: legado.id, data_vencimento: null,
      dias_para_vencimento: null, status_vencimento: 'REVISAO_CADASTRAL',
      identificacao: '•••••••' + dados.numero_cnh.slice(-4),
    }));
  });

  it('lista CNHs fora da faixa e infinitas para revisão, separadas de uma CNH vencida válida', async () => {
    const datas = ['1999-12-31', '2100-01-01', 'infinity', '2001-01-01'];
    const registros = [];
    for (const validade_cnh of datas) {
      const dados = await corpo();
      const [{ id }] = await db('motoristas').insert({ ...dados, validade_cnh, tipo_motorista: 'FROTA' }).returning('id');
      registros.push({ id, numero: dados.numero_cnh });
    }
    const res = await request(app).get('/api/documentos/vencimentos').set('Authorization', admin.token);
    expect(res.status).toBe(200);
    const resultado = registros.map(({ id }) => res.body.itens.find((d: { id: string }) => d.id === 'MOTORISTA-' + id));
    for (const doc of resultado.slice(0, 3)) {
      expect(doc).toMatchObject({ data_vencimento: null, dias_para_vencimento: null, status_vencimento: 'REVISAO_CADASTRAL' });
    }
    expect(resultado[3]).toMatchObject({ data_vencimento: '2001-01-01', status_vencimento: 'VENCIDO' });
    for (const { numero } of registros) expect(res.text).not.toContain(numero);
  });

  it('rejeita revisão ausente, vazia ou inválida sem persistir nem auditar', async () => {
    const { body: { id } } = await criar(admin, await corpo());
    const antes = await buscar(admin, id);
    for (const versao of [undefined, '', 'A'.repeat(42) + 'B', 'invalida']) {
      const patch = editar(admin, id, { categoria_cnh: 'E' });
      if (versao !== undefined) patch.set('X-Versao-CNH', versao);
      const res = await patch;
      expect(res.status).toBe(400);
      expect(res.body.codigo).toBe('VERSAO_CNH_INVALIDA');
    }
    expect((await buscar(admin, id)).body).toEqual(antes.body);
    expect(await db('auditorias').whereLike('acao', 'ATUALIZOU_MOTORISTA id=' + id + ' %')).toHaveLength(0);
  });

  it('rejeita uma edição concorrente com a versão antiga e preserva mudanças parciais', async () => {
    const { body: { id } } = await criar(admin, await corpo());
    const antes = await buscar(admin, id);
    const resultados = await Promise.all([
      editar(admin, id, { categoria_cnh: 'D' }).set('X-Versao-CNH', antes.body.versao_cnh),
      editar(gestorFrota, id, { categoria_cnh: 'E' }).set('X-Versao-CNH', antes.body.versao_cnh),
    ]);
    expect(resultados.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(resultados.find((r) => r.status === 409)?.body.codigo).toBe('CNH_DESATUALIZADA');
    const depois = await buscar(admin, id);
    expect(depois.body.numero_cnh).toBe(antes.body.numero_cnh);
    expect(depois.body.validade_cnh).toBe(antes.body.validade_cnh);
    expect(depois.body.versao_cnh).not.toBe(antes.body.versao_cnh);
    expect(await db('auditorias').whereLike('acao', 'ATUALIZOU_MOTORISTA id=' + id + ' %')).toHaveLength(1);
    expect((await editar(admin, id, { validade_cnh: '2032-02-29' }).set('X-Versao-CNH', depois.body.versao_cnh)).status).toBe(200);
    expect((await buscar(admin, id)).body.categoria_cnh).toBe(depois.body.categoria_cnh);
  });

  it('reconfere a associação entre o middleware e a gravação', async () => {
    const gestor = await conta('GESTOR_SVO');
    const svo = await db('unidades').where({ nome: 'SVO' }).first('id');
    await db('gestores_unidades').insert({ unidade_id: svo.id, usuario_id: gestor.id });
    const dados = await corpo('MOTORISTA_SVO');
    const original = classesAcessoModel.travarAutorParaAutorizacao;
    vi.spyOn(classesAcessoModel, 'travarAutorParaAutorizacao').mockImplementationOnce(async (...args) => {
      await db('gestores_unidades').where({ unidade_id: svo.id, usuario_id: gestor.id }).del();
      return original(...args);
    });

    expect((await criar(gestor, dados)).status).toBe(403);
    expect(await db('motoristas').where({ usuario_id: dados.usuario_id })).toHaveLength(0);
  });

  it('trava a associação SVO na escrita: revogação concorrente bloqueia (403) e operação que trava antes conclui sem deadlock', async () => {
    const gestor = await conta('GESTOR_SVO');
    const svo = await db('unidades').where({ nome: 'SVO' }).first('id');
    await db('gestores_unidades').insert({ unidade_id: svo.id, usuario_id: gestor.id });

    // Caso 1: revogação inicia DELETE antes do lock compartilhado em vinculacaoUnidadeSvo -> escrita supera middleware e bloqueia em FOR SHARE até commit
    const dadosPerdedor = await corpo('MOTORISTA_SVO');
    const trxRevogacao = await db.transaction();
    try {
      const [{ pid: pidRevogacao }] = (
        await trxRevogacao.raw<{ rows: Array<{ pid: number }> }>('SELECT pg_backend_pid() AS pid')
      ).rows;
      await trxRevogacao('gestores_unidades').where({ unidade_id: svo.id, usuario_id: gestor.id }).del();

      let respostaPrematura: { status: number; body: unknown } | undefined;
      const promessaBloqueada = criar(gestor, dadosPerdedor).then((r) => {
        respostaPrematura = { status: r.status, body: r.body };
        return r;
      });

      const limiteCaso1 = Date.now() + 5000;
      let bloqueadaNaAssociacao = false;
      while (Date.now() < limiteCaso1) {
        if (respostaPrematura) {
          throw new Error(`Criação concluiu antes de disputar lock em gestores_unidades: ${JSON.stringify(respostaPrematura)}`);
        }
        const { rows } = await db.raw<{ rows: Array<{ pid: number }> }>(
          `SELECT a.pid
           FROM pg_stat_activity a
           WHERE a.datname = current_database()
             AND a.wait_event_type = 'Lock'
             AND ? = ANY(pg_blocking_pids(a.pid))
             AND a.query ILIKE '%gestores_unidades%'
           LIMIT 1`,
          [pidRevogacao],
        );
        if (rows.length > 0) {
          bloqueadaNaAssociacao = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 15));
      }
      expect(bloqueadaNaAssociacao).toBe(true);
      await trxRevogacao.commit();

      expect((await promessaBloqueada).status).toBe(403);
      expect(await db('motoristas').where({ usuario_id: dadosPerdedor.usuario_id })).toHaveLength(0);
    } catch (erro) {
      if (!trxRevogacao.isCompleted()) await trxRevogacao.rollback();
      throw erro;
    }

    // Caso 2: operação adquire FOR SHARE antes -> revogação fica bloqueada enquanto a trava é mantida, operação conclui (201) e próximas são negadas (403)
    await db('gestores_unidades').insert({ unidade_id: svo.id, usuario_id: gestor.id });
    const dadosVencedor = await corpo('MOTORISTA_SVO');
    let sinalizarEntrada!: () => void;
    const entrouEmTravarCnh = new Promise<void>((resolve) => { sinalizarEntrada = resolve; });
    let liberarCriacao!: () => void;
    const aguardarLiberacao = new Promise<void>((resolve) => { liberarCriacao = resolve; });
    let entrou = false;
    const original = motoristaModel.travarNumeroCnh;
    vi.spyOn(motoristaModel, 'travarNumeroCnh').mockImplementationOnce(
      async (...args: Parameters<typeof motoristaModel.travarNumeroCnh>) => {
        entrou = true;
        sinalizarEntrada();
        await aguardarLiberacao;
        return original.apply(motoristaModel, args);
      },
    );

    let desassociacaoConcluiu = false;
    const promessaCriacao = criar(gestor, dadosVencedor).then((r) => r);
    await Promise.race([
      entrouEmTravarCnh,
      promessaCriacao.then((r) => {
        if (!entrou) throw new Error(`Criação terminou antes de travarNumeroCnh: status=${r.status} body=${JSON.stringify(r.body)}`);
      }),
    ]);

    const promessaDesassociacao = db('gestores_unidades')
      .where({ unidade_id: svo.id, usuario_id: gestor.id })
      .del()
      .then((n) => {
        desassociacaoConcluiu = true;
        return n;
      });

    try {
      const limiteCaso2 = Date.now() + 5000;
      let revogacaoBloqueada = false;
      while (Date.now() < limiteCaso2) {
        if (desassociacaoConcluiu) {
          throw new Error('Revogação concluiu enquanto a operação autorizada ainda mantinha a trava');
        }
        const { rows } = await db.raw<{ rows: Array<{ pid: number }> }>(
          `SELECT a.pid
           FROM pg_stat_activity a
           WHERE a.datname = current_database()
             AND a.wait_event_type = 'Lock'
             AND cardinality(pg_blocking_pids(a.pid)) > 0
             AND a.query ILIKE '%delete%gestores_unidades%'
           LIMIT 1`,
        );
        if (rows.length > 0) {
          revogacaoBloqueada = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 15));
      }
      expect(revogacaoBloqueada).toBe(true);
      expect(desassociacaoConcluiu).toBe(false);
    } finally {
      liberarCriacao();
    }

    const [resCriacao, removidas] = await Promise.all([promessaCriacao, promessaDesassociacao]);
    expect(resCriacao.status).toBe(201);
    expect(removidas).toBe(1);
    expect((await criar(gestor, await corpo('MOTORISTA_SVO'))).status).toBe(403);
  });

  it('falha de auditoria em uma edição desfaz o PATCH', async () => {
    const { body: { id } } = await criar(admin, await corpo());
    vi.spyOn(auditoriaModel, 'registrar').mockRejectedValueOnce(new Error('auditoria indisponível'));
    const falha = await editarComVersao(admin, id, { categoria_cnh: 'D' });
    expect(falha.status).toBe(500);
    expect((await buscar(admin, id)).body.categoria_cnh).toBe('B');
  });

  it('Gestor SVO sem associação à unidade SVO recebe 403', async () => {
    const semAssociacao = await conta('GESTOR_SVO');
    expect((await criar(semAssociacao, await corpo('MOTORISTA_SVO'))).status).toBe(403);
  });

  it('usuário fora do perfil de motorista não vira motorista', async () => {
    const res = await criar(admin, { ...(await corpo()), usuario_id: (await conta('SOLICITANTE')).id });

    expect(res.status).toBe(422);
  });

  it('falha na auditoria desfaz o cadastro (mesmo commit lógico)', async () => {
    vi.spyOn(auditoriaModel, 'registrar').mockRejectedValueOnce(new Error('auditoria indisponível'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const dados = await corpo();

    const res = await criar(admin, dados);

    expect(res.status).toBe(500);
    expect(await db('motoristas').where({ usuario_id: dados.usuario_id })).toHaveLength(0);
  });

  describe('migração não destrutiva', () => {
    // Role de migração: a role da aplicação não cria esquemas
    let dbMigracao: Knex;
    beforeAll(() => { dbMigracao = knex(knexfile.criarConfigKnex({ ...process.env, DB_ROLE: 'migration' })); });
    afterAll(() => dbMigracao.destroy());
    const emEsquema = async (linhas: object[], acao: (trx: Knex.Transaction) => Promise<void>) => {
      const trx = await dbMigracao.transaction();
      try {
        const esquema = `scrum308_${nonce()}`;
        await trx.raw(`CREATE SCHEMA ${esquema}`);
        await trx.raw(`SET LOCAL search_path TO ${esquema}`);
        await trx.raw(`CREATE TABLE motoristas (id serial PRIMARY KEY, usuario_id integer, numero_cnh varchar(20) NOT NULL UNIQUE,
          categoria_cnh varchar(5) NOT NULL, validade_cnh date NOT NULL, tipo_motorista varchar(20) NOT NULL, status varchar(30) NOT NULL DEFAULT 'DISPONIVEL')`);
        if (linhas.length) await trx('motoristas').insert(linhas);
        await acao(trx);
      } finally {
        await trx.rollback();
      }
    };
    const linha = (usuario_id: number | null, numero_cnh: string) =>
      ({ usuario_id, numero_cnh, categoria_cnh: 'B', validade_cnh: '2030-12-31', tipo_motorista: 'FROTA' });
    const instantaneo = async (trx: Knex.Transaction) =>
      JSON.stringify(await trx('motoristas').orderBy('id'));

    it('aplica em banco vazio e o down remove os índices', async () => {
      await emEsquema([], async (trx) => {
        await migracao.up(trx);
        await corretiva.up(trx);
        const indices = (await trx.raw("SELECT indexname FROM pg_indexes WHERE schemaname = current_schema() AND indexname LIKE 'uq_motoristas_%'")).rows;
        expect(indices.map((i: { indexname: string }) => i.indexname).sort()).toEqual(['uq_motoristas_numero_cnh_canonico', 'uq_motoristas_usuario_id']);
        await corretiva.down(trx);
        await migracao.down(trx);
        expect((await trx.raw("SELECT 1 FROM pg_indexes WHERE schemaname = current_schema() AND indexname LIKE 'uq_motoristas_%'")).rows).toHaveLength(0);
      });
    });

    it('aplica em banco populado sem alterar linhas (inclui usuário nulo repetido)', async () => {
      await emEsquema([linha(1, '00012345678'), linha(2, '000.123.456-79'), linha(null, '10000000001'), linha(null, '10000000002')], async (trx) => {
        const antes = await instantaneo(trx);
        await migracao.up(trx);
        await corretiva.up(trx);
        expect(await instantaneo(trx)).toBe(antes);
        await corretiva.down(trx);
        await corretiva.up(trx);
        expect(await instantaneo(trx)).toBe(antes);
      });
    });

    it.each([
      ['CNH equivalente', [linha(1, '00012345678'), linha(2, '000.123.456-78')], 'Grupos de CNH equivalente: 1'],
      ['usuário duplicado', [linha(1, '00012345678'), linha(1, '00012345679')], 'mais de um registro de motorista: 1'],
    ])('aborta com %s e preserva as linhas', async (_caso, linhas, mensagem) => {
      await emEsquema(linhas, async (trx) => {
        const antes = await instantaneo(trx);
        await expect(migracao.up(trx)).rejects.toThrow(mensagem);
        expect(await instantaneo(trx)).toBe(antes);
      });
    });

    it('usa a mesma canônica em JavaScript e no PostgreSQL sob duas collations', async () => {
      const casos = ['012.345-67890', '0\u00a012\u2007345\u202f67890', '\u1680012\uFEFF345\u300067890',
        '0\u20281234567890', '01234\u0085567890', '012345–67890', '012345/67890'];
      for (const numero of casos) {
        const { rows: [linha] } = await db.raw(
          'SELECT ' + sqlCnhCanonica('(?::text COLLATE "C")') + ' AS c, ' +
          sqlCnhCanonica('(?::text COLLATE "default")') + ' AS padrao',
          [numero, numero],
        );
        expect(linha).toEqual({ c: normalizarCnh(numero), padrao: normalizarCnh(numero) });
      }
    });

    it('inventário e migration corretiva detectam colisão Unicode preservando o índice anterior', async () => {
      await emEsquema([linha(1, '01234567890'), linha(2, '012\u00A034567890')], async (trx) => {
        await migracao.up(trx);
        const antes = await instantaneo(trx);
        const inventario = await inventariar(trx, '2026-11-28');
        expect(inventario).toMatchObject({ colisoesCnh: [{ ids: [1, 2] }], podeAplicarRestricao: false });
        expect(JSON.stringify(inventario)).not.toContain('01234567890');

        const indice = () => trx.raw("SELECT indexdef FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'uq_motoristas_numero_cnh_canonico'");
        const indiceAnterior = await indice();
        await expect(trx.transaction((tx) => corretiva.up(tx))).rejects.toThrow('grupos de CNH equivalente: 1');
        expect((await indice()).rows).toEqual(indiceAnterior.rows);
        expect(await instantaneo(trx)).toBe(antes);
      });
    });

    it('no banco real os vínculos de viagens e abastecimentos continuam íntegros', async () => {
      const orfaos = await db.raw(`
        SELECT (SELECT count(*) FROM viagens_frota v LEFT JOIN motoristas m ON m.id = v.motorista_id WHERE v.motorista_id IS NOT NULL AND m.id IS NULL)::int AS viagens,
               (SELECT count(*) FROM abastecimentos a LEFT JOIN motoristas m ON m.id = a.motorista_id WHERE a.motorista_id IS NOT NULL AND m.id IS NULL)::int AS abastecimentos`);
      expect(orfaos.rows[0]).toEqual({ viagens: 0, abastecimentos: 0 });
      const indices = (await db.raw("SELECT indexname FROM pg_indexes WHERE tablename = 'motoristas' AND indexname LIKE 'uq_motoristas_%'")).rows;
      expect(indices).toHaveLength(2);
    });
  });
});
