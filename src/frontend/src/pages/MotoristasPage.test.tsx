import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

describe('MotoristasPage: usuários motoristas sem CNH (SCRUM-314)', () => {
  const semCnh = [{ id: 30, nome: 'Caio Sem CNH', perfil: 'MOTORISTA_FROTA' as const }];

  it('avisa quem tem perfil de motorista mas ainda não aparece por falta de CNH', async () => {
    vi.mocked(motoristasApi.listarUsuariosElegiveis).mockResolvedValue(semCnh);
    await renderizar('GESTOR_FROTA');

    expect(await screen.findByText('1 usuário(s) com perfil de motorista sem CNH cadastrada')).toBeTruthy();
    expect(screen.getByText('Caio Sem CNH')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cadastrar CNH de Caio Sem CNH' })).toBeTruthy();
  });

  it('sem a flag de escrita, não consulta nem mostra o aviso', async () => {
    vi.mocked(motoristasApi.listarUsuariosElegiveis).mockResolvedValue(semCnh);
    await renderizar('ADMINISTRADOR', false);

    expect(screen.queryByText(/sem CNH cadastrada/)).toBeNull();
    expect(motoristasApi.listarUsuariosElegiveis).not.toHaveBeenCalled();
  });

  it('falha na consulta de pendentes não derruba a listagem', async () => {
    vi.mocked(motoristasApi.listarUsuariosElegiveis).mockRejectedValue(new Error('fora do ar'));
    await renderizar('ADMINISTRADOR');

    expect(screen.getByText('Beto SVO')).toBeTruthy();
    expect(screen.queryByText(/sem CNH cadastrada/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('cadastra pelo aviso, limpa a busca e mostra o novo motorista na lista', async () => {
    const novo: Motorista = { id: 3, usuario_id: 30, nome: 'Caio Sem CNH', cnh_final: '7890', categoria_cnh: 'B', validade_cnh: '2030-12-31', tipo_motorista: 'FROTA', status: 'DISPONIVEL' };
    vi.mocked(motoristasApi.listarUsuariosElegiveis).mockResolvedValueOnce(semCnh).mockResolvedValueOnce(semCnh).mockResolvedValue([]);
    vi.mocked(motoristasApi.criar).mockResolvedValueOnce({ ...novo, cnh_vencida: false });
    vi.mocked(motoristasApi.listar).mockResolvedValueOnce(lista).mockResolvedValue([...lista, novo]);
    await renderizar('ADMINISTRADOR');

    // Busca ativa: o pendente aparece na tabela e a busca esconde os demais
    fireEvent.change(screen.getByPlaceholderText('Buscar por nome...'), { target: { value: 'Caio' } });
    expect(screen.queryByText('Beto SVO')).toBeNull();

    fireEvent.click(await screen.findByRole('button', { name: 'Cadastrar CNH de Caio Sem CNH' }));
    const dialogo = await screen.findByRole('dialog', { name: 'Cadastrar Motorista' });
    await waitFor(() => expect((within(dialogo).getByLabelText(/Usuário motorista/) as HTMLSelectElement).value).toBe('30'));
    fireEvent.change(within(dialogo).getByLabelText(/Número da CNH/), { target: { value: '012.345.678-90' } });
    fireEvent.click(within(dialogo).getByRole('checkbox', { name: 'B' }));
    fireEvent.change(within(dialogo).getByLabelText(/Validade da CNH/), { target: { value: '2030-12-31' } });
    fireEvent.click(within(dialogo).getByRole('button', { name: /Cadastrar Motorista/ }));

    expect(await screen.findByText('Motorista "Caio Sem CNH" cadastrado e incluído na lista.')).toBeTruthy();
    expect(motoristasApi.criar).toHaveBeenCalledWith(expect.objectContaining({ usuario_id: 30 }));
    await waitFor(() => expect(screen.getByRole('cell', { name: /Caio Sem CNH/ })).toBeTruthy());
    expect(screen.getByText('Beto SVO')).toBeTruthy();
    expect((screen.getByPlaceholderText('Buscar por nome...') as HTMLInputElement).value).toBe('');
    await waitFor(() => expect(screen.queryByText(/sem CNH cadastrada/)).toBeNull());
  });
});

describe('MotoristasPage: ordenação e cards como filtro', () => {
  const nomesNaTabela = () =>
    screen.getAllByRole('row').slice(1).map((linha) => within(linha).getAllByRole('cell')[0].querySelector('strong')?.textContent);
  const equipe: Motorista[] = [
    { id: 1, usuario_id: 10, nome: 'Zeca Frota', cnh_final: '1111', categoria_cnh: 'B', validade_cnh: '2030-12-31', tipo_motorista: 'FROTA', status: 'EM_VIAGEM' },
    { id: 2, usuario_id: 11, nome: 'Bia Frota', cnh_final: '2222', categoria_cnh: 'B', validade_cnh: '2020-01-01', tipo_motorista: 'FROTA', status: 'DISPONIVEL',
      situacao_cnh: { situacao: 'VENCIDA', impedido_por_validade: true, validade: '2020-01-01', dias_para_vencimento: -100, pendencias: [], referencia: '2026-12-07', fonte: 'CADASTRO', conferencia: 'NAO_REALIZADA' } },
    { id: 3, usuario_id: 12, nome: 'Ana Frota', cnh_final: '3333', categoria_cnh: 'B', validade_cnh: '2030-12-31', tipo_motorista: 'FROTA', status: 'DISPONIVEL' },
  ];

  beforeEach(() => {
    vi.mocked(motoristasApi.listar).mockResolvedValue(equipe);
    vi.mocked(motoristasApi.listarUsuariosElegiveis).mockResolvedValue([{ id: 30, nome: 'Caio Sem CNH', perfil: 'MOTORISTA_FROTA' }]);
  });

  it('lista por disponibilidade e nome por padrão, com o usuário sem CNH como pendente no fim', async () => {
    estado.perfil = 'ADMINISTRADOR';
    estado.escrita = true;
    render(<MotoristasPage />);
    await screen.findByRole('cell', { name: /Caio Sem CNH/ });

    expect(nomesNaTabela()).toEqual(['Ana Frota', 'Bia Frota', 'Zeca Frota', 'Caio Sem CNH']);
    expect(screen.getByRole('columnheader', { name: /^Status/ })).toHaveAttribute('aria-sort', 'ascending');
    expect(screen.getByText('CNH pendente')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cadastrar CNH de Caio Sem CNH' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /^Motorista/ }));
    expect(nomesNaTabela()).toEqual(['Ana Frota', 'Bia Frota', 'Caio Sem CNH', 'Zeca Frota']);
    fireEvent.click(screen.getByRole('button', { name: /^Motorista/ }));
    expect(nomesNaTabela()).toEqual(['Zeca Frota', 'Caio Sem CNH', 'Bia Frota', 'Ana Frota']);
    expect(screen.getByRole('columnheader', { name: /^Motorista/ })).toHaveAttribute('aria-sort', 'descending');
  });

  it('os cards Total e Impedidos pela CNH são clicáveis e filtram a tabela', async () => {
    estado.perfil = 'ADMINISTRADOR';
    estado.escrita = true;
    render(<MotoristasPage />);
    await screen.findByRole('cell', { name: /Caio Sem CNH/ });

    const impedidos = screen.getByRole('button', { name: /Impedidos pela CNH/ });
    expect(impedidos).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(impedidos);
    expect(impedidos).toHaveAttribute('aria-pressed', 'true');
    expect(nomesNaTabela()).toEqual(['Bia Frota', 'Caio Sem CNH']);

    fireEvent.click(screen.getByRole('button', { name: /Disponíveis/ }));
    expect(impedidos).toHaveAttribute('aria-pressed', 'false');
    expect(nomesNaTabela()).toEqual(['Ana Frota', 'Bia Frota']);

    const total = screen.getByRole('button', { name: /Total de Motoristas/ });
    fireEvent.click(total);
    expect(total).toHaveAttribute('aria-pressed', 'true');
    expect(nomesNaTabela()).toEqual(['Ana Frota', 'Bia Frota', 'Zeca Frota', 'Caio Sem CNH']);
  });
});

describe('MotoristasPage: detalhes ao clicar no motorista', () => {
  it('abre o painel do motorista e do usuário com CNH pendente, sem abrir pelos botões de Ações', async () => {
    vi.mocked(motoristasApi.listarUsuariosElegiveis).mockResolvedValue([{ id: 30, nome: 'Caio Sem CNH', perfil: 'MOTORISTA_FROTA' }]);
    await renderizar('ADMINISTRADOR');
    await screen.findByRole('cell', { name: /Caio Sem CNH/ });

    fireEvent.click(screen.getByRole('button', { name: 'Editar CNH de Ana Frota' }));
    expect(screen.queryByText('Situação da CNH')).toBeNull();
    fireEvent.click(within(await screen.findByRole('dialog')).getAllByRole('button', { name: /Fechar|Cancelar/ })[0]);

    const linhaAna = screen.getByText('Ana Frota').closest('tr')!;
    fireEvent.click(linhaAna);
    expect(await screen.findByText('Situação da CNH')).toBeTruthy();
    expect(linhaAna).toHaveAttribute('data-selecionada');
    expect(screen.getByRole('button', { name: 'Editar CNH' })).toBeTruthy();

    fireEvent.click(screen.getByText('Caio Sem CNH').closest('tr')!);
    expect(await screen.findByText('Não cadastrada', { selector: 'dd span' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cadastrar CNH' }));
    expect(await screen.findByRole('dialog', { name: 'Cadastrar Motorista' })).toBeTruthy();
  });
});
