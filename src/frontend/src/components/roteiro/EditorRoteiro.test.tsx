import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ATRASO_PREVIA_MS, EditorRoteiro } from './EditorRoteiro';
import { mapasApi } from '../../services/api/mapasApi';
import { MAXIMO_PARADAS, novaParada, type RoteiroEditavel } from '../../utils/roteiroAdministrativo';

vi.mock('../../services/api/mapasApi', () => ({ mapasApi: { calcularRota: vi.fn() } }));

// O seletor real busca endereços e abre mapa; aqui basta um campo de texto com coordenada fixa.
vi.mock('../mapas/SeletorLocalMapa', () => ({
  SeletorLocalMapa: ({ label, valor, onChange, desabilitado, erro }: {
    label: string; valor: string; desabilitado?: boolean; erro?: string;
    onChange: (v: string, c: { latitude: number; longitude: number } | null) => void;
  }) => (
    <label>
      {label}
      <input
        value={valor}
        disabled={desabilitado}
        onChange={(e) => onChange(e.target.value, e.target.value ? { latitude: -10.9, longitude: -37 } : null)}
      />
      {erro && <span>{erro}</span>}
    </label>
  ),
}));

const C = { latitude: -10.9, longitude: -37 };

function inicial(paradas: { endereco: string; id?: number }[] = []): RoteiroEditavel {
  return {
    origem: { endereco: 'HEMOSE', coordenadas: C },
    destino: { endereco: 'LACEN', coordenadas: C },
    paradas: paradas.map((p) => ({ ...novaParada(), endereco: p.endereco, coordenadas: C, id: p.id })),
    retornarOrigem: false,
  };
}

function Montar({ roteiro, ...props }: { roteiro: RoteiroEditavel } & Partial<Parameters<typeof EditorRoteiro>[0]>) {
  const [valor, setValor] = useState(roteiro);
  return (
    <>
      <EditorRoteiro roteiro={valor} onChange={setValor} {...props} />
      <div data-testid="ordem">{valor.paradas.map((p) => p.endereco).join('|')}</div>
    </>
  );
}

const ordem = () => screen.getByTestId('ordem').textContent;
const previa = () => screen.getByTestId('previa-roteiro').textContent;

