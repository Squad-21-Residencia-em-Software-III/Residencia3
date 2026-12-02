import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConferenciaMulta as Conferencia, FonteConferenciaInfo, Multa } from '../../types/multa';
import { ApiError, tokenStorage } from '../../services/api/http';
import { ConferenciaMulta } from './ConferenciaMulta';
import { validarConferencia } from '../../utils/conferenciaMulta';

const mocks = vi.hoisted(() => ({
  registrar: vi.fn(),
  conferencias: vi.fn(),
}));

const FONTES: FonteConferenciaInfo[] = [
  {
    codigo: 'DER_MG', nome: 'DER/MG — consulta por placa/Renavam', canal: 'MANUAL', habilitada: true,
    competencia: 'Somente autos de competência do DER/MG.', dados_consulta: [], acesso: '',
    encaminhamento: 'Auto de outro órgão: conferir no canal do órgão autuador.', pendencias: [],
  },
  {
    codigo: 'SENATRAN_SERPRO', nome: 'API nacional Serpro/SENATRAN', canal: 'INTEGRACAO', habilitada: false,
    competencia: '', dados_consulta: [], acesso: '', encaminhamento: null, pendencias: ['Autorização pendente.'],
  },
];

vi.mock('../../services/api/multasApi', () => ({
  multasApi: {
    fontesConferencia: async () => FONTES,
    conferencias: (id: number) => mocks.conferencias(id),
    registrarConferencia: (...args: unknown[]) => mocks.registrar(...args),
  },
}));

const multa: Multa = {
  id: 9,
  veiculo_id: 1,
  data_infracao: '2026-11-10T13:00:00.000Z',
  status_pagamento: 'PENDENTE',
  valor: 130.16,
  pontos: 4,
  orgao_autuador: 'DER/MG',
  versao_identificacao: 3,
};

async function preencher(resultado: string, extra: () => void = () => {}) {
  await screen.findByRole('option', { name: 'DER/MG — consulta por placa/Renavam' });
  fireEvent.change(screen.getByLabelText('Fonte consultada *'), { target: { value: 'DER_MG' } });
  fireEvent.change(screen.getByLabelText('Resultado *'), { target: { value: resultado } });
  fireEvent.change(screen.getByLabelText('Data e hora da consulta *'), { target: { value: '2026-11-20T10:00' } });
  extra();
}

