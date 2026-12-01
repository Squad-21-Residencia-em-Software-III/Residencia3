import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../../services/api/http';
import { motoristasApi } from '../../services/api/motoristasApi';
import type { HistoricoConferenciasCnh } from '../../types/conferenciaCnh';
import type { MotoristaDetalhe } from '../../types/motorista';
import { apresentarConferencia, contemSequenciaDeDigitos, dataCivilBr } from '../../utils/conferenciaCnh';
import { ModalConferenciasCnh } from './ModalConferenciasCnh';

vi.mock('../../services/api/motoristasApi', () => ({
  motoristasApi: { listarConferencias: vi.fn(), registrarConferencia: vi.fn(), buscar: vi.fn() },
}));

// Dados sintéticos
const situacao = {
  situacao: 'VALIDA', validade: '2030-12-31', dias_para_vencimento: 1500, pendencias: [],
  referencia: '2026-11-30', fonte: 'CADASTRO', conferencia: 'NAO_REALIZADA',
} as const;

const historico: HistoricoConferenciasCnh = {
  motorista: {
    id: 9,
    nome: 'Motorista Sintético',
    tipo_motorista: 'FROTA',
    versao_cnh: 'versao-sintetica',
    revisao_cnh: 2,
    cnh_revisada_em: '2026-11-20',
    situacao_cnh: { ...situacao, pendencias: [] },
  },
  estado: 'INCONCLUSIVA',
  historico: [
    {
      id: 2, motorista_id: 9, revisao_cnh: 2, modo: 'MANUAL', fonte: 'PORTAL_SENATRAN', resultado: 'INCONCLUSIVA',
      data_conferencia: '2026-11-29', registrado_em: '2026-11-30T13:00:00Z', autor_id: 1, autor_nome: 'Gestora Sintética',
      justificativa: 'Portal não exibiu os dados', aplicavel: true, prevalente: true,
    },
    {
      id: 1, motorista_id: 9, revisao_cnh: 1, modo: 'MANUAL', fonte: 'CNH_DIGITAL_APRESENTADA', resultado: 'CONFERE',
      data_conferencia: '2026-10-01', registrado_em: '2026-10-01T15:00:00Z', autor_id: 1, autor_nome: 'Gestora Sintética',
      justificativa: null, aplicavel: false, prevalente: false,
    },
  ],
  total_registros: 2,
  limite_historico: 100,
};

const detalhe: MotoristaDetalhe = {
  id: 9, usuario_id: 5, nome: 'Motorista Sintético', numero_cnh: '01234567890', categoria_cnh: 'AB',
  validade_cnh: '2030-12-31', tipo_motorista: 'FROTA', status: 'DISPONIVEL', cnh_vencida: false,
  versao_cnh: 'versao-sintetica', situacao_cnh: { ...situacao, pendencias: [] },
};

const uuids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];

beforeEach(() => {
  vi.clearAllMocks();
  let i = 0;
  vi.spyOn(crypto, 'randomUUID').mockImplementation(() => uuids[i++ % uuids.length] as `${string}-${string}-${string}-${string}-${string}`);
  vi.mocked(motoristasApi.listarConferencias).mockResolvedValue(historico);
  vi.mocked(motoristasApi.buscar).mockResolvedValue(detalhe);
  vi.mocked(motoristasApi.registrarConferencia).mockResolvedValue(historico.historico[0]!);
});

async function abrir({ podeRegistrar = true, leituraCadastral = true } = {}) {
  const onRegistrada = vi.fn();
  render(
    <ModalConferenciasCnh
      motoristaId={9}
      podeRegistrar={podeRegistrar}
      leituraCadastral={leituraCadastral}
      onClose={vi.fn()}
      onRegistrada={onRegistrada}
    />,
  );
  await screen.findByText('Motorista Sintético');
  return { onRegistrada };
}

const radio = (nome: RegExp) => screen.getByRole('radio', { name: nome }) as HTMLInputElement;
const comparei = () => fireEvent.click(screen.getByRole('checkbox', { name: /Comparei número, categoria e validade/ }));

