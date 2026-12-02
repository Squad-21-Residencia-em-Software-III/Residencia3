import { describe, expect, it } from 'vitest';
import type { CandidatoMotorista, SugestaoMotoristas } from '../../types/multa';
import { ESCOLHA_INICIAL, resolverDecisao, type EscolhaCondutor } from './decisaoCondutor';

const candidato = (extra: Partial<CandidatoMotorista> = {}): CandidatoMotorista => ({
  motorista_id: 10,
  motorista_nome: 'Ana Souza',
  confianca: 'JANELA_COMPLETA',
  no_limite_da_janela: false,
  origem: 'VIAGEM_ADMINISTRATIVA',
  janela: { inicio: '2026-11-15T10:00:00.000Z', fim: '2026-11-15T12:00:00.000Z' },
  evidencias: [{ origem: 'VIAGEM_ADMINISTRATIVA', registro_id: 50, confianca: 'JANELA_COMPLETA',
    no_limite_da_janela: false, janela: { inicio: '2026-11-15T10:00:00.000Z', fim: '2026-11-15T12:00:00.000Z' },
    justificativa: 'Viagem administrativa #50' }],
  justificativa: 'Viagem administrativa #50',
  ...extra,
});

const sugestao = (candidatos: CandidatoMotorista[]): SugestaoMotoristas => ({
  veiculo_id: 1,
  modo: 'ADMINISTRATIVA',
  instante_consultado: '2026-11-15T11:00:00.000Z',
  fuso: 'America/Sao_Paulo',
  candidatos,
  avisos: [],
  decisao_humana_obrigatoria: true,
});

const escolha = (extra: Partial<EscolhaCondutor>): EscolhaCondutor => ({ ...ESCOLHA_INICIAL, ...extra });

describe('resolverDecisao (BL25/RN17)', () => {
  it('sem escolha não há decisão a registrar', () => {
    expect(resolverDecisao(ESCOLHA_INICIAL, sugestao([candidato()]), null)).toEqual({
      decisao: null,
      erro: null,
    });
  });

  it('candidato único continua exigindo confirmação explícita', () => {
    const e = escolha({ modo: 'candidato', candidatoMotoristaId: 10 });

    const pendente = resolverDecisao(e, sugestao([candidato()]), null);
    expect(pendente.erro).toContain('Confirme');
    expect(pendente.decisao).toMatchObject({ tipo: 'VINCULO', motorista_id: 10, evidencia_id: 50 });

    const pronta = resolverDecisao({ ...e, confirmado: true }, sugestao([candidato()]), null);
    expect(pronta.erro).toBeNull();
    expect(pronta.decisao).toMatchObject({
      origem_evidencia: 'VIAGEM_ADMINISTRATIVA',
      motivo: null,
      exigeMotivo: false,
    });
  });

  it('exige motivo quando a janela é incompleta', () => {
    const e = escolha({ modo: 'candidato', candidatoMotoristaId: 10, confirmado: true });
    const incompleto = sugestao([candidato({ confianca: 'JANELA_INCOMPLETA', evidencias: [{
      origem: 'VIAGEM_ADMINISTRATIVA', registro_id: 50, confianca: 'JANELA_INCOMPLETA', no_limite_da_janela: false,
      janela: { inicio: '2026-11-15T10:00:00.000Z', fim: null }, justificativa: 'Sem encerramento registrado',
    }] })]);

    expect(resolverDecisao(e, incompleto, null).erro).toContain('motivo');
    expect(resolverDecisao({ ...e, motivo: '  Confirmado por telefone ' }, incompleto, null)).toMatchObject({
      erro: null,
      decisao: { motivo: 'Confirmado por telefone' },
    });
  });

  it('correção de um vínculo existente exige motivo', () => {
    const e = escolha({ modo: 'candidato', candidatoMotoristaId: 10, confirmado: true });

    const resolucao = resolverDecisao(e, sugestao([candidato()]), 20);

    expect(resolucao.decisao?.tipo).toBe('CORRECAO');
    expect(resolucao.erro).toContain('motivo');
  });

  it('decisão manual exige motorista, motivo e confirmação e não leva evidência', () => {
    expect(resolverDecisao(escolha({ modo: 'manual' }), null, null).erro).toContain('Selecione');

    const e = escolha({ modo: 'manual', motoristaManualId: '30', confirmado: true });
    expect(resolverDecisao(e, null, null).erro).toContain('motivo');

    expect(resolverDecisao({ ...e, motivo: 'Informado pelo órgão' }, null, null)).toMatchObject({
      erro: null,
      decisao: { origem_evidencia: 'MANUAL', evidencia_id: null, motorista_id: 30, tipo: 'VINCULO' },
    });
  });

  it('manter sem vínculo ou remover é sempre manual e justificado', () => {
    const e = escolha({ modo: 'sem_vinculo', motivo: 'Condutor não identificado', confirmado: true });

    expect(resolverDecisao(e, null, null).decisao).toMatchObject({
      tipo: 'SEM_VINCULO',
      motorista_id: null,
      origem_evidencia: 'MANUAL',
    });
    expect(resolverDecisao(e, null, 10).decisao).toMatchObject({ tipo: 'REMOCAO', motorista_id: null });
    expect(resolverDecisao({ ...e, motivo: '' }, null, 10).erro).toContain('motivo');
  });

  it('escolher quem já está vinculado não gera decisão', () => {
    const e = escolha({ modo: 'candidato', candidatoMotoristaId: 10, confirmado: true });

    expect(resolverDecisao(e, sugestao([candidato()]), 10)).toEqual({ decisao: null, erro: null });
    expect(
      resolverDecisao(escolha({ modo: 'manual', motoristaManualId: '10' }), null, 10).erro,
    ).toContain('já está vinculado');
  });

  it('pede nova seleção quando a sugestão mudou e o candidato sumiu', () => {
    const e = escolha({ modo: 'candidato', candidatoMotoristaId: 10, confirmado: true });

    expect(resolverDecisao(e, sugestao([]), null).erro).toContain('sugestão mudou');
    expect(resolverDecisao(e, null, null).erro).toContain('sugestão mudou');
  });

  it('limita o tamanho do motivo', () => {
    const e = escolha({ modo: 'manual', motoristaManualId: '30', confirmado: true, motivo: 'x'.repeat(501) });

    expect(resolverDecisao(e, null, null).erro).toContain('500');
  });
});
