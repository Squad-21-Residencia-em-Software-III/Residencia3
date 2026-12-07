import { randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../app';
import { db } from '../config/database';
import { env } from '../config/env';

// SCRUM-404: só roda no banco descartável indicado explicitamente (preferencialmente com DB_ROLE=app).
const habilitado = process.env.HISTORICOS_POSTGRES_TESTS === '1';
const nonce = () => randomBytes(4).toString('hex');

// Base sintética superior a 25.000 registros para comprovar consulta, paginação e agregação
// além do antigo teto de 50 páginas x 500 registros (25.000).
const VEICULOS_ADM = 50;
const VEICULOS_SVO = 4;
const ABASTECIMENTOS_POR_VEICULO = 510; // 54 * 510 = 27.540 abastecimentos (25.500 ADM + 2.040 SVO)
const MANUTENCOES_VEICULO_ALVO = 210;

async function criarUsuario(
  perfil: 'ADMINISTRADOR' | 'GESTOR_FROTA' | 'MOTORISTA_FROTA' | 'MOTORISTA_SVO'
) {
  const chave = nonce();
  const [u] = await db('usuarios')
    .insert({
      nome: `Teste ${chave}`,
      email: `${chave}@testes.invalid`,
      senha: 'hash-de-teste',
      tipo_usuario: perfil.startsWith('MOTORISTA_') ? 'MOTORISTA' : perfil,
      perfil,
    })
    .returning('*');
  const agora = Math.floor(Date.now() / 1000);
  const token = jwt.sign(
    { typ: 'access', perfil, sv: u.versao_sessao, sessao_exp: agora + 3600 },
    env.jwtSecret,
    {
      algorithm: 'HS256',
      issuer: 'fsph-frotas-api',
      audience: 'fsph-frotas-web',
      subject: String(u.id),
      expiresIn: 1800,
    }
  );
  return { ...u, token: `Bearer ${token}` };
}

describe.skipIf(!habilitado)('históricos consolidados, filtrados e paginados >25k (PostgreSQL)', () => {
  const lote = nonce();
  let admin: Awaited<ReturnType<typeof criarUsuario>>;
  let gestor: Awaited<ReturnType<typeof criarUsuario>>;
  let condutorFrota: Awaited<ReturnType<typeof criarUsuario>>;
  let condutorSvo: Awaited<ReturnType<typeof criarUsuario>>;
  let motoristaFrotaId: number;
  let motoristaSvoId: number;
  let solicitacaoId: number;
  let viagemVinculadaId: number;
  let idsAdm: number[] = [];
  let idsSvo: number[] = [];
  let veiculoInativoId: number;
  let schemaSuportaInativo = false;
  let veiculoConversaoId: number;

  beforeAll(async () => {
    const checkStatus = await db.raw<{ rows: Array<{ def: string }> }>(
      "SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'chk_veiculos_status'"
    );
    schemaSuportaInativo = Boolean(checkStatus.rows[0]?.def?.includes('INATIVO'));

    [admin, gestor, condutorFrota, condutorSvo] = await Promise.all([
      criarUsuario('ADMINISTRADOR'),
      criarUsuario('GESTOR_FROTA'),
      criarUsuario('MOTORISTA_FROTA'),
      criarUsuario('MOTORISTA_SVO'),
    ]);

    const [mFrota] = await db('motoristas')
      .insert({
        usuario_id: condutorFrota.id,
        numero_cnh: `F${lote}`,
        categoria_cnh: 'B',
        validade_cnh: '2099-12-31',
        tipo_motorista: 'FROTA',
        status: 'DISPONIVEL',
      })
      .returning('id');
    motoristaFrotaId = mFrota.id;

    const [mSvo] = await db('motoristas')
      .insert({
        usuario_id: condutorSvo.id,
        numero_cnh: `S${lote}`,
        categoria_cnh: 'B',
        validade_cnh: '2099-12-31',
        tipo_motorista: 'SVO',
        status: 'DISPONIVEL',
      })
      .returning('id');
    motoristaSvoId = mSvo.id;

    // Cria 50 veículos ADM + 4 SVO + 1 ADM INATIVO + 1 ADM para teste de conversão concorrente
    const veiculos = await db('veiculos')
      .insert([
        ...Array.from({ length: VEICULOS_ADM + VEICULOS_SVO }, (_, i) => ({
          placa: `H${lote.slice(0, 4)}${String(i).padStart(2, '0')}`,
          modelo: `Lote ${lote}`,
          tipo_frota: i < VEICULOS_ADM ? 'ADMINISTRATIVA' : 'SVO',
          capacidade_maxima: 4,
          lotacao_cabine: 3,
          status: 'DISPONIVEL',
        })),
        {
          placa: `I${lote.slice(0, 6)}`,
          modelo: `Inativo ${lote}`,
          tipo_frota: 'ADMINISTRATIVA',
          capacidade_maxima: 4,
          lotacao_cabine: 3,
          status: schemaSuportaInativo ? 'INATIVO' : 'MANUTENCAO',
        },
        {
          placa: `C${lote.slice(0, 6)}`,
          modelo: `Conversao ${lote}`,
          tipo_frota: 'ADMINISTRATIVA',
          capacidade_maxima: 4,
          lotacao_cabine: 3,
          status: 'DISPONIVEL',
        },
      ])
      .returning(['id', 'tipo_frota', 'status', 'modelo']);

    veiculoInativoId = veiculos.find((v) => v.modelo === `Inativo ${lote}`)!.id;
    veiculoConversaoId = veiculos.find((v) => v.modelo === `Conversao ${lote}`)!.id;
    const baseVeiculos = veiculos.filter(
      (v) => v.id !== veiculoInativoId && v.id !== veiculoConversaoId
    );
    idsAdm = baseVeiculos.filter((v) => v.tipo_frota === 'ADMINISTRATIVA').map((v) => v.id);
    idsSvo = baseVeiculos.filter((v) => v.tipo_frota === 'SVO').map((v) => v.id);

    // Vínculo operacional ativo do condutorFrota com idsAdm[0]
    const [sol] = await db('solicitacoes_viagem')
      .insert({
        solicitante_id: admin.id,
        origem: 'Sede FSPH',
        destino: 'Unidade Regional',
        finalidade: `Vinculo teste ${lote}`,
        data_saida_desejada: '2026-06-01 08:00:00',
        status: 'APROVADA',
      })
      .returning('id');
    solicitacaoId = sol.id;

    const [viagem] = await db('viagens_frota')
      .insert({
        solicitacao_id: solicitacaoId,
        veiculo_id: idsAdm[0],
        motorista_id: motoristaFrotaId,
        status: 'EM_ANDAMENTO',
      })
      .returning('id');
    viagemVinculadaId = viagem.id;

    // Inserção em lote via generate_series no PostgreSQL: 27.540 abastecimentos (< 1s)
    // Datas repetidas propositalmente (2026-01-01 .. 2026-12-01) para testar ordenação determinística (data DESC, id DESC).
    await db.raw(
      `
      INSERT INTO abastecimentos (veiculo_id, motorista_id, registrado_por_id, data_abastecimento, quilometragem, litros, valor_total, posto_combustivel)
      SELECT
        v.id,
        CASE WHEN v.tipo_frota = 'SVO' THEN ?::int ELSE ?::int END,
        ?::int,
        (DATE '2026-01-01' + ((gs.n % 12) * INTERVAL '1 month'))::date,
        1000 + gs.n * 400,
        40.00,
        250.50,
        ?
      FROM veiculos v
      CROSS JOIN generate_series(0, ?) AS gs(n)
      WHERE v.id = ANY(?::int[])
      `,
      [
        motoristaSvoId,
        motoristaFrotaId,
        admin.id,
        `Posto ${lote}`,
        ABASTECIMENTOS_POR_VEICULO - 1,
        baseVeiculos.map((v) => v.id),
      ]
    );

    // Abastecimentos do veículo inativo e do veículo que será convertido de frota
    await db('abastecimentos').insert([
      {
        veiculo_id: veiculoInativoId,
        motorista_id: motoristaFrotaId,
        registrado_por_id: admin.id,
        data_abastecimento: '2026-03-15',
        quilometragem: 5000,
        litros: 50,
        valor_total: 310.0,
        posto_combustivel: `PostoInativo ${lote}`,
      },
      {
        veiculo_id: veiculoInativoId,
        motorista_id: motoristaFrotaId,
        registrado_por_id: admin.id,
        data_abastecimento: '2026-03-20',
        quilometragem: 5500,
        litros: 50,
        valor_total: 320.0,
        posto_combustivel: `PostoInativo ${lote}`,
      },
      {
        veiculo_id: veiculoConversaoId,
        motorista_id: motoristaFrotaId,
        registrado_por_id: admin.id,
        data_abastecimento: '2026-04-10',
        quilometragem: 8000,
        litros: 40,
        valor_total: 240.0,
        posto_combustivel: `PostoConversao ${lote}`,
      },
    ]);

    // Manutenções: 210 no idsAdm[0] (mesma data para testar desempate), 1 no inativo, 2 no SVO
    await db('manutencoes').insert([
      ...Array.from({ length: MANUTENCOES_VEICULO_ALVO }, (_, n) => ({
        veiculo_id: idsAdm[0],
        tipo_manutencao: n % 3 === 0 ? 'CORRETIVA' : 'PREVENTIVA',
        data_manutencao: n < 100 ? '2026-05-01' : '2026-06-15',
        descricao: `Revisao ${lote} #${n}`,
        custo: 100.25,
        status: n % 5 === 0 ? 'EM_ANDAMENTO' : n % 2 === 0 ? 'AGENDADA' : 'CONCLUIDA',
      })),
      {
        veiculo_id: veiculoInativoId,
        tipo_manutencao: 'PREVENTIVA',
        data_manutencao: '2026-03-10',
        descricao: `ManutencaoInativo ${lote}`,
        custo: 450.0,
        status: 'CONCLUIDA',
      },
      {
        veiculo_id: idsSvo[0],
        tipo_manutencao: 'CORRETIVA',
        data_manutencao: '2026-05-01',
        descricao: `SVO ${lote}`,
        custo: 999.99,
        status: 'CONCLUIDA',
      },
    ]);
  }, 120_000);

  afterAll(async () => {
    if (admin && gestor) {
      await db('auditorias').whereIn('usuario_id', [admin.id, gestor.id]).where('modulo', 'RELATORIOS').delete();
    }
    const todos = [...idsAdm, ...idsSvo, veiculoInativoId, veiculoConversaoId].filter(Boolean);
    if (viagemVinculadaId) await db('viagens_frota').where({ id: viagemVinculadaId }).delete();
    if (solicitacaoId) await db('solicitacoes_viagem').where({ id: solicitacaoId }).delete();
    if (todos.length > 0) {
      await db('abastecimentos').whereIn('veiculo_id', todos).delete();
      await db('manutencoes').whereIn('veiculo_id', todos).delete();
      await db('veiculos').whereIn('id', todos).delete();
    }
    await db('motoristas').whereIn('numero_cnh', [`F${lote}`, `S${lote}`]).delete();
    const naoAdminIds = [gestor?.id, condutorFrota?.id, condutorSvo?.id].filter(Boolean);
    if (naoAdminIds.length > 0) await db('usuarios').whereIn('id', naoAdminIds).delete();
    if (admin?.id) {
      const [{ outrosAdmins }] = await db('usuarios')
        .where({ perfil: 'ADMINISTRADOR', ativo: true })
        .whereNot({ id: admin.id })
        .count<{ outrosAdmins: string }[]>({ outrosAdmins: '*' });
      if (Number(outrosAdmins) > 0) {
        await db('usuarios').where({ id: admin.id }).delete();
      }
    }
    await db.destroy();
  });

  it('executa sob a role restrita quando DB_ROLE=app', async () => {
    const { rows } = await db.raw('SELECT current_user AS usuario');
    if (process.env.DB_ROLE === 'app' && process.env.POSTGRES_APP_USER) {
      expect(rows[0].usuario).toBe(process.env.POSTGRES_APP_USER);
    }
  });

  it('permite consultar registros além dos 25.000 com resumo global consistente independente da página', async () => {
    // Admin vê > 27.540 registros; página 55 com limite 500 = registros 27.001..27.500 (muito além de 25.000!)
    const pag1 = await request(app)
      .get('/api/abastecimentos?pagina=1&limite=500')
      .set('Authorization', admin.token);
    const pag55 = await request(app)
      .get('/api/abastecimentos?pagina=55&limite=500')
      .set('Authorization', admin.token);

    expect(pag1.status).toBe(200);
    expect(pag55.status).toBe(200);
    expect(pag1.body.paginacao.total).toBeGreaterThan(27_500);
    expect(pag55.body.dados.length).toBeGreaterThan(0);

    // Resumo é idêntico na página 1 e na página 55 (calculado sobre o conjunto inteiro, nunca sobre a página)
    expect(pag55.body.resumo).toEqual(pag1.body.resumo);

    // Confere totais diretamente com o PostgreSQL
    const [{ total_sql, gasto_sql, litros_sql }] = await db('abastecimentos').select(
      db.raw('COUNT(*)::int AS total_sql'),
      db.raw('ROUND(COALESCE(SUM(valor_total), 0)::numeric, 2)::float8 AS gasto_sql'),
      db.raw('ROUND(COALESCE(SUM(litros), 0)::numeric, 2)::float8 AS litros_sql')
    );
    expect(pag1.body.paginacao.total).toBe(total_sql);
    expect(pag1.body.resumo.total_registros).toBe(total_sql);
    expect(pag1.body.resumo.gasto_total).toBeCloseTo(gasto_sql, 2);
    expect(pag1.body.resumo.volume_total_litros).toBeCloseTo(litros_sql, 2);
    // Cada veículo no lote tem delta_km = 400 e litros = 40 -> 10.0 km/L
    expect(pag1.body.resumo.media_consumo_kml).toBeCloseTo(10.0, 1);

    // Ordenação determinística em datas iguais (data DESC, id DESC) e sem duplicados entre páginas
    const idsPag1 = pag1.body.dados.map((d: { id: number }) => d.id);
    const idsPag55 = pag55.body.dados.map((d: { id: number }) => d.id);
    expect(new Set(idsPag1).size).toBe(idsPag1.length);
    expect(idsPag1.some((id: number) => idsPag55.includes(id))).toBe(false);
    for (let i = 1; i < pag1.body.dados.length; i++) {
      const ant = pag1.body.dados[i - 1];
      const atual = pag1.body.dados[i];
      const dAnt = String(ant.data_abastecimento).slice(0, 10);
      const dAtual = String(atual.data_abastecimento).slice(0, 10);
      expect(dAnt > dAtual || (dAnt === dAtual && ant.id > atual.id)).toBe(true);
    }
  });

  it('filtra por veículo, período e busca diretamente no backend em base > 25.000 registros', async () => {
    const veiculoAlvo = idsAdm[3];
    const respVeiculo = await request(app)
      .get(`/api/abastecimentos?veiculo_id=${veiculoAlvo}&pagina=1&limite=20`)
      .set('Authorization', gestor.token);

    expect(respVeiculo.status).toBe(200);
    expect(respVeiculo.body.paginacao.total).toBe(ABASTECIMENTOS_POR_VEICULO);
    expect(respVeiculo.body.dados).toHaveLength(20);
    expect(respVeiculo.body.resumo.total_registros).toBe(ABASTECIMENTOS_POR_VEICULO);
    expect(respVeiculo.body.resumo.gasto_total).toBeCloseTo(ABASTECIMENTOS_POR_VEICULO * 250.5, 2);
    expect(respVeiculo.body.resumo.media_consumo_kml).toBeCloseTo(10.0, 1);

    // Filtro por período (ex.: apenas junho/2026)
    const respPeriodo = await request(app)
      .get(`/api/abastecimentos?veiculo_id=${veiculoAlvo}&data_inicio=2026-06-01&data_fim=2026-06-30`)
      .set('Authorization', gestor.token);
    expect(respPeriodo.status).toBe(200);
    const esperadoJunho = Math.floor((ABASTECIMENTOS_POR_VEICULO - 1 - 5) / 12) + 1;
    expect(respPeriodo.body.paginacao.total).toBe(esperadoJunho);
    expect(respPeriodo.body.resumo.gasto_total).toBeCloseTo(esperadoJunho * 250.5, 2);

    // Busca textual pelo posto exclusivo do veículo inativo
    const respBusca = await request(app)
      .get(`/api/abastecimentos?busca=${encodeURIComponent(`PostoInativo ${lote}`)}`)
      .set('Authorization', gestor.token);
    expect(respBusca.status).toBe(200);
    expect(respBusca.body.paginacao.total).toBe(2);
    expect(respBusca.body.resumo.gasto_total).toBeCloseTo(630.0, 2);
  });

  it('isola rigorosamente frotas, vínculos de motoristas e não vaza contagens/agregações SVO ao Gestor de Frota', async () => {
    const respGestor = await request(app)
      .get('/api/abastecimentos?pagina=1&limite=50')
      .set('Authorization', gestor.token);
    expect(respGestor.status).toBe(200);

    // Gestor de Frota vê apenas ADMINISTRATIVA (inclusive além de 25.000) e ZERO gasto SVO
    const [{ esperado_adm, gasto_adm }] = await db('abastecimentos as a')
      .join('veiculos as v', 'v.id', 'a.veiculo_id')
      .where('v.tipo_frota', 'ADMINISTRATIVA')
      .select(
        db.raw('COUNT(*)::int AS esperado_adm'),
        db.raw('ROUND(COALESCE(SUM(a.valor_total), 0)::numeric, 2)::float8 AS gasto_adm')
      );
    expect(respGestor.body.paginacao.total).toBe(esperado_adm);
    expect(respGestor.body.resumo.gasto_total).toBeCloseTo(gasto_adm, 2);
    expect(respGestor.body.resumo.distribuicao_por_frota.svo.gasto).toBe(0);
    expect(respGestor.body.resumo.distribuicao_por_frota.svo.percentual).toBe(0);

    // Manipulação de veiculo_id SVO pelo Gestor de Frota -> 403
    expect(
      (await request(app).get(`/api/abastecimentos?veiculo_id=${idsSvo[0]}`).set('Authorization', gestor.token))
        .status
    ).toBe(403);

    // Motorista sem veiculo_id -> 400
    expect((await request(app).get('/api/abastecimentos').set('Authorization', condutorFrota.token)).status).toBe(400);

    // Motorista no veículo vinculado (idsAdm[0]) -> 200 com todos os 510 registros do veículo
    const respMotoristaVinculado = await request(app)
      .get(`/api/abastecimentos?veiculo_id=${idsAdm[0]}&pagina=1&limite=20`)
      .set('Authorization', condutorFrota.token);
    expect(respMotoristaVinculado.status).toBe(200);
    expect(respMotoristaVinculado.body.paginacao.total).toBe(ABASTECIMENTOS_POR_VEICULO);

    // Motorista tentando acessar veículo ADM não vinculado -> 403
    expect(
      (await request(app).get(`/api/abastecimentos?veiculo_id=${idsAdm[1]}`).set('Authorization', condutorFrota.token))
        .status
    ).toBe(403);

    // Motorista FROTA tentando acessar veículo SVO -> 403
    expect(
      (await request(app).get(`/api/abastecimentos?veiculo_id=${idsSvo[0]}`).set('Authorization', condutorFrota.token))
        .status
    ).toBe(403);
  });

  it('preserva histórico de veículos inativos dentro da competência e respeita conversão de frota', async () => {
    // Histórico de veículo INATIVO da frota administrativa continua acessível ao Gestor de Frota
    const respInativoAbast = await request(app)
      .get(`/api/abastecimentos?veiculo_id=${veiculoInativoId}`)
      .set('Authorization', gestor.token);
    expect(respInativoAbast.status).toBe(200);
    expect(respInativoAbast.body.paginacao.total).toBe(2);

    const respInativoManut = await request(app)
      .get(`/api/manutencoes?veiculo_id=${veiculoInativoId}`)
      .set('Authorization', gestor.token);
    expect(respInativoManut.status).toBe(200);
    expect(respInativoManut.body.paginacao.total).toBe(1);
    expect(respInativoManut.body.resumo.custo_total).toBeCloseTo(450.0, 2);

    // Antes da conversão: Gestor de Frota acessa veiculoConversaoId
    expect(
      (
        await request(app)
          .get(`/api/abastecimentos?veiculo_id=${veiculoConversaoId}`)
          .set('Authorization', gestor.token)
      ).status
    ).toBe(200);

    // Conversão de frota: ADMINISTRATIVA -> SVO
    await db('veiculos').where({ id: veiculoConversaoId }).update({ tipo_frota: 'SVO' });

    // Após a conversão: Gestor de Frota é bloqueado (403) e busca textual não vaza o registro
    expect(
      (
        await request(app)
          .get(`/api/abastecimentos?veiculo_id=${veiculoConversaoId}`)
          .set('Authorization', gestor.token)
      ).status
    ).toBe(403);

    const buscaAposConversao = await request(app)
      .get(`/api/abastecimentos?busca=${encodeURIComponent(`PostoConversao ${lote}`)}`)
      .set('Authorization', gestor.token);
    expect(buscaAposConversao.status).toBe(200);
    expect(buscaAposConversao.body.paginacao.total).toBe(0);
    expect(buscaAposConversao.body.resumo.gasto_total).toBe(0);

    // Administrador continua vendo o registro convertido
    const buscaAdmin = await request(app)
      .get(`/api/abastecimentos?busca=${encodeURIComponent(`PostoConversao ${lote}`)}`)
      .set('Authorization', admin.token);
    expect(buscaAdmin.status).toBe(200);
    expect(buscaAdmin.body.paginacao.total).toBe(1);
  });

  it('manutenções: filtros por tipo, status, período, busca e resumo consolidado consistente com isolamento SVO', async () => {
    const respFiltrada = await request(app)
      .get(
        `/api/manutencoes?veiculo_id=${idsAdm[0]}&tipo_manutencao=CORRETIVA&status=EM_ANDAMENTO&data_inicio=2026-05-01&data_fim=2026-05-31&pagina=1&limite=5`
      )
      .set('Authorization', gestor.token);

    expect(respFiltrada.status).toBe(200);
    const [{ total_sql, custo_sql }] = await db('manutencoes')
      .where({
        veiculo_id: idsAdm[0],
        tipo_manutencao: 'CORRETIVA',
        status: 'EM_ANDAMENTO',
      })
      .andWhere('data_manutencao', '>=', '2026-05-01')
      .andWhere('data_manutencao', '<=', '2026-05-31')
      .select(
        db.raw('COUNT(*)::int AS total_sql'),
        db.raw('ROUND(COALESCE(SUM(custo), 0)::numeric, 2)::float8 AS custo_sql')
      );

    expect(respFiltrada.body.paginacao.total).toBe(total_sql);
    expect(respFiltrada.body.resumo.total_registros).toBe(total_sql);
    expect(respFiltrada.body.resumo.custo_total).toBeCloseTo(custo_sql, 2);
    expect(respFiltrada.body.resumo.por_status.em_andamento).toBe(total_sql);
    expect(respFiltrada.body.resumo.por_tipo.corretiva).toBe(total_sql);

    // Busca pela descrição da manutenção SVO não vaza nada ao Gestor de Frota (contagem = 0, custo = 0)
    const respGestorBuscaSvo = await request(app)
      .get(`/api/manutencoes?busca=${encodeURIComponent(`SVO ${lote}`)}`)
      .set('Authorization', gestor.token);
    expect(respGestorBuscaSvo.status).toBe(200);
    expect(respGestorBuscaSvo.body.paginacao.total).toBe(0);
    expect(respGestorBuscaSvo.body.resumo.custo_total).toBe(0);

    // Admin encontra a manutenção SVO
    const respAdminBuscaSvo = await request(app)
      .get(`/api/manutencoes?busca=${encodeURIComponent(`SVO ${lote}`)}`)
      .set('Authorization', admin.token);
    expect(respAdminBuscaSvo.status).toBe(200);
    expect(respAdminBuscaSvo.body.paginacao.total).toBe(1);
    expect(respAdminBuscaSvo.body.resumo.custo_total).toBeCloseTo(999.99, 2);
  });

  it('filtra o CSV de manutenção antes da exportação e registra a operação autorizada', async () => {
    const caminho = '/api/relatorios/manutencoes/exportar?formato=csv&inicio=2026-05-01&fim=2026-05-01';
    const restrito = await request(app).get(caminho).set('Authorization', gestor.token).expect(200);
    const completo = await request(app).get(caminho).set('Authorization', admin.token).expect(200);
    expect(restrito.text).toContain('Revisao ' + lote);
    expect(restrito.text).not.toContain('SVO ' + lote);
    expect(completo.text).toContain('SVO ' + lote);
    await request(app).get(caminho).set('Authorization', condutorFrota.token).expect(403);
    const auditorias = await db('auditorias')
      .whereIn('usuario_id', [gestor.id, admin.id, condutorFrota.id])
      .where('modulo', 'RELATORIOS')
      .select('usuario_id', 'acao');
    expect(auditorias).toHaveLength(2);
    expect(auditorias.map(({ usuario_id }) => usuario_id).sort()).toEqual([admin.id, gestor.id].sort());
    expect(auditorias.every(({ acao }) => acao.includes('tipo=manutencoes formato=csv'))).toBe(true);
  });

  it('trata conjuntos vazios, páginas fora do intervalo e rejeita parâmetros inválidos', async () => {
    // Conjunto vazio
    const vazio = await request(app)
      .get('/api/abastecimentos?data_inicio=2099-01-01&data_fim=2099-01-31')
      .set('Authorization', admin.token);
    expect(vazio.status).toBe(200);
    expect(vazio.body.dados).toEqual([]);
    expect(vazio.body.paginacao.total).toBe(0);
    expect(vazio.body.paginacao.totalPaginas).toBe(0);
    expect(vazio.body.resumo.gasto_total).toBe(0);
    expect(vazio.body.resumo.media_consumo_kml).toBeNull();

    // Página fora do intervalo mantém resumo global íntegro e retorna dados vazios
    const fora = await request(app)
      .get(`/api/abastecimentos?veiculo_id=${idsAdm[0]}&pagina=999&limite=20`)
      .set('Authorization', gestor.token);
    expect(fora.status).toBe(200);
    expect(fora.body.dados).toEqual([]);
    expect(fora.body.paginacao.total).toBe(ABASTECIMENTOS_POR_VEICULO);
    expect(fora.body.resumo.total_registros).toBe(ABASTECIMENTOS_POR_VEICULO);

    // Parâmetros inválidos
    for (const q of [
      'limite=501',
      'pagina=0',
      'veiculo_id=abc',
      'outro=1',
      'data_inicio=2026-02-30',
      'data_inicio=2026-10-10&data_fim=2026-10-01',
    ]) {
      expect(
        (await request(app).get(`/api/abastecimentos?${q}`).set('Authorization', admin.token)).status
      ).toBe(400);
    }
  });
});
