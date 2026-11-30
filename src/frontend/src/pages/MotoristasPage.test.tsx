import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../services/api/http';
import { motoristasApi } from '../services/api/motoristasApi';
import type { Motorista } from '../types/motorista';
import type { Perfil } from '../types/usuario';
import MotoristasPage from './MotoristasPage';

const estado = vi.hoisted(() => ({ perfil: 'ADMINISTRADOR' as string, escrita: true }));

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ usuario: { id: 1, perfil: estado.perfil } }) }));
vi.mock('../config/recursosBackend', () => ({
  RECURSOS_BACKEND: new Proxy({}, { get: (_alvo, chave) => (chave === 'escritaMotoristas' ? estado.escrita : false) }),
  recursoAtivo: () => false,
}));
vi.mock('../services/api/motoristasApi', () => ({
  motoristasApi: { listar: vi.fn(), listarUsuariosElegiveis: vi.fn(async () => []), buscar: vi.fn(), criar: vi.fn(), atualizar: vi.fn() },
}));

// Dados sintéticos
const lista: Motorista[] = [
  { id: 1, usuario_id: 10, nome: 'Ana Frota', cnh_final: '7890', categoria_cnh: 'B', validade_cnh: '2030-12-31', tipo_motorista: 'FROTA', status: 'DISPONIVEL' },
  { id: 2, usuario_id: 11, nome: 'Beto SVO', cnh_final: '0001', categoria_cnh: 'D', validade_cnh: '2030-12-31', tipo_motorista: 'SVO', status: 'DISPONIVEL' },
];

async function renderizar(perfil: Perfil, escrita = true) {
  estado.perfil = perfil;
  estado.escrita = escrita;
  render(<MotoristasPage />);
  await screen.findByText('Ana Frota');
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(motoristasApi.listar).mockResolvedValue(lista);
});

describe('MotoristasPage (SCRUM-308)', () => {
  it('mostra a CNH mascarada e nunca o número integral', async () => {
    await renderizar('ADMINISTRADOR');

    expect(screen.getByText('•••••••7890')).toBeTruthy();
    expect(screen.getByPlaceholderText('Buscar por nome...')).toBeTruthy();
  });

  it('Administrador cadastra e edita os dois tipos', async () => {
    await renderizar('ADMINISTRADOR');

    expect(screen.getByRole('button', { name: 'Cadastrar motorista' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Editar CNH de Ana Frota' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Editar CNH de Beto SVO' })).toBeTruthy();
  });

  it('Gestor de Frota edita só motorista FROTA', async () => {
    await renderizar('GESTOR_FROTA');

    expect(screen.getByRole('button', { name: 'Editar CNH de Ana Frota' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Editar CNH de Beto SVO' })).toBeNull();
  });

  it('Gestor SVO edita só motorista SVO', async () => {
    await renderizar('GESTOR_SVO');

    expect(screen.queryByRole('button', { name: 'Editar CNH de Ana Frota' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Editar CNH de Beto SVO' })).toBeTruthy();
  });

  it('sem a flag, nenhuma ação de escrita aparece', async () => {
    await renderizar('ADMINISTRADOR', false);

    expect(screen.queryByRole('button', { name: 'Cadastrar motorista' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Editar CNH/ })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Ações' })).toBeNull();
  });

  it('abre o modal de cadastro', async () => {
    await renderizar('ADMINISTRADOR');

    fireEvent.click(screen.getByRole('button', { name: 'Cadastrar motorista' }));

    expect(await screen.findByRole('dialog', { name: 'Cadastrar Motorista' })).toBeTruthy();
    expect(motoristasApi.listarUsuariosElegiveis).toHaveBeenCalled();
  });
  it('confirma a gravação, mantém a tabela e permite retentar uma falha de atualização', async () => {
    const { cnh_final: _final, ...motorista } = lista[0];
    const salvo = { ...motorista, cnh_vencida: false };
    vi.mocked(motoristasApi.buscar).mockResolvedValueOnce({ ...salvo, numero_cnh: '01234567890', versao_cnh: 'sintetica' });
    vi.mocked(motoristasApi.atualizar).mockResolvedValueOnce(salvo);
    vi.mocked(motoristasApi.listar).mockResolvedValueOnce(lista).mockRejectedValueOnce(new Error('Servidor indisponível'));
    await renderizar('ADMINISTRADOR');

    fireEvent.click(screen.getByRole('button', { name: 'Editar CNH de Ana Frota' }));
    await screen.findByDisplayValue('01234567890');
    fireEvent.change(screen.getByLabelText(/Validade da CNH/), { target: { value: '2032-02-29' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar alterações' }));
    expect(await screen.findByText('Dados da CNH salvos.')).toBeTruthy();
    expect(await screen.findByRole('alert')).toHaveTextContent('Os dados exibidos podem estar desatualizados.');
    expect(screen.getByText('Ana Frota')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Tentar atualizar' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(motoristasApi.atualizar).toHaveBeenCalledTimes(1);
  });

  it('oculta ações se o servidor negar a associação, mesmo com a flag do cliente ligada', async () => {
    estado.perfil = 'GESTOR_SVO';
    estado.escrita = true;
    vi.mocked(motoristasApi.listar).mockRejectedValueOnce(new ApiError('Associação ausente', 403));
    render(<MotoristasPage />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Associação ausente');
    expect(screen.queryByRole('button', { name: 'Cadastrar motorista' })).toBeNull();
    expect(screen.queryByText('Ana Frota')).toBeNull();
  });
});
