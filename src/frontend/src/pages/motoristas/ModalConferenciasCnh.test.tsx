import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../../services/api/http';
import { motoristasApi } from '../../services/api/motoristasApi';
import type { HistoricoConferenciasCnh } from '../../types/conferenciaCnh';
import { apresentarConferencia, contemSequenciaDeDigitos, dataCivilBr } from '../../utils/conferenciaCnh';
import { ModalConferenciasCnh } from './ModalConferenciasCnh';

vi.mock('../../services/api/motoristasApi', () => ({
  motoristasApi: { listarConferencias: vi.fn(), registrarConferencia: vi.fn() },
}));

// Dados sintéticos
const historico: HistoricoConferenciasCnh = {
  motorista: {
    id: 9,
    nome: 'Motorista Sintético',
    tipo_motorista: 'FROTA',
    versao_cnh: 'versao-sintetica',
    situacao_cnh: {
      situacao: 'VALIDA', validade: '2030-12-31', dias_para_vencimento: 1500, pendencias: [],
      referencia: '2026-11-30', fonte: 'CADASTRO', conferencia: 'NAO_REALIZADA',
    },
  },
  estado: 'INCONCLUSIVA',
  historico: [
    {
      id: 2, motorista_id: 9, revisao_cnh: 2, modo: 'MANUAL', fonte: 'PORTAL_SENATRAN', resultado: 'INCONCLUSIVA',
      data_conferencia: '2026-11-29', registrado_em: '2026-11-30T13:00:00Z', autor_id: 1, autor_nome: 'Gestora Sintética',
      justificativa: 'Portal não exibiu os dados', aplicavel: true,
    },
    {
      id: 1, motorista_id: 9, revisao_cnh: 1, modo: 'MANUAL', fonte: 'CNH_DIGITAL_APRESENTADA', resultado: 'CONFERE',
      data_conferencia: '2026-10-01', registrado_em: '2026-10-01T15:00:00Z', autor_id: 1, autor_nome: 'Gestora Sintética',
      justificativa: null, aplicavel: false,
    },
  ],
};

const uuids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];

beforeEach(() => {
  vi.clearAllMocks();
  let i = 0;
  vi.spyOn(crypto, 'randomUUID').mockImplementation(() => uuids[i++ % uuids.length] as `${string}-${string}-${string}-${string}-${string}`);
  vi.mocked(motoristasApi.listarConferencias).mockResolvedValue(historico);
  vi.mocked(motoristasApi.registrarConferencia).mockResolvedValue(historico.historico[0]!);
});

async function abrir(podeRegistrar = true) {
  const onRegistrada = vi.fn();
  render(<ModalConferenciasCnh motoristaId={9} podeRegistrar={podeRegistrar} onClose={vi.fn()} onRegistrada={onRegistrada} />);
  await screen.findByText('Motorista Sintético');
  return { onRegistrada };
}

function preencher(resultado: RegExp, justificativa?: string) {
  fireEvent.change(screen.getByLabelText(/Fonte consultada/), { target: { value: 'PORTAL_SENATRAN' } });
  fireEvent.change(screen.getByLabelText(/Data da conferência/), { target: { value: '2026-11-29' } });
  fireEvent.click(screen.getByRole('radio', { name: resultado }));
  if (justificativa !== undefined) fireEvent.change(screen.getByLabelText(/Justificativa/), { target: { value: justificativa } });
}
const registrar = () => fireEvent.click(screen.getByRole('button', { name: 'Registrar conferência' }));

describe('ModalConferenciasCnh: histórico', () => {
  it('mostra data, fonte, autor, resultado e a conferência anterior como não aplicável', async () => {
    await abrir();

    expect(screen.getAllByText('Inconclusiva').length).toBeGreaterThan(0);
    expect(screen.getByText('29/11/2026')).toBeTruthy();
    expect(screen.getByText('Portal de Serviços SENATRAN', { selector: 'dd' })).toBeTruthy();
    expect(screen.getAllByText('Gestora Sintética')).toHaveLength(2);
    expect(screen.getByText('Portal não exibiu os dados')).toBeTruthy();
    expect(screen.getByText('Não aplicável: CNH alterada depois')).toBeTruthy();
    expect(screen.getByText(/Não há integração oficial ativada/)).toBeTruthy();
  });

  it('sem competência, só consulta', async () => {
    await abrir(false);
    expect(screen.queryByRole('button', { name: 'Registrar conferência' })).toBeNull();
  });
});