describe('ConferenciaMulta', () => {
  beforeEach(() => {
    tokenStorage.clear();
    mocks.registrar.mockReset();
    mocks.conferencias.mockReset().mockResolvedValue([]);
  });

  it('mostra a situação atual, oferece só fontes habilitadas e explica a competência', async () => {
    render(<ConferenciaMulta multa={multa} identificacaoEditada={false} />);

    expect(screen.getByText('Registro interno (não verificado)')).toBeVisible();
    await screen.findByRole('option', { name: 'DER/MG — consulta por placa/Renavam' });
    expect(screen.queryByRole('option', { name: 'API nacional Serpro/SENATRAN' })).toBeNull();
    expect(screen.getByText(/Não habilitadas: API nacional Serpro\/SENATRAN \(Autorização pendente\.\)/)).toBeVisible();

    fireEvent.change(screen.getByLabelText('Fonte consultada *'), { target: { value: 'DER_MG' } });
    expect(screen.getByText(/Somente autos de competência do DER\/MG\. Auto de outro órgão/)).toBeVisible();
    expect(screen.getByText(/não prova que\s+não existam multas/)).toBeVisible();
  });

  it('exige a situação exibida quando o registro foi localizado e envia a versão da identificação', async () => {
    const onRegistrada = vi.fn();
    mocks.registrar.mockResolvedValue({
      conferencia: { id: 1, multa_id: 9, fonte: 'DER_MG', resultado: 'CORRESPONDENTE', versao_identificacao: 3 },
      verificacao: {
        situacao: 'CONFERIDA_MANUALMENTE', origem: 'CONFERENCIA_MANUAL', versao_identificacao: 3,
        ultima_conferencia: {
          id: 1, fonte: 'DER_MG', canal: 'MANUAL', resultado: 'CORRESPONDENTE', situacao_fonte: 'EM_ABERTO',
          consultado_em: '2026-11-20T13:00:00.000Z', versao_identificacao: 3,
        },
      },
    });
    render(<ConferenciaMulta multa={multa} identificacaoEditada={false} onRegistrada={onRegistrada} />);
    await preencher('CORRESPONDENTE');

    fireEvent.click(screen.getByRole('button', { name: 'Registrar conferência' }));
    expect(await screen.findByText('Informe a situação exibida pela fonte.')).toBeVisible();
    expect(mocks.registrar).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Situação exibida pela fonte *'), { target: { value: 'EM_ABERTO' } });
    fireEvent.change(screen.getByLabelText('Referência da consulta'), { target: { value: 'Protocolo 77' } });
    fireEvent.click(screen.getByRole('button', { name: 'Registrar conferência' }));

    await waitFor(() => expect(mocks.registrar).toHaveBeenCalledWith(9, {
      chave_idempotencia: expect.any(String),
      fonte: 'DER_MG',
      resultado: 'CORRESPONDENTE',
      situacao_fonte: 'EM_ABERTO',
      consultado_em: '2026-11-20T10:00',
      referencia: 'Protocolo 77',
      observacao: '',
      versao_identificacao: 3,
    }, expect.any(AbortSignal)));
    expect(await screen.findByText('Conferência registrada.')).toBeVisible();
    expect(screen.getByText('Conferida manualmente')).toBeVisible();
    expect(onRegistrada).toHaveBeenCalledTimes(1);
  });

  it('não envia situação da fonte quando ela está indisponível', async () => {
    mocks.registrar.mockResolvedValue({ conferencia: { id: 2, multa_id: 9, fonte: 'DER_MG', resultado: 'FONTE_INDISPONIVEL', versao_identificacao: 3 }, verificacao: { situacao: 'INCONCLUSIVA', origem: 'CONFERENCIA_MANUAL', versao_identificacao: 3, ultima_conferencia: null } });
    render(<ConferenciaMulta multa={multa} identificacaoEditada={false} />);
    await preencher('FONTE_INDISPONIVEL');

    expect(screen.queryByLabelText('Situação exibida pela fonte *')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Registrar conferência' }));

    await waitFor(() => expect(mocks.registrar).toHaveBeenCalled());
    expect(mocks.registrar.mock.calls[0][1]).toMatchObject({ resultado: 'FONTE_INDISPONIVEL', situacao_fonte: null });
    expect(await screen.findByText('Conferência inconclusiva')).toBeVisible();
  });

  it('reenvia a tentativa incerta com a mesma chave e o mesmo conteúdo', async () => {
    mocks.registrar.mockRejectedValueOnce(new Error('conexão perdida')).mockResolvedValueOnce({
      conferencia: { id: 7, multa_id: 9, fonte: 'DER_MG', resultado: 'SEM_CORRESPONDENCIA', versao_identificacao: 3 }, verificacao: { situacao: 'INCONCLUSIVA', origem: 'CONFERENCIA_MANUAL', versao_identificacao: 3, ultima_conferencia: null },
    });
    render(<ConferenciaMulta multa={multa} identificacaoEditada={false} />);
    await preencher('SEM_CORRESPONDENCIA');
    fireEvent.click(screen.getByRole('button', { name: 'Registrar conferência' }));
    expect(await screen.findByText(/Resultado incerto/)).toBeVisible();
    expect(screen.getByLabelText('Fonte consultada *')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Reenviar tentativa' }));
    await screen.findByText('Conferência registrada.');
    expect(mocks.registrar.mock.calls[0].slice(0, 2)).toEqual(mocks.registrar.mock.calls[1].slice(0, 2));
  });

  it('preserva uma tentativa incerta ao fechar e reabrir o modal na mesma sessão', async () => {
    mocks.registrar.mockRejectedValueOnce(new Error('conexão perdida')).mockResolvedValueOnce({
      conferencia: { id: 17, multa_id: 9, fonte: 'DER_MG', resultado: 'SEM_CORRESPONDENCIA', versao_identificacao: 3 },
      verificacao: { situacao: 'INCONCLUSIVA', origem: 'CONFERENCIA_MANUAL', versao_identificacao: 3, ultima_conferencia: null },
    });
    const primeiraAbertura = render(<ConferenciaMulta multa={multa} identificacaoEditada={false} />);
    await preencher('SEM_CORRESPONDENCIA');
    fireEvent.click(screen.getByRole('button', { name: 'Registrar conferência' }));
    expect(await screen.findByText(/Resultado incerto/)).toBeVisible();
    const tentativa = mocks.registrar.mock.calls[0].slice(0, 2);
    primeiraAbertura.unmount();

    render(<ConferenciaMulta multa={multa} identificacaoEditada={false} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reenviar tentativa' }));
    await screen.findByText('Conferência registrada.');
    expect(mocks.registrar.mock.calls[1].slice(0, 2)).toEqual(tentativa);
  });

  it('limpa tentativas com o modal desmontado ao sair e iniciar outra sessão', async () => {
    mocks.registrar.mockRejectedValueOnce(new Error('conexão perdida'));
    const modal = render(<ConferenciaMulta multa={multa} identificacaoEditada={false} />);
    await preencher('SEM_CORRESPONDENCIA');
    fireEvent.click(screen.getByRole('button', { name: 'Registrar conferência' }));
    expect(await screen.findByText(/Resultado incerto/)).toBeVisible();
    modal.unmount();

    tokenStorage.clear();
    render(<ConferenciaMulta multa={multa} identificacaoEditada={false} />);
    expect(await screen.findByRole('button', { name: 'Registrar conferência' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Reenviar tentativa' })).toBeNull();

    cleanup();
    tokenStorage.set('nova-sessao-mesma-conta');
    render(<ConferenciaMulta multa={multa} identificacaoEditada={false} />);
    expect(await screen.findByRole('button', { name: 'Registrar conferência' })).toBeEnabled();
    cleanup();
    tokenStorage.set('sessao-da-outra-conta');
    render(<ConferenciaMulta multa={multa} identificacaoEditada={false} />);
    expect(await screen.findByRole('button', { name: 'Registrar conferência' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Reenviar tentativa' })).toBeNull();
  });

  it('não restaura tentativa após resposta tardia de sessão encerrada', async () => {
    let resolver!: (valor: unknown) => void;
    mocks.registrar.mockImplementationOnce(() => new Promise((resolve) => { resolver = resolve; }));
    const modal = render(<ConferenciaMulta multa={multa} identificacaoEditada={false} />);
    await preencher('SEM_CORRESPONDENCIA');
    fireEvent.click(screen.getByRole('button', { name: 'Registrar conferência' }));
    await waitFor(() => expect(mocks.registrar).toHaveBeenCalledOnce());
    modal.unmount();
    tokenStorage.clear();
    resolver({ conferencia: { id: 22 }, verificacao: { situacao: 'INCONCLUSIVA' } });
    render(<ConferenciaMulta multa={multa} identificacaoEditada={false} />);
    expect(await screen.findByRole('button', { name: 'Registrar conferência' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Reenviar tentativa' })).toBeNull();
  });

  it('ignora uma página de histórico que chega depois de uma recarga por nova identificação', async () => {
    let resolverCursor!: (valor: Conferencia[]) => void;
    mocks.conferencias.mockResolvedValueOnce(Array.from({ length: 200 }, (_, id) => ({
      id: 200 - id, multa_id: 9, fonte: 'DER_MG', canal: 'MANUAL', resultado: 'SEM_CORRESPONDENCIA',
      situacao_fonte: null, consultado_em: `2026-11-${String(20 - Math.floor(id / 20)).padStart(2, '0')}T13:00:00.000Z`,
      registrado_em: '2026-11-20T13:05:00.000Z', referencia: `ANTIGA-${id}`, observacao: null,
      orgao_autuador_conferido: 'DER/MG', versao_identificacao: 3, identificacao_vigente: false,
      autor_id: 1, autor_nome: 'Gestora sintética',
    }))).mockImplementationOnce(() => new Promise((resolve) => { resolverCursor = resolve; }))
      .mockResolvedValueOnce([{
        id: 999, multa_id: 9, fonte: 'DER_MG', canal: 'MANUAL', resultado: 'CORRESPONDENTE', situacao_fonte: null,
        consultado_em: '2026-11-25T13:00:00.000Z', registrado_em: '2026-11-25T13:05:00.000Z', referencia: 'RECENTE',
        observacao: null, orgao_autuador_conferido: 'DER/MG', versao_identificacao: 4, identificacao_vigente: true,
        autor_id: 1, autor_nome: 'Gestora sintética',
      }]);
    const tela = render(<ConferenciaMulta multa={multa} identificacaoEditada={false} />);
    const detalhes = screen.getByText('Histórico de conferências').closest('details')!;
    detalhes.open = true;
    fireEvent(detalhes, new Event('toggle'));
    await screen.findByText('Referência: ANTIGA-0');
    fireEvent.click(screen.getByRole('button', { name: 'Carregar conferências anteriores' }));
    tela.rerender(<ConferenciaMulta multa={{ ...multa, versao_identificacao: 4, verificacao: {
      situacao: 'CONFERIDA_MANUALMENTE', origem: 'CONFERENCIA_MANUAL', versao_identificacao: 4, ultima_conferencia: null,
    } }} identificacaoEditada={false} />);
    await screen.findByText('Referência: RECENTE');
    resolverCursor([{
      id: 1, multa_id: 9, fonte: 'DER_MG', canal: 'MANUAL', resultado: 'DIVERGENTE', situacao_fonte: null,
      consultado_em: '2026-11-01T13:00:00.000Z', registrado_em: '2026-11-01T13:05:00.000Z', referencia: 'OBSOLETA',
      observacao: null, orgao_autuador_conferido: 'DER/MG', versao_identificacao: 3, identificacao_vigente: false,
      autor_id: 1, autor_nome: 'Gestora sintética',
    }]);
    await waitFor(() => expect(screen.queryByText('Referência: OBSOLETA')).toBeNull());
    expect(screen.getByText('Conferida manualmente')).toBeVisible();
  });

  it('atualiza a verificação mostrada quando chega uma nova identificação', async () => {
    const conferida: Multa = { ...multa, verificacao: {
      situacao: 'CONFERIDA_MANUALMENTE', origem: 'CONFERENCIA_MANUAL', versao_identificacao: 3,
      ultima_conferencia: { id: 3, fonte: 'DER_MG', canal: 'MANUAL', resultado: 'CORRESPONDENTE', situacao_fonte: 'EM_ABERTO', consultado_em: '2026-11-20T13:00:00.000Z', versao_identificacao: 3 },
    } };
    const tela = render(<ConferenciaMulta multa={conferida} identificacaoEditada={false} />);
    expect(await screen.findByText('Conferida manualmente')).toBeVisible();
    tela.rerender(<ConferenciaMulta multa={{ ...conferida, versao_identificacao: 4, verificacao: {
      situacao: 'IDENTIFICACAO_ALTERADA', origem: 'CONFERENCIA_MANUAL', versao_identificacao: 4, ultima_conferencia: null,
    } }} identificacaoEditada={false} />);
    expect(await screen.findByText('Identificação alterada após conferência')).toBeVisible();
    expect(screen.queryByText(/Última consulta em/)).toBeNull();
  });

  it('trata resposta incoerente como resultado incerto', async () => {
    mocks.registrar.mockResolvedValueOnce({ conferencia: { id: 7, multa_id: 10 }, verificacao: {} });
    render(<ConferenciaMulta multa={multa} identificacaoEditada={false} />);
    await preencher('SEM_CORRESPONDENCIA');
    fireEvent.click(screen.getByRole('button', { name: 'Registrar conferência' }));
    expect(await screen.findByText(/Resultado incerto/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Reenviar tentativa' })).toBeEnabled();
    expect(screen.queryByText('Conferência registrada.')).toBeNull();
  });

  it('descarta resposta tardia ao trocar de multa', async () => {
    let resolver!: (valor: unknown) => void;
    mocks.registrar.mockImplementation(() => new Promise((resolve) => { resolver = resolve; }));
    const onRegistrada = vi.fn();
    const tela = render(<ConferenciaMulta multa={multa} identificacaoEditada={false} onRegistrada={onRegistrada} />);
    await preencher('SEM_CORRESPONDENCIA');
    fireEvent.click(screen.getByRole('button', { name: 'Registrar conferência' }));
    tela.rerender(<ConferenciaMulta multa={{ ...multa, id: 10 }} identificacaoEditada={false} onRegistrada={onRegistrada} />);
    resolver({ conferencia: { id: 7 }, verificacao: { situacao: 'INCONCLUSIVA' } });
    await waitFor(() => expect(screen.queryByText('Conferência registrada.')).toBeNull());
    expect(onRegistrada).not.toHaveBeenCalled();
  });

  it('não confirma a gravação antiga quando a sessão termina', async () => {
    let resolver!: (valor: unknown) => void;
    mocks.registrar.mockImplementation(() => new Promise((resolve) => { resolver = resolve; }));
    const onRegistrada = vi.fn();
    render(<ConferenciaMulta multa={multa} identificacaoEditada={false} onRegistrada={onRegistrada} />);
    await preencher('SEM_CORRESPONDENCIA');
    fireEvent.click(screen.getByRole('button', { name: 'Registrar conferência' }));
    tokenStorage.clear();
    resolver({ conferencia: { id: 7 }, verificacao: { situacao: 'INCONCLUSIVA' } });
    await waitFor(() => expect(onRegistrada).not.toHaveBeenCalled());
    expect(screen.queryByText('Conferência registrada.')).toBeNull();
  });

  it.each([401, 403])('remove histórico já carregado quando o acesso retorna %s', async (status) => {
    mocks.conferencias.mockResolvedValueOnce([{
      id: 4, multa_id: 9, fonte: 'DER_MG', canal: 'MANUAL', resultado: 'SEM_CORRESPONDENCIA', situacao_fonte: null,
      consultado_em: '2026-11-12T13:00:00.000Z', registrado_em: '2026-11-12T13:05:00.000Z', referencia: 'P-1',
      observacao: null, orgao_autuador_conferido: 'DER/MG', versao_identificacao: 3, identificacao_vigente: true,
      autor_id: 1, autor_nome: 'Gestora sintética',
    }]).mockRejectedValueOnce(new ApiError('Proibido', status));
    render(<ConferenciaMulta multa={multa} identificacaoEditada={false} />);
    const historico = screen.getByText('Histórico de conferências').closest('details')!;
    historico.open = true;
    fireEvent(historico, new Event('toggle'));
    expect(await screen.findByText('Referência: P-1')).toBeVisible();
    historico.open = false; fireEvent(historico, new Event('toggle'));
    historico.open = true; fireEvent(historico, new Event('toggle'));
    expect(await screen.findByText(/Acesso revogado/)).toBeVisible();
    expect(screen.queryByText('Referência: P-1')).toBeNull();
    expect(screen.queryByText('Histórico de conferências')).toBeNull();
    expect(screen.getByRole('button', { name: 'Registrar conferência' })).toBeDisabled();
  });

  it('bloqueia o registro enquanto a identificação editada não for salva', async () => {
    render(<ConferenciaMulta multa={multa} identificacaoEditada />);

    expect(screen.getByText(/Salve as alterações de veículo, órgão ou auto/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Registrar conferência' })).toBeDisabled();
  });

  it('pede recarga quando a identificação mudou no servidor', async () => {
    const onRecarregar = vi.fn();
    mocks.registrar.mockRejectedValue(new ApiError('Alterada', 409, [], 'IDENTIFICACAO_DESATUALIZADA'));
    render(<ConferenciaMulta multa={multa} identificacaoEditada={false} onRecarregar={onRecarregar} />);
    await preencher('SEM_CORRESPONDENCIA');

    fireEvent.click(screen.getByRole('button', { name: 'Registrar conferência' }));

    expect(await screen.findByText(/A identificação da multa foi alterada por outra pessoa/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Registrar conferência' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Recarregar multas' }));
    expect(onRecarregar).toHaveBeenCalled();
  });

  it('mostra no histórico a conferência feita sobre identificação anterior', async () => {
    const anterior: Conferencia = {
      id: 4, multa_id: 9, fonte: 'DER_MG', canal: 'MANUAL', resultado: 'CORRESPONDENTE', situacao_fonte: 'QUITADA',
      consultado_em: '2026-11-12T13:00:00.000Z', registrado_em: '2026-11-12T13:05:00.000Z', referencia: 'P-1',
      observacao: null, orgao_autuador_conferido: 'DER/MG', versao_identificacao: 2, identificacao_vigente: false,
      autor_id: 1, autor_nome: 'Gestora sintética',
    };
    mocks.conferencias.mockResolvedValue([anterior]);
    render(<ConferenciaMulta multa={multa} identificacaoEditada={false} />);

    const historico = screen.getByText('Histórico de conferências').closest('details')!;
    historico.open = true;
    fireEvent(historico, new Event('toggle'));

    expect(await screen.findByText('Feita sobre identificação anterior (versão 2).')).toBeVisible();
    expect(screen.getByText(/por Gestora sintética · órgão: DER\/MG/)).toBeVisible();
    expect(mocks.conferencias).toHaveBeenCalledWith(9);
  });
});

describe('validarConferencia', () => {
  const base = {
    fonte: 'DER_MG' as const, resultado: 'SEM_CORRESPONDENCIA' as const, situacao_fonte: null,
    consultado_em: '2026-11-20T10:00', referencia: '', observacao: '',
  };

  it('aplica os limites de data no horário civil e as regras de resultado', () => {
    expect(validarConferencia(base, '2026-11-20T10:00', '2026-11-20T10:00')).toBeNull();
    expect(validarConferencia(base, '2026-11-20T09:59', '2026-11-01T00:00')).toBe('A data da consulta não pode ser futura.');
    expect(validarConferencia(base, '2026-11-30T00:00', '2026-11-20T10:01')).toBe('A consulta não pode ser anterior à infração.');
    expect(validarConferencia({ ...base, resultado: 'DIVERGENTE', situacao_fonte: 'EM_ABERTO' }, '2026-11-30T00:00', '2026-11-01T00:00'))
      .toBe('Descreva a divergência encontrada.');
  });

  it('recusa CPF, CNH ou Renavam na referência e na observação', () => {
    const agora = '2026-11-30T00:00';
    const infracao = '2026-11-01T00:00';
    expect(validarConferencia({ ...base, referencia: '123.456.789-01' }, agora, infracao)).toMatch(/CPF, CNH ou Renavam/);
    expect(validarConferencia({ ...base, observacao: 'renavam 01234567890' }, agora, infracao)).toMatch(/CPF, CNH ou Renavam/);
    expect(validarConferencia({ ...base, referencia: '123 456 789 01' }, agora, infracao)).toMatch(/CPF, CNH ou Renavam/);
    expect(validarConferencia({ ...base, observacao: 'CNH: 01 234 567 890' }, agora, infracao)).toMatch(/CPF, CNH ou Renavam/);
    expect(validarConferencia({ ...base, referencia: 'Protocolo 2026/000123456789' }, agora, infracao)).toBeNull();
  });
});
