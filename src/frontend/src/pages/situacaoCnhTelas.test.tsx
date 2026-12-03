import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { motoristasApi } from '../services/api/motoristasApi';
import { solicitacoesApi } from '../services/api/solicitacoesApi';
import type { IndicacaoCnh, Motorista } from '../types/motorista';
import type { SolicitacaoViagem } from '../types/solicitacao';
import type { Veiculo } from '../types/veiculo';
import { documentosApi, type DocumentoComAlerta } from '../services/api/documentosApi';
import MotoristasPage from './MotoristasPage';
import MultasPage from './MultasPage';
import { ModalAnaliseSolicitacao } from './solicitacoes/ModalAnaliseSolicitacao';
import { ModalNovaViagem } from './viagens/ModalNovaViagem';

// SCRUM-309: as telas mostram a situação calculada no backend. Dados sintéticos.
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ usuario: { id: 1, perfil: 'GESTOR_FROTA' } }) }));
vi.mock('../config/recursosBackend', () => ({
  RECURSOS_BACKEND: new Proxy({}, { get: () => false }),
  recursoAtivo: () => false,
}));
vi.mock('../services/api/motoristasApi', () => ({
  motoristasApi: { listar: vi.fn(), listarUsuariosElegiveis: vi.fn(async () => []), buscar: vi.fn(), criar: vi.fn(), atualizar: vi.fn() },
}));
vi.mock('../services/api/solicitacoesApi', () => ({ solicitacoesApi: { consultarDisponibilidade: vi.fn() } }));
vi.mock('../services/api/multasApi', () => ({ multasApi: { listar: vi.fn(async () => []), resumo: vi.fn(async () => { throw new Error('Resumo indisponível'); }) } }));
vi.mock('../services/api/veiculosApi', () => ({ veiculosApi: { listar: vi.fn(async () => []) } }));
vi.mock('../services/api/documentosApi', () => ({ documentosApi: { listarVencimentos: vi.fn() } }));
vi.mock('../components/relatorios/BotaoExportarRelatorio', () => ({ BotaoExportarRelatorio: () => null }));

const situacao = (s: IndicacaoCnh['situacao'], dias: number | null, pendencias: IndicacaoCnh['pendencias'] = []): IndicacaoCnh => ({
  situacao: s, validade: dias === null ? null : '2026-11-28', dias_para_vencimento: dias, pendencias,
  referencia: '2026-11-28', fonte: 'CADASTRO', conferencia: 'NAO_REALIZADA',
});
const base = { categoria_cnh: 'B', validade_cnh: '2026-11-28', tipo_motorista: 'FROTA' as const, status: 'DISPONIVEL' as const };
const motoristas: Motorista[] = [
  { ...base, id: 1, usuario_id: 10, nome: 'Ana Válida', cnh_final: '0001', situacao_cnh: situacao('VALIDA', 400) },
  { ...base, id: 2, usuario_id: 11, nome: 'Beto Hoje', cnh_final: '0002', situacao_cnh: situacao('A_VENCER', 0) },
  { ...base, id: 3, usuario_id: 12, nome: 'Caio Vencido', cnh_final: '0003', situacao_cnh: situacao('VENCIDA', -1) },
  { ...base, id: 4, usuario_id: 13, nome: 'Dora Incompleta', cnh_final: '0004', situacao_cnh: situacao('INCOMPLETA', 90, ['CATEGORIA']) },
  { ...base, id: 5, usuario_id: 14, nome: 'Eva Sem Dado', cnh_final: '0005' },
];

beforeEach(() => vi.clearAllMocks());

describe('MotoristasPage', () => {
  it('mostra rótulo por situação, a fonte do dado e os totais vindos do backend', async () => {
    vi.mocked(motoristasApi.listar).mockResolvedValue(motoristas);
    render(<MotoristasPage />);
    await screen.findByText('Ana Válida');

    const linha = (nome: string) => screen.getByText(nome).closest('tr')!;
    expect(within(linha('Ana Válida')).getByText('Válida')).toBeTruthy();
    expect(within(linha('Beto Hoje')).getByText('Vence hoje')).toBeTruthy();
    expect(within(linha('Caio Vencido')).getByText('Vencida')).toBeTruthy();
    expect(within(linha('Dora Incompleta')).getByText('Cadastro incompleto')).toBeTruthy();
    expect(within(linha('Dora Incompleta')).getByText(/Revise categoria/)).toBeTruthy();
    expect(within(linha('Eva Sem Dado')).getByText('Situação indisponível')).toBeTruthy();
    // ícone + texto: o selo carrega a forma do tom, não só a cor
    expect(within(linha('Caio Vencido')).getByText('Vencida').closest('[data-tom]')?.getAttribute('data-tom')).toBe('danger');

    expect(screen.getByText(/Indicação pelo cadastro do sistema/)).toBeTruthy();
    expect(screen.getByText('1 CNH vencida(s) · 1 a vencer · 1 com cadastro incompleto')).toBeTruthy();
  });
});

