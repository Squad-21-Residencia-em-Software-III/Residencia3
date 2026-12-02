import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { Viagem } from '../../types/viagem';

const estado = vi.hoisted(() => ({ perfil: 'GESTOR_FROTA' }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ usuario: { id: 3, perfil: estado.perfil } }) }));
vi.mock('../../config/recursosBackend', () => ({ recursoAtivo: (chave: string) => chave === 'mapasInternos' }));

import { DrawerDetalhesViagem } from './DrawerDetalhesViagem';

// SCRUM-294: onde a seção do histórico aparece na gaveta de detalhes.
const viagem = (parcial: Partial<Viagem> = {}) =>
  ({
    id: 4,
    solicitacao_id: 10,
    tipo_operacao: 'ADMINISTRATIVA',
    status: 'CONCLUIDA',
    origem: 'Sede',
    destino: 'LACEN',
    finalidade: null,
    solicitante_nome: 'Ana',
    veiculo_id: 1,
    veiculo_modelo: 'Spin',
    veiculo_placa: 'ABC1D23',
    motorista_id: 2,
    motorista_nome: 'João',
    km_inicial: 100,
    km_final: 130,
    data_hora_efetiva_saida: '2026-11-28T08:00:00-03:00',
    data_hora_efetiva_chegada: '2026-11-28T09:00:00-03:00',
    ...parcial,
  }) as Viagem;

const temSecao = () => screen.queryByRole('heading', { name: 'Histórico geográfico' }) !== null;

describe('DrawerDetalhesViagem e o histórico geográfico', () => {
  it('aparece para o gestor numa viagem concluída', () => {
    render(<DrawerDetalhesViagem viagem={viagem()} onClose={vi.fn()} />);
    expect(temSecao()).toBe(true);
  });

  it('não aparece na visão de quem só pediu a viagem', () => {
    render(<DrawerDetalhesViagem viagem={viagem()} onClose={vi.fn()} somentePropria />);
    expect(temSecao()).toBe(false);
  });

  it('não aparece antes de a viagem terminar', () => {
    render(<DrawerDetalhesViagem viagem={viagem({ status: 'EM_ANDAMENTO' })} onClose={vi.fn()} />);
    expect(temSecao()).toBe(false);
  });

  it('não aparece para perfil sem acesso ao GPS, nem com o mapa da operação desligado', () => {
    estado.perfil = 'SOLICITANTE';
    const { unmount } = render(<DrawerDetalhesViagem viagem={viagem()} onClose={vi.fn()} />);
    expect(temSecao()).toBe(false);
    unmount();
    estado.perfil = 'GESTOR_SVO';
    render(<DrawerDetalhesViagem viagem={viagem({ tipo_operacao: 'SVO' })} onClose={vi.fn()} />);
    expect(temSecao()).toBe(false);
  });
});
