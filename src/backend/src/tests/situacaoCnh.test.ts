import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Relógio fixo: todos os cenários usam instantes explícitos em UTC (SCRUM-309).
vi.mock('../models/documentoModel', () => ({ documentoModel: { listarVencimentos: vi.fn().mockResolvedValue([]) } }));
vi.mock('../config/conferenciaCnh', () => ({ configConferenciaCnh: { ativa: false } }));
vi.mock('../models/motoristaModel', () => ({ motoristaModel: { listar: vi.fn() } }));

import { hojeCivil, sqlCategoriaCnhAprovada, sqlNumeroCnhEstrutural } from '../constants/cnh';
import {
  cnhCobreAte,
  dataCivilDoBanco,
  DIAS_AVISO_CNH,
  diasEntreDatasCivis,
  indicarCnh,
  mensagemCnhVencidaNoPeriodo,
} from '../constants/situacaoCnh';
import { documentoModel } from '../models/documentoModel';
import { motoristaModel } from '../models/motoristaModel';
import { ultimoDiaDaSolicitacao } from '../services/disponibilidadeService';
import { documentoService } from '../services/documentoService';
import { motoristaService } from '../services/motoristaService';

const completo = (validade: string | null) => ({ numero_estrutural: true, categoria_cnh: 'B', validade_cnh: validade });

describe('dia civil em Brasília (virada)', () => {
  it('23:59:59 em Brasília ainda é o dia anterior; 00:00 já é o dia seguinte', () => {
    expect(hojeCivil(new Date('2026-11-29T02:59:59.999Z'))).toBe('2026-11-28');
    expect(hojeCivil(new Date('2026-11-29T03:00:00.000Z'))).toBe('2026-11-29');
  });

  it('virada de ano', () => {
    expect(hojeCivil(new Date('2027-01-01T02:59:59Z'))).toBe('2026-12-31');
    expect(hojeCivil(new Date('2027-01-01T03:00:00Z'))).toBe('2027-01-01');
  });

  it('diferença em dias civis atravessa mês, ano e 29/02', () => {
    expect(diasEntreDatasCivis('2026-11-28', '2026-11-28')).toBe(0);
    expect(diasEntreDatasCivis('2026-11-28', '2026-12-28')).toBe(30);
    expect(diasEntreDatasCivis('2026-12-31', '2027-01-01')).toBe(1);
    expect(diasEntreDatasCivis('2028-02-28', '2028-03-01')).toBe(2);
    expect(diasEntreDatasCivis('2026-11-28', '2026-11-27')).toBe(-1);
  });
});