describe('ModalConferenciasCnh: registro', () => {
  it('envia só fonte, resultado, data e justificativa, com a versão e a chave', async () => {
    const { onRegistrada } = await abrir();
    preencher(/Confere com o cadastro/);
    registrar();

    await waitFor(() => expect(onRegistrada).toHaveBeenCalled());
    expect(motoristasApi.registrarConferencia).toHaveBeenCalledWith(
      9,
      { fonte: 'PORTAL_SENATRAN', resultado: 'CONFERE', data_conferencia: '2026-11-29' },
      'versao-sintetica',
      uuids[0],
    );
    const corpo = vi.mocked(motoristasApi.registrarConferencia).mock.calls[0]![1];
    expect(corpo).not.toHaveProperty('modo');
    expect(corpo).not.toHaveProperty('autor_id');
  });

  it('exige justificativa fora de "confere" e recusa sequência de dígitos', async () => {
    await abrir();
    preencher(/Inconclusiva/);
    registrar();
    expect(await screen.findByText(/Descreva brevemente o motivo/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText(/Justificativa/), { target: { value: 'CPF 123.456.789-00' } });
    registrar();
    await waitFor(() => expect(screen.getAllByText(/Não informe CPF/).length).toBeGreaterThan(1));
    expect(motoristasApi.registrarConferencia).not.toHaveBeenCalled();
  });

  it('falha de rede mantém a chave para o retry não duplicar', async () => {
    vi.mocked(motoristasApi.registrarConferencia)
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(historico.historico[0]!);
    const { onRegistrada } = await abrir();
    preencher(/Fonte indisponível/, 'Portal fora do ar');

    registrar();
    expect(await screen.findByText(/não será gravado duas vezes/)).toBeTruthy();
    registrar();
    await waitFor(() => expect(onRegistrada).toHaveBeenCalled());

    const chaves = vi.mocked(motoristasApi.registrarConferencia).mock.calls.map((c) => c[3]);
    expect(chaves).toEqual([uuids[0], uuids[0]]);
  });

  it('CNH alterada durante a conferência recarrega e pede novo registro', async () => {
    vi.mocked(motoristasApi.registrarConferencia).mockRejectedValueOnce(
      new ApiError('Os dados da CNH foram alterados.', 409, [], 'CNH_DESATUALIZADA'),
    );
    await abrir();
    preencher(/Confere com o cadastro/);
    registrar();

    expect(await screen.findByText(/A CNH foi alterada enquanto você conferia/)).toBeTruthy();
    await waitFor(() => expect(motoristasApi.listarConferencias).toHaveBeenCalledTimes(2));
  });

  it('mostra o erro de campo devolvido pelo servidor', async () => {
    vi.mocked(motoristasApi.registrarConferencia).mockRejectedValueOnce(
      new ApiError('Dados inválidos', 400, [{ campo: 'data_conferencia', mensagem: 'A data da conferência não pode estar no futuro' }]),
    );
    await abrir();
    preencher(/Confere com o cadastro/);
    registrar();
    expect(await screen.findByText('A data da conferência não pode estar no futuro')).toBeTruthy();
  });
});

describe('utils/conferenciaCnh', () => {
  it('só a conferência positiva usa tom de sucesso, e sempre como resultado declarado', () => {
    expect(apresentarConferencia('CONFERIDA_MANUALMENTE')).toMatchObject({ tom: 'success', detalhe: expect.stringMatching(/declarado/) });
    for (const estado of ['INCONCLUSIVA', 'FONTE_INDISPONIVEL', 'NAO_APLICAVEL_APOS_ALTERACAO', 'NAO_VERIFICADA', 'DIVERGENTE'] as const) {
      expect(apresentarConferencia(estado).tom).not.toBe('success');
    }
    expect(apresentarConferencia(undefined).rotulo).toBe('Conferência indisponível');
  });

  it('formata datas civis e detecta dados pessoais', () => {
    expect(dataCivilBr('2026-11-29')).toBe('29/11/2026');
    expect(dataCivilBr(null)).toBe('—');
    expect(contemSequenciaDeDigitos('código 123456')).toBe(true);
    expect(contemSequenciaDeDigitos('vista em 29/11/2026')).toBe(false);
  });
});
