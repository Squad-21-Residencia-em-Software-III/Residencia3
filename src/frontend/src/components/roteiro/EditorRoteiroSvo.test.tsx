import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorRoteiroSvo } from './EditorRoteiroSvo';
import { ATRASO_PREVIA_MS } from '../../hooks/usePreviaRota';
import { mapasApi } from '../../services/api/mapasApi';
import { roteiroSvoInicial, type RoteiroSvo } from '../../utils/roteiroSvo';

vi.mock('../../services/api/mapasApi', () => ({ mapasApi: { calcularRota: vi.fn() } }));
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
const L = (endereco: string) => ({ endereco, coordenadas: C });
const SEDE = L('Sede do SVO');

const inicial = () =>
  roteiroSvoInicial(
    [
      { ordemId: 1, localOcorrencia: L('Hospital A'), destino: L('SVO') },
      { ordemId: 2, localOcorrencia: L('Residência B'), destino: L('IML') },
    ],
    SEDE,
  );

function Montar({ roteiro, ...props }: { roteiro: RoteiroSvo } & Partial<Parameters<typeof EditorRoteiroSvo>[0]>) {
  const [valor, setValor] = useState(roteiro);
  return (
    <>
      <EditorRoteiroSvo roteiro={valor} onChange={setValor} {...props} />
      <div data-testid="seq">{valor.etapas.map((e) => `${e.tipo[0]}${e.ordemId}`).join(' ')}</div>
    </>
  );
}

const seq = () => screen.getByTestId('seq').textContent;
const previa = () => screen.getByTestId('previa-roteiro-svo').textContent;

describe('EditorRoteiroSvo', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(mapasApi.calcularRota).mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it('mostra saída e destino final na sede, e as etapas numeradas por ordem', () => {
    render(<Montar roteiro={inicial()} />);
    expect(screen.getByLabelText('Saída')).toHaveValue('Sede do SVO');
    expect(screen.getByLabelText('Destino final')).toHaveValue('Sede do SVO');
    expect(screen.getByLabelText('1. Coleta da ordem #1')).toHaveValue('Hospital A');
    expect(screen.getByLabelText('4. Entrega da ordem #2')).toHaveValue('IML');
  });

  it('a entrega não sobe acima da própria coleta', () => {
    render(<Montar roteiro={inicial()} />);
    expect(screen.getByRole('button', { name: 'Subir entrega da ordem #1' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Descer coleta da ordem #1' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Subir coleta da ordem #2' })).toBeEnabled();
  });

  it('junta as coletas, anuncia e mantém o foco num botão que funciona', () => {
    render(<Montar roteiro={inicial()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Subir coleta da ordem #2' }));
    expect(seq()).toBe('C1 C2 E1 E2');
    expect(screen.getByRole('status')).toHaveTextContent('Coleta da ordem #2 movida para a posição 2 de 4.');
    // Ainda pode subir (passar à frente da coleta #1), então o foco continua em "Subir".
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Subir coleta da ordem #2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Subir coleta da ordem #2' }));
    expect(seq()).toBe('C2 C1 E1 E2');
    // Chegou ao topo: o foco vai para "Descer".
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Descer coleta da ordem #2' }));
  });

  it('etapa realizada fica travada', () => {
    const r = inicial();
    r.etapas = r.etapas.map((e, i) => ({ ...e, id: 10 + i }));
    render(<Montar roteiro={r} etapasRealizadas={new Set([10])} />);
    expect(screen.getByLabelText('1. Coleta da ordem #1 (já realizada)')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Subir entrega da ordem #1' })).toBeDisabled();
  });

  it('mostra os problemas gerais e por etapa', () => {
    const r = inicial();
    render(
      <EditorRoteiroSvo
        roteiro={r}
        onChange={() => {}}
        problemas={[
          { campo: r.etapas[1]!.chave, mensagem: 'Informe o endereço da entrega da ordem #1.' },
          { campo: 'etapas', mensagem: 'Cada entrega precisa vir depois da coleta da mesma ordem.' },
        ]}
      />,
    );
    expect(screen.getByText('Informe o endereço da entrega da ordem #1.')).toBeInTheDocument();
    expect(screen.getByText('Cada entrega precisa vir depois da coleta da mesma ordem.')).toBeInTheDocument();
  });

  it('calcula a prévia da operação SVO com todos os pontos', async () => {
    vi.mocked(mapasApi.calcularRota).mockResolvedValue({
      aproximada: false, metodo: 'OSRM', distanciaMetros: 4200, geometria: 'abc', formatoGeometria: 'polyline5',
    });
    render(<Montar roteiro={inicial()} />);
    expect(previa()).toMatch(/Calculando/);
    await act(async () => { await vi.advanceTimersByTimeAsync(ATRASO_PREVIA_MS); });
    expect(vi.mocked(mapasApi.calcularRota).mock.calls[0]![0]).toMatchObject({ operacao: 'SVO', pontos: Array(6).fill(C) });
    expect(previa()).toBe('Rota calculada: 4,2 km.');
  });

  it('sem coordenada em alguma etapa, não calcula', async () => {
    const r = inicial();
    r.etapas[3] = { ...r.etapas[3]!, endereco: '', coordenadas: null };
    render(<Montar roteiro={r} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(ATRASO_PREVIA_MS); });
    expect(mapasApi.calcularRota).not.toHaveBeenCalled();
    expect(previa()).toMatch(/Escolha todos os locais/);
  });
});