describe('indicarCnh', () => {
  const hoje = '2026-11-28';

  it('vale no próprio dia da validade (inclusive) e vence no dia seguinte', () => {
    expect(indicarCnh(completo('2026-11-28'), hoje)).toMatchObject({ situacao: 'A_VENCER', dias_para_vencimento: 0 });
    expect(indicarCnh(completo('2026-11-27'), hoje)).toMatchObject({ situacao: 'VENCIDA', dias_para_vencimento: -1 });
  });

  it('a mesma validade muda de situação na virada do dia em Brasília', () => {
    const antes = hojeCivil(new Date('2026-11-29T02:59:59Z'));
    const depois = hojeCivil(new Date('2026-11-29T03:00:00Z'));
    expect(indicarCnh(completo('2026-11-28'), antes).situacao).toBe('A_VENCER');
    expect(indicarCnh(completo('2026-11-28'), depois).situacao).toBe('VENCIDA');
  });

  it(`janela do aviso atual: até ${DIAS_AVISO_CNH} dias inclusive`, () => {
    expect(indicarCnh(completo('2026-12-28'), hoje)).toMatchObject({ situacao: 'A_VENCER', dias_para_vencimento: 30 });
    expect(indicarCnh(completo('2026-12-29'), hoje)).toMatchObject({ situacao: 'VALIDA', dias_para_vencimento: 31 });
  });

  it('dado incompleto não vira condição oficial', () => {
    const semNumero = indicarCnh({ numero_estrutural: false, categoria_cnh: 'B', validade_cnh: '2030-01-01' }, hoje);
    expect(semNumero).toMatchObject({ situacao: 'INCOMPLETA', pendencias: ['NUMERO'] });

    const categoria = indicarCnh({ numero_estrutural: true, categoria_cnh: 'ACC', validade_cnh: '2030-01-01' }, hoje);
    expect(categoria).toMatchObject({ situacao: 'INCOMPLETA', pendencias: ['CATEGORIA'] });

    const semValidade = indicarCnh(completo(null), hoje);
    expect(semValidade).toMatchObject({ situacao: 'INCOMPLETA', validade: null, dias_para_vencimento: null, pendencias: ['VALIDADE'] });

    const impossivel = indicarCnh(completo('2027-02-30'), hoje);
    expect(impossivel).toMatchObject({ situacao: 'INCOMPLETA', validade: null });

    const foraDoLimite = indicarCnh(completo('2150-01-01'), hoje);
    expect(foraDoLimite).toMatchObject({ situacao: 'INCOMPLETA', pendencias: ['VALIDADE'] });
  });

  it('vencida tem precedência sobre pendência de número e categoria', () => {
    const r = indicarCnh({ numero_estrutural: false, categoria_cnh: 'X', validade_cnh: '2020-01-01' }, hoje);
    expect(r.situacao).toBe('VENCIDA');
    expect(r.pendencias).toEqual(['NUMERO', 'CATEGORIA']);
  });

  it('validade fora dos limites do cadastro é revisão (incompleta), sem inferir vencimento', () => {
    // Mesmo critério de REVISAO_CADASTRAL em /documentos/vencimentos (SCRUM-308)
    const r = indicarCnh(completo('1999-01-01'), hoje);
    expect(r).toMatchObject({ situacao: 'INCOMPLETA', validade: null, dias_para_vencimento: null, pendencias: ['VALIDADE'] });
  });

  it('distingue validade antiga, cadastro incompleto e o último dia inclusivo', () => {
    expect(indicarCnh(completo('1999-12-31'), hoje)).toMatchObject({ situacao: 'INCOMPLETA', impedido_por_validade: true });
    expect(indicarCnh({ ...completo('2030-01-01'), numero_estrutural: false }, hoje)).toMatchObject({ situacao: 'INCOMPLETA', impedido_por_validade: false });
    expect(indicarCnh(completo(hoje), hoje).impedido_por_validade).toBe(false);
    expect(indicarCnh(completo(null), hoje).impedido_por_validade).toBe(true);
    for (const validade of ['infinity', '-infinity']) {
      expect(indicarCnh(completo(validade), hoje)).toMatchObject({
        situacao: 'INCOMPLETA', impedido_por_validade: true, validade: null,
        dias_para_vencimento: null, pendencias: ['VALIDADE'],
      });
    }
    expect(indicarCnh(completo('2100-01-01'), hoje)).toMatchObject({ situacao: 'INCOMPLETA', impedido_por_validade: false });
  });

  it('declara a fonte e que não houve conferência oficial', () => {
    expect(indicarCnh(completo('2030-01-01'), hoje)).toMatchObject({
      fonte: 'CADASTRO',
      conferencia: 'NAO_REALIZADA',
      referencia: hoje,
    });
  });
});

