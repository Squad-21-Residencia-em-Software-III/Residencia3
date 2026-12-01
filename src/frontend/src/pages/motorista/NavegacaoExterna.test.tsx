import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { Viagem } from '../../types/viagem';
import type { ViagensMotorista } from './useViagensMotorista';

const flags = vi.hoisted(() => ({ mapasInternos: true, mapasSvo: true } as Record<string, boolean>));
vi.mock('../../config/recursosBackend', () => ({ recursoAtivo: (chave: string) => flags[chave] ?? false }));

import { CartaoViagem } from './CartaoViagem';
import { NavegacaoExterna } from './NavegacaoExterna';

// SCRUM-286: navegação externa na área do motorista.

describe('NavegacaoExterna', () => {
  it('abre Google Maps e Waze fora do aplicativo, com nome que avisa', () => {
    render(<NavegacaoExterna destino={{ endereco: 'LACEN, Aracaju' }} rotulo="Destino" />);
    expect(screen.getByRole('navigation', { name: 'Navegar até: Destino' })).toBeInTheDocument();
    for (const nome of [/no Google Maps/, /no Waze/]) {
      const link = screen.getByRole('link', { name: nome });
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
      expect(link.getAttribute('href')).toMatch(/^https:\/\//);
      expect(link).toHaveAccessibleName(expect.stringContaining('abre outro aplicativo'));
    }
  });

  it('sem local, não mostra nada', () => {
    const { container } = render(<NavegacaoExterna destino={{ endereco: '' }} rotulo="Destino" />);
    expect(container).toBeEmptyDOMElement();
  });
});

function painel(parcial: Partial<ViagensMotorista> = {}): ViagensMotorista {
  return {
    isSvo: false,
    podeExecutar: true,
    saidaBloqueada: false,
    chegadasPendentes: new Set<number>(),
    abrirDetalhes: vi.fn(),
    setIniciando: vi.fn(),
    setFinalizando: vi.fn(),
    registrarChegada: vi.fn(),
    kmDoVeiculo: () => null,
    ...parcial,
  } as unknown as ViagensMotorista;
}

const viagem = (parcial: Partial<Viagem> = {}) =>
  ({
    id: 1,
    tipo_operacao: 'ADMINISTRATIVA',
    status: 'AGENDADA',
    origem: 'Sede',
    destino: 'LACEN, Aracaju',
    veiculo_placa: 'ABC1D23',
    veiculo_modelo: 'Spin',
    km_inicial: null,
    km_final: null,
    inicio_previsto: '2026-11-30T08:00:00-03:00',
    ...parcial,
  }) as Viagem;

describe('CartaoViagem com navegação', () => {
  it('viagem agendada ou em andamento: oferece navegar até o destino', () => {
    const { rerender } = render(<CartaoViagem viagem={viagem()} painel={painel()} />);
    expect(screen.getByRole('navigation', { name: 'Navegar até: Destino' })).toBeInTheDocument();
    rerender(<CartaoViagem viagem={viagem({ status: 'EM_ANDAMENTO', km_inicial: 10 })} painel={painel()} />);
    expect(screen.getByRole('navigation', { name: 'Navegar até: Destino' })).toBeInTheDocument();
  });

  it('coleta SVO a caminho: navega até o local; já no local, não (a entrega ainda não vem na viagem)', () => {
    const svo = painel({ isSvo: true });
    const { rerender } = render(
      <CartaoViagem viagem={viagem({ tipo_operacao: 'SVO', status: 'EM_ANDAMENTO', origem: null })} painel={svo} />,
    );
    expect(screen.getByRole('navigation', { name: 'Navegar até: Local da coleta' })).toBeInTheDocument();
    rerender(<CartaoViagem viagem={viagem({ tipo_operacao: 'SVO', status: 'NO_LOCAL', origem: null })} painel={svo} />);
    expect(screen.queryByRole('navigation', { name: /Navegar até/ })).not.toBeInTheDocument();
  });

  it('sem destino, viagem concluída ou mapa da operação desligado: não aparece', () => {
    const { rerender } = render(<CartaoViagem viagem={viagem({ destino: null })} painel={painel()} />);
    expect(screen.queryByRole('navigation', { name: /Navegar até/ })).not.toBeInTheDocument();
    rerender(<CartaoViagem viagem={viagem({ status: 'CONCLUIDA' })} painel={painel()} />);
    expect(screen.queryByRole('navigation', { name: /Navegar até/ })).not.toBeInTheDocument();
    flags.mapasInternos = false;
    rerender(<CartaoViagem viagem={viagem()} painel={painel()} />);
    expect(screen.queryByRole('navigation', { name: /Navegar até/ })).not.toBeInTheDocument();
    flags.mapasInternos = true;
  });

  it('a ação principal continua por último, mais perto do polegar', () => {
    render(<CartaoViagem viagem={viagem()} painel={painel()} />);
    const navegacao = screen.getByRole('navigation', { name: 'Navegar até: Destino' });
    const iniciar = screen.getByRole('button', { name: /Iniciar viagem/ });
    expect(navegacao.compareDocumentPosition(iniciar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
