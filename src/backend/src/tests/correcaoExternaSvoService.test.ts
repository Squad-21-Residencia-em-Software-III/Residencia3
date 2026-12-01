import { describe, expect, it } from 'vitest';

import {
  prepararAlteracoesCorrecao,
} from '../services/correcaoExternaSvoService';

const atuais = {
  telefone_solicitante: '(79) 99999-0000',
  email_solicitante: 'teste@example.com',
  local_ocorrencia: 'Rua Fictícia',
  numero_imovel: '123',
  sem_numero_imovel: false,
  complemento_ocorrencia: null,
  ponto_referencia: null,
};

const base = {
  protocolo: 'SVO-20261130-ABCDEFGH2345',
  credencial: 'A'.repeat(43),
  versao: 1,
};

describe('SCRUM-268 - Preparação das correções externas', () => {
  it('altera apenas o telefone informado', () => {
    expect(
      prepararAlteracoesCorrecao(atuais, {
        ...base,
        telefone_solicitante: '(79) 98888-0000',
      }),
    ).toEqual({
      telefone_solicitante: '(79) 98888-0000',
    });
  });

  it('preserva os campos omitidos', () => {
    expect(
      prepararAlteracoesCorrecao(atuais, {
        ...base,
        email_solicitante: 'novo@example.com',
      }),
    ).toEqual({
      email_solicitante: 'novo@example.com',
    });
  });

  it('não registra valores idênticos como alterações', () => {
    expect(
      prepararAlteracoesCorrecao(atuais, {
        ...base,
        telefone_solicitante: atuais.telefone_solicitante,
      }),
    ).toEqual({});
  });

  it('remove o número anterior ao marcar imóvel sem número', () => {
    expect(
      prepararAlteracoesCorrecao(atuais, {
        ...base,
        sem_numero_imovel: true,
      }),
    ).toEqual({
      numero_imovel: null,
      sem_numero_imovel: true,
    });
  });

  it('desmarca imóvel sem número ao informar um número', () => {
    expect(
      prepararAlteracoesCorrecao(
        {
          ...atuais,
          numero_imovel: null,
          sem_numero_imovel: true,
        },
        {
          ...base,
          numero_imovel: '456',
        },
      ),
    ).toEqual({
      numero_imovel: '456',
      sem_numero_imovel: false,
    });
  });

  it('permite alterações simultâneas de contato e localização', () => {
    expect(
      prepararAlteracoesCorrecao(atuais, {
        ...base,
        local_ocorrencia: 'Outra Rua',
        email_solicitante: 'novo@example.com',
        ponto_referencia: 'Próximo à praça',
      }),
    ).toEqual({
      local_ocorrencia: 'Outra Rua',
      email_solicitante: 'novo@example.com',
      ponto_referencia: 'Próximo à praça',
    });
  });

  it('remove apenas o campo opcional explicitamente nulo', () => {
    const preenchidos = { ...atuais, complemento_ocorrencia: 'Ala A', ponto_referencia: 'Praça' };
    expect(prepararAlteracoesCorrecao(preenchidos, { ...base, complemento_ocorrencia: null })).toEqual({ complemento_ocorrencia: null });
    expect(prepararAlteracoesCorrecao(preenchidos, { ...base, ponto_referencia: null })).toEqual({ ponto_referencia: null });
    expect(prepararAlteracoesCorrecao(atuais, { ...base, complemento_ocorrencia: null })).toEqual({});
  });

  it('não inclui credencial, protocolo ou versão nas alterações', () => {
    expect(
      prepararAlteracoesCorrecao(atuais, {
        ...base,
        local_ocorrencia: 'Outra Rua',
      }),
    ).toEqual({
      local_ocorrencia: 'Outra Rua',
    });
  });
});