describe('contrato de validade no período (fim previsto)', () => {
  it('a viagem pode terminar no dia da validade, até 23:59 em Brasília', () => {
    const ultimo = ultimoDiaDaSolicitacao({
      data_saida_desejada: '2026-11-30T08:00:00-03:00',
      data_chegada_desejada: '2026-11-30T23:59:00-03:00',
    });
    expect(ultimo).toBe('2026-11-30');
    expect(cnhCobreAte('2026-11-30', ultimo)).toBe(true);
  });

  it('fim previsto que atravessa a meia-noite exige validade no dia seguinte', () => {
    const ultimo = ultimoDiaDaSolicitacao({
      data_saida_desejada: '2026-11-30T20:00:00-03:00',
      data_chegada_desejada: '2026-12-01T00:30:00-03:00',
    });
    expect(ultimo).toBe('2026-12-01');
    expect(cnhCobreAte('2026-11-30', ultimo)).toBe(false);
    expect(cnhCobreAte('2026-12-01', ultimo)).toBe(true);
  });

  it('o dia é o de Brasília, não o do UTC', () => {
    // 2026-12-01T01:00Z é 22:00 de 30/11 em Brasília
    expect(ultimoDiaDaSolicitacao({ data_saida_desejada: '2026-12-01T01:00:00Z' })).toBe('2026-11-30');
  });

  it('data anterior e futura', () => {
    expect(cnhCobreAte('2026-11-29', '2026-11-30')).toBe(false);
    expect(cnhCobreAte('2027-01-01', '2026-11-30')).toBe(true);
    expect(cnhCobreAte('2100-01-01', '2026-11-30')).toBe(true);
    expect(cnhCobreAte('infinity', '2026-11-30')).toBe(false);
    expect(cnhCobreAte('-infinity', '2026-11-30')).toBe(false);
  });

  it('a mensagem explica o motivo com as duas datas', () => {
    expect(mensagemCnhVencidaNoPeriodo('2026-11-30', '2026-12-01')).toBe(
      'A CNH do motorista vale até 30/11/2026, antes do fim previsto (01/12/2026).'
    );
  });
});

describe('dataCivilDoBanco', () => {
  it('usa os componentes locais do Date do driver pg (meia-noite no fuso do processo)', () => {
    expect(dataCivilDoBanco(new Date(2026, 10, 30))).toBe('2026-11-30');
    expect(dataCivilDoBanco('2026-11-30')).toBe('2026-11-30');
    expect(dataCivilDoBanco(null)).toBeNull();
    for (const valor of ['infinity', '-infinity', Infinity, -Infinity]) {
      expect(dataCivilDoBanco(valor)).toBeNull();
    }
    expect(dataCivilDoBanco(new Date('x'))).toBeNull();
  });
});

describe('SQL espelhado', () => {
  it('estrutura do número e categoria aprovada', () => {
    expect(sqlNumeroCnhEstrutural('m.numero_cnh')).toContain("~ '^[0-9]{11}$'");
    expect(sqlNumeroCnhEstrutural('m.numero_cnh')).toContain("!~ '^([0-9])\\1+$'");
    expect(sqlCategoriaCnhAprovada()).toBe("(categoria_cnh IN ('A', 'B', 'C', 'D', 'E', 'AB', 'AC', 'AD', 'AE'))");
  });
});

describe('serviços com relógio fixo', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('vencimentos usam o dia de Brasília, não CURRENT_DATE', async () => {
    vi.setSystemTime(new Date('2026-11-29T02:30:00Z')); // 23:30 de 28/11 em Brasília
    await documentoService.listarVencimentos(['ADMINISTRATIVA', 'SVO'], {});
    expect(documentoModel.listarVencimentos).toHaveBeenCalledWith(expect.objectContaining({ hoje: '2026-11-28' }), undefined);
  });

  it('a lista de motoristas traz a situação calculada no backend e não expõe a checagem bruta', async () => {
    vi.setSystemTime(new Date('2026-11-29T03:00:00Z')); // 00:00 de 29/11 em Brasília
    vi.mocked(motoristaModel.listar).mockResolvedValueOnce([
      {
        id: 1, usuario_id: 5, nome: 'Sintético', cnh_final: '7890', categoria_cnh: 'B',
        validade_cnh: '2026-11-28', tipo_motorista: 'FROTA', status: 'DISPONIVEL', numero_estrutural: true, revisao_cnh: 1,
      },
    ]);

    const [item] = await motoristaService.listar({}, { id: 2, perfil: 'GESTOR_FROTA' });

    expect(item.situacao_cnh).toMatchObject({ situacao: 'VENCIDA', referencia: '2026-11-29', dias_para_vencimento: -1 });
    expect(item).not.toHaveProperty('numero_estrutural');
    expect(item).not.toHaveProperty('numero_cnh');
  });
});
