import { randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../app';
import { db } from '../config/database';
import { env } from '../config/env';
import { hojeCivil } from '../constants/cnh';

// SCRUM-402: só roda no banco descartável indicado explicitamente.
const habilitado = process.env.DOCUMENTOS_VEICULO_POSTGRES_TESTS === '1';
const nonce = () => randomBytes(4).toString('hex');
const somarDias = (dias: number) => {
  const d = new Date(`${hojeCivil()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
};

async function usuario(perfil: 'ADMINISTRADOR' | 'GESTOR_FROTA' | 'SOLICITANTE') {
  const chave = nonce();
  const [u] = await db('usuarios').insert({
    nome: `Teste ${chave}`, email: `${chave}@testes.invalid`, senha: 'hash-de-teste', tipo_usuario: perfil, perfil,
  }).returning('*');
  const agora = Math.floor(Date.now() / 1000);
  const token = jwt.sign({ typ: 'access', perfil, sv: u.versao_sessao, sessao_exp: agora + 3600 }, env.jwtSecret, {
    algorithm: 'HS256', issuer: 'fsph-frotas-api', audience: 'fsph-frotas-web', subject: String(u.id), expiresIn: 1800,
  });
  return { ...u, token: `Bearer ${token}` };
}

describe.skipIf(!habilitado)('documentos do veículo (PostgreSQL)', () => {
  const lote = nonce().slice(0, 5);
  let admin: Awaited<ReturnType<typeof usuario>>;
  let gestor: Awaited<ReturnType<typeof usuario>>;
  let solicitante: Awaited<ReturnType<typeof usuario>>;
  let adm: { id: number; placa: string };
  let svo: { id: number };

  beforeAll(async () => {
    [admin, gestor, solicitante] = await Promise.all([usuario('ADMINISTRADOR'), usuario('GESTOR_FROTA'), usuario('SOLICITANTE')]);
    [adm] = await db('veiculos').insert({ placa: `D${lote}A`, modelo: 'Doc', tipo_frota: 'ADMINISTRATIVA', capacidade_maxima: 4, lotacao_cabine: 3, status: 'DISPONIVEL' }).returning(['id', 'placa']);
    [svo] = await db('veiculos').insert({ placa: `D${lote}S`, modelo: 'Doc', tipo_frota: 'SVO', capacidade_maxima: 4, lotacao_cabine: 3, status: 'DISPONIVEL' }).returning(['id']);
  });

  afterAll(async () => {
    await db('documentos_veiculo').whereIn('veiculo_id', [adm.id, svo.id]).delete();
    await db('auditorias').whereIn('usuario_id', [admin.id, gestor.id, solicitante.id]).delete();
    await db('veiculos').whereIn('id', [adm.id, svo.id]).delete();
    await db('usuarios').whereIn('id', [admin.id, gestor.id, solicitante.id]).delete();
    await db.destroy();
  });

  async function buscarNosAlertas(situacao: string, documentoId: number) {
    for (let pagina = 1; ; pagina++) {
      const r = await request(app).get(`/api/documentos/vencimentos?situacao=${situacao}&pagina=${pagina}&limite=200`).set('Authorization', admin.token);
      expect(r.status).toBe(200);
      const achado = r.body.itens.find((d: { documento_id: number; origem: string }) => d.origem === 'VEICULO' && d.documento_id === documentoId);
      if (achado || pagina * 200 >= r.body.total_filtrado) return achado;
    }
  }

  const caminho = (veiculoId: number, extra = '') => `/api/documentos/veiculos/${veiculoId}${extra}`;

  it('gestor cadastra documentos vencido, próximo e futuro; a situação é calculada no dia civil', async () => {
    const casos = [['CRLV', somarDias(-3), 'VENCIDO'], ['Seguro obrigatório', somarDias(10), 'PROXIMO_VENCIMENTO'], ['Tacógrafo', somarDias(200), 'VALIDO']] as const;
    for (const [tipo, data, status] of casos) {
      const r = await request(app).post(caminho(adm.id)).set('Authorization', gestor.token).send({ tipo: `  ${tipo} `, data_vencimento: data });
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({ tipo, data_vencimento: data, status_vencimento: status, veiculo_id: adm.id });
    }
    const lista = await request(app).get(caminho(adm.id)).set('Authorization', gestor.token);
    expect(lista.body.map((d: { tipo: string }) => d.tipo)).toEqual(['CRLV', 'Seguro obrigatório', 'Tacógrafo']);
    const auditoria = await db('auditorias').where({ usuario_id: gestor.id }).where('acao', 'like', 'CADASTROU_DOCUMENTO_VEICULO%');
    expect(auditoria).toHaveLength(3);
  });

  it('o mesmo tipo (sem diferenciar maiúsculas) é recusado e orienta a renovação', async () => {
    const r = await request(app).post(caminho(adm.id)).set('Authorization', gestor.token).send({ tipo: 'crlv', data_vencimento: somarDias(30) });
    expect(r.status).toBe(409);
    expect(r.body.erro).toMatch(/Renove o vencimento/);
  });

  it('cadastros concorrentes do mesmo tipo: só um grava', async () => {
    const respostas = await Promise.all(Array.from({ length: 6 }, () =>
      request(app).post(caminho(adm.id)).set('Authorization', admin.token).send({ tipo: 'Licenciamento', data_vencimento: somarDias(90) })));
    expect(respostas.filter((r) => r.status === 201)).toHaveLength(1);
    expect(respostas.filter((r) => r.status === 409)).toHaveLength(5);
    expect(await db('documentos_veiculo').where({ veiculo_id: adm.id, tipo: 'Licenciamento' }).count<{ n: string }[]>({ n: '*' })).toEqual([{ n: '1' }]);
  });

  it('renovar troca o vencimento, audita o anterior e reflete nos alertas', async () => {
    const crlv = await db('documentos_veiculo').where({ veiculo_id: adm.id, tipo: 'CRLV' }).first('id');
    const novo = somarDias(365);
    const r = await request(app).put(caminho(adm.id, `/${crlv.id}`)).set('Authorization', gestor.token).send({ data_vencimento: novo });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: crlv.id, data_vencimento: novo, status_vencimento: 'VALIDO' });

    const [log] = await db('auditorias').where({ usuario_id: gestor.id }).where('acao', 'like', 'RENOVOU_DOCUMENTO_VEICULO%');
    expect(log.acao).toContain(`vencimento=${somarDias(-3)}->${novo}`);

    // Alertas (contrato da SCRUM-403): sai de VENCIDO e aparece em VALIDO com a nova data
    expect(await buscarNosAlertas('VENCIDO', crlv.id)).toBeUndefined();
    expect(await buscarNosAlertas('VALIDO', crlv.id)).toMatchObject({ data_vencimento: novo, status_vencimento: 'VALIDO' });
    expect((await request(app).put(caminho(adm.id, `/${crlv.id}`)).set('Authorization', gestor.token).send({ data_vencimento: novo })).status).toBe(400);
  });

  it('escopo: Gestor de Frota não acessa veículo SVO; Solicitante não acessa; Administrador acessa SVO', async () => {
    expect((await request(app).get(caminho(svo.id)).set('Authorization', gestor.token)).status).toBe(403);
    expect((await request(app).post(caminho(svo.id)).set('Authorization', gestor.token).send({ tipo: 'CRLV', data_vencimento: somarDias(5) })).status).toBe(403);
    expect((await request(app).get(caminho(adm.id)).set('Authorization', solicitante.token)).status).toBe(403);
    expect((await request(app).post(caminho(svo.id)).set('Authorization', admin.token).send({ tipo: 'CRLV', data_vencimento: somarDias(5) })).status).toBe(201);
    expect(await db('documentos_veiculo').where({ veiculo_id: svo.id }).count<{ n: string }[]>({ n: '*' })).toEqual([{ n: '1' }]);
  });

  it('entradas inválidas e referências erradas não gravam nada', async () => {
    const antes = await db('documentos_veiculo').whereIn('veiculo_id', [adm.id, svo.id]).select('id', 'tipo', 'data_vencimento').orderBy('id');
    for (const corpo of [{ tipo: 'X', data_vencimento: somarDias(1) }, { tipo: 'IPVA', data_vencimento: '2026-02-30' },
      { tipo: 'IPVA', data_vencimento: '31/12/2026' }, { tipo: 'IPVA', data_vencimento: '2200-01-01' }, { tipo: 'IPVA', data_vencimento: somarDias(1), veiculo_id: 1 }]) {
      expect((await request(app).post(caminho(adm.id)).set('Authorization', admin.token).send(corpo)).status).toBe(400);
    }
    expect((await request(app).post(caminho(2147483000)).set('Authorization', admin.token).send({ tipo: 'IPVA', data_vencimento: somarDias(1) })).status).toBe(404);
    const doSvo = await db('documentos_veiculo').where({ veiculo_id: svo.id }).first('id');
    expect((await request(app).put(caminho(adm.id, `/${doSvo.id}`)).set('Authorization', admin.token).send({ data_vencimento: somarDias(9) })).status).toBe(404);
    const depois = await db('documentos_veiculo').whereIn('veiculo_id', [adm.id, svo.id]).select('id', 'tipo', 'data_vencimento').orderBy('id');
    expect(depois).toEqual(antes);
  });
});
