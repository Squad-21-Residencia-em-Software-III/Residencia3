import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ModalNovaSolicitacao } from './ModalNovaSolicitacao';
import { recursoAtivo } from '../../config/recursosBackend';

vi.mock('../../config/recursosBackend', () => ({ recursoAtivo: vi.fn(() => false) }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ usuario: { nome: 'Pessoa Solicitante' } }) }));
vi.mock('../../services/api/unidadesApi', () => ({
  unidadesApi: { listarOpcoes: vi.fn(async () => [{ id: 3, nome: 'HEMOSE' }]) },
}));
// O editor real tem testes próprios; aqui um botão monta um roteiro com uma parada.
vi.mock('../../components/roteiro/EditorRoteiro', async (original) => ({
  ...(await original<typeof import('../../components/roteiro/EditorRoteiro')>()),
  EditorRoteiro: ({ onChange }: { onChange: (r: unknown) => void }) => (
    <button
      type="button"
      onClick={() => onChange({
        origem: { endereco: 'Sede FSPH', coordenadas: { latitude: -10.9, longitude: -37.05 } },
        destino: { endereco: 'HUSE', coordenadas: null },
        paradas: [{ chave: 'p1', endereco: 'Parada A', coordenadas: null }],
        retornarOrigem: true,
      })}
    >
      Montar roteiro de teste
    </button>
  ),
}));

async function preencherComum(user: ReturnType<typeof userEvent.setup>) {
  await user.selectOptions(await screen.findByLabelText(/Unidade/), '3');
  await user.type(screen.getByLabelText(/Finalidade Institucional/), 'Levar documentos');
}

describe('Nova solicitação com paradas (SCRUM-282)', () => {
  it('chave desligada: campos de texto e envio igual ao de antes', async () => {
    vi.mocked(recursoAtivo).mockReturnValue(false);
    const onSalvar = vi.fn(async () => {});
    const user = userEvent.setup();
    render(<ModalNovaSolicitacao onClose={vi.fn()} onSalvar={onSalvar} />);
    await preencherComum(user);
    await user.type(screen.getByLabelText('Local de Origem'), 'Sede');
    await user.type(screen.getByLabelText('Local de Destino'), 'HUSE');
    await user.click(screen.getByRole('button', { name: 'Cadastrar Solicitação' }));
    await waitFor(() => expect(onSalvar).toHaveBeenCalledTimes(1));
    const enviado = (onSalvar.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(enviado).toMatchObject({ origem: 'Sede', destino: 'HUSE' });
    expect(enviado).not.toHaveProperty('roteiro');
    expect(enviado).not.toHaveProperty('origem_lat');
  });

  it('chave ligada: usa o editor e envia coordenadas e paradas no formato da 281', async () => {
    vi.mocked(recursoAtivo).mockImplementation((r: string) => r === 'multiplasParadas');
    const onSalvar = vi.fn(async () => {});
    const user = userEvent.setup();
    render(<ModalNovaSolicitacao onClose={vi.fn()} onSalvar={onSalvar} />);
    expect(screen.queryByLabelText('Local de Origem')).not.toBeInTheDocument();
    await preencherComum(user);

    await user.click(screen.getByRole('button', { name: 'Cadastrar Solicitação' }));
    expect(screen.getByText(/Confira o roteiro/)).toBeInTheDocument();
    expect(onSalvar).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Montar roteiro de teste' }));
    await user.click(screen.getByRole('button', { name: 'Cadastrar Solicitação' }));
    await waitFor(() => expect(onSalvar).toHaveBeenCalledTimes(1));
    expect((onSalvar.mock.calls[0] as unknown as [Record<string, unknown>])[0]).toMatchObject({
      origem: 'Sede FSPH',
      destino: 'HUSE',
      origem_lat: -10.9,
      origem_lng: -37.05,
      roteiro: { paradas: [{ endereco: 'Parada A', coordenadas: null }], retornarOrigem: true },
    });
  });
});
