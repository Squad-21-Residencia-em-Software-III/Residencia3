import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../../services/api/http';
import { motoristasApi } from '../../services/api/motoristasApi';
import type { MotoristaDetalhe } from '../../types/motorista';
import { alternarLetraCategoria, cnhVencida, combinarCategorias, erroCategoriaCnh, erroNumeroCnh, erroValidadeCnh, normalizarCnh } from '../../utils/cnh';
import { ModalMotorista } from './ModalMotorista';

vi.mock('../../services/api/motoristasApi', () => ({
  motoristasApi: { listarUsuariosElegiveis: vi.fn(), buscar: vi.fn(), criar: vi.fn(), atualizar: vi.fn() },
}));

// Dados sintéticos
const detalhe: MotoristaDetalhe = {
  id: 9,
  usuario_id: 5,
  nome: 'Motorista Sintético',
  numero_cnh: '01234567890',
  categoria_cnh: 'AB',
  validade_cnh: '2030-12-31',
  tipo_motorista: 'FROTA',
  status: 'DISPONIVEL',
  cnh_vencida: false,
  versao_cnh: 'versao-sintetica',
};

const campo = (rotulo: RegExp) => screen.getByLabelText(rotulo) as HTMLInputElement;
const digitar = (rotulo: RegExp, valor: string) => fireEvent.change(campo(rotulo), { target: { value: valor } });
const salvar = (nome: RegExp) => fireEvent.click(screen.getByRole('button', { name: nome }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(motoristasApi.listarUsuariosElegiveis).mockResolvedValue([
    { id: 5, nome: 'Ana Frota', perfil: 'MOTORISTA_FROTA' },
    { id: 6, nome: 'Beto SVO', perfil: 'MOTORISTA_SVO' },
  ]);
  vi.mocked(motoristasApi.buscar).mockResolvedValue(detalhe);
  vi.mocked(motoristasApi.criar).mockResolvedValue(detalhe);
  vi.mocked(motoristasApi.atualizar).mockResolvedValue(detalhe);
});

async function abrirCriacao() {
  const onSalvo = vi.fn();
  const onClose = vi.fn();
  render(<ModalMotorista modo="criar" onClose={onClose} onSalvo={onSalvo} />);
  await screen.findByRole('option', { name: 'Ana Frota' });
  return { onSalvo, onClose };
}

