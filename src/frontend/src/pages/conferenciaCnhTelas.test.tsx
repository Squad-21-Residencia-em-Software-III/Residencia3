import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { motoristasApi } from '../services/api/motoristasApi';
import type { Motorista } from '../types/motorista';
import type { Perfil } from '../types/usuario';
import MotoristasPage from './MotoristasPage';

// SCRUM-310: coluna e ação de conferência na lista de motoristas.
const estado = vi.hoisted(() => ({ perfil: 'ADMINISTRADOR' as string, conferencia: true }));

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ usuario: { id: 1, perfil: estado.perfil } }) }));
vi.mock('../config/recursosBackend', () => ({
  RECURSOS_BACKEND: new Proxy({}, { get: (_alvo, chave) => (chave === 'conferenciaCnh' ? estado.conferencia : false) }),
  recursoAtivo: () => false,
}));
vi.mock('../services/api/motoristasApi', () => ({
  motoristasApi: { listar: vi.fn(), listarConferencias: vi.fn(() => new Promise(() => undefined)), registrarConferencia: vi.fn() },
}));

// Dados sintéticos
const lista: Motorista[] = [
  {
    id: 1, usuario_id: 10, nome: 'Ana Frota', cnh_final: '7890', categoria_cnh: 'B', validade_cnh: '2030-12-31',
    tipo_motorista: 'FROTA', status: 'DISPONIVEL',
    conferencia_cnh: { estado: 'CONFERIDA_MANUALMENTE', data_conferencia: '2026-11-29', fonte: 'PORTAL_SENATRAN', resultado: 'CONFERE', modo: 'MANUAL' },
  },
  {
    id: 2, usuario_id: 11, nome: 'Beto SVO', cnh_final: '0001', categoria_cnh: 'D', validade_cnh: '2030-12-31',
    tipo_motorista: 'SVO', status: 'DISPONIVEL',
    conferencia_cnh: { estado: 'INCONCLUSIVA', data_conferencia: '2026-11-28', fonte: 'PORTAL_SENATRAN', resultado: 'INCONCLUSIVA', modo: 'MANUAL' },
  },
];

async function renderizar(perfil: Perfil, conferencia = true) {
  estado.perfil = perfil;
  estado.conferencia = conferencia;
  render(<MotoristasPage />);
  await screen.findByText('Ana Frota');
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(motoristasApi.listar).mockResolvedValue(lista);
});

describe('MotoristasPage: conferência da CNH (SCRUM-310)', () => {
  it('mostra o estado da última conferência sem tratar inconclusiva como positiva', async () => {
    await renderizar('ADMINISTRADOR');

    expect(screen.getByRole('columnheader', { name: 'Conferência' })).toBeTruthy();
    expect(screen.getByText('Conferida manualmente')).toBeTruthy();
    expect(screen.getByText('Inconclusiva')).toBeTruthy();
    expect(screen.getByText('29/11/2026')).toBeTruthy();
  });

  it('Gestor de Frota confere só motorista FROTA; Gestor SVO só SVO', async () => {
    await renderizar('GESTOR_FROTA');
    fireEvent.click(screen.getByRole('button', { name: 'Ações do motorista Ana Frota' }));
    expect(screen.getByRole('menuitem', { name: 'Conferências' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ações do motorista Ana Frota' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ações do motorista Beto SVO' }));
    expect(screen.queryByRole('menuitem', { name: 'Conferências' })).toBeNull();
  });

  it('Gestor SVO confere só motorista SVO', async () => {
    await renderizar('GESTOR_SVO');
    fireEvent.click(screen.getByRole('button', { name: 'Ações do motorista Ana Frota' }));
    expect(screen.queryByRole('menuitem', { name: 'Conferências' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Ações do motorista Beto SVO' }));
    expect(screen.getByRole('menuitem', { name: 'Conferências' })).toBeTruthy();
  });

  it('linha fora da operação não mostra resumo nem ação, mesmo que algum chegue', async () => {
    await renderizar('GESTOR_FROTA');
    const linhaSvo = screen.getByText('Beto SVO').closest('tr')!;
    expect(linhaSvo.textContent).not.toContain('Inconclusiva');
    expect(linhaSvo.textContent).toContain('—');
  });

  it('resumo ausente na própria operação aparece como indisponível, não como "não verificada", e sem ação', async () => {
    vi.mocked(motoristasApi.listar).mockResolvedValue([{ ...lista[0]!, conferencia_cnh: undefined }, lista[1]!]);
    await renderizar('GESTOR_FROTA');
    const linhaFrota = screen.getByText('Ana Frota').closest('tr')!;
    expect(linhaFrota.textContent).toContain('Conferência indisponível');
    expect(linhaFrota.textContent).not.toContain('Não verificada');
    expect(screen.queryByRole('button', { name: 'Conferências da CNH de Ana Frota' })).toBeNull();
  });

  it('sem a flag, nem coluna nem ação aparecem', async () => {
    await renderizar('ADMINISTRADOR', false);
    expect(screen.queryByRole('columnheader', { name: 'Conferência' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Conferências da CNH/ })).toBeNull();
  });

  it('abre o histórico do motorista escolhido', async () => {
    await renderizar('ADMINISTRADOR');
    fireEvent.click(screen.getByRole('button', { name: 'Ações do motorista Beto SVO' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Conferências' }));
    expect(await screen.findByRole('dialog', { name: 'Conferências da CNH' })).toBeTruthy();
    expect(motoristasApi.listarConferencias).toHaveBeenCalledWith(2, expect.any(AbortSignal));
  });
});