function preencher(resultado: RegExp, justificativa?: string) {
  fireEvent.change(screen.getByLabelText(/Fonte consultada/), { target: { value: 'PORTAL_SENATRAN' } });
  fireEvent.change(screen.getByLabelText(/Data da conferência/), { target: { value: '2026-11-29' } });
  fireEvent.click(radio(resultado));
  if (justificativa !== undefined) fireEvent.change(screen.getByLabelText(/Justificativa/), { target: { value: justificativa } });
}
const registrar = () => fireEvent.click(screen.getByRole('button', { name: 'Registrar conferência' }));

describe('ModalConferenciasCnh: histórico', () => {
  it('mostra data, fonte, autor, resultado, a que prevalece e a anterior como não aplicável', async () => {
    await abrir();

    expect(screen.getAllByText('Inconclusiva').length).toBeGreaterThan(0);
    expect(screen.getByText('29/11/2026')).toBeTruthy();
    expect(screen.getByText('Portal de Serviços SENATRAN', { selector: 'dd' })).toBeTruthy();
    expect(screen.getAllByText('Gestora Sintética')).toHaveLength(2);
    expect(screen.getByText('Portal não exibiu os dados')).toBeTruthy();
    expect(screen.getByText('Não aplicável: CNH alterada depois')).toBeTruthy();
    expect(screen.getAllByText('Define a situação atual')).toHaveLength(1);
    expect(screen.getByText(/Não há integração oficial ativada/)).toBeTruthy();
    expect(screen.queryByText(/registros mais recentes de/)).toBeNull();
  });

  it('informa o recorte quando o histórico passa do limite', async () => {
    vi.mocked(motoristasApi.listarConferencias).mockResolvedValue({ ...historico, total_registros: 130 });
    await abrir();
    expect(screen.getByText(/Exibindo os 2 registros mais recentes de 130/)).toBeTruthy();
  });

  it('sem competência, só consulta e não lê o cadastro', async () => {
    await abrir({ podeRegistrar: false });
    expect(screen.queryByRole('button', { name: 'Registrar conferência' })).toBeNull();
    expect(motoristasApi.buscar).not.toHaveBeenCalled();
  });
});

