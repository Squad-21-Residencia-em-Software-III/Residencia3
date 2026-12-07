import { randomBytes } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { db } from '../config/database';
import { abastecimentoService } from '../services/abastecimentoService';

// SCRUM-406: concorrência de abastecimentos do mesmo veículo contra PostgreSQL real.
// Só executa num banco descartável: ABASTECIMENTOS_POSTGRES_TESTS=1 com POSTGRES_DB apontando para ele.
const habilitado = process.env.ABASTECIMENTOS_POSTGRES_TESTS === '1';
const nonce = () => randomBytes(4).toString('hex');
const criados = { veiculos: [] as number[], usuarios: [] as number[], motoristas: [] as number[] };

async function cenario() {
  const chave = nonce();
  const [admin] = await db('usuarios').insert({
    nome: `Admin ${chave}`, email: `adm${chave}@testes.invalid`, senha: 'hash-de-teste',
    tipo_usuario: 'ADMINISTRADOR', perfil: 'ADMINISTRADOR',
  }).returning('*');
  const [condutor] = await db('usuarios').insert({
    nome: `Motorista ${chave}`, email: `mot${chave}@testes.invalid`, senha: 'hash-de-teste',
    tipo_usuario: 'MOTORISTA', perfil: 'MOTORISTA_FROTA',
  }).returning('*');
  const [motorista] = await db('motoristas').insert({
    usuario_id: condutor.id, numero_cnh: String(Math.floor(Math.random() * 1e11)).padStart(11, '0'),
    categoria_cnh: 'B', validade_cnh: '2099-12-31', tipo_motorista: 'FROTA', status: 'DISPONIVEL',
  }).returning('*');
  criados.usuarios.push(admin.id, condutor.id);
  criados.motoristas.push(motorista.id);
  return { admin: { id: admin.id, perfil: 'ADMINISTRADOR' as const }, motorista };
}

async function veiculo() {
  const [v] = await db('veiculos').insert({
    placa: `T${nonce()}`.slice(0, 7).toUpperCase(), modelo: 'Veículo de teste', tipo_frota: 'ADMINISTRATIVA',
    capacidade_maxima: 4, lotacao_cabine: 3, status: 'DISPONIVEL', km_atual: 1000,
  }).returning('*');
  criados.veiculos.push(v.id);
  return v;
}

const lancamento = (veiculoId: number, motoristaId: number, km: number) => ({
  veiculo_id: veiculoId, motorista_id: motoristaId, data_abastecimento: '2026-12-01',
  quilometragem: km, litros: 30, valor_total: 180, posto_combustivel: 'Posto Sintético',
});

