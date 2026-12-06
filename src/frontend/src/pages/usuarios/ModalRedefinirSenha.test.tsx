import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ModalRedefinirSenha } from './ModalRedefinirSenha';

it('preserva o modal durante o envio concorrente e permite tentar novamente após erro', async () => {
  let falhar!: (erro: Error) => void;
  const onClose = vi.fn();
  const onSalvar = vi.fn()
    .mockImplementationOnce(() => new Promise<void>((_, rejeitar) => { falhar = rejeitar; }))
    .mockResolvedValueOnce(undefined);
  render(<ModalRedefinirSenha usuario={{
    id: 1, nome: 'Pessoa Teste', email: 'teste@example.invalid', tipo_usuario: 'ADMINISTRADOR',
    perfil: 'ADMINISTRADOR', ativo: true,
  }} onClose={onClose} onSalvar={onSalvar} />);
  const senha = screen.getByLabelText('Nova Senha *', { exact: true });
  const confirmacao = screen.getByLabelText('Confirmar Nova Senha *');
  fireEvent.change(senha, { target: { value: 'Teste@123' } });
  fireEvent.change(confirmacao, { target: { value: 'Teste@123' } });
  const formulario = senha.closest('form')!;
  fireEvent.submit(formulario);
  fireEvent.submit(formulario);
  expect(onSalvar).toHaveBeenCalledTimes(1);
  expect(senha).toBeDisabled();
  expect(confirmacao).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Fechar' })).toBeDisabled();
  // SCRUM-325: o X é a única saída; não há "Cancelar" repetindo a mesma ação.
  expect(screen.queryByRole('button', { name: 'Cancelar' })).not.toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('Salvando nova senha');
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(onClose).not.toHaveBeenCalled();

  falhar(new Error('Falha temporária'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Falha temporária');
  expect(senha).toBeEnabled();
  fireEvent.submit(formulario);
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(onSalvar).toHaveBeenCalledTimes(2);
});