describe('ModalConferenciasCnh: dados a comparar', () => {
  it('mostra número, categoria e validade da mesma revisão usada no envio', async () => {
    await abrir();
    const quadro = screen.getByRole('region', { name: 'Dados do cadastro para comparar' });
    expect(quadro.textContent).toContain('01234567890');
    expect(quadro.textContent).toContain('AB');
    expect(quadro.textContent).toContain('31/12/2030');
    expect(quadro.textContent).toContain('revisão 2, alterada em 20/11/2026');
  });

  it('sem a leitura cadastral não oferece "confere" e explica o motivo', async () => {
    await abrir({ leituraCadastral: false });
    expect(motoristasApi.buscar).not.toHaveBeenCalled();
    expect(radio(/Confere com o cadastro/).disabled).toBe(true);
    expect(radio(/Divergente/).disabled).toBe(false);
    expect(screen.getByText(/não estão disponíveis para comparação/)).toBeTruthy();
  });

  it('detalhe indisponível no servidor também retira a opção positiva, sem esconder o histórico', async () => {
    vi.mocked(motoristasApi.buscar).mockRejectedValue(new ApiError('Recurso não encontrado', 404));
    await abrir();
    expect(radio(/Confere com o cadastro/).disabled).toBe(true);
    expect(screen.getByText('Portal não exibiu os dados')).toBeTruthy();
  });

  it('leituras de revisões diferentes não são misturadas', async () => {
    vi.mocked(motoristasApi.buscar).mockResolvedValue({ ...detalhe, versao_cnh: 'outra-versao' });
    render(<ModalConferenciasCnh motoristaId={9} podeRegistrar leituraCadastral onClose={vi.fn()} onRegistrada={vi.fn()} />);
    expect(await screen.findByText(/A CNH foi alterada durante a consulta/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Registrar conferência' })).toBeNull();
  });
});

describe('ModalConferenciasCnh: registro', () => {
  it('"confere" exige confirmar a comparação; envia só os campos, com a versão lida e a chave', async () => {
    const { onRegistrada } = await abrir();
    preencher(/Confere com o cadastro/);
    registrar();
    expect(await screen.findByText(/Confirme que comparou os dados do cadastro/)).toBeTruthy();
    expect(motoristasApi.registrarConferencia).not.toHaveBeenCalled();

    comparei();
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
    expect(JSON.stringify(corpo)).not.toContain('01234567890');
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

  it('recusa observação anterior à última alteração da CNH', async () => {
    await abrir();
    preencher(/Inconclusiva/, 'Foto ilegível');
    fireEvent.change(screen.getByLabelText(/Data da conferência/), { target: { value: '2026-11-19' } });
    registrar();
    expect(await screen.findByText(/A CNH foi alterada em 20\/11\/2026/)).toBeTruthy();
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

  it('409 após "confere": descarta a declaração, recarrega e exige nova comparação e novo resultado', async () => {
    vi.mocked(motoristasApi.registrarConferencia).mockRejectedValueOnce(
      new ApiError('Os dados da CNH foram alterados.', 409, [], 'CNH_DESATUALIZADA'),
    );
    const revisaoB = { ...historico, motorista: { ...historico.motorista, versao_cnh: 'versao-b', revisao_cnh: 3 } };
    await abrir();
    vi.mocked(motoristasApi.listarConferencias).mockResolvedValue(revisaoB);
    vi.mocked(motoristasApi.buscar).mockResolvedValue({ ...detalhe, categoria_cnh: 'D', versao_cnh: 'versao-b' });

    preencher(/Confere com o cadastro/);
    comparei();
    registrar();

    expect(await screen.findByText(/A CNH foi alterada enquanto você conferia/)).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('region', { name: 'Dados do cadastro para comparar' }).textContent).toContain('revisão 3'));
    expect(motoristasApi.listarConferencias).toHaveBeenCalledTimes(2);
    expect(motoristasApi.buscar).toHaveBeenCalledTimes(2);
    expect(radio(/Confere com o cadastro/).checked).toBe(false);
    expect(screen.queryByRole('checkbox', { name: /Comparei/ })).toBeNull();
    expect((screen.getByLabelText(/Fonte consultada/) as HTMLSelectElement).value).toBe('');

    // Clicar de novo sem nova escolha não reenvia o resultado antigo
    registrar();
    expect(await screen.findByText('Selecione o resultado.')).toBeTruthy();
    expect(motoristasApi.registrarConferencia).toHaveBeenCalledTimes(1);

    preencher(/Confere com o cadastro/);
    comparei();
    registrar();
    await waitFor(() => expect(motoristasApi.registrarConferencia).toHaveBeenCalledTimes(2));
    const [, , versao, chave] = vi.mocked(motoristasApi.registrarConferencia).mock.calls[1]!;
    expect(versao).toBe('versao-b');
    expect(chave).not.toBe(uuids[0]);
  });

  it('mostra no campo os erros de regra e de validação do servidor', async () => {
    vi.mocked(motoristasApi.registrarConferencia)
      .mockRejectedValueOnce(new ApiError('Dados inválidos', 400, [{ campo: 'data_conferencia', mensagem: 'A data da conferência não pode estar no futuro' }]))
      .mockRejectedValueOnce(new ApiError('Uma observação anterior não vale para os dados atuais.', 422, [], 'CONFERENCIA_ANTERIOR_A_REVISAO'));
    await abrir();
    preencher(/Divergente/, 'Categoria diferente');
    registrar();
    expect(await screen.findByText('A data da conferência não pode estar no futuro')).toBeTruthy();
    registrar();
    expect(await screen.findByText('Uma observação anterior não vale para os dados atuais.')).toBeTruthy();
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
