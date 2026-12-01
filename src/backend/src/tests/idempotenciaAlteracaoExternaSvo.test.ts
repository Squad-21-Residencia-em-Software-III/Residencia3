import { describe, expect, it } from 'vitest';

import {
  calcularDigestsAlteracaoExterna,
  digestsAlteracaoConferem,
} from '../services/idempotenciaAlteracaoExternaSvo';

const base = {
  solicitacaoId: 1,
  chaveIdempotencia: 'teste-scrum268-001',
  tipo: 'CORRECAO' as const,

  dados: {
    protocolo: 'SVO-20261130-ABCDEFGH2345',
    credencial: 'A'.repeat(43),
    versao: 1,
    telefone_solicitante: '(79) 99999-0000',
    email_solicitante: 'teste@example.com',
  },
};

describe('SCRUM-268 - Idempotência das alterações externas', () => {
  it('gera digests SHA-256 válidos', () => {
    const resultado =
      calcularDigestsAlteracaoExterna(base);

    expect(resultado.chaveDigest).toMatch(
      /^[0-9a-f]{64}$/,
    );

    expect(resultado.payloadDigest).toMatch(
      /^[0-9a-f]{64}$/,
    );
  });

  it('gera os mesmos digests para a mesma tentativa', () => {
    expect(
      calcularDigestsAlteracaoExterna(base),
    ).toEqual(
      calcularDigestsAlteracaoExterna(base),
    );
  });

  it('independe da ordem dos campos', () => {
    const invertido = {
      ...base,
      dados: {
        email_solicitante: base.dados.email_solicitante,
        telefone_solicitante: base.dados.telefone_solicitante,
        versao: base.dados.versao,
        credencial: base.dados.credencial,
        protocolo: base.dados.protocolo,
      },
    };

    expect(
      calcularDigestsAlteracaoExterna(invertido),
    ).toEqual(
      calcularDigestsAlteracaoExterna(base),
    );
  });

  it('detecta conteúdo diferente com a mesma chave', () => {
    const original =
      calcularDigestsAlteracaoExterna(base);

    const alterado =
      calcularDigestsAlteracaoExterna({
        ...base,
        dados: {
          ...base.dados,
          telefone_solicitante: '(79) 98888-0000',
        },
      });

    expect(alterado.chaveDigest).toBe(
      original.chaveDigest,
    );

    expect(alterado.payloadDigest).not.toBe(
      original.payloadDigest,
    );
  });

  it('detecta alteração da versão', () => {
    const original =
      calcularDigestsAlteracaoExterna(base);

    const alterado =
      calcularDigestsAlteracaoExterna({
        ...base,
        dados: {
          ...base.dados,
          versao: 2,
        },
      });

    expect(alterado.chaveDigest).toBe(
      original.chaveDigest,
    );

    expect(alterado.payloadDigest).not.toBe(
      original.payloadDigest,
    );
  });

  it('distingue correção de pedido de cancelamento', () => {
    const original =
      calcularDigestsAlteracaoExterna(base);

    const cancelamento =
      calcularDigestsAlteracaoExterna({
        solicitacaoId: base.solicitacaoId,
        chaveIdempotencia: base.chaveIdempotencia,
        tipo: 'PEDIDO_CANCELAMENTO',
        dados: {
          protocolo: base.dados.protocolo,
          credencial: base.dados.credencial,
          versao: base.dados.versao,
          motivo: 'Atendimento não necessário.',
        },
      });

    expect(cancelamento.chaveDigest).toBe(
      original.chaveDigest,
    );

    expect(cancelamento.payloadDigest).not.toBe(
      original.payloadDigest,
    );
  });

  it('isola as tentativas entre solicitações', () => {
    expect(
      calcularDigestsAlteracaoExterna({
        ...base,
        solicitacaoId: 2,
      }).chaveDigest,
    ).not.toBe(
      calcularDigestsAlteracaoExterna(base).chaveDigest,
    );
  });

  it('isola tentativas com credenciais diferentes', () => {
    const original =
      calcularDigestsAlteracaoExterna(base);

    const outro =
      calcularDigestsAlteracaoExterna({
        ...base,
        dados: {
          ...base.dados,
          credencial: 'B'.repeat(43),
        },
      });

    expect(outro.chaveDigest).not.toBe(
      original.chaveDigest,
    );

    expect(outro.payloadDigest).not.toBe(
      original.payloadDigest,
    );
  });

  it('distingue chaves de idempotência diferentes', () => {
    expect(
      calcularDigestsAlteracaoExterna({
        ...base,
        chaveIdempotencia: 'teste-scrum268-002',
      }).chaveDigest,
    ).not.toBe(
      calcularDigestsAlteracaoExterna(base).chaveDigest,
    );
  });

  it('compara digests iguais', () => {
    const digest = 'a'.repeat(64);

    expect(
      digestsAlteracaoConferem(digest, digest),
    ).toBe(true);
  });

  it('rejeita digests diferentes', () => {
    expect(
      digestsAlteracaoConferem(
        'a'.repeat(64),
        'b'.repeat(64),
      ),
    ).toBe(false);
  });

  it('rejeita digests malformados', () => {
    expect(
      digestsAlteracaoConferem('abc', 'abc'),
    ).toBe(false);
  });
});