describe.skipIf(!habilitado)('Abastecimentos concorrentes no mesmo veículo (SCRUM-406, PostgreSQL)', () => {
  afterAll(async () => {
    await db('abastecimentos').whereIn('veiculo_id', criados.veiculos).delete();
    await db('auditorias').where('acao', 'like', 'CRIOU_ABASTECIMENTO%')
      .whereIn('usuario_id', criados.usuarios).delete();
    await db('motoristas').whereIn('id', criados.motoristas).delete();
    await db('veiculos').whereIn('id', criados.veiculos).delete();
    const adminsAtivos = await db('usuarios')
      .where({ perfil: 'ADMINISTRADOR', ativo: true })
      .orderBy('id', 'asc')
      .pluck('id');
    const ultimoAdminPreservado = adminsAtivos.length > 0 ? adminsAtivos[0] : null;
    const usuariosParaRemover = criados.usuarios.filter((id) => id !== ultimoAdminPreservado);
    if (usuariosParaRemover.length > 0) {
      await db('usuarios').whereIn('id', usuariosParaRemover).delete();
    }
    await db.destroy();
  });

  it('lançamentos simultâneos nunca gravam km menor que um já confirmado', async () => {
    const { admin, motorista } = await cenario();
    for (let rodada = 0; rodada < 15; rodada += 1) {
      const v = await veiculo();
      await abastecimentoService.criar(lancamento(v.id, motorista.id, 1000), admin);
      // Ordem de chegada alterna entre as rodadas: maior primeiro e menor primeiro
      const kms = rodada % 2 ? [1200, 1500] : [1500, 1200];
      const resultados = await Promise.allSettled(kms.map((km) => abastecimentoService.criar(lancamento(v.id, motorista.id, km), admin)));

      const gravados = await db('abastecimentos').where({ veiculo_id: v.id }).orderBy('id').pluck('quilometragem');
      for (let i = 1; i < gravados.length; i += 1) {
        expect(Number(gravados[i]), `rodada ${rodada}: ${gravados.join(' → ')}`).toBeGreaterThanOrEqual(Number(gravados[i - 1]));
      }
      const aceitos = resultados.filter((r) => r.status === 'fulfilled').length;
      expect(gravados).toHaveLength(1 + aceitos);
      for (const r of resultados) {
        if (r.status === 'rejected') expect(r.reason).toMatchObject({ statusCode: 400 });
      }
      // Auditoria só dos registros confirmados
      const auditados = await db('auditorias').where('acao', 'like', `CRIOU_ABASTECIMENTO % veiculo=${v.id}`).count<{ total: string }[]>({ total: '*' });
      expect(Number(auditados[0].total)).toBe(gravados.length);
    }
  }, 60_000);

  it('a trava é por veículo: outro veículo grava enquanto o primeiro está travado', async () => {
    const { admin, motorista } = await cenario();
    const travado = await veiculo();
    const livre = await veiculo();
    const trx = await db.transaction();
    try {
      await trx('veiculos').where({ id: travado.id }).forUpdate().first();
      const outro = await Promise.race([
        abastecimentoService.criar(lancamento(livre.id, motorista.id, 2000), admin).then(() => 'gravou'),
        new Promise((resolve) => setTimeout(() => resolve('bloqueado'), 5000)),
      ]);
      expect(outro).toBe('gravou');

      // No veículo travado, o lançamento espera a liberação e só então grava
      let terminou = false;
      const esperando = abastecimentoService.criar(lancamento(travado.id, motorista.id, 2000), admin).then(() => { terminou = true; });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(terminou).toBe(false);
      await trx.commit();
      await esperando;
      expect(terminou).toBe(true);
    } finally {
      if (!trx.isCompleted()) await trx.rollback();
    }
  }, 30_000);

  it('mantém as regras de km: igual ao último passa, menor que o último é recusado', async () => {
    const { admin, motorista } = await cenario();
    const v = await veiculo();
    await abastecimentoService.criar(lancamento(v.id, motorista.id, 3000), admin);
    await expect(abastecimentoService.criar(lancamento(v.id, motorista.id, 3000), admin)).resolves.toBeDefined();
    await expect(abastecimentoService.criar(lancamento(v.id, motorista.id, 2999), admin)).rejects.toMatchObject({ statusCode: 400 });
  });

  it('permite lançamento com data retroativa legítima quando a quilometragem é compatível', async () => {
    const { admin, motorista } = await cenario();
    const v = await veiculo();
    await abastecimentoService.criar({ ...lancamento(v.id, motorista.id, 3000), data_abastecimento: '2026-12-05' }, admin);
    const retroativo = await abastecimentoService.criar(
      { ...lancamento(v.id, motorista.id, 3000), data_abastecimento: '2026-12-01' },
      admin
    );
    expect(retroativo.data_abastecimento).toBeTruthy();
  });

  it('rejeita abastecimento quando o veículo é convertido de frota concorrentemente (ADM <-> SVO) e não grava nem audita', async () => {
    const chave = nonce();
    const [gestorUser] = await db('usuarios').insert({
      nome: `Gestor ${chave}`, email: `gest${chave}@testes.invalid`, senha: 'hash-de-teste',
      tipo_usuario: 'GESTOR_FROTA', perfil: 'GESTOR_FROTA',
    }).returning('*');
    const [motSvoUser] = await db('usuarios').insert({
      nome: `MotSvo ${chave}`, email: `msvo${chave}@testes.invalid`, senha: 'hash-de-teste',
      tipo_usuario: 'MOTORISTA', perfil: 'MOTORISTA_SVO',
    }).returning('*');
    const [motSvo] = await db('motoristas').insert({
      usuario_id: motSvoUser.id, numero_cnh: String(Math.floor(Math.random() * 1e11)).padStart(11, '0'),
      categoria_cnh: 'B', validade_cnh: '2099-12-31', tipo_motorista: 'SVO', status: 'DISPONIVEL',
    }).returning('*');
    criados.usuarios.push(gestorUser.id, motSvoUser.id);
    criados.motoristas.push(motSvo.id);

    const { admin, motorista: motFrota } = await cenario();

    // 1) ADM -> SVO enquanto GESTOR_FROTA tenta abastecer com motorista FROTA
    const vAdm = await veiculo();
    const trx1 = await db.transaction();
    try {
      await trx1('veiculos').where({ id: vAdm.id }).forUpdate().first();
      const tentativaGestor = abastecimentoService.criar(lancamento(vAdm.id, motFrota.id, 1500), {
        id: gestorUser.id,
        perfil: 'GESTOR_FROTA',
      }).then(
        () => null,
        (erro: unknown) => erro,
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      await trx1('veiculos').where({ id: vAdm.id }).update({ tipo_frota: 'SVO', lotacao_cabine: 2 });
      await trx1.commit();

      expect(await tentativaGestor).toMatchObject({ statusCode: 403 });
      expect(await db('abastecimentos').where({ veiculo_id: vAdm.id })).toHaveLength(0);
      const auditAdm = await db('auditorias').where('acao', 'like', `CRIOU_ABASTECIMENTO % veiculo=${vAdm.id}`).count<{ total: string }[]>({ total: '*' });
      expect(Number(auditAdm[0].total)).toBe(0);
    } finally {
      if (!trx1.isCompleted()) await trx1.rollback();
    }

    // 2) SVO -> ADM enquanto ADMINISTRADOR tenta vincular motorista SVO ao veículo
    const vSvo = await veiculo();
    await db('veiculos').where({ id: vSvo.id }).update({ tipo_frota: 'SVO', lotacao_cabine: 2 });
    const trx2 = await db.transaction();
    try {
      await trx2('veiculos').where({ id: vSvo.id }).forUpdate().first();
      const tentativaSvo = abastecimentoService.criar(lancamento(vSvo.id, motSvo.id, 1500), admin).then(
        () => null,
        (erro: unknown) => erro,
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      await trx2('veiculos').where({ id: vSvo.id }).update({ tipo_frota: 'ADMINISTRATIVA' });
      await trx2.commit();

      expect(await tentativaSvo).toMatchObject({ statusCode: 400 });
      expect(await db('abastecimentos').where({ veiculo_id: vSvo.id })).toHaveLength(0);
      const auditSvo = await db('auditorias').where('acao', 'like', `CRIOU_ABASTECIMENTO % veiculo=${vSvo.id}`).count<{ total: string }[]>({ total: '*' });
      expect(Number(auditSvo[0].total)).toBe(0);
    } finally {
      if (!trx2.isCompleted()) await trx2.rollback();
    }
  }, 30_000);

  it('rejeita abastecimento quando o veículo é inativado concorrentemente (quando suportado pelo schema) e não grava nem audita', async () => {
    const [{ def }] = await db.raw<{ rows: { def: string }[] }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'chk_veiculos_status'`
    ).then((r) => r.rows);
    if (!def || !def.includes('INATIVO')) {
      return;
    }

    const { admin, motorista } = await cenario();
    const v = await veiculo();
    const trx = await db.transaction();
    try {
      await trx('veiculos').where({ id: v.id }).forUpdate().first();
      const tentativa = abastecimentoService.criar(lancamento(v.id, motorista.id, 1500), admin).then(
        () => null,
        (erro: unknown) => erro,
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      await trx('veiculos').where({ id: v.id }).update({ status: 'INATIVO' });
      await trx.commit();

      expect(await tentativa).toMatchObject({ statusCode: 400 });
      expect(await db('abastecimentos').where({ veiculo_id: v.id })).toHaveLength(0);
      const audit = await db('auditorias').where('acao', 'like', `CRIOU_ABASTECIMENTO % veiculo=${v.id}`).count<{ total: string }[]>({ total: '*' });
      expect(Number(audit[0].total)).toBe(0);
    } finally {
      if (!trx.isCompleted()) await trx.rollback();
    }
  }, 30_000);

  it('rejeita motorista sem vínculo operacional autorizado e não grava nem audita', async () => {
    const { motorista } = await cenario();
    const v = await veiculo();
    await expect(
      abastecimentoService.criar(lancamento(v.id, motorista.id, 1500), {
        id: motorista.usuario_id,
        perfil: 'MOTORISTA_FROTA',
      })
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(await db('abastecimentos').where({ veiculo_id: v.id })).toHaveLength(0);
    const audit = await db('auditorias').where('acao', 'like', `CRIOU_ABASTECIMENTO % veiculo=${v.id}`).count<{ total: string }[]>({ total: '*' });
    expect(Number(audit[0].total)).toBe(0);
  });
});
