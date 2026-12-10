import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ModalUsuario } from './ModalUsuario';

describe('ModalUsuario', () => {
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
});
