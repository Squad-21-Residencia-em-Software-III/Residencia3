import { describe, expect, it } from 'vitest';
import {
  VALOR_MAXIMO_MULTA,
  atualizarMultaSchema,
  criarMultaSchema,
} from '../validators/multaSchemas';

describe('Validação de integridade e duplicidade de multas (SCRUM-311)', () => {
  it('aceita multa consistente preservando zeros à esquerda em id_infracao', () => {
    const valida = criarMultaSchema.parse({
      veiculo_id: 1,
      motorista_id: 2,
      data_infracao: '2026-11-20T14:30:00-03:00',
      data_vencimento: '2026-12-20',
      valor: 195.23,
      pontos: 5,
      orgao_autuador: 'DETRAN-SE',
      id_infracao: '00045678',
    });

    expect(valida.id_infracao).toBe('00045678');
    expect(valida.orgao_autuador).toBe('DETRAN-SE');
  });

  it('rejeita datas impossíveis, vencimento anterior à infração, valor fora do DECIMAL(10,2) e excesso de casas decimais', () => {
    expect(() =>
      criarMultaSchema.parse({
        veiculo_id: 1,
        data_infracao: '2026-02-31',
        valor: 100,
        pontos: 3,
      })
    ).toThrow(/data ou timestamp ISO válido/);

    expect(() =>
      criarMultaSchema.parse({
        veiculo_id: 1,
        data_infracao: '2026-11-20',
        data_vencimento: '2026-11-19',
        valor: 100,
        pontos: 3,
      })
    ).toThrow(/anterior à data da infração/);

    expect(() =>
      criarMultaSchema.parse({
        veiculo_id: 1,
        data_infracao: '2026-11-20',
        valor: VALOR_MAXIMO_MULTA + 1,
        pontos: 3,
      })
    ).toThrow(/não pode ultrapassar/);

    expect(() =>
      criarMultaSchema.parse({
        veiculo_id: 1,
        data_infracao: '2026-11-20',
        valor: 100.123,
        pontos: 3,
      })
    ).toThrow(/duas casas decimais/);
  });

  it('valida limites do PostgreSQL e rejeita campos controlados pelo servidor', () => {
    const dados = { veiculo_id: 1, data_infracao: '2026-11-20', valor: VALOR_MAXIMO_MULTA, pontos: 2147483647 };
    expect(criarMultaSchema.safeParse(dados).success).toBe(true);
    for (const campo of [
      { id: 3 }, { aviso_duplicidade: true }, { veiculo_id: -1 }, { motorista_id: 2147483648 },
      { valor: Infinity }, { valor: -1 }, { valor: 1.000000001 }, { pontos: 2147483648 },
      { data_infracao: '2026-11-20T25:01:00Z' }, { data_infracao: '2026-11-20T09:00:00+01:70' },
    ]) {
      expect(criarMultaSchema.safeParse({ ...dados, ...campo }).success).toBe(false);
      expect(atualizarMultaSchema.safeParse(campo).success).toBe(false);
    }
    expect(criarMultaSchema.parse({ ...dados, id_infracao: '\t ', data_vencimento: '' })).toMatchObject({
      id_infracao: null, data_vencimento: null,
    });
  });

  it('rejeita atualização vazia e vencimento anterior à infração', () => {
    expect(() => atualizarMultaSchema.parse({})).toThrow(/Ao menos um campo/);
    expect(() =>
      atualizarMultaSchema.parse({
        data_infracao: '2026-11-20',
        data_vencimento: '2026-11-01',
      })
    ).toThrow(/anterior à data da infração/);
  });
});
