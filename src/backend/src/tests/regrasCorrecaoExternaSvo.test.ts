import { describe, expect, it } from 'vitest';

import {
  podeCorrigirSolicitacaoExterna,
  alterouLocalizacao,
  alterouContato,
  CAMPOS_CORRECAO_EXTERNA_SVO,
  VERSAO_POLITICA_CORRECAO_SVO,
} from '../services/regrasCorrecaoExternaSvo';

const emAnalise = {
  status_solicitacao: 'EM_TRIAGEM',
  analise_iniciada_em: new Date(),
  cancelamento_status: null,
} as const;

describe('SCRUM-268 - Permissão de correção externa', () => {
  it('permite correção durante a análise', () => {
    expect(
      podeCorrigirSolicitacaoExterna(emAnalise),
    ).toBe(true);
  });

  it('nega correção antes do início da análise', () => {
    expect(
      podeCorrigirSolicitacaoExterna({
        ...emAnalise,
        analise_iniciada_em: null,
      }),
    ).toBe(false);
  });

  it.each([
    'CONFIRMADA',
    'EM_ANDAMENTO',
    'CONCLUIDA',
    'RECUSADA',
    'CANCELADA',
  ] as const)(
    'nega correção no estado %s',
    (status_solicitacao) => {
      expect(
        podeCorrigirSolicitacaoExterna({
          ...emAnalise,
          status_solicitacao,
        }),
      ).toBe(false);
    },
  );

  it('nega correção após cancelamento aceito', () => {
    expect(
      podeCorrigirSolicitacaoExterna({
        ...emAnalise,
        cancelamento_status: 'ACEITO',
      }),
    ).toBe(false);
  });
});

describe('SCRUM-268 - Classificação das alterações', () => {
  it.each([
    'local_ocorrencia',
    'numero_imovel',
    'sem_numero_imovel',
    'complemento_ocorrencia',
    'ponto_referencia',
  ])('identifica alteração de localização: %s', (campo) => {
    expect(alterouLocalizacao([campo])).toBe(true);
  });

  it.each([
    'telefone_solicitante',
    'email_solicitante',
  ])('identifica alteração de contato: %s', (campo) => {
    expect(alterouContato([campo])).toBe(true);
    expect(alterouLocalizacao([campo])).toBe(false);
  });

  it('identifica alteração simultânea de contato e local', () => {
    const campos = [
      'telefone_solicitante',
      'local_ocorrencia',
    ];

    expect(alterouContato(campos)).toBe(true);
    expect(alterouLocalizacao(campos)).toBe(true);
  });

  it('não identifica alteração quando não há campos', () => {
    expect(alterouContato([])).toBe(false);
    expect(alterouLocalizacao([])).toBe(false);
  });

  it('mantém somente os sete campos autorizados', () => {
    expect(CAMPOS_CORRECAO_EXTERNA_SVO).toHaveLength(7);
    expect(CAMPOS_CORRECAO_EXTERNA_SVO).not.toContain(
      'cpf_solicitante',
    );
    expect(CAMPOS_CORRECAO_EXTERNA_SVO).not.toContain(
      'destino',
    );
  });

  it('possui versão identificável da política', () => {
    expect(VERSAO_POLITICA_CORRECAO_SVO).toBe(1);
  });
});