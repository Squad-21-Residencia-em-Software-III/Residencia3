import { randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../app';
import { db } from '../config/database';
import { env } from '../config/env';
import { hojeCivil } from '../constants/cnh';
import { PERFIS } from '../constants/perfis';
import { documentoVeiculoService } from '../services/documentoVeiculoService';
import { veiculoService } from '../services/veiculoService';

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
    await db('usuarios').whereIn('id', [gestor.id, solicitante.id]).delete();
    const [{ n }] = await db('usuarios').where({ perfil: 'ADMINISTRADOR', ativo: true }).whereNot({ id: admin.id }).count<{ n: string }[]>({ n: '*' });
    if (Number(n) > 0) {
      await db('usuarios').where({ id: admin.id }).delete();
    }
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

  it('normaliza espaços múltiplos na verificação de duplicidade e serializa renovação concorrente idêntica', async () => {
    const [v] = await db('veiculos').insert({ placa: `N${lote}A`, modelo: 'Norm', tipo_frota: 'ADMINISTRATIVA', capacidade_maxima: 4, lotacao_cabine: 3, status: 'DISPONIVEL' }).returning('id');
    try {
      const [doc] = await db('documentos_veiculo').insert({ veiculo_id: v.id, tipo: 'Seguro  obrigatório', data_vencimento: somarDias(10) }).returning('*');
      const dup = await request(app).post(caminho(v.id)).set('Authorization', gestor.token).send({ tipo: 'seguro obrigatório', data_vencimento: somarDias(20) });
      expect(dup.status).toBe(409);

      const novo = somarDias(120);
      const [r1, r2] = await Promise.all([
        request(app).put(caminho(v.id, `/${doc.id}`)).set('Authorization', gestor.token).send({ data_vencimento: novo }),
        request(app).put(caminho(v.id, `/${doc.id}`)).set('Authorization', gestor.token).send({ data_vencimento: novo }),
      ]);
      expect([r1.status, r2.status].sort()).toEqual([200, 400]);
      const logs = await db('auditorias').where('acao', 'like', `RENOVOU_DOCUMENTO_VEICULO documento=${doc.id} %`);
      expect(logs).toHaveLength(1);
    } finally {
      await db('documentos_veiculo').where({ veiculo_id: v.id }).delete();
      await db('auditorias').where('acao', 'like', `%veiculo=${v.id} %`).delete();
      await db('veiculos').where({ id: v.id }).delete();
    }
  });

  it('mantém consulta de documentos de veículo fora de disponibilidade (ex.: MANUTENCAO) para usuários competentes', async () => {
    const [manutencao] = await db('veiculos').insert({ placa: `M${lote}A`, modelo: 'Manut', tipo_frota: 'ADMINISTRATIVA', capacidade_maxima: 4, lotacao_cabine: 3, status: 'MANUTENCAO' }).returning('id');
    try {
      await db('documentos_veiculo').insert({ veiculo_id: manutencao.id, tipo: 'CRLV', data_vencimento: somarDias(40) });
      const r = await request(app).get(caminho(manutencao.id)).set('Authorization', gestor.token);
      expect(r.status).toBe(200);
      expect(r.body).toHaveLength(1);
    } finally {
      await db('documentos_veiculo').where({ veiculo_id: manutencao.id }).delete();
      await db('veiculos').where({ id: manutencao.id }).delete();
    }
  });

  it('bloqueia serviço diretamente para perfis sem competência', async () => {
    for (const perfil of [PERFIS.SOLICITANTE, PERFIS.GESTOR_SVO, PERFIS.MOTORISTA_FROTA]) {
      await expect(documentoVeiculoService.listar(adm.id, { id: solicitante.id, perfil })).rejects.toMatchObject({ statusCode: 403 });
      await expect(documentoVeiculoService.criar(adm.id, { tipo: 'IPVA', data_vencimento: somarDias(5) }, { id: solicitante.id, perfil })).rejects.toMatchObject({ statusCode: 403 });
    }
  });

  it('concorrência ADM->SVO: barra cadastro, renovação e consulta de Gestor de Frota após perda de competência (ordem conversão -> operação)', async () => {
    const [v] = await db('veiculos').insert({ placa: `C${lote}1`, modelo: 'Conc1', tipo_frota: 'ADMINISTRATIVA', capacidade_maxima: 4, lotacao_cabine: 3, status: 'DISPONIVEL' }).returning('id');
    const [doc] = await db('documentos_veiculo').insert({ veiculo_id: v.id, tipo: 'CRLV', data_vencimento: somarDias(5) }).returning('*');
    try {
      // 1) Conversão segura lock em veiculos primeiro; POST do Gestor passa pelo middleware enquanto ainda é ADM e bloqueia no FOR UPDATE
      const trx1 = await db.transaction();
      await trx1('veiculos').where({ id: v.id }).forUpdate().first();
      const postPromise = request(app).post(caminho(v.id)).set('Authorization', gestor.token).send({ tipo: 'Seguro', data_vencimento: somarDias(30) });
      await new Promise((r) => setTimeout(r, 150));
      await trx1('veiculos').where({ id: v.id }).update({ tipo_frota: 'SVO', lotacao_cabine: 3 });
      await trx1.commit();

      const postRes = await postPromise;
      expect(postRes.status).toBe(403);
      expect(await db('documentos_veiculo').where({ veiculo_id: v.id })).toHaveLength(1);

      // Volta para ADM para testar renovação e consulta
      await db('veiculos').where({ id: v.id }).update({ tipo_frota: 'ADMINISTRATIVA' });

      // 2) Conversão segura lock primeiro; PUT do Gestor passa pelo middleware e bloqueia no FOR UPDATE
      const trx2 = await db.transaction();
      await trx2('veiculos').where({ id: v.id }).forUpdate().first();
      const putPromise = request(app).put(caminho(v.id, `/${doc.id}`)).set('Authorization', gestor.token).send({ data_vencimento: somarDias(90) });
      await new Promise((r) => setTimeout(r, 150));
      await trx2('veiculos').where({ id: v.id }).update({ tipo_frota: 'SVO', lotacao_cabine: 3 });
      await trx2.commit();

      const putRes = await putPromise;
      expect(putRes.status).toBe(403);
      const [docAtual] = await db('documentos_veiculo').where({ id: doc.id }).select(db.raw(`to_char(data_vencimento, 'YYYY-MM-DD') AS data_vencimento`));
      expect(docAtual.data_vencimento).toBe(somarDias(5));
      expect(await db('auditorias').where('acao', 'like', `%veiculo=${v.id} %`)).toHaveLength(0);

      // 3) Consulta concorrente: volta para ADM, trava e converte para SVO antes do FOR SHARE da listagem
      await db('veiculos').where({ id: v.id }).update({ tipo_frota: 'ADMINISTRATIVA' });
      const trx3 = await db.transaction();
      await trx3('veiculos').where({ id: v.id }).forUpdate().first();
      const getPromise = request(app).get(caminho(v.id)).set('Authorization', gestor.token);
      await new Promise((r) => setTimeout(r, 150));
      await trx3('veiculos').where({ id: v.id }).update({ tipo_frota: 'SVO', lotacao_cabine: 3 });
      await trx3.commit();

      const getRes = await getPromise;
      expect(getRes.status).toBe(403);
    } finally {
      await db('documentos_veiculo').where({ veiculo_id: v.id }).delete();
      await db('auditorias').where('acao', 'like', `%veiculo=${v.id} %`).delete();
      await db('veiculos').where({ id: v.id }).delete();
    }
  });

  it('concorrência ADM->SVO: disputa simultânea com veiculoService.atualizar mantém invariante de frota e atomicidade', async () => {
    const [v] = await db('veiculos').insert({ placa: `C${lote}2`, modelo: 'Conc2', tipo_frota: 'ADMINISTRATIVA', capacidade_maxima: 4, lotacao_cabine: 3, status: 'DISPONIVEL' }).returning('id');
    try {
      const [resDoc, resConv] = await Promise.allSettled([
        request(app).post(caminho(v.id)).set('Authorization', gestor.token).send({ tipo: 'Tacógrafo', data_vencimento: somarDias(60) }),
        veiculoService.atualizar(v.id, { tipo_frota: 'SVO', lotacao_cabine: 3 }, admin.id, PERFIS.ADMINISTRADOR),
      ]);
      expect(resConv.status).toBe('fulfilled');
      expect(resDoc.status).toBe('fulfilled');
      if (resDoc.status === 'fulfilled') {
        expect([201, 403]).toContain(resDoc.value.status);
        const docs = await db('documentos_veiculo').where({ veiculo_id: v.id });
        const logs = await db('auditorias').where('acao', 'like', `CADASTROU_DOCUMENTO_VEICULO%veiculo=${v.id} %`);
        if (resDoc.value.status === 201) {
          expect(docs).toHaveLength(1);
          expect(logs).toHaveLength(1);
        } else {
          expect(docs).toHaveLength(0);
          expect(logs).toHaveLength(0);
        }
      }
      // Após a conversão concluída, nenhuma operação do Gestor é aceita
      expect((await request(app).get(caminho(v.id)).set('Authorization', gestor.token)).status).toBe(403);
    } finally {
      await db('documentos_veiculo').where({ veiculo_id: v.id }).delete();
      await db('auditorias').where('acao', 'like', `%veiculo=${v.id} %`).delete();
      await db('veiculos').where({ id: v.id }).delete();
    }
  });
});
