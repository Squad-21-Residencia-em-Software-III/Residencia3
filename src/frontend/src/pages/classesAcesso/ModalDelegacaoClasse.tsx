import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ShieldCheck } from 'lucide-react';
import { Alert, Button, Modal } from '../../components/ui';
import { classesAcessoApi } from '../../services/api/classesAcessoApi';
import { mensagemDeErro } from '../../services/api/http';
import type { CapacidadeDelegavel, ClasseAcessoDetalhe } from '../../types/classesAcesso';
import { CAPACIDADES_DELEGAVEIS_INFO } from './catalogoLabels';

interface ModalDelegacaoClasseProps {
  classeId: number;
  onClose: () => void;
  onSalvo: (mensagem: string) => void;
}

export function ModalDelegacaoClasse({
  classeId,
  onClose,
  onSalvo,
}: ModalDelegacaoClasseProps) {
  const [detalhe, setDetalhe] = useState<ClasseAcessoDetalhe | null>(null);
  const [selecionadas, setSelecionadas] = useState<CapacidadeDelegavel[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState('');
  const envioAtivo = useRef(false);

  const fechar = () => {
    if (!envioAtivo.current) onClose();
  };

  useEffect(() => {
    const controller = new AbortController();
    let cancelado = false;
    setCarregando(true);
    void classesAcessoApi
      .buscar(classeId, controller.signal)
      .then(({ classe }) => {
        if (cancelado) return;
        setDetalhe(classe);
        const iniciais = classe.concessoes
          .filter((c) => c.codigo.startsWith('classes.') && c.codigo !== 'classes.delegar')
          .map((c) => c.codigo as CapacidadeDelegavel);
        setSelecionadas(iniciais);
      })
      .catch((err) => {
        if (!cancelado) setErro(mensagemDeErro(err));
      })
      .finally(() => {
        if (!cancelado) setCarregando(false);
      });
    return () => {
      cancelado = true;
      controller.abort();
    };
  }, [classeId]);

  const alternar = (codigo: CapacidadeDelegavel) => {
    setSelecionadas((atual) =>
      atual.includes(codigo) ? atual.filter((c) => c !== codigo) : [...atual, codigo],
    );
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!detalhe || envioAtivo.current) return;
    setErro('');
    try {
      envioAtivo.current = true;
      setSalvando(true);
      const res = await classesAcessoApi.definirDelegacao(detalhe.id, {
        capacidades: selecionadas,
        versaoEsperada: detalhe.versao_permissoes,
      });
      const avisoSessoes =
        res.sessoes_revogadas > 0
          ? ` ${res.sessoes_revogadas} conta(s) tiveram as sessões revogadas imediatamente (D50).`
          : '';
      onSalvo(`Delegação administrativa de "${res.classe.nome}" atualizada.${avisoSessoes}`);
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
      title={`Delegação administrativa${detalhe ? `: ${detalhe.nome}` : ''}`}
      onClose={fechar}
      maxWidth="42rem"
      hideFooter
      bloquearFechamento={salvando}
      fecharComEscape={false}
    >
      {carregando ? (
        <div className="py-8 text-center text-sm text-text-muted">Carregando delegação...</div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          <Alert tone="warning" title="Limites da administração delegada (D28–D32 / D50)">
            Delegados atuam exclusivamente dentro das capacidades que já possuem, nunca podem
            subdelegar (<code>classes.delegar</code> é exclusiva do Administrador original), nunca
            podem alterar a própria classe ou o Administrador original, e alterações efetivas
            revogam imediatamente as sessões das contas vinculadas.
          </Alert>

          {erro && <Alert tone="danger">{erro}</Alert>}

          <div className="space-y-2">
            {CAPACIDADES_DELEGAVEIS_INFO.map((item) => {
              const marcada = selecionadas.includes(item.codigo);
              return (
                <label
                  key={item.codigo}
                  className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors ${
                    marcada
                      ? 'border-primary/50 bg-primary/5'
                      : 'border-border bg-surface hover:bg-surface-alt/40'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={marcada}
                    onChange={() => alternar(item.codigo)}
                    className="mt-0.5 h-4 w-4 rounded border-border-strong accent-primary"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-text-strong">
                      <ShieldCheck size={14} className="text-primary" aria-hidden="true" />
                      <span>{item.nome}</span>
                      <code className="rounded bg-surface-alt px-1.5 py-0.5 text-[0.6875rem] text-text-muted">
                        {item.codigo}
                      </code>
                    </div>
                    <p className="mt-0.5 mb-0 text-xs text-text-muted">{item.descricao}</p>
                  </div>
                </label>
              );
            })}
          </div>

          <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3">
            <Button type="button" variant="outline" onClick={fechar} disabled={salvando}>
              Cancelar
            </Button>
            <Button type="submit" disabled={salvando}>
              {salvando ? 'Salvando delegação...' : 'Confirmar delegação'}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