describe('EditorRoteiro', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(mapasApi.calcularRota).mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it('adiciona paradas até o limite de 8', () => {
    render(<Montar roteiro={inicial()} />);
    const adicionar = screen.getByRole('button', { name: /adicionar parada/i });
    for (let i = 0; i < MAXIMO_PARADAS; i += 1) fireEvent.click(adicionar);
    expect(screen.getAllByLabelText(/^Parada \d$/)).toHaveLength(MAXIMO_PARADAS);
    expect(adicionar).toBeDisabled();
    expect(screen.getByText(`Limite de ${MAXIMO_PARADAS} paradas atingido.`)).toBeInTheDocument();
  });

  it('reordena, anuncia e mantém o foco no botão da parada movida', () => {
    render(<Montar roteiro={inicial([{ endereco: 'P1' }, { endereco: 'P2' }, { endereco: 'P3' }])} />);
    fireEvent.click(screen.getByRole('button', { name: 'Descer parada 1' }));
    expect(ordem()).toBe('P2|P1|P3');
    expect(screen.getByRole('status')).toHaveTextContent('Parada movida para a posição 2 de 3.');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Descer parada 2' }));

    fireEvent.click(screen.getByRole('button', { name: 'Descer parada 2' }));
    expect(ordem()).toBe('P2|P3|P1');
    // Chegou na ponta: o foco vai para o botão que ainda funciona.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Subir parada 3' }));
    expect(screen.getByRole('button', { name: 'Descer parada 3' })).toBeDisabled();
  });

  it('remove a parada e leva o foco para a vizinha', () => {
    render(<Montar roteiro={inicial([{ endereco: 'P1' }, { endereco: 'P2' }])} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remover parada 1' }));
    expect(ordem()).toBe('P2');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Remover parada 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remover parada 1' }));
    expect(ordem()).toBe('');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /adicionar parada/i }));
  });

  it('parada realizada fica travada no lugar (Q17)', () => {
    render(
      <Montar
        roteiro={inicial([{ endereco: 'P1', id: 10 }, { endereco: 'P2', id: 11 }])}
        paradasRealizadas={new Set([10])}
      />,
    );
    expect(screen.getByLabelText('Parada 1 (já realizada)')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Remover parada 1' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Descer parada 1' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Subir parada 2' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Remover parada 2' })).toBeEnabled();
  });

  it('mostra os problemas recebidos no campo certo', () => {
    const r = inicial([{ endereco: '' }]);
    render(<EditorRoteiro roteiro={r} onChange={() => {}} problemas={[{ campo: `parada-${r.paradas[0]!.chave}`, mensagem: 'Informe o endereço da parada 1.' }]} />);
    expect(screen.getByText('Informe o endereço da parada 1.')).toBeInTheDocument();
  });

  it('calcula a prévia depois da pausa, com o retorno à origem', async () => {
    vi.mocked(mapasApi.calcularRota).mockResolvedValue({
      aproximada: false, metodo: 'OSRM', distanciaMetros: 12345, geometria: 'abc', formatoGeometria: 'polyline5',
    });
    render(<Montar roteiro={inicial([{ endereco: 'P1' }])} />);
    fireEvent.click(screen.getByLabelText('Retornar à origem no fim'));
    expect(previa()).toMatch(/Calculando/);
    await act(async () => { await vi.advanceTimersByTimeAsync(ATRASO_PREVIA_MS); });
    expect(mapasApi.calcularRota).toHaveBeenCalledTimes(1);
    expect(vi.mocked(mapasApi.calcularRota).mock.calls[0]![0]).toMatchObject({ pontos: [C, C, C], retornarOrigem: true, operacao: 'ADM' });
    expect(previa()).toBe('Rota calculada: 12,3 km.');
  });

  it('descarta a consulta antiga quando o roteiro muda', async () => {
    let resolver: (v: unknown) => void = () => {};
    vi.mocked(mapasApi.calcularRota)
      .mockReturnValueOnce(new Promise((r) => { resolver = r; }) as never)
      .mockResolvedValueOnce({ aproximada: true, metodo: 'HAVERSINE_APROXIMADO', distanciaMetros: 800, geometria: null, formatoGeometria: null });
    render(<Montar roteiro={inicial()} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(ATRASO_PREVIA_MS); });
    const primeira = vi.mocked(mapasApi.calcularRota).mock.calls[0]![0];
    fireEvent.click(screen.getByLabelText('Retornar à origem no fim'));
    expect(primeira.signal?.aborted).toBe(true);
    await act(async () => {
      resolver({ aproximada: false, metodo: 'OSRM', distanciaMetros: 99999, geometria: 'x', formatoGeometria: 'polyline5' });
      await vi.advanceTimersByTimeAsync(ATRASO_PREVIA_MS);
    });
    expect(previa()).toMatch(/^Distância aproximada em linha reta: 800 m\./);
  });

  it('sem coordenada em algum ponto, não calcula e explica (Q49)', async () => {
    render(<Montar roteiro={inicial()} />);
    fireEvent.click(screen.getByRole('button', { name: /adicionar parada/i }));
    await act(async () => { await vi.advanceTimersByTimeAsync(ATRASO_PREVIA_MS * 2); });
    expect(previa()).toMatch(/Escolha todos os locais/);
    // A primeira consulta, de antes da parada nova, foi cancelada sem resultado.
    expect(mapasApi.calcularRota).not.toHaveBeenCalled();
  });

  it('falha no serviço deixa continuar (Q47)', async () => {
    vi.mocked(mapasApi.calcularRota).mockRejectedValue(new Error('fora do ar'));
    render(<Montar roteiro={inicial()} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(ATRASO_PREVIA_MS); });
    expect(previa()).toMatch(/Você pode continuar e salvar a viagem mesmo assim/);
  });
});
