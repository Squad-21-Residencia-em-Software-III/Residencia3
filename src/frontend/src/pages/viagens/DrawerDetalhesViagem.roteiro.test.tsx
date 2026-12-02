import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viagem } from '../../types/viagem';
import { DrawerDetalhesViagem } from './DrawerDetalhesViagem';

// SCRUM-282: roteiro versionado nos detalhes da viagem administrativa, com revisão em viagem ativa.
const auth = vi.hoisted(() => ({ perfil: 'GESTOR_FROTA' }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ usuario: { id: 3, perfil: auth.perfil } }) }));
vi.mock('../../components/roteiro/EditorRoteiro', () => ({ editorParadasDisponivel: () => true }));
vi.mock('../solicitacoes/SecaoRoteiroAdministrativo', () => ({
  SecaoRoteiroAdministrativo: ({ solicitacaoId, podeRevisar }: { solicitacaoId: number; podeRevisar: boolean }) => (
    <div>Roteiro {solicitacaoId} {podeRevisar ? 'com revisão' : 'só leitura'}</div>
  ),
}));

const viagem = (parcial: Partial<Viagem> = {}) =>
  ({
    id: 40, solicitacao_id: 7, tipo_operacao: 'ADMINISTRATIVA', status: 'EM_ANDAMENTO', origem: 'Sede', destino: 'HUSE',
    km_inicial: 1000, km_final: null, veiculo_placa: 'ABC1D23', motorista_nome: 'João', ...parcial,
  }) as unknown as Viagem;

describe('DrawerDetalhesViagem: roteiro administrativo (SCRUM-282)', () => {
  beforeEach(() => {
    auth.perfil = 'GESTOR_FROTA';
  });

  it('gestor da frota vê o roteiro e pode revisar com a viagem em andamento ou agendada', () => {
    const { rerender } = render(<DrawerDetalhesViagem viagem={viagem()} onClose={vi.fn()} />);
    expect(screen.getByText('Roteiro 7 com revisão')).toBeInTheDocument();
    rerender(<DrawerDetalhesViagem viagem={viagem({ status: 'AGENDADA' })} onClose={vi.fn()} />);
    expect(screen.getByText('Roteiro 7 com revisão')).toBeInTheDocument();
    rerender(<DrawerDetalhesViagem viagem={viagem({ status: 'CONCLUIDA' })} onClose={vi.fn()} />);
    expect(screen.getByText('Roteiro 7 só leitura')).toBeInTheDocument();
  });

  it('motorista, visão de quem só pediu e viagem SVO não mostram a seção', () => {
    auth.perfil = 'MOTORISTA_FROTA';
    const { rerender } = render(<DrawerDetalhesViagem viagem={viagem()} onClose={vi.fn()} />);
    expect(screen.queryByText(/Roteiro 7/)).not.toBeInTheDocument();
    auth.perfil = 'ADMINISTRADOR';
    rerender(<DrawerDetalhesViagem viagem={viagem()} somentePropria onClose={vi.fn()} />);
    expect(screen.queryByText(/Roteiro 7/)).not.toBeInTheDocument();
    rerender(<DrawerDetalhesViagem viagem={viagem({ tipo_operacao: 'SVO' })} onClose={vi.fn()} />);
    expect(screen.queryByText(/Roteiro 7/)).not.toBeInTheDocument();
  });
});
