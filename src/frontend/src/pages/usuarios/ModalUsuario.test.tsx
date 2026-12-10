import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ModalUsuario } from './ModalUsuario';

const authOpcional = vi.hoisted(() => ({ valor: null as any }));
vi.mock('../../contexts/AuthContext', () => ({ useAuthOpcional: () => authOpcional.valor }));
vi.mock('../../services/api/classesAcessoApi', () => ({ classesAcessoApi: { listar: vi.fn() } }));

function autorizacaoComFrotas(operacoes: Array<'ADM' | 'SVO'>) {
  return {
    modo: 'CLASSE',
    versao_autorizacao: 1,
    classe: { id: 1, nome: 'Classe teste', codigo_legado: 'ADMINISTRADOR', versao_permissoes: 1, protegida: true },
    operacoes,
    associado_svo: true,
    capacidades: operacoes.map((operacao) => ({
      codigo: 'motoristas.criar', modulo: 'motoristas', operacao, alcance: 'OPERACAO', reservada: false,
    })),
    condicionadas: [],
  };
}

function preencherCamposObrigatorios() {
  fireEvent.change(screen.getByLabelText(/Nome Completo \*/i), { target: { value: 'Novo Motorista' } });
  fireEvent.change(screen.getByLabelText(/E-mail Institucional \*/i), { target: { value: 'motorista@teste.com' } });
  fireEvent.change(screen.getByPlaceholderText('Mínimo de 8 caracteres'), { target: { value: 'Senha@123' } });
  fireEvent.change(screen.getByPlaceholderText('Digite a mesma senha'), { target: { value: 'Senha@123' } });
}

