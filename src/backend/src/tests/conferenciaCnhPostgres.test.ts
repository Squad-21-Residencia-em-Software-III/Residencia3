import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../app';
import { configConferenciaCnh } from '../config/conferenciaCnh';
import { db } from '../config/database';
import { env } from '../config/env';
import { hojeCivil } from '../constants/cnh';
import { configMotoristas } from '../config/motoristas';
import { tipoUsuarioDoPerfil, type Perfil } from '../constants/perfis';
import { auditoriaModel } from '../models/auditoriaModel';
import { usarBancoComExclusividade } from './exclusividadeNoBanco';

// SCRUM-310 em PostgreSQL descartável, com a role da aplicação (sem superusuário):
// CONFERENCIA_CNH_POSTGRES_TESTS=1 POSTGRES_HOST=127.0.0.1 POSTGRES_DB=frotas_teste npx vitest run src/tests/conferenciaCnhPostgres.test.ts
const habilitado = process.env.CONFERENCIA_CNH_POSTGRES_TESTS === '1';

interface Conta { id: number; token: string }
const nonce = () => randomBytes(4).toString('hex');

async function conta(perfil: Perfil): Promise<Conta> {
  const [u] = await db('usuarios').insert({ nome: `Sintético ${nonce()}`, email: `${nonce()}@testes.invalid`,
    senha: 'hash-de-teste', perfil, ativo: true, tipo_usuario: tipoUsuarioDoPerfil(perfil) }).returning(['id', 'versao_sessao']);
  const token = jwt.sign({ typ: 'access', perfil, sv: u.versao_sessao, sessao_exp: Math.floor(Date.now() / 1000) + 3600 },
    env.jwtSecret, { algorithm: 'HS256', issuer: 'fsph-frotas-api', audience: 'fsph-frotas-web', subject: String(u.id), expiresIn: 1800 });
  return { id: u.id, token: `Bearer ${token}` };
}

const cnhSintetica = () => `0${String(randomInt(1_000_000_000, 9_999_999_999))}`;
const ontem = () => hojeCivil(new Date(Date.now() - 24 * 3600 * 1000));

