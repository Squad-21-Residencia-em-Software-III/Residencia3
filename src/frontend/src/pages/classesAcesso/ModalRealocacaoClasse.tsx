import { useCallback, useEffect, useState } from 'react';
import { ArrowRightLeft, Users } from 'lucide-react';
import { Alert, Badge, Button, Modal, Pagination, Select, Table } from '../../components/ui';
import { classesAcessoApi } from '../../services/api/classesAcessoApi';
import { mensagemDeErro } from '../../services/api/http';
import type {
  ClasseAcessoResumo,
  EstadoClasseAcesso,
  UsuarioVinculadoClasse,
} from '../../types/classesAcesso';

interface ModalRealocacaoClasseProps {
  classe: ClasseAcessoResumo;
  estadoAlvo?: Exclude<EstadoClasseAcesso, 'ATIVO'> | null;
  classesDestino: ClasseAcessoResumo[];
  podeAtribuir: boolean;
  onClose: () => void;
  onAtualizado: (mensagem: string) => void;
}

export function ModalRealocacaoClasse({
  classe,
  estadoAlvo = null,
  classesDestino,
  podeAtribuir,
  onClose,
  onAtualizado,
}: ModalRealocacaoClasseProps) {
  const [usuarios, setUsuarios] = useState<UsuarioVinculadoClasse[]>([]);
  const [pagina, setPagina] = useState(1);
  const [total, setTotal] = useState(0);
  const [carregando, setCarregando] = useState(true);
  const [destinoPorUsuario, setDestinoPorUsuario] = useState<Record<number, number>>({});
  const [ocupadoId, setOcupadoId] = useState<number | null>(null);
  const [aplicandoEstado, setAplicandoEstado] = useState(false);
  const [erro, setErro] = useState('');
  const [sucesso, setSucesso] = useState('');

  const opcoesDestino = classesDestino.filter(
    (c) => c.id !== classe.id && c.estado === 'ATIVO' && c.acoes.atribuir,
  );

  const carregar = useCallback(async () => {
    setCarregando(true);
    setErro('');
    try {
      const resp = await classesAcessoApi.impacto(classe.id, pagina, 10);
      setUsuarios(resp.usuarios);
      setTotal(resp.paginacao.total);
    } catch (err) {
      setErro(mensagemDeErro(err));
    } finally {
      setCarregando(false);
    }
  }, [classe.id, pagina]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  const realocarUsuario = async (usuario: UsuarioVinculadoClasse) => {
    const destinoId = destinoPorUsuario[usuario.id] ?? opcoesDestino[0]?.id;
    if (!destinoId) {
      setErro('Selecione uma classe ativa de destino.');
      return;
    }
    setOcupadoId(usuario.id);
    setErro('');
    setSucesso('');
    try {
      const res = await classesAcessoApi.atribuir(usuario.id, destinoId);
      setSucesso(
        `Usuário "${usuario.nome}" realocado para "${res.classe.nome}". O access token anterior foi invalidado (D49).`,
      );
      await carregar();
      onAtualizado(`Usuário "${usuario.nome}" realocado para "${res.classe.nome}".`);
    } catch (err) {
      setErro(mensagemDeErro(err));
    } finally {
      setOcupadoId(null);
    }
  };

  const concluirAlteracaoEstado = async () => {
    if (!estadoAlvo) return;
    setAplicandoEstado(true);
    setErro('');
    try {
      await classesAcessoApi.alterarEstado(classe.id, estadoAlvo);
      onAtualizado(
        estadoAlvo === 'ARQUIVADO'
          ? `Classe "${classe.nome}" arquivada definitivamente.`
          : `Classe "${classe.nome}" desativada com sucesso.`,
      );
      onClose();
    } catch (err) {
      setErro(mensagemDeErro(err));
      await carregar();
    } finally {
      setAplicandoEstado(false);
    }
  };

  return (
    <Modal
      title={`Contas vinculadas à classe "${classe.nome}"`}
      onClose={onClose}
      maxWidth="54rem"
      hideFooter
    >
      <div className="space-y-4">
        <Alert tone={total > 0 ? 'warning' : 'success'}>
          {total > 0 ? (
            <>
              Existem <strong>{total}</strong> conta{total === 1 ? '' : 's'} vinculada
              {total === 1 ? '' : 's'} a esta classe. Para desativar ou arquivar (D08), realoque
              todas as contas elegíveis abaixo. Contas arquivadas/removidas definitivamente são
              exibidas para rastreabilidade e nunca são reativadas.
            </>
          ) : (
            <>
              Nenhuma conta vinculada restante.
              {estadoAlvo
                ? ` Você já pode concluir a ação de ${estadoAlvo === 'ARQUIVADO' ? 'arquivamento' : 'desativação'}.`
                : ' Esta classe está livre de vínculos.'}
            </>
          )}
        </Alert>

        {erro && <Alert tone="danger">{erro}</Alert>}
        {sucesso && <Alert tone="success">{sucesso}</Alert>}

        <Table>
          <thead>
            <tr>
              <th>Usuário</th>
              <th>Status</th>
              <th>Classe de destino</th>
              <th className="text-right">Ação</th>
            </tr>
          </thead>
          <tbody>
            {carregando ? (
              <tr>
                <td colSpan={4} className="p-6 text-center text-sm text-text-muted">
                  Carregando usuários vinculados...
                </td>
              </tr>
            ) : usuarios.length === 0 ? (
              <tr>
                <td colSpan={4} className="p-6 text-center text-sm text-text-muted">
                  <Users size={16} className="mr-1.5 inline" aria-hidden="true" />
                  Nenhum usuário vinculado a esta classe.
                </td>
              </tr>
            ) : (
              usuarios.map((u) => {
                const removido = Boolean(u.removido_em);
                const destinoSelecionado = destinoPorUsuario[u.id] ?? opcoesDestino[0]?.id ?? '';
                return (
                  <tr key={u.id}>
                    <td>
                      <div className="font-semibold text-text-strong">{u.nome}</div>
                      <div className="text-xs text-text-muted">
                        #{u.id} • {removido ? 'Conta removida definitivamente' : u.email}
                      </div>
                    </td>
                    <td>
                      <Badge tone={removido ? 'danger' : u.ativo ? 'success' : 'neutral'}>
                        {removido ? 'Removido' : u.ativo ? 'Ativo' : 'Inativo'}
                      </Badge>
                    </td>
                    <td>
                      {removido ? (
                        <span className="text-xs text-text-muted">
                          Vínculo histórico preservado (não reativável)
                        </span>
                      ) : !podeAtribuir || opcoesDestino.length === 0 ? (
                        <span className="text-xs text-text-muted">
                          Sem classe de destino disponível para atribuição
                        </span>
                      ) : (
                        <Select
                          aria-label={`Nova classe para ${u.nome}`}
                          value={String(destinoSelecionado)}
                          onChange={(e) =>
                            setDestinoPorUsuario((prev) => ({
                              ...prev,
                              [u.id]: Number(e.target.value),
                            }))
                          }
                          disabled={ocupadoId === u.id}
                        >
                          {opcoesDestino.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.nome}
                            </option>
                          ))}
                        </Select>
                      )}
                    </td>
                    <td className="text-right">
                      {!removido && podeAtribuir && opcoesDestino.length > 0 && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={ocupadoId === u.id || !destinoSelecionado}
                          onClick={() => void realocarUsuario(u)}
                        >
                          <ArrowRightLeft size={13} aria-hidden="true" />
                          {ocupadoId === u.id ? 'Realocando...' : 'Realocar'}
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </Table>

        {total > 10 && (
          <Pagination
            currentPage={pagina}
            pageSize={10}
            totalItems={total}
            onPageChange={setPagina}
          />
        )}

        <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3">
          <Button type="button" variant="outline" onClick={onClose}>
            Fechar
          </Button>
          {estadoAlvo && total === 0 && (
            <Button
              type="button"
              variant={estadoAlvo === 'ARQUIVADO' ? 'danger' : 'primary'}
              disabled={aplicandoEstado}
              onClick={() => void concluirAlteracaoEstado()}
            >
              {aplicandoEstado
                ? 'Aplicando...'
                : estadoAlvo === 'ARQUIVADO'
                  ? 'Confirmar arquivamento'
                  : 'Confirmar desativação'}
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
