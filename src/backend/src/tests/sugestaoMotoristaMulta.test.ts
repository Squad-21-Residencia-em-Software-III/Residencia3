import { describe, expect, it } from 'vitest';
import {
  classificarInstante,
  formatarInstanteCivil,
  JANELA_ABERTA_MAXIMA_HORAS,
  montarSugestao,
  type JanelaRealizada,
} from '../services/sugestaoMotoristaMulta';

// 15/11/2026 11:00Z = 08:00 em America/Sao_Paulo (UTC-3)
const INFRACAO = new Date('2026-11-15T11:00:00Z');

function janela(sobrescrita: Partial<JanelaRealizada> = {}): JanelaRealizada {
  return {
    origem: 'VIAGEM_ADMINISTRATIVA',
    registro_id: 1,
    motorista_id: 10,
    motorista_nome: 'Ana Souza',
    status: 'CONCLUIDA',
    inicio: new Date('2026-11-15T10:00:00Z'),
    fim: new Date('2026-11-15T12:00:00Z'),
    ...sobrescrita,
  };
}

const codigos = (avisos: { codigo: string }[]) => avisos.map((a) => a.codigo);

describe('montarSugestao (BL25/RN17)', () => {
  it('candidato único: sugere com justificativa, janela e origem, e avisa que exige confirmação', () => {
    const { candidatos, avisos } = montarSugestao([janela()], INFRACAO);

    expect(candidatos).toHaveLength(1);
    expect(candidatos[0]).toMatchObject({
      motorista_id: 10,
      motorista_nome: 'Ana Souza',
      confianca: 'JANELA_COMPLETA',
      no_limite_da_janela: false,
      origem: 'VIAGEM_ADMINISTRATIVA',
      evidencias: [{ origem: 'VIAGEM_ADMINISTRATIVA', registro_id: 1 }],
      janela: { inicio: '2026-11-15T10:00:00.000Z', fim: '2026-11-15T12:00:00.000Z' },
    });
    expect(candidatos[0].justificativa).toContain('Viagem administrativa #1');
    expect(candidatos[0].justificativa).toContain('15/11/2026 07:00');
    expect(candidatos[0].justificativa).toContain('15/11/2026 09:00');
    expect(codigos(avisos)).toEqual(['CANDIDATO_UNICO']);
    expect(avisos[0].mensagem).toContain('confirmação explícita');
  });

  it('preserva microssegundos nas janelas de evidência', () => {
    const inicio = '2026-11-15T10:00:00.123456Z';
    const fim = '2026-11-15T12:00:00.654321Z';
    const candidato = montarSugestao([janela({ inicio_exato: inicio, fim_exato: fim })], INFRACAO).candidatos[0];
    expect(candidato.janela).toEqual({ inicio, fim });
    expect(candidato.evidencias[0].janela).toEqual({ inicio, fim });
  });

  it('múltiplos candidatos: lista todos e sinaliza a sobreposição sem escolher', () => {
    const { candidatos, avisos } = montarSugestao(
      [
        janela({ registro_id: 2, motorista_id: 20, motorista_nome: 'Bruno' }),
        janela({ registro_id: 1, motorista_id: 10 }),
      ],
      INFRACAO
    );

    expect(candidatos.map((c) => c.motorista_id)).toEqual([10, 20]);
    expect(codigos(avisos)).toEqual(['MULTIPLOS_CANDIDATOS']);
  });

  it('nenhum candidato: mensagem adequada, sem inventar motorista', () => {
    const { candidatos, avisos } = montarSugestao([], INFRACAO);

    expect(candidatos).toEqual([]);
    expect(codigos(avisos)).toEqual(['NENHUM_CANDIDATO']);
    expect(avisos[0].mensagem).toContain('manualmente');
  });

  it('período incompleto: candidato fica como ambíguo e exige análise', () => {
    const { candidatos, avisos } = montarSugestao(
      [janela({ fim: null, status: 'EM_ANDAMENTO' })],
      INFRACAO
    );

    expect(candidatos[0].confianca).toBe('JANELA_INCOMPLETA');
    expect(candidatos[0].janela.fim).toBeNull();
    expect(candidatos[0].justificativa).toContain('sem horário de encerramento');
    expect(codigos(avisos)).toEqual(['CANDIDATO_UNICO', 'JANELA_INCOMPLETA']);
  });

  it('janela sem encerramento só vale até o prazo máximo após a saída', () => {
    const saida = new Date(INFRACAO.getTime() - JANELA_ABERTA_MAXIMA_HORAS * 3_600_000);
    const dentro = montarSugestao([janela({ inicio: saida, fim: null })], INFRACAO);
    const fora = montarSugestao(
      [janela({ inicio: new Date(saida.getTime() - 1), fim: null })],
      INFRACAO
    );

    expect(dentro.candidatos).toHaveLength(1);
    expect(fora.candidatos).toHaveLength(0);
  });

  describe('limites da janela (inclusivos)', () => {
    it('infração exatamente na saída é candidata e marcada no limite', () => {
      const { candidatos } = montarSugestao([janela({ inicio: INFRACAO })], INFRACAO);

      expect(candidatos).toHaveLength(1);
      expect(candidatos[0].no_limite_da_janela).toBe(true);
      expect(candidatos[0].justificativa).toContain('limite da janela');
    });

    it('infração exatamente na chegada é candidata e marcada no limite', () => {
      const { candidatos } = montarSugestao([janela({ fim: INFRACAO })], INFRACAO);

      expect(candidatos).toHaveLength(1);
      expect(candidatos[0].no_limite_da_janela).toBe(true);
    });

    it('um instante antes da saída ou depois da chegada não é candidato', () => {
      const antes = montarSugestao([janela({ inicio: new Date(INFRACAO.getTime() + 1) })], INFRACAO);
      const depois = montarSugestao(
        [janela({ fim: new Date(INFRACAO.getTime() - 1) })],
        INFRACAO
      );

      expect(antes.candidatos).toHaveLength(0);
      expect(depois.candidatos).toHaveLength(0);
    });
  });

  it('somente planejamento: não vira candidato e apenas sinaliza insuficiência', () => {
    const { candidatos, avisos } = montarSugestao([], INFRACAO, 2);

    expect(candidatos).toEqual([]);
    expect(codigos(avisos)).toEqual(['NENHUM_CANDIDATO', 'SOMENTE_PLANEJAMENTO']);
    expect(avisos[1].mensagem).toContain('2 registro(s)');
    expect(avisos[1].mensagem).toContain('não comprova');
  });

  it('o mesmo motorista com várias ordens do mesmo deslocamento não é ambiguidade', () => {
    const { candidatos, avisos } = montarSugestao(
      [
        janela({ origem: 'ORDEM_SVO', registro_id: 7 }),
        janela({ origem: 'ORDEM_SVO', registro_id: 5 }),
      ],
      INFRACAO
    );

    expect(candidatos).toHaveLength(1);
    expect(candidatos[0].evidencias.map((e) => e.registro_id)).toEqual([5, 7]);
    expect(codigos(avisos)).toEqual(['CANDIDATO_UNICO']);
  });

  it('prefere a janela completa quando o mesmo motorista também tem uma sem encerramento', () => {
    const { candidatos } = montarSugestao(
      [janela({ registro_id: 3, fim: null }), janela({ registro_id: 4 })],
      INFRACAO
    );

    expect(candidatos).toHaveLength(1);
    expect(candidatos[0].confianca).toBe('JANELA_COMPLETA');
    expect(candidatos[0].evidencias.map((e) => e.registro_id)).toEqual([4, 3]);
  });

  it('ordena candidatos completos antes dos incompletos', () => {
    const { candidatos } = montarSugestao(
      [
        janela({ registro_id: 1, motorista_id: 5, fim: null }),
        janela({ registro_id: 2, motorista_id: 9 }),
      ],
      INFRACAO
    );

    expect(candidatos.map((c) => c.motorista_id)).toEqual([9, 5]);
  });

  it('não expõe campos além do necessário para a decisão', () => {
    const { candidatos } = montarSugestao([janela()], INFRACAO);

    expect(Object.keys(candidatos[0]).sort()).toEqual(
      [
        'confianca',
        'evidencias',
        'janela',
        'justificativa',
        'motorista_id',
        'motorista_nome',
        'no_limite_da_janela',
        'origem',
      ].sort()
    );
  });
});

