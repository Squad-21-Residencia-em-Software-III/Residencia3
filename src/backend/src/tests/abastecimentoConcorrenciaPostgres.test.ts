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
    await db('usuarios').whereIn('id', criados.usuarios).delete();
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
});
