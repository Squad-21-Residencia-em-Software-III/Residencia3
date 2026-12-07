import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../config/database';
import { abastecimentoService } from '../services/abastecimentoService';
import { carregarAutorizacao } from '../services/autorizacaoService';
import type { Perfil } from '../constants/perfis';

// Edição e exclusão lógica de abastecimentos contra PostgreSQL real.
// Só executa num banco descartável: ABASTECIMENTOS_POSTGRES_TESTS=1 com POSTGRES_DB apontando para ele.
const habilitado = process.env.ABASTECIMENTOS_POSTGRES_TESTS === '1';
const nonce = () => randomBytes(4).toString('hex');
const criados = {
  veiculos: [] as number[],
  usuarios: [] as number[],
  motoristas: [] as number[],
  solicitacoes: [] as number[],
};

async function usuario(perfil: Perfil) {
  const chave = nonce();
  const [u] = await db('usuarios').insert({
    nome: `${perfil} ${chave}`, email: `${perfil.toLowerCase()}${chave}@testes.invalid`, senha: 'hash-de-teste',
    tipo_usuario: perfil.startsWith('MOTORISTA') ? 'MOTORISTA' : perfil, perfil,
  }).returning('*');
  criados.usuarios.push(u.id);
  return { id: u.id as number, perfil };
}

async function motorista(tipo: 'FROTA' | 'SVO' = 'FROTA') {
  const autor = await usuario(tipo === 'FROTA' ? 'MOTORISTA_FROTA' : 'MOTORISTA_SVO');
  const [m] = await db('motoristas').insert({
    usuario_id: autor.id, numero_cnh: String(Math.floor(Math.random() * 1e11)).padStart(11, '0'),
    categoria_cnh: 'B', validade_cnh: '2099-12-31', tipo_motorista: tipo, status: 'DISPONIVEL',
  }).returning('*');
  criados.motoristas.push(m.id);
  return { autor, id: m.id as number };
}

async function veiculo(tipoFrota: 'ADMINISTRATIVA' | 'SVO' = 'ADMINISTRATIVA') {
  const [v] = await db('veiculos').insert({
    placa: `T${nonce()}`.slice(0, 7).toUpperCase(), modelo: 'Veículo de teste', tipo_frota: tipoFrota,
    capacidade_maxima: 4, lotacao_cabine: 3, status: 'DISPONIVEL', km_atual: 1000,
  }).returning('*');
  criados.veiculos.push(v.id);
  return v.id as number;
}

// Vincula o veículo ao motorista por uma viagem agendada (a regra de "veículo vinculado")
async function vincular(veiculoId: number, motoristaId: number, solicitanteId: number) {
  const [s] = await db('solicitacoes_viagem').insert({
    solicitante_id: solicitanteId, origem: 'Sede', destino: 'Destino de teste', finalidade: 'Teste',
    data_saida_desejada: new Date(Date.now() + 3600_000), status: 'AGENDADA',
  }).returning('*');
  criados.solicitacoes.push(s.id);
  await db('viagens_frota').insert({
    solicitacao_id: s.id, veiculo_id: veiculoId, motorista_id: motoristaId, status: 'AGENDADA',
  });
}

async function lancar(veiculoId: number, motoristaId: number, km: number, registradoPorId: number) {
  const [a] = await db('abastecimentos').insert({
    veiculo_id: veiculoId, motorista_id: motoristaId, registrado_por_id: registradoPorId, data_abastecimento: '2026-12-01',
    quilometragem: km, litros: 30, valor_total: 180, posto_combustivel: 'Posto Sintético',
  }).returning('*');
  return a.id as number;
}

const ativos = (veiculoId: number, usuarioId: number) =>
  db.transaction(
    async (trx) => abastecimentoService.listar({ pagina: 1, limite: 50, veiculo_id: veiculoId }, await carregarAutorizacao(usuarioId, trx), trx),
    { isolationLevel: 'repeatable read', readOnly: true },
  );