describe('ModalMotorista: cadastro', () => {
  it('SCRUM-314: pré-seleciona o usuário vindo do aviso e ignora id que não é elegível', async () => {
    const { unmount } = render(<ModalMotorista modo="criar" usuarioInicialId={6} onClose={vi.fn()} onSalvo={vi.fn()} />);
    await screen.findByRole('option', { name: 'Beto SVO' });
    await waitFor(() => expect(campo(/Usuário motorista/).value).toBe('6'));
    expect(campo(/Tipo de motorista/).value).toBe('SVO');
    unmount();

    render(<ModalMotorista modo="criar" usuarioInicialId={99} onClose={vi.fn()} onSalvo={vi.fn()} />);
    await screen.findByRole('option', { name: 'Ana Frota' });
    expect(campo(/Usuário motorista/).value).toBe('');
  });

  it('envia usuário, número normalizado com zeros e categoria combinada, sem tipo nem status', async () => {
    const { onSalvo, onClose } = await abrirCriacao();

    fireEvent.change(campo(/Usuário motorista/), { target: { value: '5' } });
    expect(campo(/Tipo de motorista/).value).toBe('Frota Administrativa');
    digitar(/Número da CNH/, '012.345.678-90');
    fireEvent.click(screen.getByRole('checkbox', { name: 'D' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'A' }));
    digitar(/Validade da CNH/, '2030-12-31');
    salvar(/Cadastrar Motorista/);

    await waitFor(() => expect(onSalvo).toHaveBeenCalledWith(detalhe));
    expect(motoristasApi.criar).toHaveBeenCalledWith({
      usuario_id: 5,
      numero_cnh: '01234567890',
      categoria_cnh: 'AD',
      validade_cnh: '2030-12-31',
    });
    expect(onClose).toHaveBeenCalled();
  });

  it('mostra os erros de cada campo antes de chamar o servidor', async () => {
    await abrirCriacao();

    digitar(/Número da CNH/, '1234');
    digitar(/Validade da CNH/, '2027-02-30');
    salvar(/Cadastrar Motorista/);

    expect(await screen.findByText('Selecione o usuário motorista.')).toBeTruthy();
    expect(screen.getByText(/A CNH deve conter 11 dígitos/)).toBeTruthy();
    expect(screen.getByText('Selecione ao menos uma categoria.')).toBeTruthy();
    // O campo de data do navegador descarta a data impossível; a função pura cobre o caso abaixo
    expect(screen.getByText('Informe a validade da CNH.')).toBeTruthy();
    expect(campo(/Número da CNH/).getAttribute('aria-invalid')).toBe('true');
    expect(motoristasApi.criar).not.toHaveBeenCalled();
  });

  it('SCRUM-316: marcar outra categoria entre B–E troca a anterior; A continua somando', async () => {
    await abrirCriacao();

    fireEvent.click(screen.getByRole('checkbox', { name: 'B' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'C' }));
    expect(screen.getByRole('checkbox', { name: 'B' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'C' })).toBeChecked();
    fireEvent.click(screen.getByRole('checkbox', { name: 'A' }));
    expect(screen.getByRole('checkbox', { name: 'C' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'A' })).toBeChecked();
    salvar(/Cadastrar Motorista/);

    expect(await screen.findByText('Selecione o usuário motorista.')).toBeTruthy();
    expect(screen.queryByText(/Combinação não aprovada/)).toBeNull();
  });

  it('409 de CNH duplicada aparece no campo do número', async () => {
    vi.mocked(motoristasApi.criar).mockRejectedValueOnce(
      new ApiError('Já existe um motorista cadastrado com esta CNH', 409, [], 'CNH_DUPLICADA'),
    );
    const { onSalvo } = await abrirCriacao();

    fireEvent.change(campo(/Usuário motorista/), { target: { value: '5' } });
    digitar(/Número da CNH/, '01234567890');
    fireEvent.click(screen.getByRole('checkbox', { name: 'B' }));
    digitar(/Validade da CNH/, '2030-12-31');
    salvar(/Cadastrar Motorista/);

    expect(await screen.findByText('Já existe um motorista cadastrado com esta CNH')).toBeTruthy();
    expect(campo(/Número da CNH/).getAttribute('aria-invalid')).toBe('true');
    expect(onSalvo).not.toHaveBeenCalled();
  });

  it('erros de validação do servidor vão para o campo indicado em detalhes', async () => {
    vi.mocked(motoristasApi.criar).mockRejectedValueOnce(
      new ApiError('Dados inválidos', 400, [{ campo: 'validade_cnh', mensagem: 'A validade deve estar entre 2000-01-01 e 2099-12-31' }]),
    );
    await abrirCriacao();

    fireEvent.change(campo(/Usuário motorista/), { target: { value: '6' } });
    digitar(/Número da CNH/, '01234567890');
    fireEvent.click(screen.getByRole('checkbox', { name: 'D' }));
    digitar(/Validade da CNH/, '2030-12-31');
    salvar(/Cadastrar Motorista/);

    expect(await screen.findByText('A validade deve estar entre 2000-01-01 e 2099-12-31')).toBeTruthy();
    expect(campo(/Validade da CNH/).getAttribute('aria-invalid')).toBe('true');
  });

  it('CNH vencida gera aviso, não bloqueio', async () => {
    await abrirCriacao();

    fireEvent.change(campo(/Usuário motorista/), { target: { value: '5' } });
    digitar(/Número da CNH/, '01234567890');
    fireEvent.click(screen.getByRole('checkbox', { name: 'B' }));
    digitar(/Validade da CNH/, '2020-01-01');

    expect(screen.getByText(/Esta CNH está vencida/)).toBeTruthy();
    salvar(/Cadastrar Motorista/);
    await waitFor(() => expect(motoristasApi.criar).toHaveBeenCalled());
  });
});