describe('ModalUsuario', () => {
  beforeEach(() => {
    authOpcional.valor = null;
  });

  it('deve manter o modal aberto e exibir erro quando onSalvar falhar', async () => {
    const onSalvar = vi.fn().mockRejectedValue(new Error('E-mail já está em uso'));
    const onClose = vi.fn();

    render(
      <ModalUsuario
        emailsExistentes={[]}
        onClose={onClose}
        onSalvar={onSalvar}
      />,
    );

    fireEvent.change(screen.getByLabelText(/Nome Completo \*/i), {
      target: { value: 'Novo Usuario' },
    });
    fireEvent.change(screen.getByLabelText(/E-mail Institucional \*/i), {
      target: { value: 'novo@teste.com' },
    });
    fireEvent.change(screen.getByPlaceholderText('Mínimo de 8 caracteres'), {
      target: { value: 'Senha@123' },
    });
    fireEvent.change(screen.getByPlaceholderText('Digite a mesma senha'), {
      target: { value: 'Senha@123' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Cadastrar Usuário/i }));

    await waitFor(() => {
      expect(screen.getByText('E-mail já está em uso')).toBeInTheDocument();
    });

    expect(onSalvar).toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('deve fechar somente após sucesso na requisição', async () => {
    const onSalvar = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    render(
      <ModalUsuario
        emailsExistentes={[]}
        onClose={onClose}
        onSalvar={onSalvar}
      />,
    );

    fireEvent.change(screen.getByLabelText(/Nome Completo \*/i), {
      target: { value: 'Novo Usuario' },
    });
    fireEvent.change(screen.getByLabelText(/E-mail Institucional \*/i), {
      target: { value: 'novo@teste.com' },
    });
    fireEvent.change(screen.getByPlaceholderText('Mínimo de 8 caracteres'), {
      target: { value: 'Senha@123' },
    });
    fireEvent.change(screen.getByPlaceholderText('Digite a mesma senha'), {
      target: { value: 'Senha@123' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Cadastrar Usuário/i }));

    await waitFor(() => {
      expect(onSalvar).toHaveBeenCalledWith(
        expect.objectContaining({
          nome: 'Novo Usuario',
          email: 'novo@teste.com',
          senha: 'Senha@123',
        }),
      );
      expect(onClose).toHaveBeenCalled();
    });
  });

  it('deve barrar senha que excede 72 bytes UTF-8 mesmo com menos de 72 caracteres', async () => {
    const onSalvar = vi.fn();
    const onClose = vi.fn();

    render(
      <ModalUsuario
        emailsExistentes={[]}
        onClose={onClose}
        onSalvar={onSalvar}
      />,
    );

    const senhaMultiByte = 'Aa1!' + 'é'.repeat(35);
    fireEvent.change(screen.getByLabelText(/Nome Completo \*/i), {
      target: { value: 'Novo Usuario' },
    });
    fireEvent.change(screen.getByLabelText(/E-mail Institucional \*/i), {
      target: { value: 'novo@teste.com' },
    });
    fireEvent.change(screen.getByPlaceholderText('Mínimo de 8 caracteres'), {
      target: { value: senhaMultiByte },
    });
    fireEvent.change(screen.getByPlaceholderText('Digite a mesma senha'), {
      target: { value: senhaMultiByte },
    });

    fireEvent.click(screen.getByRole('button', { name: /Cadastrar Usuário/i }));

    expect(
      (await screen.findAllByText(/A senha deve ter no máximo 72 bytes/i)).length,
    ).toBeGreaterThan(0);
    expect(onSalvar).not.toHaveBeenCalled();
  });

  it.each(['sem contexto', 'autorização nula'] as const)('não libera dados da CNH com %s', (_caso) => {
    if (_caso === 'autorização nula') {
      authOpcional.valor = {
        usuario: { id: 1, perfil: 'ADMINISTRADOR' },
        autorizacao: null,
      };
    }
    render(<ModalUsuario emailsExistentes={[]} onClose={vi.fn()} onSalvar={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Perfil de Acesso *'), { target: { value: 'MOTORISTA_FROTA' } });

    expect(screen.getByLabelText('Número da CNH')).toBeDisabled();
    expect(screen.getByLabelText('Validade da CNH')).toBeDisabled();
    expect(screen.getByLabelText('Número da CNH').closest('[aria-hidden]')).toHaveAttribute('aria-hidden', 'true');
  });

  it.each([
    ['ADM', 'MOTORISTA_FROTA', true],
    ['ADM', 'MOTORISTA_SVO', false],
    ['SVO', 'MOTORISTA_SVO', true],
    ['SVO', 'MOTORISTA_FROTA', false],
  ] as const)('aplica o escopo %s para o perfil %s', (_operacao, perfilMotorista, podeCadastrarCnh) => {
    authOpcional.valor = {
      usuario: { id: 1, perfil: 'ADMINISTRADOR' },
      autorizacao: autorizacaoComFrotas([_operacao]),
    };
    render(<ModalUsuario emailsExistentes={[]} onClose={vi.fn()} onSalvar={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Perfil de Acesso *'), { target: { value: perfilMotorista } });

    if (podeCadastrarCnh) expect(screen.getByLabelText('Número da CNH')).toBeEnabled();
    else expect(screen.getByLabelText('Número da CNH')).toBeDisabled();
  });

  it('revalida a autorização no envio e omite a CNH se a capacidade foi revogada', async () => {
    const onSalvar = vi.fn().mockResolvedValue(undefined);
    authOpcional.valor = {
      usuario: { id: 1, perfil: 'ADMINISTRADOR' },
      autorizacao: autorizacaoComFrotas(['ADM']),
    };
    const view = render(<ModalUsuario emailsExistentes={[]} onClose={vi.fn()} onSalvar={onSalvar} />);
    fireEvent.change(screen.getByLabelText('Perfil de Acesso *'), { target: { value: 'MOTORISTA_FROTA' } });
    fireEvent.change(screen.getByLabelText('Número da CNH'), { target: { value: '01234567890' } });
    fireEvent.change(screen.getByLabelText('Validade da CNH'), { target: { value: '2099-12-31' } });
    fireEvent.click(screen.getByRole('button', { name: /^B$/ }));

    authOpcional.valor = {
      usuario: { id: 1, perfil: 'ADMINISTRADOR' },
      autorizacao: autorizacaoComFrotas([]),
    };
    view.rerender(<ModalUsuario emailsExistentes={[]} onClose={vi.fn()} onSalvar={onSalvar} />);
    expect(screen.getByLabelText('Número da CNH')).toBeDisabled();

    preencherCamposObrigatorios();
    fireEvent.click(screen.getByRole('button', { name: /Cadastrar Usuário/i }));
    await waitFor(() => expect(onSalvar).toHaveBeenCalled());
    expect(onSalvar).toHaveBeenCalledWith(expect.not.objectContaining({ dadosCnh: expect.anything() }));
  });
});