describe.skipIf(!habilitado)('SCRUM-310 conferências da CNH em PostgreSQL descartável', { timeout: 60000 }, () => {
  usarBancoComExclusividade();
  let admin: Conta, gestorFrota: Conta, gestorSvo: Conta, gestorSvoSemUnidade: Conta;

  const historico = (autor: Conta, id: number) =>
    request(app).get(`/api/motoristas/${id}/conferencias`).set('Authorization', autor.token);
  const registrar = (autor: Conta, id: number, corpo: object, versao: string, chave = randomUUID()) =>
    request(app).post(`/api/motoristas/${id}/conferencias`).set('Authorization', autor.token)
      .set('X-Versao-CNH', versao).set('Idempotency-Key', chave).send(corpo);
  const versao = async (autor: Conta, id: number) => (await historico(autor, id)).body.motorista.versao_cnh as string;

  async function motorista(perfil: 'MOTORISTA_FROTA' | 'MOTORISTA_SVO' = 'MOTORISTA_FROTA'): Promise<number> {
    const usuario = await conta(perfil);
    const res = await request(app).post('/api/motoristas').set('Authorization', admin.token)
      .send({ usuario_id: usuario.id, numero_cnh: cnhSintetica(), categoria_cnh: 'B', validade_cnh: '2030-12-31' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id;
  }

  const confere = () => ({ fonte: 'CNH_DIGITAL_APRESENTADA', resultado: 'CONFERE', data_conferencia: ontem() });

  beforeAll(async () => {
    if (process.env.POSTGRES_HOST !== '127.0.0.1' || process.env.POSTGRES_DB !== 'frotas_teste') throw new Error('Banco descartável obrigatório');
    const { rows: [papel] } = await db.raw('SELECT current_user AS nome, rolsuper FROM pg_roles WHERE rolname = current_user');
    expect(papel).toEqual({ nome: process.env.POSTGRES_APP_USER, rolsuper: false });
    [admin, gestorFrota, gestorSvo, gestorSvoSemUnidade] = await Promise.all([
      conta('ADMINISTRADOR'), conta('GESTOR_FROTA'), conta('GESTOR_SVO'), conta('GESTOR_SVO'),
    ]);
    const svo = await db('unidades').where({ nome: 'SVO' }).first('id');
    await db('gestores_unidades').insert({ unidade_id: svo.id, usuario_id: gestorSvo.id });
  });
  beforeEach(() => {
    configMotoristas.escritaAtiva = true;
    configConferenciaCnh.ativa = true;
    vi.restoreAllMocks();
  });
  afterAll(async () => {
    configMotoristas.escritaAtiva = false;
    configConferenciaCnh.ativa = false;
    await db.destroy();
  });

  it('registra e consulta conferências sucessivas com fonte, data, autor e resultado', async () => {
    const id = await motorista();
    const v = await versao(gestorFrota, id);

    const primeira = await registrar(gestorFrota, id, confere(), v);
    expect(primeira.status, JSON.stringify(primeira.body)).toBe(201);
    const segunda = await registrar(admin, id, { fonte: 'PORTAL_SENATRAN', resultado: 'INCONCLUSIVA',
      data_conferencia: ontem(), justificativa: 'Dados não exibidos pelo portal' }, v);
    expect(segunda.status).toBe(201);

    const r = await historico(admin, id);
    expect(r.status).toBe(200);
    expect(r.body.estado).toBe('INCONCLUSIVA');
    expect(r.body.historico).toHaveLength(2);
    expect(r.body.historico[0]).toMatchObject({ autor_id: admin.id, fonte: 'PORTAL_SENATRAN', resultado: 'INCONCLUSIVA', modo: 'MANUAL', aplicavel: true });
    expect(r.body.historico[1]).toMatchObject({ autor_id: gestorFrota.id, resultado: 'CONFERE', data_conferencia: ontem() });
    expect(r.body.historico[1].registrado_em).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(JSON.stringify(r.body)).not.toMatch(/numero_cnh|chave_idempotencia/);

    const auditorias = await db('auditorias').where({ modulo: 'MOTORISTAS' }).whereLike('acao', `CONFERIU_CNH motorista=${id} %`);
    expect(auditorias).toHaveLength(2);
    expect(JSON.stringify(auditorias)).not.toContain('Dados não exibidos');
  });

  it('outro escopo recebe 404 sem dados; GS sem unidade recebe 403', async () => {
    const frota = await motorista('MOTORISTA_FROTA');
    const svo = await motorista('MOTORISTA_SVO');
    const vFrota = await versao(admin, frota);

    const gsEmFrota = await historico(gestorSvo, frota);
    expect(gsEmFrota.status).toBe(404);
    expect(gsEmFrota.body).toEqual({ erro: 'Motorista não encontrado' });
    expect((await historico(gestorFrota, svo)).status).toBe(404);
    expect((await registrar(gestorSvo, frota, confere(), vFrota)).status).toBe(404);
    expect((await historico(gestorSvoSemUnidade, svo)).status).toBe(403);
    expect((await historico(gestorSvo, svo)).status).toBe(200);
    expect(await db('conferencias_cnh').where({ motorista_id: frota })).toHaveLength(0);
  });

  it('inconclusiva e fonte indisponível nunca produzem estado positivo; editar a CNH invalida a anterior e preserva o histórico', async () => {
    const id = await motorista();
    let v = await versao(admin, id);
    expect((await historico(admin, id)).body.estado).toBe('NAO_VERIFICADA');

    await registrar(admin, id, { fonte: 'PORTAL_SENATRAN', resultado: 'FONTE_INDISPONIVEL', data_conferencia: ontem(), justificativa: 'Portal fora do ar' }, v);
    expect((await historico(admin, id)).body.estado).toBe('FONTE_INDISPONIVEL');

    expect((await registrar(admin, id, confere(), v)).status).toBe(201);
    expect((await historico(admin, id)).body.estado).toBe('CONFERIDA_MANUALMENTE');

    const detalhe = await request(app).get(`/api/motoristas/${id}`).set('Authorization', admin.token);
    const edicao = await request(app).patch(`/api/motoristas/${id}`).set('Authorization', admin.token)
      .set('X-Versao-CNH', detalhe.body.versao_cnh).send({ validade_cnh: '2031-06-30' });
    expect(edicao.status).toBe(200);

    const depois = await historico(admin, id);
    expect(depois.body.estado).toBe('NAO_APLICAVEL_APOS_ALTERACAO');
    expect(depois.body.historico).toHaveLength(2);
    expect(depois.body.historico.every((c: { aplicavel: boolean }) => !c.aplicavel)).toBe(true);

    // A versão antiga não serve para uma nova conferência
    const velha = await registrar(admin, id, confere(), v);
    expect(velha.status).toBe(409);
    expect(velha.body.codigo).toBe('CNH_DESATUALIZADA');

    // Observação de ontem é anterior à revisão criada hoje: não vale para os dados atuais
    v = depois.body.motorista.versao_cnh;
    expect(depois.body.motorista).toMatchObject({ revisao_cnh: 2, cnh_revisada_em: hojeCivil() });
    const anterior = await registrar(admin, id, confere(), v);
    expect(anterior.status).toBe(422);
    expect(anterior.body.codigo).toBe('CONFERENCIA_ANTERIOR_A_REVISAO');

    expect((await registrar(admin, id, { ...confere(), data_conferencia: hojeCivil() }, v)).status).toBe(201);
    expect((await historico(admin, id)).body.estado).toBe('CONFERIDA_MANUALMENTE');

    const lista = await request(app).get('/api/motoristas').set('Authorization', admin.token);
    expect(lista.body.find((m: { id: number }) => m.id === id).conferencia_cnh).toMatchObject({ estado: 'CONFERIDA_MANUALMENTE', modo: 'MANUAL' });
  });

  it('falha intermediária desfaz tudo e o retry com a mesma chave grava exatamente uma vez', async () => {
    const id = await motorista();
    const v = await versao(admin, id);
    const chave = randomUUID();
    const original = auditoriaModel.registrar.bind(auditoriaModel);
    vi.spyOn(auditoriaModel, 'registrar').mockImplementationOnce(async () => { throw new Error('falha simulada'); })
      .mockImplementation(original);

    const falha = await registrar(admin, id, confere(), v, chave);
    expect(falha.status).toBe(500);
    expect(await db('conferencias_cnh').where({ motorista_id: id })).toHaveLength(0);

    const retry = await registrar(admin, id, confere(), v, chave);
    expect(retry.status).toBe(201);
    const repetido = await registrar(admin, id, confere(), v, chave);
    expect(repetido.status).toBe(200);
    expect(repetido.body.id).toBe(retry.body.id);

    const outroConteudo = await registrar(admin, id, { ...confere(), fonte: 'PORTAL_SENATRAN' }, v, chave);
    expect(outroConteudo.status).toBe(409);
    expect(outroConteudo.body.codigo).toBe('IDEMPOTENCIA_CONFLITO');

    expect(await db('conferencias_cnh').where({ motorista_id: id })).toHaveLength(1);
    expect(await db('auditorias').whereLike('acao', `CONFERIU_CNH motorista=${id} %`)).toHaveLength(1);
  });

  it('envios simultâneos com a mesma chave deixam uma única linha', async () => {
    const id = await motorista();
    const v = await versao(admin, id);
    const chave = randomUUID();

    const respostas = await Promise.all([1, 2, 3].map(() => registrar(admin, id, confere(), v, chave)));

    expect(respostas.map((r) => r.status).sort()).toEqual([200, 200, 201]);
    expect(new Set(respostas.map((r) => r.body.id)).size).toBe(1);
    expect(await db('conferencias_cnh').where({ motorista_id: id })).toHaveLength(1);
  });

  it('lista geral: resumo só no escopo do autor, inclusive pedindo outro tipo; GS sem unidade recebe 403', async () => {
    const frota = await motorista('MOTORISTA_FROTA');
    const svo = await motorista('MOTORISTA_SVO');
    const divergente = { fonte: 'PORTAL_SENATRAN', resultado: 'DIVERGENTE', data_conferencia: hojeCivil(), justificativa: 'Categoria impressa diferente' };
    expect((await registrar(admin, svo, divergente, await versao(admin, svo))).status).toBe(201);

    const lista = (autor: Conta, query = '') => request(app).get(`/api/motoristas${query}`).set('Authorization', autor.token);
    const item = (res: request.Response, id: number) => res.body.find((m: { id: number }) => m.id === id);

    const gf = await lista(gestorFrota);
    expect(gf.status).toBe(200);
    expect(item(gf, svo)).toMatchObject({ id: svo, situacao_cnh: expect.any(Object) });
    expect(item(gf, svo)).not.toHaveProperty('conferencia_cnh');
    expect(item(gf, frota).conferencia_cnh).toMatchObject({ estado: 'NAO_VERIFICADA' });
    const gfAdverso = await lista(gestorFrota, '?tipo_motorista=SVO');
    expect(gfAdverso.status).toBe(200);
    expect(item(gfAdverso, svo)).not.toHaveProperty('conferencia_cnh');

    const gs = await lista(gestorSvo);
    expect(item(gs, svo).conferencia_cnh).toMatchObject({ estado: 'DIVERGENTE', fonte: 'PORTAL_SENATRAN' });
    expect(item(gs, frota)).not.toHaveProperty('conferencia_cnh');
    expect(item(await lista(gestorSvo, '?tipo_motorista=FROTA'), frota)).not.toHaveProperty('conferencia_cnh');

    const adm = await lista(admin);
    expect(item(adm, svo).conferencia_cnh).toMatchObject({ estado: 'DIVERGENTE' });
    expect(item(adm, frota).conferencia_cnh).toMatchObject({ estado: 'NAO_VERIFICADA' });

    expect((await lista(gestorSvoSemUnidade)).status).toBe(403);
  });

  it('A→B→A: a versão lida em A não registra conferência depois de voltar aos mesmos dados', async () => {
    const id = await motorista();
    const detalhe = () => request(app).get(`/api/motoristas/${id}`).set('Authorization', admin.token);
    const editar = (v: string, corpo: object) =>
      request(app).patch(`/api/motoristas/${id}`).set('Authorization', admin.token).set('X-Versao-CNH', v).send(corpo);

    const vA = (await detalhe()).body.versao_cnh;
    expect((await editar(vA, { validade_cnh: '2031-06-30' })).status).toBe(200);
    expect((await editar((await detalhe()).body.versao_cnh, { validade_cnh: '2030-12-31' })).status).toBe(200);
    const voltaA = (await detalhe()).body;
    expect(voltaA).toMatchObject({ validade_cnh: '2030-12-31', revisao_cnh: 3 });
    expect(voltaA.versao_cnh).not.toBe(vA);

    const r = await registrar(admin, id, { ...confere(), data_conferencia: hojeCivil() }, vA);
    expect(r.status).toBe(409);
    expect(r.body.codigo).toBe('CNH_DESATUALIZADA');
    expect(await db('conferencias_cnh').where({ motorista_id: id })).toHaveLength(0);
  });

  it('observação antiga registrada depois não oculta a divergência observada mais tarde', async () => {
    const id = await motorista();
    const v = await versao(admin, id);
    const divergente = { fonte: 'PORTAL_SENATRAN', resultado: 'DIVERGENTE', data_conferencia: hojeCivil(), justificativa: 'Validade impressa diferente' };
    expect((await registrar(admin, id, divergente, v)).status).toBe(201);
    // Registro posterior legítimo de uma observação de ontem (revisão 1, sem alteração desde então)
    expect((await registrar(gestorFrota, id, confere(), v)).status).toBe(201);

    const r = await historico(admin, id);
    expect(r.body.estado).toBe('DIVERGENTE');
    expect(r.body.historico.map((c: { resultado: string; prevalente: boolean }) => [c.resultado, c.prevalente]))
      .toEqual([['CONFERE', false], ['DIVERGENTE', true]]);
    expect(r.body).toMatchObject({ total_registros: 2, limite_historico: 100 });
    const lista = await request(app).get('/api/motoristas').set('Authorization', admin.token);
    expect(lista.body.find((m: { id: number }) => m.id === id).conferencia_cnh).toMatchObject({ estado: 'DIVERGENTE' });

    // No mesmo dia observado, o registro mais recente prevalece (correção do próprio dia)
    expect((await registrar(admin, id, { ...confere(), data_conferencia: hojeCivil() }, v)).status).toBe(201);
    expect((await historico(admin, id)).body.estado).toBe('CONFERIDA_MANUALMENTE');
  });

  it('sem a leitura cadastral da 308 não aceita CONFERE, mas aceita resultado não positivo', async () => {
    const id = await motorista();
    const v = await versao(admin, id);
    configMotoristas.escritaAtiva = false;

    const positivo = await registrar(admin, id, confere(), v);
    expect(positivo.status).toBe(422);
    expect(positivo.body.codigo).toBe('CONFERENCIA_SEM_DADOS_CADASTRAIS');
    const inconclusiva = { fonte: 'PORTAL_SENATRAN', resultado: 'INCONCLUSIVA', data_conferencia: ontem(), justificativa: 'Dados não exibidos' };
    expect((await registrar(admin, id, inconclusiva, v)).status).toBe(201);
    expect(await db('conferencias_cnh').where({ motorista_id: id })).toHaveLength(1);
  });

  it('a role da aplicação não altera nem apaga o histórico', async () => {
    const id = await motorista();
    await registrar(admin, id, confere(), await versao(admin, id));

    await expect(db('conferencias_cnh').where({ motorista_id: id }).update({ resultado: 'DIVERGENTE' })).rejects.toThrow();
    await expect(db('conferencias_cnh').where({ motorista_id: id }).delete()).rejects.toThrow(/permission denied/);
    await expect(db('motoristas').where({ id }).delete()).rejects.toThrow();
    expect(await db('conferencias_cnh').where({ motorista_id: id, resultado: 'CONFERE' })).toHaveLength(1);
  });

  it('o banco recusa justificativa ausente fora de CONFERE e modo diferente de MANUAL', async () => {
    const id = await motorista();
    const base = { motorista_id: id, revisao_cnh: 1, fonte: 'PORTAL_SENATRAN', data_conferencia: ontem(), autor_id: admin.id };
    await expect(db('conferencias_cnh').insert({ ...base, modo: 'MANUAL', resultado: 'INCONCLUSIVA', chave_idempotencia: randomUUID() }))
      .rejects.toThrow(/chk_conferencias_cnh_justificativa/);
    await expect(db('conferencias_cnh').insert({ ...base, modo: 'INTEGRACAO_OFICIAL', resultado: 'CONFERE', chave_idempotencia: randomUUID() }))
      .rejects.toThrow(/chk_conferencias_cnh_modo/);
  });
});
