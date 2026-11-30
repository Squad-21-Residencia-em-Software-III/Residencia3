import { randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import jwt from 'jsonwebtoken';
import knex, { type Knex } from 'knex';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../app';
import { db } from '../config/database';
import { env } from '../config/env';
import type { Perfil } from '../constants/perfis';
import { JWT_EMISSOR, JWT_PUBLICO } from '../services/authService';

const habilitado = process.env.GPS_PERCURSO_POSTGRES_TESTS === '1';
const instante = (minutos: number) => new Date(Date.now() + minutos * 60_000);
const caminho = '/api/percurso-gps';
const id = 10000 + randomBytes(3).readUIntBE(0, 3);
const codigo = () => randomBytes(4).toString('hex');
let owner: Knex;

async function condutor(perfil: Perfil) {
  const identificador = codigo();
  const [usuario] = await owner('usuarios').insert({
    nome: 'Usuário sintético GPS', email: `${identificador}@testes.invalid`, senha: 'hash-de-teste',
    tipo_usuario: perfil.startsWith('MOTORISTA_') ? 'MOTORISTA' : perfil, perfil,
  }).returning(['id', 'versao_sessao']);
  const sessao = randomUUID();
  const fim = Math.floor(Date.now() / 1000) + 3600;
  const token = jwt.sign({ typ: 'access', sv: usuario.versao_sessao, sessao_exp: fim, sid: sessao },
    env.jwtSecret, { issuer: JWT_EMISSOR, audience: JWT_PUBLICO, subject: String(usuario.id), expiresIn: 1800 });
  if (!perfil.startsWith('MOTORISTA_')) return { usuario, sessao, token, motorista: null, veiculo: null };
  const svo = perfil === 'MOTORISTA_SVO';
  const [motorista] = await owner('motoristas').insert({
    usuario_id: usuario.id, numero_cnh: codigo(), categoria_cnh: 'B', validade_cnh: '2099-12-31',
    tipo_motorista: svo ? 'SVO' : 'FROTA', status: 'DESIGNADO',
  }).returning('id');
  const [veiculo] = await owner('veiculos').insert({
    placa: `T${codigo()}`, modelo: 'Veículo de teste', tipo_frota: svo ? 'SVO' : 'ADMINISTRATIVA',
    capacidade_maxima: 4, lotacao_cabine: 3, status: 'RESERVADO', km_atual: 1000,
  }).returning('id');
  return { usuario, sessao, token, motorista, veiculo };
}

const ponto = (sequencia: number, capturadoEm: string, latitude = 0) => ({
  tipo: 'PONTO', sequencia, capturadoEm, coordenadas: { latitude, longitude: 0 }, precisaoMetros: 20,
});
const lacuna = (sequencia: number, inicioEm: string, fimEm: string) => ({
  tipo: 'LACUNA', sequencia, inicioEm, fimEm, motivo: 'PWA_SUSPENSO',
});
const get = (token: string) => request(app).get(caminho + '/captura').set('Authorization', `Bearer ${token}`);
const post = (token: string, corpo: object) => request(app)
  .post(caminho + '/lotes').set('Authorization', `Bearer ${token}`).send(corpo);

describe.skipIf(!habilitado)('Ingestão GPS real via HTTP e PostgreSQL descartável', () => {
  let adm: Awaited<ReturnType<typeof condutor>>;
  let svo: Awaited<ReturnType<typeof condutor>>;
  let outro: Awaited<ReturnType<typeof condutor>>;
  let admin: Awaited<ReturnType<typeof condutor>>;
  let inicio: Date;
  const a = instante(-20).toISOString();
  const b = instante(-18).toISOString();
  const c = instante(-16).toISOString();
  const d = instante(-14).toISOString();
  const e = instante(-12).toISOString();

  beforeAll(async () => {
    if (process.env.POSTGRES_HOST !== '127.0.0.1' || process.env.POSTGRES_DB !== 'gps_http_262') {
      throw new Error('Banco descartável da SCRUM-291 obrigatório.');
    }
    owner = knex({ client: 'pg', connection: {
      host: process.env.POSTGRES_HOST, port: Number(process.env.POSTGRES_PORT), database: process.env.POSTGRES_DB,
      user: process.env.POSTGRES_USER, password: process.env.POSTGRES_PASSWORD,
    } });
    const { rows: [role] } = await db.raw('SELECT current_user AS nome');
    expect(role.nome).toBe(process.env.POSTGRES_APP_USER);
    expect(role.nome).not.toBe(process.env.POSTGRES_USER);
    adm = await condutor('MOTORISTA_FROTA');
    svo = await condutor('MOTORISTA_SVO');
    outro = await condutor('MOTORISTA_FROTA');
    admin = await condutor('ADMINISTRADOR');
    inicio = instante(-30);
    const [solicitacao] = await owner('solicitacoes_viagem').insert({
      origem: 'Sede', destino: 'Destino de teste', finalidade: 'Teste', data_saida_desejada: inicio, status: 'AGENDADA',
    }).returning('id');
    await owner('viagens_frota').insert({
      id, solicitacao_id: solicitacao.id, veiculo_id: adm.veiculo!.id, motorista_id: adm.motorista!.id, status: 'AGENDADA',
    });
    await owner('deslocamentos_svo').insert({
      id, veiculo_id: svo.veiculo!.id, motorista_id: svo.motorista!.id, iniciado_por: svo.usuario.id,
      km_inicial: 1000, data_hora_saida: inicio,
    });
  });

  afterAll(async () => {
    if (owner) await owner.destroy();
    await db.destroy();
  });

  it('nega perfil, ausência de sessão, outra atribuição, sessão cruzada e viagem não iniciada', async () => {
    const lote = {
      operacao: 'ADMINISTRATIVA', viagemId: id, sessao: adm.sessao,
      chaveLote: randomUUID(), geracao: randomUUID(), amostras: [ponto(1, a)],
    };
    expect((await request(app).post(caminho + '/lotes').send(lote)).status).toBe(401);
    expect((await get(admin.token)).status).toBe(403);
    expect((await post(outro.token, lote)).status).toBe(403);
    expect((await post(outro.token, { ...lote, sessao: outro.sessao })).status).toBe(403);
    expect((await post(adm.token, lote)).status).toBe(409);
    expect((await get(adm.token)).body).toBeNull();
    await owner('viagens_frota').where({ id }).update({ status: 'EM_ANDAMENTO', data_hora_efetiva_saida: inicio, km_inicial: 1000 });
  });

  it('confirma após commit, separa ADM e SVO com mesmo ID, serializa concorrência e recupera recibo', async () => {
    expect((await get(adm.token)).body).toMatchObject({ operacao: 'ADMINISTRATIVA', viagemId: id, sessao: adm.sessao });
    expect((await get(svo.token)).body).toMatchObject({ operacao: 'SVO', viagemId: id, sessao: svo.sessao });
    const base = {
      operacao: 'ADMINISTRATIVA', viagemId: id, sessao: adm.sessao, chaveLote: randomUUID(), geracao: randomUUID(),
    };
    const lote = { ...base, amostras: [ponto(2, b), ponto(1, a)] };
    const corrida = await Promise.all([post(adm.token, lote), post(adm.token, lote)]);
    expect(corrida.map((resp) => resp.status).sort()).toEqual([200, 201]);
    expect(corrida[0]!.body.recebidoEm).toBe(corrida[1]!.body.recebidoEm);
    expect((await post(adm.token, { ...lote, amostras: [ponto(1, a, 1)] })).body.codigo).toBe('GPS_CONFLITO_LOTE');
    const novoBackend = spawn(process.execPath, ['--import', 'tsx', '-e',
      "const { app } = require('./src/app.ts'); const servidor = app.listen(0, '127.0.0.1', () => process.send(servidor.address().port));",
    ], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    try {
      const [porta] = await once(novoBackend, 'message', { signal: AbortSignal.timeout(10_000) });
      const retry = await request(`http://127.0.0.1:${porta}`).post(caminho + '/lotes')
        .set('Authorization', `Bearer ${adm.token}`).send({ ...lote, amostras: [...lote.amostras].reverse() });
      expect(retry.status).toBe(200);
      expect(retry.body).toMatchObject({ duplicado: true, recebidoEm: corrida[0]!.body.recebidoEm, pontosAceitos: 0 });
    } finally {
      novoBackend.kill();
    }
    const repetidas = await post(adm.token, { ...base, chaveLote: randomUUID(), amostras: [ponto(2, b), ponto(3, c)] });
    expect(repetidas.body).toMatchObject({ pontosAceitos: 1 });
    const loteSvo = { ...lote, operacao: 'SVO', sessao: svo.sessao };
    expect((await post(svo.token, loteSvo)).status).toBe(201);
    expect((await post(adm.token, { ...loteSvo, sessao: adm.sessao })).status).toBe(403);
    expect(await owner('pontos_percurso_gps').where({ viagem_frota_id: id }).pluck('sequencia')).toHaveLength(3);
    expect(await owner('pontos_percurso_gps').where({ deslocamento_svo_id: id }).pluck('sequencia')).toHaveLength(2);
  }, 20_000);

  it('valida ordem, sobreposição, período e reenvio histórico após encerramento', async () => {
    const base = {
      operacao: 'ADMINISTRATIVA', viagemId: id, sessao: adm.sessao, geracao: randomUUID(),
    };
    const mandar = (amostras: object[]) => post(adm.token, { ...base, chaveLote: randomUUID(), amostras });
    expect((await mandar([ponto(3, e)])).status).toBe(201);
    expect((await mandar([lacuna(2, d, e)])).status).toBe(201);
    expect((await mandar([lacuna(1, c, new Date(Date.parse(d) + 100).toISOString())])).status).toBe(409);
    expect((await mandar([ponto(1, b)])).status).toBe(201);
    expect((await mandar([ponto(1, a)])).status).toBe(409);
    expect((await mandar([ponto(4, instante(-45).toISOString())])).status).toBe(422);
    expect((await mandar([ponto(4, instante(1).toISOString())])).status).toBe(422);
    await owner('viagens_frota').where({ id }).update({
      status: 'CONCLUIDA', data_hora_efetiva_chegada: instante(-2), km_final: 1100,
    });
    expect((await get(adm.token)).body).toBeNull();
    expect((await mandar([ponto(4, instante(-5).toISOString())])).status).toBe(201);
    expect((await mandar([ponto(5, instante(-1).toISOString())])).status).toBe(422);
  });

  it('reverte lote se a amostra falha e permite retry; sessão revogada é recusada', async () => {
    const lote = {
      operacao: 'SVO', viagemId: id, sessao: svo.sessao, chaveLote: randomUUID(), geracao: randomUUID(),
      amostras: [ponto(5050, a)],
    };
    await owner.raw(`ALTER TABLE pontos_percurso_gps ADD CONSTRAINT amostra_falha_teste
      CHECK (deslocamento_svo_id IS DISTINCT FROM ${id} OR sequencia <> 5050)`);
    try {
      expect((await post(svo.token, lote)).status).toBe(500);
      expect(await owner('lotes_percurso_gps').where({ chave: lote.chaveLote }).first()).toBeUndefined();
    } finally {
      await owner.raw('ALTER TABLE pontos_percurso_gps DROP CONSTRAINT amostra_falha_teste');
    }
    expect((await post(svo.token, lote)).status).toBe(201);
    await owner('usuarios').where({ id: svo.usuario.id }).increment('versao_sessao');
    expect((await post(svo.token, lote)).status).toBe(401);
  });
});