describe('ModalMotorista: edição', () => {
  async function abrirEdicao() {
    render(<ModalMotorista modo="editar" motoristaId={9} onClose={vi.fn()} onSalvo={vi.fn()} />);
    await waitFor(() => expect(campo(/Número da CNH/).value).toBe('01234567890'));
  }

  it('carrega o detalhe e envia só o campo alterado', async () => {
    await abrirEdicao();

    expect(screen.getByDisplayValue('Motorista Sintético')).toBeTruthy();
    expect(campo(/Tipo de motorista/).value).toBe('Frota Administrativa');
    expect((screen.getByRole('checkbox', { name: 'A' }) as HTMLInputElement).checked).toBe(true);
    digitar(/Validade da CNH/, '2031-01-15');
    salvar(/Salvar alterações/);

    await waitFor(() => expect(motoristasApi.atualizar).toHaveBeenCalledWith(9, { validade_cnh: '2031-01-15' }, detalhe.versao_cnh));
  });

  it('não chama o servidor sem alteração', async () => {
    await abrirEdicao();

    salvar(/Salvar alterações/);

    expect(await screen.findByText('Nenhuma alteração para salvar.')).toBeTruthy();
    expect(motoristasApi.atualizar).not.toHaveBeenCalled();
  });

  it('número com separadores equivalente ao atual não conta como alteração', async () => {
    await abrirEdicao();

    digitar(/Número da CNH/, '012.345.678-90');
    fireEvent.click(screen.getByRole('checkbox', { name: 'B' }));
    salvar(/Salvar alterações/);

    await waitFor(() => expect(motoristasApi.atualizar).toHaveBeenCalledWith(9, { categoria_cnh: 'A' }, detalhe.versao_cnh));
  });
});

