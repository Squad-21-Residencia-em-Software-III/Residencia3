import { randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../app';
import { db } from '../config/database';
import { env } from '../config/env';

// SCRUM-404: só roda no banco descartável indicado explicitamente.
const habilitado = process.env.HISTORICOS_POSTGRES_TESTS === '1';
const nonce = () => randomBytes(4).toString('hex');
const VEICULOS_ADM = 52;
const VEICULOS_SVO = 3;
const POR_VEICULO = 210;

async function usuario(perfil: 'ADMINISTRADOR' | 'GESTOR_FROTA' | 'MOTORISTA_FROTA') {
  const chave = nonce();
  const [u] = await db('usuarios').insert({
    nome: `Teste ${chave}`, email: `${chave}@testes.invalid`, senha: 'hash-de-teste',
    tipo_usuario: perfil.startsWith('MOTORISTA_') ? 'MOTORISTA' : perfil, perfil,
  }).returning('*');
  const agora = Math.floor(Date.now() / 1000);
  const token = jwt.sign({ typ: 'access', perfil, sv: u.versao_sessao, sessao_exp: agora + 3600 }, env.jwtSecret, {
    algorithm: 'HS256', issuer: 'fsph-frotas-api', audience: 'fsph-frotas-web', subject: String(u.id), expiresIn: 1800,
  });
  return { ...u, token: `Bearer ${token}` };
}

describe.skipIf(!habilitado)('históricos consolidados e paginados (PostgreSQL)', () => {
  const lote = nonce();
  let admin: Awaited<ReturnType<typeof usuario>>;
  let gestor: Awaited<ReturnType<typeof usuario>>;
  let condutor: Awaited<ReturnType<typeof usuario>>;
  let idsAdm: number[] = [];
  let idsSvo: number[] = [];

  beforeAll(async () => {
    [admin, gestor, condutor] = await Promise.all([usuario('ADMINISTRADOR'), usuario('GESTOR_FROTA'), usuario('MOTORISTA_FROTA')]);
    const [motorista] = await db('motoristas').insert({
      usuario_id: condutor.id, numero_cnh: lote, categoria_cnh: 'B', validade_cnh: '2099-12-31', tipo_motorista: 'FROTA', status: 'DISPONIVEL',
    }).returning('*');
    const veiculos = await db('veiculos').insert(
      Array.from({ length: VEICULOS_ADM + VEICULOS_SVO }, (_, i) => ({
        placa: `H${lote.slice(0, 5)}${String(i).padStart(2, '0')}`, modelo: `Lote ${lote}`,
        tipo_frota: i < VEICULOS_ADM ? 'ADMINISTRATIVA' : 'SVO', capacidade_maxima: 4, lotacao_cabine: 3, status: 'DISPONIVEL',
      })),
    ).returning(['id', 'tipo_frota']);
    idsAdm = veiculos.filter((v) => v.tipo_frota === 'ADMINISTRATIVA').map((v) => v.id);
    idsSvo = veiculos.filter((v) => v.tipo_frota === 'SVO').map((v) => v.id);
    const linhas = veiculos.flatMap((v) => Array.from({ length: POR_VEICULO }, (_, n) => ({
      veiculo_id: v.id, motorista_id: motorista.id, data_abastecimento: `2026-${String((n % 12) + 1).padStart(2, '0')}-01`,
      quilometragem: 1000 + n * 10, litros: 40, valor_total: 250.5, posto_combustivel: `Posto ${lote}`,
    })));
    for (let i = 0; i < linhas.length; i += 2000) await db('abastecimentos').insert(linhas.slice(i, i + 2000));
    await db('manutencoes').insert(Array.from({ length: POR_VEICULO }, (_, n) => ({
      veiculo_id: idsAdm[0], tipo_manutencao: 'PREVENTIVA', data_manutencao: '2026-05-01', descricao: `Revisão ${n}`, custo: 100, status: 'CONCLUIDA',
    })));
    await db('manutencoes').insert({ veiculo_id: idsSvo[0], tipo_manutencao: 'CORRETIVA', data_manutencao: '2026-05-01', descricao: 'SVO', custo: 999, status: 'CONCLUIDA' });
  }, 120_000);

  afterAll(async () => {
    const todos = [...idsAdm, ...idsSvo];
    await db('abastecimentos').whereIn('veiculo_id', todos).delete();
    await db('manutencoes').whereIn('veiculo_id', todos).delete();
    await db('veiculos').whereIn('id', todos).delete();
    await db('motoristas').where({ numero_cnh: lote }).delete();
    await db('usuarios').whereIn('id', [admin.id, gestor.id, condutor.id]).delete();
    await db.destroy();
  });

  async function todasAsPaginas(caminho: string, token: string, extra = '') {
    const ids: number[] = [];
    let soma = 0;
    for (let pagina = 1; ; pagina++) {
      const r = await request(app).get(`${caminho}?pagina=${pagina}&limite=500${extra}`).set('Authorization', token);
      expect(r.status).toBe(200);
      for (const item of r.body.dados) { ids.push(item.id); soma += Number(item.valor_total ?? item.custo); }
      if (pagina >= r.body.paginacao.totalPaginas) return { ids, soma, total: r.body.paginacao.total };
    }
  }

  it('gestor recebe todos os abastecimentos da frota administrativa, acima de 200 por veículo, sem duplicar', async () => {
    const { ids, total } = await todasAsPaginas('/api/abastecimentos', gestor.token);
    const [{ esperado }] = await db('abastecimentos as a').join('veiculos as v', 'v.id', 'a.veiculo_id')
      .where('v.tipo_frota', 'ADMINISTRATIVA').count<{ esperado: string }[]>({ esperado: '*' });
    expect(total).toBe(Number(esperado));
    expect(ids).toHaveLength(Number(esperado));
    expect(new Set(ids).size).toBe(ids.length);
    const doLote = await db('abastecimentos').whereIn('veiculo_id', idsSvo).pluck('id');
    expect(ids.some((id) => doLote.includes(id))).toBe(false);
  });

  it('administrador vê todas as frotas; o total confere com o SQL', async () => {
    const { total, soma } = await todasAsPaginas('/api/abastecimentos', admin.token);
    const [{ n, s }] = await db('abastecimentos').select(db.raw('count(*)::int as n, coalesce(sum(valor_total),0)::float as s'));
    expect(total).toBe(n);
    expect(soma).toBeCloseTo(s, 2);
  });

  it('filtro por veículo devolve as 210 linhas do veículo, em ordem estável', async () => {
    const { ids } = await todasAsPaginas('/api/abastecimentos', gestor.token, `&veiculo_id=${idsAdm[3]}`);
    expect(ids).toHaveLength(POR_VEICULO);
    const r = await request(app).get(`/api/abastecimentos?veiculo_id=${idsAdm[3]}&limite=7&pagina=2`).set('Authorization', gestor.token);
    expect(r.body.dados.map((d: { id: number }) => d.id)).toEqual(ids.slice(7, 14));
  });

  it('gestor de frota não consulta veículo SVO; motorista exige veículo vinculado', async () => {
    expect((await request(app).get(`/api/abastecimentos?veiculo_id=${idsSvo[0]}`).set('Authorization', gestor.token)).status).toBe(403);
    expect((await request(app).get('/api/abastecimentos').set('Authorization', condutor.token)).status).toBe(400);
    expect((await request(app).get(`/api/abastecimentos?veiculo_id=${idsAdm[0]}`).set('Authorization', condutor.token)).status).toBe(403);
  });

  it('manutenções: 210 do mesmo veículo e nenhuma SVO para o gestor', async () => {
    const { ids } = await todasAsPaginas('/api/manutencoes', gestor.token, `&veiculo_id=${idsAdm[0]}`);
    expect(ids).toHaveLength(POR_VEICULO);
    const geral = await todasAsPaginas('/api/manutencoes', gestor.token);
    const svo = await db('manutencoes').whereIn('veiculo_id', idsSvo).pluck('id');
    expect(geral.ids.some((id) => svo.includes(id))).toBe(false);
    const adminGeral = await todasAsPaginas('/api/manutencoes', admin.token);
    expect(adminGeral.ids).toEqual(expect.arrayContaining(svo));
  });

  it('rejeita parâmetros inválidos', async () => {
    for (const q of ['limite=501', 'pagina=0', 'veiculo_id=abc', 'outro=1']) {
      expect((await request(app).get(`/api/abastecimentos?${q}`).set('Authorization', admin.token)).status).toBe(400);
    }
  });
});
