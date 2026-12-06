import { randomBytes, randomInt } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../config/database';
import { hojeCivil } from '../constants/cnh';
import { tipoUsuarioDoPerfil } from '../constants/perfis';
import { documentoModel, type DocumentoComVencimento, type PaginaVencimentos } from '../models/documentoModel';

// SCRUM-403: escopo por frota, resumo completo e paginação estável em PostgreSQL descartável.
// Dados sintéticos; o teste mede diferenças sobre o que já existe no banco.
// DOCUMENTOS_POSTGRES_TESTS=1 POSTGRES_HOST=127.0.0.1 POSTGRES_DB=frotas_teste npx vitest run src/tests/documentosVencimentosPostgres.test.ts
const habilitado = process.env.DOCUMENTOS_POSTGRES_TESTS === '1';
const nonce = () => randomBytes(4).toString('hex');

function somarDias(dia: string, dias: number): string {
  const d = new Date(`${dia}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

async function todasAsPaginas(consulta: Parameters<typeof documentoModel.listarVencimentos>[0]) {
  const itens: DocumentoComVencimento[] = [];
  let primeira: PaginaVencimentos | undefined;
  for (let pagina = 1; pagina < 100; pagina++) {
    const resultado = await documentoModel.listarVencimentos({ ...consulta, pagina, limite: 37 });
    primeira ??= resultado;
    itens.push(...resultado.itens);
    if (resultado.itens.length < 37) break;
  }
  return { itens, primeira: primeira! };
}

describe.skipIf(!habilitado)('SCRUM-403 vencimentos de documentos em PostgreSQL', { timeout: 120000 }, () => {
  const hoje = hojeCivil(new Date());
  const veiculos: number[] = [];
  const motoristas: number[] = [];
  const usuarios: number[] = [];
  let antesAdm: PaginaVencimentos;
  let antesTodas: PaginaVencimentos;

  beforeAll(async () => {
    antesAdm = await documentoModel.listarVencimentos({ hoje, frotas: ['ADMINISTRATIVA'] });
    antesTodas = await documentoModel.listarVencimentos({ hoje, frotas: ['ADMINISTRATIVA', 'SVO'] });

    // 2 veículos por frota; 130 documentos em cada frota (260 > limite de 200)
    for (const tipo of ['ADMINISTRATIVA', 'SVO'] as const) {
      for (let i = 0; i < 2; i++) {
        const [v] = await db('veiculos').insert({ placa: `T${nonce()}`.slice(0, 7).toUpperCase(), modelo: 'Sintético',
          tipo_frota: tipo, capacidade_maxima: 4, lotacao_cabine: 3, status: 'DISPONIVEL', km_atual: 1000 }).returning('id');
        veiculos.push(v.id);
        const docs = Array.from({ length: 65 }, (_, k) => ({
          veiculo_id: v.id,
          tipo: 'CRLV',
          // vencidos, a vencer (dentro dos 30 dias, incluindo hoje e o limite) e válidos
          data_vencimento: somarDias(hoje, k % 3 === 0 ? -1 - k : k % 3 === 1 ? (k % 31) : 31 + k),
        }));
        await db('documentos_veiculo').insert(docs);
      }
      // 1 motorista por frota, CNH vencida
      const perfil = tipo === 'SVO' ? 'MOTORISTA_SVO' : 'MOTORISTA_FROTA';
      const [u] = await db('usuarios').insert({ nome: `Sintético ${nonce()}`, email: `${nonce()}@testes.invalid`,
        senha: 'hash-de-teste', perfil, ativo: true, tipo_usuario: tipoUsuarioDoPerfil(perfil) }).returning('id');
      usuarios.push(u.id);
      const [m] = await db('motoristas').insert({ usuario_id: u.id, numero_cnh: `0${randomInt(1_000_000_000, 9_999_999_999)}`,
        categoria_cnh: 'B', validade_cnh: somarDias(hoje, -5), tipo_motorista: tipo === 'SVO' ? 'SVO' : 'FROTA',
        status: 'DISPONIVEL' }).returning('id');
      motoristas.push(m.id);
    }
  });

  afterAll(async () => {
    await db('documentos_veiculo').whereIn('veiculo_id', veiculos).delete();
    await db('veiculos').whereIn('id', veiculos).delete();
    await db('motoristas').whereIn('id', motoristas).delete();
    await db('usuarios').whereIn('id', usuarios).delete();
  });

  it('o Gestor de Frota recebe só a frota administrativa, com o resumo completo acima de 200', async () => {
    const depois = await documentoModel.listarVencimentos({ hoje, frotas: ['ADMINISTRATIVA'] });

    // 130 documentos de veículo + 1 CNH, todos da frota administrativa
    expect(depois.resumo.total - antesAdm.resumo.total).toBe(131);
    expect(depois.resumo.cnh.VENCIDO - antesAdm.resumo.cnh.VENCIDO).toBe(1);
    expect(depois.itens.length).toBeLessThanOrEqual(200);

    const { itens } = await todasAsPaginas({ hoje, frotas: ['ADMINISTRATIVA'] });
    const placasSvo = await db('veiculos').where('tipo_frota', 'SVO').pluck('placa');
    expect(itens.some((d) => d.origem === 'VEICULO' && placasSvo.includes(d.identificacao))).toBe(false);
    const motoristasSvo = await db('motoristas').where('tipo_motorista', 'SVO').pluck('id');
    expect(itens.some((d) => d.origem === 'MOTORISTA' && motoristasSvo.includes(d.referencia_id))).toBe(false);
  });

  it('o resumo do Administrador soma as duas frotas', async () => {
    const depois = await documentoModel.listarVencimentos({ hoje, frotas: ['ADMINISTRATIVA', 'SVO'] });
    expect(depois.resumo.total - antesTodas.resumo.total).toBe(262);
    const soma = Object.values(depois.resumo.por_status).reduce((a, b) => a + b, 0);
    expect(soma).toBe(depois.resumo.total);
  });

  it('paginar não perde nem duplica registros e o total do filtro bate com o resumo', async () => {
    const { itens, primeira } = await todasAsPaginas({ hoje, frotas: ['ADMINISTRATIVA', 'SVO'], situacao: 'ALERTAS' });
    const ids = itens.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(primeira.total_filtrado);
    expect(primeira.total_filtrado).toBe(primeira.resumo.total - primeira.resumo.por_status.VALIDO);
    expect(itens.every((d) => d.status_vencimento !== 'VALIDO')).toBe(true);
  });

  it('classifica as datas limite: hoje e hoje+30 a vencer, ontem vencido, hoje+31 válido', async () => {
    const [v] = await db('veiculos').insert({ placa: `L${nonce()}`.slice(0, 7).toUpperCase(), modelo: 'Limite',
      tipo_frota: 'ADMINISTRATIVA', capacidade_maxima: 4, lotacao_cabine: 3, status: 'DISPONIVEL', km_atual: 1 }).returning('id');
    veiculos.push(v.id);
    await db('documentos_veiculo').insert([
      { veiculo_id: v.id, tipo: 'ONTEM', data_vencimento: somarDias(hoje, -1) },
      { veiculo_id: v.id, tipo: 'HOJE', data_vencimento: hoje },
      { veiculo_id: v.id, tipo: 'MAIS30', data_vencimento: somarDias(hoje, 30) },
      { veiculo_id: v.id, tipo: 'MAIS31', data_vencimento: somarDias(hoje, 31) },
    ]);
    const { itens } = await todasAsPaginas({ hoje, frotas: ['ADMINISTRATIVA'] });
    const status = Object.fromEntries(itens.filter((d) => d.referencia_id === v.id && d.origem === 'VEICULO')
      .map((d) => [d.tipo_documento, d.status_vencimento]));
    expect(status).toEqual({ ONTEM: 'VENCIDO', HOJE: 'PROXIMO_VENCIMENTO', MAIS30: 'PROXIMO_VENCIMENTO', MAIS31: 'VALIDO' });
  });

  it('a CNH continua mascarada', async () => {
    const { itens } = await todasAsPaginas({ hoje, frotas: ['ADMINISTRATIVA', 'SVO'], situacao: 'VENCIDO' });
    const cnhs = itens.filter((d) => motoristas.includes(d.referencia_id) && d.origem === 'MOTORISTA');
    expect(cnhs).toHaveLength(2);
    for (const cnh of cnhs) expect(cnh.identificacao).toMatch(/^•{7}\d{4}$/);
  });
});