describe('classificarInstante', () => {
  it('sem fuso é horário civil; com Z ou offset é absoluto', () => {
    expect(classificarInstante('2026-11-15T08:00')).toBe('CIVIL');
    expect(classificarInstante('2026-11-15 08:00:30')).toBe('CIVIL');
    expect(classificarInstante('2026-11-15T11:00:00Z')).toBe('ABSOLUTO');
    expect(classificarInstante('2026-11-15T08:00:00-03:00')).toBe('ABSOLUTO');
  });

  it('rejeita formato e calendário inválidos', () => {
    expect(classificarInstante('15/11/2026 08:00')).toBeNull();
    expect(classificarInstante('2026-02-31T08:00')).toBeNull();
    expect(classificarInstante('2026-11-15T24:00')).toBeNull();
    expect(classificarInstante('2026-11-15')).toBeNull();
    expect(classificarInstante("2026-11-15T08:00'; DROP TABLE multas;--")).toBeNull();
  });
});

describe('formatarInstanteCivil', () => {
  it('apresenta no fuso America/Sao_Paulo', () => {
    expect(formatarInstanteCivil(new Date('2026-11-15T11:00:00Z'))).toBe('15/11/2026 08:00');
    expect(formatarInstanteCivil(new Date('2026-11-16T02:30:00Z'))).toBe('15/11/2026 23:30');
  });
});
