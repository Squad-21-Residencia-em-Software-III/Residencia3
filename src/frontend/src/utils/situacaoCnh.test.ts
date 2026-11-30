import { describe, expect, it } from 'vitest';
import type { IndicacaoCnh } from '../types/motorista';
import { apresentarCnh, motivoImpedimentoCnh } from './situacaoCnh';

// Dados sintéticos; o cálculo é do backend, aqui só a apresentação (SCRUM-309)
const indicacao = (parcial: Partial<IndicacaoCnh>): IndicacaoCnh => ({
  situacao: 'VALIDA',
  validade: '2030-01-01',
  dias_para_vencimento: 400,
  pendencias: [],
  referencia: '2026-11-28',
  fonte: 'CADASTRO',
  conferencia: 'NAO_REALIZADA',
  ...parcial,
});

describe('apresentarCnh', () => {
  it('tem rótulo e tom próprios para cada situação', () => {
    expect(apresentarCnh(indicacao({}))).toMatchObject({ rotulo: 'Válida', tom: 'success' });
    expect(apresentarCnh(indicacao({ situacao: 'VENCIDA', dias_para_vencimento: -3 }))).toMatchObject({ rotulo: 'Vencida', tom: 'danger' });
    expect(apresentarCnh(indicacao({ situacao: 'A_VENCER', dias_para_vencimento: 12 }))).toMatchObject({ rotulo: 'Vence em 12 dias', tom: 'warning' });
    expect(apresentarCnh(indicacao({ situacao: 'INCOMPLETA', pendencias: ['NUMERO', 'CATEGORIA'] }))).toMatchObject({
      rotulo: 'Cadastro incompleto',
      tom: 'info',
      detalhe: 'Revise número e categoria. A situação oficial não é inferida.',
    });
  });

  it('o dia da validade ainda vale ("Vence hoje") e explica o fim do dia', () => {
    const r = apresentarCnh(indicacao({ situacao: 'A_VENCER', dias_para_vencimento: 0 }));
    expect(r.rotulo).toBe('Vence hoje');
    expect(r.detalhe).toMatch(/fim do dia da validade/);
    expect(apresentarCnh(indicacao({ situacao: 'A_VENCER', dias_para_vencimento: 1 })).rotulo).toBe('Vence amanhã');
  });

  it('sem indicação do servidor não infere nada', () => {
    expect(apresentarCnh(undefined)).toMatchObject({ rotulo: 'Situação indisponível', tom: 'neutral' });
  });

  it('vencida com pendência mostra as duas coisas', () => {
    expect(apresentarCnh(indicacao({ situacao: 'VENCIDA', pendencias: ['VALIDADE'] })).detalhe).toMatch(/Revise também: validade/);
  });
});

describe('motivoImpedimentoCnh', () => {
  it('a validade vencida e o impedimento operacional explícito impedem a seleção', () => {
    expect(motivoImpedimentoCnh({ situacao_cnh: indicacao({ situacao: 'VENCIDA' }) })).toBe('CNH vencida');
    for (const situacao of ['VALIDA', 'A_VENCER', 'INCOMPLETA'] as const) {
      expect(motivoImpedimentoCnh({ situacao_cnh: indicacao({ situacao }) })).toBeNull();
    }
    expect(motivoImpedimentoCnh({ situacao_cnh: indicacao({ situacao: 'INCOMPLETA', impedido_por_validade: true }) })).toBe('CNH não cobre a data atual');
    expect(motivoImpedimentoCnh({ situacao_cnh: indicacao({ situacao: 'INCOMPLETA', impedido_por_validade: false }) })).toBeNull();
    expect(motivoImpedimentoCnh({})).toBeNull();
  });
});