describe('seleção de motorista na Nova Viagem', () => {
  it('usa o último dia do período informado pelo backend para oferecer motoristas', async () => {
    const mensagem = 'A CNH do motorista vale até 29/11/2026, antes do fim previsto (30/11/2026).';
    vi.mocked(solicitacoesApi.consultarDisponibilidade).mockResolvedValue({
      veiculos_disponiveis: [],
      motoristas_disponiveis: [{ id: 2 }],
      motoristas_impedidos: [{ id: 3, nome: 'Caio Vencido', motivo: 'CNH_VENCIDA_NO_PERIODO', mensagem }],
    });
    const veiculo: Veiculo = { id: 11, placa: 'ABC1D23', modelo: 'Sintético', tipo_frota: 'ADMINISTRATIVA', capacidade_maxima: 4, km_atual: 1000, status: 'DISPONIVEL' };
    const aprovada = { id: 7, status: 'APROVADA', origem: 'A', destino: 'B' } as unknown as SolicitacaoViagem;
    render(
      <ModalNovaViagem
        solicitacoesAprovadas={[aprovada]}
        veiculos={[veiculo]}
        motoristas={[motoristas[2], motoristas[1]]}
        onClose={vi.fn()}
        onSalvar={vi.fn()}
      />,
    );

    const vencido = await screen.findByRole('option', { name: /Caio Vencido .* — A CNH do motorista vale até/ }) as HTMLOptionElement;
    expect(vencido.disabled).toBe(true);
    expect((screen.getByRole('option', { name: /Beto Hoje/ }) as HTMLOptionElement).disabled).toBe(false);
    expect((screen.getByLabelText('Motorista Responsável *') as HTMLSelectElement).value).toBe('2');
  });
});

describe('recuperação da disponibilidade ADM', () => {
  it('permite repetir a consulta sem alterar a solicitação nem enviar durante a falha', async () => {
    vi.mocked(solicitacoesApi.consultarDisponibilidade).mockRejectedValueOnce(new Error('Falha temporária'))
      .mockResolvedValueOnce({ veiculos_disponiveis: [], motoristas_disponiveis: [{ id: 2 }], motoristas_impedidos: [] });
    const veiculo: Veiculo = { id: 11, placa: 'ABC1D23', modelo: 'Sintético', tipo_frota: 'ADMINISTRATIVA', capacidade_maxima: 4, km_atual: 1000, status: 'DISPONIVEL' };
    const aprovada = { id: 7, status: 'APROVADA', origem: 'A', destino: 'B' } as unknown as SolicitacaoViagem;
    const onSalvar = vi.fn();
    render(<ModalNovaViagem solicitacoesAprovadas={[aprovada]} veiculos={[veiculo]} motoristas={[motoristas[1]]} onClose={vi.fn()} onSalvar={onSalvar} />);
    const retry = await screen.findByRole('button', { name: 'Tentar novamente' });
    expect(screen.getByRole('button', { name: 'Agendar Viagem' })).toBeDisabled();
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Agendar Viagem' })).toBeEnabled());
    expect(screen.getByLabelText('Solicitação Vinculada *')).toHaveValue('7');
    expect(screen.getByLabelText('Motorista Responsável *')).toHaveValue('2');
    expect(onSalvar).not.toHaveBeenCalled();
  });
});

describe('análise da solicitação', () => {
  it('explica quem ficou de fora pela CNH, com a mensagem do backend', async () => {
    vi.mocked(solicitacoesApi.consultarDisponibilidade).mockResolvedValue({
      veiculos_disponiveis: [],
      motoristas_disponiveis: [],
      ultimo_dia: '2026-11-30',
      motoristas_impedidos: [
        { id: 3, nome: 'Caio Vencido', motivo: 'CNH_VENCIDA_NO_PERIODO', mensagem: 'A CNH do motorista vale até 29/11/2026, antes do fim previsto (30/11/2026).' },
      ],
    });
    const solicitacao = { id: 7, solicitante_nome: 'Solicitante Sintético', origem: 'A', destino: 'B', finalidade: 'F',
      data_saida_desejada: '2026-11-30T08:00:00', status: 'PENDENTE_APROVACAO' } as unknown as SolicitacaoViagem;
    render(<ModalAnaliseSolicitacao solicitacao={solicitacao} podeDecidir onClose={vi.fn()} onAprovar={vi.fn()} onRecusar={vi.fn()} />);

    expect(await screen.findByText('Motoristas impedidos pela CNH')).toBeTruthy();
    expect(screen.getByText('Caio Vencido')).toBeTruthy();
    expect(screen.getByText('CNH não cobre o período')).toBeTruthy();
    expect(screen.getByText(/vale até 29\/11\/2026, antes do fim previsto/)).toBeTruthy();
  });
});

describe('alerta de vencimentos em Multas', () => {
  it('separa vencidos e a vencer, e destaca as CNHs', async () => {
    vi.mocked(motoristasApi.listar).mockResolvedValue([]);
    const doc = (id: number, tipo: string, status: DocumentoComAlerta['status_vencimento']) =>
      ({ id, tipo_documento: tipo, status_vencimento: status, data_vencimento: '2026-11-28', dias_para_vencimento: 0 }) as unknown as DocumentoComAlerta;
    vi.mocked(documentosApi.listarVencimentos).mockResolvedValue([
      doc(1, 'CNH', 'VENCIDO'), doc(2, 'CNH', 'PROXIMO_VENCIMENTO'), doc(3, 'CRLV', 'PROXIMO_VENCIMENTO'), doc(4, 'CNH', 'VALIDO'),
    ]);
    render(<MultasPage />);

    expect(await screen.findByText(/1 documento\(s\) vencido\(s\) e 2 com vencimento próximo/)).toBeTruthy();
    expect(screen.getByText(/1 CNH vencida\(s\), que impedem escalar o motorista, e 1 CNH a vencer/)).toBeTruthy();
  });
});
