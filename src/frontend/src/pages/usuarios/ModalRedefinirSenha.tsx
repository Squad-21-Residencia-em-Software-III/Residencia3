import { useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { Alert, Button, Input, Modal, ModalFooter } from '../../components/ui';
import { nomeClasseDoUsuario, type Usuario } from '../../types/usuario';
import { mensagemDeErro } from '../../services/api/http';

interface ModalRedefinirSenhaProps {
  usuario: Usuario;
  onClose: () => void;
  onSalvar: (novaSenha: string) => Promise<void> | void;
}

function validarSenhaForte(senha: string): string | null {
  if (senha.length < 8) return 'A nova senha deve ter no mínimo 8 caracteres.';
  // Mesmo teto do servidor (senhaSchema + limite de 72 bytes UTF-8 do bcrypt): acima disso a API recusa.
  if (senha.length > 72) return 'A nova senha deve ter no máximo 72 caracteres.';
  if (new TextEncoder().encode(senha).length > 72) {
    return 'A nova senha deve ter no máximo 72 bytes (caracteres acentuados ou símbolos podem ocupar mais espaço).';
  }
  if (!/[A-Z]/.test(senha)) return 'A nova senha deve conter ao menos uma letra maiúscula.';
  if (!/[a-z]/.test(senha)) return 'A nova senha deve conter ao menos uma letra minúscula.';
  if (!/[0-9]/.test(senha)) return 'A nova senha deve conter ao menos um número.';
  if (!/[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]/.test(senha)) {
    return 'A nova senha deve conter ao menos um caractere especial (!@#$%...).';
  }
  return null;
}

export function ModalRedefinirSenha({ usuario, onClose, onSalvar }: ModalRedefinirSenhaProps) {
  const [senha, setSenha] = useState('');
  const [confirmarSenha, setConfirmarSenha] = useState('');
  const [erro, setErro] = useState('');
  const [salvando, setSalvando] = useState(false);
  const envioAtivo = useRef(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (envioAtivo.current) return;
    setErro('');

    const erroValidacao = validarSenhaForte(senha);
    if (erroValidacao) {
      setErro(erroValidacao);
      return;
    }

    if (senha !== confirmarSenha) {
      setErro('A confirmação não confere com a nova senha digitada.');
      return;
    }

    envioAtivo.current = true;
    try {
      setSalvando(true);
      await onSalvar(senha);
      onClose();
    } catch (err) {
      setErro(mensagemDeErro(err));
    } finally {
      envioAtivo.current = false;
      setSalvando(false);
    }
  };

  return (
    <Modal title="Redefinir Senha do Usuário" onClose={() => { if (!envioAtivo.current) onClose(); }} bloquearFechamento={salvando} fecharComEscape={false}>
      <form onSubmit={handleSubmit}>
        <span role="status" className="sr-only">{salvando ? 'Salvando nova senha.' : ''}</span>
        {erro && (
          <Alert tone="danger" className="mb-4">
            {erro}
          </Alert>
        )}

        <div className="mb-4 rounded-md border border-slate-200 bg-slate-50 px-4 py-3">
          <div className="text-[0.8125rem] font-semibold text-slate-900">{usuario.nome}</div>
          <div className="mt-0.5 text-xs text-slate-500">
            {usuario.email} • Classe: {nomeClasseDoUsuario(usuario)}
          </div>
        </div>

        <Input
          label="Nova Senha *"
          type="password"
          placeholder="Mínimo de 8 caracteres"
          value={senha}
          onChange={(e: ChangeEvent<HTMLInputElement>) => setSenha(e.target.value)}
          disabled={salvando}
          required
        />
        <div className="-mt-2 mb-3.5 text-[0.6875rem] text-slate-500">
          Requisitos: mínimo de 8 caracteres contendo maiúsculas, minúsculas, números e símbolos
          especiais.
        </div>

        <Input
          label="Confirmar Nova Senha *"
          type="password"
          placeholder="Repita a nova senha"
          value={confirmarSenha}
          onChange={(e: ChangeEvent<HTMLInputElement>) => setConfirmarSenha(e.target.value)}
          disabled={salvando}
          required
        />

        <ModalFooter>
          <Button type="submit" disabled={salvando}>
            {salvando ? 'Salvando...' : 'Salvar Nova Senha'}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}
