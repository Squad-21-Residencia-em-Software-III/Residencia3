import { describe, expect, it } from 'vitest';
import {
  atualizarAbastecimentoSchema,
  criarAbastecimentoSchema,
} from '../validators/abastecimentoSchemas';

const novoAbastecimento = {
  veiculo_id: 1,
  motorista_id: 2,
  data_abastecimento: '2026-12-07',
  quilometragem: 1000,
  litros: 30.25,
  valor_total: 180.5,
  posto_combustivel: 'Posto Sintético',
};

describe('schemas de abastecimento', () => {
  it('aceita litros e valores monetários com no máximo duas casas decimais', () => {
    expect(criarAbastecimentoSchema.safeParse(novoAbastecimento).success).toBe(true);
    expect(atualizarAbastecimentoSchema.safeParse({ litros: 30.25, valor_total: 180.5 }).success).toBe(true);
  });

  it.each([30.255, 0, -1, 100000000])('rejeita litro fora da precisão ou faixa suportada: %s', (litros) => {
    expect(criarAbastecimentoSchema.safeParse({ ...novoAbastecimento, litros }).success).toBe(false);
  });

  it('não aceita autoria informada pelo corpo da requisição', () => {
    expect(criarAbastecimentoSchema.safeParse({ ...novoAbastecimento, registrado_por_id: 999 }).success).toBe(false);
    expect(atualizarAbastecimentoSchema.safeParse({ litros: 30, registrado_por_id: 999 }).success).toBe(false);
  });
});