import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Viagem } from '../../types/viagem';

vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ usuario: { id: 3, perfil: 'GESTOR_FROTA' } }) }));
vi.mock('../../config/recursosBackend', () => ({ recursoAtivo: () => false }));
vi.mock('../../services/api/viagensApi', () => ({ viagensApi: { baixarFicha: vi.fn() } }));

import { viagensApi } from '../../services/api/viagensApi';
import { DrawerDetalhesViagem } from './DrawerDetalhesViagem';

// SCRUM-398: o botão "Baixar Ficha" chama a exportação do PDF no servidor.
const viagem = {
  id: 4, solicitacao_id: 10, tipo_operacao: 'SVO', status: 'AGENDADA', origem: null, destino: 'Rua A',
  finalidade: null, solicitante_nome: 'Ana', veiculo_id: 1, veiculo_modelo: 'Spin', veiculo_placa: 'ABC1D23',
  motorista_id: 2, motorista_nome: 'João', km_inicial: null, km_final: null,
  data_hora_efetiva_saida: null, data_hora_efetiva_chegada: null,
} as unknown as Viagem;

beforeEach(() => vi.clearAllMocks());

describe('Baixar Ficha', () => {
  it('pede a ficha da viagem com o tipo de operação e bloqueia clique duplo', async () => {
    let concluir!: () => void;
    vi.mocked(viagensApi.baixarFicha).mockReturnValue(new Promise<void>((r) => { concluir = r; }));
    render(<DrawerDetalhesViagem viagem={viagem} onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /Baixar Ficha/ }));
    const ocupado = await screen.findByRole('button', { name: /Gerando/ });
    expect(ocupado).toBeDisabled();
    expect(viagensApi.baixarFicha).toHaveBeenCalledWith(expect.objectContaining({ id: 4, tipo_operacao: 'SVO' }));

    concluir();
    await waitFor(() => expect(screen.getByRole('button', { name: /Baixar Ficha/ })).toBeEnabled());
    expect(screen.queryByText(/Ficha não baixada/)).toBeNull();
  });

  it('mostra o erro do servidor sem fechar a gaveta', async () => {
    vi.mocked(viagensApi.baixarFicha).mockRejectedValue(new Error('Viagem não encontrada'));
    const onClose = vi.fn();
    render(<DrawerDetalhesViagem viagem={viagem} onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: /Baixar Ficha/ }));
    expect(await screen.findByText('Ficha não baixada: Viagem não encontrada')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('não aparece na visão de quem só pediu a viagem', () => {
    render(<DrawerDetalhesViagem viagem={viagem} onClose={vi.fn()} somentePropria />);
    expect(screen.queryByRole('button', { name: /Baixar Ficha/ })).toBeNull();
  });
});
