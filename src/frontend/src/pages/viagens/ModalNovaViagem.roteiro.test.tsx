import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { solicitacoesApi } from '../../services/api/solicitacoesApi';
import type { Motorista } from '../../types/motorista';
import type { SolicitacaoViagem } from '../../types/solicitacao';
import type { Veiculo } from '../../types/veiculo';
import { ModalNovaViagem } from './ModalNovaViagem';

// SCRUM-282: o roteiro vigente aparece no agendamento, e uma revisão feita ali atualiza o que o modal mostra.
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ usuario: { id: 4, perfil: 'GESTOR_FROTA' } }) }));
vi.mock('../../components/roteiro/EditorRoteiro', () => ({ editorParadasDisponivel: () => true }));
vi.mock('../../services/api/solicitacoesApi', () => ({ solicitacoesApi: { consultarDisponibilidade: vi.fn() } }));
vi.mock('../solicitacoes/SecaoRoteiroAdministrativo', () => ({
  SecaoRoteiroAdministrativo: ({ solicitacaoId, onRevisado }: { solicitacaoId: number; onRevisado: (r: unknown) => void }) => (
    <div>
      <span>Roteiro da solicitação {solicitacaoId}</span>
      <button
        type="button"
        onClick={() => onRevisado({ solicitacaoId, origem: { endereco: 'Anexo FSPH' }, destino: { endereco: 'LACEN' } })}
      >
        Simular revisão
      </button>
    </div>
  ),
}));

const SOLICITACAO = {
  id: 7, status: 'APROVADA', solicitante_nome: 'Mariana', origem: 'Sede FSPH', destino: 'HUSE',
  data_saida_desejada: '2026-12-03T11:00:00.000Z', data_chegada_desejada: null,
} as unknown as SolicitacaoViagem;
const VEICULO = { id: 11, placa: 'ABC1D23', modelo: 'Fiat Uno', tipo_frota: 'ADMINISTRATIVA', capacidade_maxima: 4, km_atual: 1, status: 'DISPONIVEL' } as Veiculo;
const MOTORISTA = { id: 1, usuario_id: 5, nome: 'João', cnh_final: '1', categoria_cnh: 'B', validade_cnh: '2030-01-01', tipo_motorista: 'FROTA', status: 'DISPONIVEL' } as Motorista;

describe('ModalNovaViagem: roteiro no agendamento (SCRUM-282)', () => {
  beforeEach(() => {
    vi.mocked(solicitacoesApi.consultarDisponibilidade).mockReset().mockResolvedValue({ veiculos_disponiveis: [{ id: 11 }], motoristas_disponiveis: [{ id: 1 }], motoristas_impedidos: [] } as never);
  });

  it('mostra o roteiro da solicitação escolhida; revisão atualiza o trajeto e consulta a disponibilidade de novo', async () => {
    const user = userEvent.setup();
    render(
      <ModalNovaViagem
        solicitacoesAprovadas={[SOLICITACAO]}
        veiculos={[VEICULO]}
        motoristas={[MOTORISTA]}
        solicitacaoIdInicial={7}
        tiposPermitidos={['ADMINISTRATIVA']}
        onClose={vi.fn()}
        onSalvar={vi.fn()}
      />,
    );
    expect(await screen.findByText('Roteiro da solicitação 7')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Sede FSPH → HUSE/ })).toBeInTheDocument();
    await waitFor(() => expect(solicitacoesApi.consultarDisponibilidade).toHaveBeenCalledTimes(1));

    await user.click(screen.getByRole('button', { name: 'Simular revisão' }));
    expect(screen.getByRole('option', { name: /Anexo FSPH → LACEN/ })).toBeInTheDocument();
    await waitFor(() => expect(solicitacoesApi.consultarDisponibilidade).toHaveBeenCalledTimes(2));
  });
});