describe('ModalMotorista: recuperação e concorrência', () => {
  it.each([403, 404, 503])('bloqueia a edição após falha %s e permite recarregar', async (status) => {
    vi.mocked(motoristasApi.buscar).mockRejectedValueOnce(new ApiError('Cadastro indisponível', status));
    render(<ModalMotorista modo="editar" motoristaId={9} onClose={vi.fn()} onSalvo={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Cadastro indisponível');
    expect(campo(/Número da CNH/)).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'B' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Salvar alterações' })).toBeDisabled();
    fireEvent.submit(campo(/Número da CNH/).form!);
    expect(motoristasApi.atualizar).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    await waitFor(() => expect(campo(/Número da CNH/)).toHaveValue(detalhe.numero_cnh));
    expect(campo(/Número da CNH/)).toBeEnabled();
  });

  it('ignora respostas atrasadas ao trocar de motorista e limpa os campos imediatamente', async () => {
    let resolver!: (valor: MotoristaDetalhe) => void;
    vi.mocked(motoristasApi.buscar).mockReturnValueOnce(new Promise((resolve) => { resolver = resolve; }));
    const segundo = { ...detalhe, id: 10, nome: 'Segundo Sintético', numero_cnh: '09876543210' };
    vi.mocked(motoristasApi.buscar).mockResolvedValueOnce(segundo);
    const props = { modo: 'editar' as const, onClose: vi.fn(), onSalvo: vi.fn() };
    const { rerender } = render(<ModalMotorista {...props} motoristaId={9} />);
    const sinal = vi.mocked(motoristasApi.buscar).mock.calls[0][1];

    rerender(<ModalMotorista {...props} motoristaId={10} />);
    expect(sinal?.aborted).toBe(true);
    await screen.findByDisplayValue(segundo.nome);
    await act(async () => resolver(detalhe));
    expect(campo(/Número da CNH/)).toHaveValue(segundo.numero_cnh);
    expect(screen.queryByDisplayValue(detalhe.nome)).toBeNull();
    expect(screen.getByRole('dialog').parentElement?.parentElement).toBe(document.body);
  });

  it('cancela uma consulta estagnada e mantém o formulário bloqueado', () => {
    vi.useFakeTimers();
    try {
      vi.mocked(motoristasApi.buscar).mockReturnValueOnce(new Promise(() => undefined));
      render(<ModalMotorista modo="editar" motoristaId={9} onClose={vi.fn()} onSalvo={vi.fn()} />);
      act(() => { vi.advanceTimersByTime(15_000); });
      expect(screen.getByRole('alert')).toHaveTextContent('O carregamento demorou');
      expect(vi.mocked(motoristasApi.buscar).mock.calls[0][1]?.aborted).toBe(true);
      expect(campo(/Número da CNH/)).toBeDisabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('bloqueia submissão repetida, campos, Escape e cancelamento durante a gravação', async () => {
    let concluir!: (valor: MotoristaDetalhe) => void;
    vi.mocked(motoristasApi.atualizar).mockReturnValueOnce(new Promise((resolve) => { concluir = resolve; }));
    const props = { modo: 'editar' as const, motoristaId: 9, onClose: vi.fn(), onSalvo: vi.fn() };
    render(<ModalMotorista {...props} />);
    await screen.findByDisplayValue(detalhe.nome);
    digitar(/Validade da CNH/, '2031-01-15');

    act(() => {
      fireEvent.submit(campo(/Número da CNH/).form!);
      fireEvent.submit(campo(/Número da CNH/).form!);
    });
    expect(motoristasApi.atualizar).toHaveBeenCalledTimes(1);
    expect(campo(/Validade da CNH/)).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Fechar' })).toBeDisabled();
    // SCRUM-325: o X é a única saída; não há "Cancelar" repetindo a mesma ação.
    expect(screen.queryByRole('button', { name: 'Cancelar' })).not.toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(props.onClose).not.toHaveBeenCalled();

    await act(async () => concluir(detalhe));
    expect(props.onClose).toHaveBeenCalledTimes(1);
    expect(props.onSalvo).toHaveBeenCalledTimes(1);
  });

  it('limpa os dados sensíveis e pede recarga depois de um conflito de versão', async () => {
    vi.mocked(motoristasApi.atualizar).mockRejectedValueOnce(new ApiError('Recarregue o cadastro', 409, [], 'CNH_DESATUALIZADA'));
    render(<ModalMotorista modo="editar" motoristaId={9} onClose={vi.fn()} onSalvo={vi.fn()} />);
    await screen.findByDisplayValue(detalhe.nome);
    digitar(/Validade da CNH/, '2031-01-15');
    salvar(/Salvar alterações/);

    expect(await screen.findByRole('alert')).toHaveTextContent('Recarregue o cadastro');
    expect(campo(/Número da CNH/)).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Salvar alterações' })).toBeDisabled();
  });

  it.each([['b', 'B'], ['B ', 'B'], ['ab', 'AB']])('apresenta categoria legada %s e só a envia mediante confirmação', async (bruta, esperada) => {
    vi.mocked(motoristasApi.buscar).mockResolvedValueOnce({ ...detalhe, categoria_cnh: bruta });
    render(<ModalMotorista modo="editar" motoristaId={9} onClose={vi.fn()} onSalvo={vi.fn()} />);
    const confirmar = await screen.findByRole('button', { name: 'Confirmar categoria ' + esperada });
    for (const letra of esperada) expect(screen.getByRole('checkbox', { name: letra })).toBeChecked();
    fireEvent.click(confirmar);
    salvar(/Salvar alterações/);
    await waitFor(() => expect(motoristasApi.atualizar).toHaveBeenCalledWith(9, { categoria_cnh: esperada }, detalhe.versao_cnh));
  });

  it.each(['012.345.678-90', '01\u00a02345\u200767890', '01234/567890'])('corrige somente a validade de registros com número legado', async (numero_cnh) => {
    vi.mocked(motoristasApi.buscar).mockResolvedValueOnce({ ...detalhe, categoria_cnh: 'b ', numero_cnh });
    render(<ModalMotorista modo="editar" motoristaId={9} onClose={vi.fn()} onSalvo={vi.fn()} />);
    await screen.findByDisplayValue(detalhe.nome);
    digitar(/Validade da CNH/, '2031-01-15');
    salvar(/Salvar alterações/);
    await waitFor(() => expect(motoristasApi.atualizar).toHaveBeenCalledWith(9, { validade_cnh: '2031-01-15' }, detalhe.versao_cnh));
  });

  it('SCRUM-316: sobe de B para D na edição sem precisar desmarcar o B', async () => {
    vi.mocked(motoristasApi.buscar).mockResolvedValueOnce({ ...detalhe, categoria_cnh: 'B' });
    render(<ModalMotorista modo="editar" motoristaId={9} onClose={vi.fn()} onSalvo={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'B' })).toBeChecked());
    fireEvent.click(screen.getByRole('checkbox', { name: 'D' }));
    expect(screen.getByRole('checkbox', { name: 'B' })).not.toBeChecked();
    salvar(/Salvar alterações/);
    await waitFor(() => expect(motoristasApi.atualizar).toHaveBeenCalledWith(9, { categoria_cnh: 'D' }, detalhe.versao_cnh));
  });

  it.each(['B/X', 'BC', 'ACC'])('exige decisão explícita para a categoria legada %s', async (categoria_cnh) => {
    vi.mocked(motoristasApi.buscar).mockResolvedValueOnce({ ...detalhe, categoria_cnh });
    render(<ModalMotorista modo="editar" motoristaId={9} onClose={vi.fn()} onSalvo={vi.fn()} />);
    expect(await screen.findByText(/Confirme a habilitação/)).toHaveTextContent(categoria_cnh);
    const categoriaB = screen.getByRole('checkbox', { name: 'B' });
    expect(categoriaB).not.toBeChecked();
    fireEvent.click(categoriaB);
    salvar(/Salvar alterações/);
    await waitFor(() => expect(motoristasApi.atualizar).toHaveBeenCalledWith(9, { categoria_cnh: 'B' }, detalhe.versao_cnh));
  });
});

describe('regras de CNH no cliente', () => {
  it('espelham as do servidor', () => {
    expect(normalizarCnh(' 000.123.456-78 ')).toBe('00012345678');
    expect(normalizarCnh('\ufeff000\u00a0123\u2007456\u202f78')).toBe('00012345678');
    expect(normalizarCnh('000123\u008545678')).toBe('000123\u008545678');
    expect(erroValidadeCnh('2030-12-31\n')).toBe('Data de validade inválida.');
    expect(erroNumeroCnh('00012345678')).toBeNull();
    expect(erroNumeroCnh('00000000000')).toBe('Número de CNH inválido.');
    expect(erroNumeroCnh('0001234567A')).toMatch(/11 dígitos/);
    expect(combinarCategorias(['E', 'A'])).toBe('AE');
    expect(erroCategoriaCnh('AE')).toBeNull();
    expect(erroCategoriaCnh('BC')).toMatch(/não aprovada/);
    // SCRUM-316: a seleção nunca produz combinação recusada
    expect(alternarLetraCategoria(['B'], 'D')).toEqual(['D']);
    expect(alternarLetraCategoria(['A', 'B'], 'E')).toEqual(['A', 'E']);
    expect(alternarLetraCategoria(['C'], 'A')).toEqual(['C', 'A']);
    expect(alternarLetraCategoria(['A', 'D'], 'D')).toEqual(['A']);
    for (const a of ['A', 'B', 'C', 'D', 'E']) for (const b of ['A', 'B', 'C', 'D', 'E']) {
      const letras = alternarLetraCategoria(alternarLetraCategoria([], a), b);
      if (letras.length) expect(erroCategoriaCnh(combinarCategorias(letras))).toBeNull();
    }
    expect(erroValidadeCnh('2028-02-29')).toBeNull();
    expect(erroValidadeCnh('2027-02-29')).toBe('Data de validade inválida.');
    expect(erroValidadeCnh('1999-12-31')).toMatch(/entre/);
    expect(cnhVencida('2029-12-30', '2029-12-31')).toBe(true);
    expect(cnhVencida('2029-12-31', '2029-12-31')).toBe(false);
  });
});
