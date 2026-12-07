import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Alert, Button, Input, Modal, Textarea } from '../../components/ui';
import { classesAcessoApi } from '../../services/api/classesAcessoApi';
import { mensagemDeErro } from '../../services/api/http';
import type {
  ClasseAcessoResumo,
  ResultadoDuplicacaoClasse,
} from '../../types/classesAcesso';

interface ModalDuplicarClasseProps {
  origem: ClasseAcessoResumo;
  onClose: () => void;
  onDuplicada: (resultado: ResultadoDuplicacaoClasse) => void;
}

export function ModalDuplicarClasse({
  origem,
  onClose,
  onDuplicada,
}: ModalDuplicarClasseProps) {
  const [nome, setNome] = useState(`${origem.nome} (Cópia)`);
  const [descricao, setDescricao] = useState('');
  const [erro, setErro] = useState('');
  const [salvando, setSalvando] = useState(false);
  const envioAtivo = useRef(false);

  const fechar = () => {
    if (!envioAtivo.current) onClose();
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (envioAtivo.current) return;
    setErro('');
    const nomeLimpo = nome.trim();
    if (!nomeLimpo) {
      setErro('Informe o nome da nova classe.');
      return;
    }
    try {
      envioAtivo.current = true;
      setSalvando(true);
      const resultado = await classesAcessoApi.duplicar(origem.id, {
        nome: nomeLimpo,
        ...(descricao.trim() ? { descricao: descricao.trim() } : {}),
      });
      onDuplicada(resultado);
      onClose();
    } catch (err) {
      setErro(mensagemDeErro(err));
    } finally {
      envioAtivo.current = false;
      setSalvando(false);
    }
  };

  return (
    <Modal
      title={`Duplicar classe "${origem.nome}"`}
      onClose={fechar}
      bloquearFechamento={salvando}
      fecharComEscape={false}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <Alert tone="info">
          A duplicação cria uma nova classe personalizada ativa com as capacidades operacionais
          elegíveis. Privilégios reservados e delegações administrativas nunca são replicados
          automaticamente.
        </Alert>

        {erro && <Alert tone="danger">{erro}</Alert>}

        <Input
          label="Nome da nova classe *"
          value={nome}
          onChange={(e) => setNome(e.target.value)}
          maxLength={100}
          required
        />

        <Textarea
          label="Descrição (opcional)"
          placeholder="Se vazio, mantém a descrição da classe de origem"
          value={descricao}
          onChange={(e) => setDescricao(e.target.value)}
          maxLength={1000}
          rows={3}
        />

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="outline" onClick={fechar} disabled={salvando}>
            Cancelar
          </Button>
          <Button type="submit" disabled={salvando}>
            {salvando ? 'Duplicando...' : 'Duplicar classe'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
