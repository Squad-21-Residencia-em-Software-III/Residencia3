import { describe, expect, it } from 'vitest';

import {
  correcaoExternaSvoSchema,
  pedidoCancelamentoExternoSvoSchema,
  cabecalhosAlteracaoExternaSvoSchema,
} from '../validators/solicitacaoSvoExternaSchemas';

const base = {
  protocolo: 'SVO-20261130-ABCDEFGH2345',
  credencial: 'A'.repeat(43),
  versao: 1,
};

describe('SCRUM-268 - Correção externa SVO', () => {
  it('aceita a correção de telefone', () => {
    expect(
      correcaoExternaSvoSchema.safeParse({
        ...base,
        telefone_solicitante: '(79) 99999-0000',
      }).success,
    ).toBe(true);
  });

  it('normaliza o e-mail informado', () => {
    const resultado = correcaoExternaSvoSchema.parse({
      ...base,
      email_solicitante: ' TESTE@EXAMPLE.COM ',
    });

    expect(resultado.email_solicitante).toBe(
      'teste@example.com',
    );
  });

  it('aceita a correção de localização', () => {
    expect(
      correcaoExternaSvoSchema.safeParse({
        ...base,
        local_ocorrencia: 'Rua Fictícia',
        numero_imovel: '123',
      }).success,
    ).toBe(true);
  });

  it('rejeita correção sem campos', () => {
    expect(
      correcaoExternaSvoSchema.safeParse(base).success,
    ).toBe(false);
  });

  it.each([
    'cpf_solicitante',
    'nome_falecido',
    'documento_falecido',
    'nome_solicitante',
    'destino',
    'status',
    'registrante_id',
    'motivo_recusa_publico',
    'cancelamento_status',
    'latitude_ocorrencia',
    'longitude_ocorrencia',
  ])('rejeita campo não autorizado: %s', (campo) => {
    expect(
      correcaoExternaSvoSchema.safeParse({
        ...base,
        telefone_solicitante: '(79) 99999-0000',
        [campo]: 'valor indevido',
      }).success,
    ).toBe(false);
  });

  it.each([0, -1, 1.5, '1', null, undefined])(
    'rejeita versão inválida: %s',
    (versao) => {
      expect(
        correcaoExternaSvoSchema.safeParse({
          ...base,
          versao,
          local_ocorrencia: 'Rua Fictícia',
        }).success,
      ).toBe(false);
    },
  );

  it('rejeita telefone inválido', () => {
    expect(
      correcaoExternaSvoSchema.safeParse({
        ...base,
        telefone_solicitante: 'abc',
      }).success,
    ).toBe(false);
  });

  it('rejeita e-mail inválido', () => {
    expect(
      correcaoExternaSvoSchema.safeParse({
        ...base,
        email_solicitante: 'email-invalido',
      }).success,
    ).toBe(false);
  });

  it.each(['', '   ', null])(
    'rejeita endereço vazio ou nulo: %s',
    (local_ocorrencia) => {
      expect(
        correcaoExternaSvoSchema.safeParse({
          ...base,
          local_ocorrencia,
        }).success,
      ).toBe(false);
    },
  );

  it('aceita imóvel sem número', () => {
    expect(
      correcaoExternaSvoSchema.safeParse({
        ...base,
        sem_numero_imovel: true,
      }).success,
    ).toBe(true);
  });

  it('rejeita número junto da marcação sem número', () => {
    expect(
      correcaoExternaSvoSchema.safeParse({
        ...base,
        numero_imovel: '123',
        sem_numero_imovel: true,
      }).success,
    ).toBe(false);
  });

  it('rejeita imóvel numerado sem informar número', () => {
    expect(
      correcaoExternaSvoSchema.safeParse({
        ...base,
        sem_numero_imovel: false,
      }).success,
    ).toBe(false);
  });
});

describe('SCRUM-268 QA - remoção explícita de campos opcionais', () => {
  it.each(['complemento_ocorrencia', 'ponto_referencia'] as const)('aceita null e preserva a distinção de omissão: %s', campo => {
    expect(correcaoExternaSvoSchema.parse({ ...base, [campo]: null })[campo]).toBeNull();
    expect(correcaoExternaSvoSchema.parse({ ...base, numero_imovel: '42' })[campo]).toBeUndefined();
    expect(correcaoExternaSvoSchema.safeParse({ ...base, [campo]: '   ' }).success).toBe(false);
  });
  it.each(['telefone_solicitante', 'email_solicitante', 'local_ocorrencia', 'numero_imovel', 'sem_numero_imovel'])('rejeita null em %s', campo => {
    expect(correcaoExternaSvoSchema.safeParse({ ...base, [campo]: null }).success).toBe(false);
  });
});

describe('SCRUM-268 - Pedido de cancelamento externo', () => {
  it('aceita motivo válido', () => {
    expect(
      pedidoCancelamentoExternoSvoSchema.safeParse({
        ...base,
        motivo: 'Atendimento não é mais necessário.',
      }).success,
    ).toBe(true);
  });

  it.each(['', 'abc', 'a'.repeat(501)])(
    'rejeita motivo inválido',
    (motivo) => {
      expect(
        pedidoCancelamentoExternoSvoSchema.safeParse({
          ...base,
          motivo,
        }).success,
      ).toBe(false);
    },
  );

  it('não permite ao cidadão decidir o cancelamento', () => {
    expect(
      pedidoCancelamentoExternoSvoSchema.safeParse({
        ...base,
        motivo: 'Cancelamento solicitado',
        cancelamento_status: 'ACEITO',
      }).success,
    ).toBe(false);
  });
});

describe('SCRUM-268 - Cabeçalho de idempotência', () => {
  it('aceita chave válida', () => {
    expect(
      cabecalhosAlteracaoExternaSvoSchema.safeParse({
        'idempotency-key': 'teste-scrum268-001',
      }).success,
    ).toBe(true);
  });

  it('rejeita ausência da chave', () => {
    expect(
      cabecalhosAlteracaoExternaSvoSchema.safeParse({}).success,
    ).toBe(false);
  });

  it('rejeita chave inválida', () => {
    expect(
      cabecalhosAlteracaoExternaSvoSchema.safeParse({
        'idempotency-key': 'abc',
      }).success,
    ).toBe(false);
  });
});