describe.skipIf(!habilitado)('Abastecimentos: edição e exclusão lógica (PostgreSQL)', () => {
  beforeAll(async () => {
    const administrador = await db('usuarios')
      .where({ email: 'pr328-pg-suite-admin@tests.invalid' })
      .first('id');
    if (!administrador) {
      await db('usuarios').insert({
        nome: 'Administrador preservado pela suíte de teste',
        email: 'pr328-pg-suite-admin@tests.invalid',
        senha: 'hash-de-teste',
        tipo_usuario: 'ADMINISTRADOR',
        perfil: 'ADMINISTRADOR',
        ativo: true,
      });
    }
  });
  afterAll(async () => {
    const viagens = db('viagens_frota').whereIn('solicitacao_id', criados.solicitacoes);
    await db('auditorias').whereIn('usuario_id', criados.usuarios).delete();
    await db('abastecimentos').whereIn('veiculo_id', criados.veiculos).delete();
    await viagens.delete();
    await db('solicitacoes_viagem').whereIn('id', criados.solicitacoes).delete();
    await db('motoristas').whereIn('id', criados.motoristas).delete();
    await db('veiculos').whereIn('id', criados.veiculos).delete();
    await db('usuarios').whereIn('id', criados.usuarios).delete();
    await db.destroy();
  });

  it('o gestor edita e a km precisa ficar entre o lançamento anterior e o seguinte', async () => {
    const gestor = await usuario('GESTOR_FROTA');
    const m = await motorista();
    const v = await veiculo();
    await lancar(v, m.id, 1000, gestor.id);
    const meio = await lancar(v, m.id, 1500, gestor.id);
    await lancar(v, m.id, 2000, gestor.id);

    const editado = await abastecimentoService.atualizar(meio, { quilometragem: 1600, litros: 32 }, gestor);
    expect(Number(editado.quilometragem)).toBe(1600);
    expect(Number(editado.litros)).toBe(32);

    await expect(abastecimentoService.atualizar(meio, { quilometragem: 900 }, gestor))
      .rejects.toMatchObject({ statusCode: 400 });
    await expect(abastecimentoService.atualizar(meio, { quilometragem: 2100 }, gestor))
      .rejects.toMatchObject({ statusCode: 400 });

    const auditoria = await db('auditorias').where({ usuario_id: gestor.id })
      .where('acao', 'like', `EDITOU_ABASTECIMENTO id=${meio} %`);
    expect(auditoria).toHaveLength(1);
    expect(auditoria[0].acao).toContain('campos=litros,quilometragem');
    expect(auditoria[0].detalhes).toMatchObject({
      abastecimento_id: meio,
      alteracoes: { litros: { antes: '30.00', depois: '32.00' }, quilometragem: { antes: 1500, depois: 1600 } },
    });
  });

  it('exclusão é lógica: some da lista e dos totais, guarda autor e motivo, e não pode ser desfeita', async () => {
    const admin = await usuario('ADMINISTRADOR');
    const m = await motorista();
    const v = await veiculo();
    await lancar(v, m.id, 1000, admin.id);
    const alvo = await lancar(v, m.id, 1200, admin.id);

    const resposta = await abastecimentoService.excluir(alvo, 'Lançado em duplicidade', admin);
    expect(resposta).toMatchObject({ id: alvo, excluido: true, excluido_por: admin.id });

    const pagina = await ativos(v, admin.id);
    expect(pagina.dados.map((a) => a.id)).not.toContain(alvo);
    expect(pagina.resumo?.total_registros).toBe(1);

    const linha = await db('abastecimentos').where({ id: alvo }).first();
    expect(linha.motivo_exclusao).toBe('Lançado em duplicidade');

    // Excluído não volta a ser editado nem excluído pela API...
    await expect(abastecimentoService.atualizar(alvo, { litros: 10 }, admin)).rejects.toMatchObject({ statusCode: 404 });
    await expect(abastecimentoService.excluir(alvo, 'De novo, por engano', admin)).rejects.toMatchObject({ statusCode: 404 });
    // ...nem reativado direto no banco
    await expect(db('abastecimentos').where({ id: alvo }).update({ excluido_em: null, excluido_por: null, motivo_exclusao: null }))
      .rejects.toThrow(/não pode ser alterado ou reativado/);

    // Um lançamento excluído não trava a km dos próximos
    const novo = await abastecimentoService.criar(
      { veiculo_id: v, motorista_id: m.id, data_abastecimento: '2026-12-02', quilometragem: 1100, litros: 20, valor_total: 120, posto_combustivel: 'Posto' },
      admin,
    );
    expect(Number(novo.quilometragem)).toBe(1100);
  });

  it('o motorista altera só o que registrou, enquanto o veículo estiver vinculado a ele', async () => {
    const solicitante = await usuario('ADMINISTRADOR');
    const gestor = await usuario('GESTOR_FROTA');
    const dono = await motorista();
    const v = await veiculo();
    const doDono = await lancar(v, dono.id, 1000, dono.autor.id);
    // O gestor associa o abastecimento ao mesmo condutor, mas continua sendo o autor real.
    const doGestor = await lancar(v, dono.id, 1100, gestor.id);

    // Sem vínculo com o veículo: não altera nem o próprio
    await expect(abastecimentoService.atualizar(doDono, { litros: 25 }, dono.autor)).rejects.toMatchObject({ statusCode: 403 });

    await vincular(v, dono.id, solicitante.id);
    const editado = await abastecimentoService.atualizar(doDono, { litros: 25 }, dono.autor);
    expect(Number(editado.litros)).toBe(25);

    // A associação ao motorista não prova autoria, mesmo com o vínculo operacional ativo.
    await expect(abastecimentoService.atualizar(doGestor, { litros: 25 }, dono.autor)).rejects.toMatchObject({ statusCode: 403 });
    await expect(abastecimentoService.excluir(doGestor, 'Não é meu registro', dono.autor)).rejects.toMatchObject({ statusCode: 403 });
    await expect(abastecimentoService.atualizar(doDono, { motorista_id: dono.id + 1 }, dono.autor)).rejects.toMatchObject({ statusCode: 403 });

    // A lista marca somente a autoria comprovada e nunca expõe a chave interna.
    const pagina = await ativos(v, dono.autor.id);
    const alteravel = Object.fromEntries(pagina.dados.map((a) => [a.id, (a as { pode_alterar?: boolean }).pode_alterar]));
    expect(alteravel).toEqual({ [doDono]: true, [doGestor]: false });
    expect(pagina.dados[0]).not.toHaveProperty('registrado_por_id');

    await abastecimentoService.excluir(doDono, 'Registrei o valor errado', dono.autor);
    expect((await db('abastecimentos').where({ id: doDono }).first()).excluido_por).toBe(dono.autor.id);
  });

  it('trata PATCH com a mesma data como no-op e audita uma alteração real de data', async () => {
    const gestor = await usuario('GESTOR_FROTA');
    const m = await motorista();
    const v = await veiculo();
    const alvo = await lancar(v, m.id, 1000, gestor.id);

    const original = await db('abastecimentos').where({ id: alvo }).first('data_abastecimento');
    expect(original.data_abastecimento).toBeInstanceOf(Date);
    const versaoAntes = await db('abastecimentos')
      .where({ id: alvo })
      .select(db.raw('xmin::text AS xmin'))
      .first();

    await abastecimentoService.atualizar(alvo, { data_abastecimento: '2026-12-01' }, gestor);

    const versaoDepois = await db('abastecimentos')
      .where({ id: alvo })
      .select(db.raw('xmin::text AS xmin'))
      .first();
    expect(versaoDepois.xmin).toBe(versaoAntes.xmin);
    expect(await db('auditorias')
      .where({ usuario_id: gestor.id })
      .where('acao', 'like', 'EDITOU_ABASTECIMENTO id=' + alvo + ' %')).toHaveLength(0);

    await abastecimentoService.atualizar(alvo, { data_abastecimento: '2026-12-02' }, gestor);

    const atualizada = await db('abastecimentos').where({ id: alvo }).first('data_abastecimento');
    expect(atualizada.data_abastecimento).toBeInstanceOf(Date);
    expect([
      String(atualizada.data_abastecimento.getFullYear()).padStart(4, '0'),
      String(atualizada.data_abastecimento.getMonth() + 1).padStart(2, '0'),
      String(atualizada.data_abastecimento.getDate()).padStart(2, '0'),
    ].join('-')).toBe('2026-12-02');
    const auditoria = await db('auditorias')
      .where({ usuario_id: gestor.id })
      .where('acao', 'like', 'EDITOU_ABASTECIMENTO id=' + alvo + ' %')
      .first('detalhes');
    expect(auditoria.detalhes).toMatchObject({
      abastecimento_id: alvo,
      alteracoes: { data_abastecimento: { antes: '2026-12-01', depois: '2026-12-02' } },
    });
  });

  it('o Gestor de Frota não altera abastecimento de veículo SVO', async () => {
    const gestor = await usuario('GESTOR_FROTA');
    const m = await motorista('SVO');
    const v = await veiculo('SVO');
    const alvo = await lancar(v, m.id, 1000, gestor.id);
    await expect(abastecimentoService.atualizar(alvo, { litros: 10 }, gestor)).rejects.toMatchObject({ statusCode: 403 });
    await expect(abastecimentoService.excluir(alvo, 'Fora da minha frota', gestor)).rejects.toMatchObject({ statusCode: 403 });
  });

  it('o veículo de um abastecimento não muda, nem direto no banco', async () => {
    const admin = await usuario('ADMINISTRADOR');
    const m = await motorista();
    const v1 = await veiculo();
    const v2 = await veiculo();
    const alvo = await lancar(v1, m.id, 1000, admin.id);
    const outroAutor = await usuario('GESTOR_FROTA');
    await expect(db('abastecimentos').where({ id: alvo }).update({ veiculo_id: v2 }))
      .rejects.toThrow(/veículo de um abastecimento não pode ser alterado/);
    await expect(db('abastecimentos').where({ id: alvo }).update({ registrado_por_id: outroAutor.id }))
      .rejects.toThrow(/autoria de um abastecimento é imutável/);
  });
});
