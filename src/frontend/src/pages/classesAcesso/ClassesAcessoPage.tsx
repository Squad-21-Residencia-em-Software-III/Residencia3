import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Archive, Copy, Eye, Lock, Pencil, Power, ShieldCheck, Users } from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  FilterSelect,
  MetricCard,
  Pagination,
  SearchInput,
  Table,
  TableFilterCollapse,
  TableToolbar,
} from '../../components/ui';
import { useAuth } from '../../contexts/AuthContext';
import { classesAcessoApi } from '../../services/api/classesAcessoApi';
import { ApiError, mensagemDeErro } from '../../services/api/http';
import type {
  ClasseAcessoResumo,
  EstadoClasseAcesso,
  PermissaoCatalogo,
} from '../../types/classesAcesso';
import { usePermissao } from '../../utils/permissoes';
import { badgeEstadoClasse, LABELS_ESTADO_CLASSE } from './catalogoLabels';
import { ModalClasseAcesso, type ModoModalClasse } from './ModalClasseAcesso';
import { ModalDelegacaoClasse } from './ModalDelegacaoClasse';
import { ModalDuplicarClasse } from './ModalDuplicarClasse';
import { ModalRealocacaoClasse } from './ModalRealocacaoClasse';
import { MenuAcoesViagem, type ItemMenuAcao } from '../viagens/MenuAcoesViagem';

type FiltroEstado = 'TODOS' | EstadoClasseAcesso;

export default function ClassesAcessoPage() {
  const { usuario, autorizacao, versaoSessao } = useAuth();
  const chave = `${usuario?.id ?? ''}:${versaoSessao}:${autorizacao?.versao_autorizacao ?? ''}`;
  return <GestaoClassesAcesso key={chave} />;
}

function GestaoClassesAcesso() {
  const { pode } = usePermissao();
  const podeCriar = pode('classes.criar');
  const podeAtribuir = pode('classes.atribuir');

  const [classes, setClasses] = useState<ClasseAcessoResumo[]>([]);
  const [classesAtivas, setClassesAtivas] = useState<ClasseAcessoResumo[]>([]);
  const [catalogo, setCatalogo] = useState<PermissaoCatalogo[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erroCarga, setErroCarga] = useState<string | null>(null);

  const [busca, setBusca] = useState('');
  const [filtroEstado, setFiltroEstado] = useState<FiltroEstado>('TODOS');
  const [pagina, setPagina] = useState(1);
  const [total, setTotal] = useState(0);
  const [filtrosAbertosMobile, setFiltrosAbertosMobile] = useState(false);

  const [modalClasse, setModalClasse] = useState<{
    modo: ModoModalClasse;
    classeId?: number | null;
  } | null>(null);
  const [classeDuplicando, setClasseDuplicando] = useState<ClasseAcessoResumo | null>(null);
  const [classeDelegando, setClasseDelegando] = useState<number | null>(null);
  const [realocacao, setRealocacao] = useState<{
    classe: ClasseAcessoResumo;
    estadoAlvo: Exclude<EstadoClasseAcesso, 'ATIVO'> | null;
  } | null>(null);
  const [confirmacaoEstado, setConfirmacaoEstado] = useState<{
    classe: ClasseAcessoResumo;
    estado: EstadoClasseAcesso;
  } | null>(null);

  const [mensagemSucesso, setMensagemSucesso] = useState<string | null>(null);
  const [mensagemErro, setMensagemErro] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reqListaRef = useRef(0);

  const exibirFeedback = useCallback((msg: string, erro = false) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    if (erro) {
      setMensagemErro(msg);
      setMensagemSucesso(null);
    } else {
      setMensagemSucesso(msg);
      setMensagemErro(null);
    }
    timerRef.current = setTimeout(() => {
      setMensagemSucesso(null);
      setMensagemErro(null);
    }, 6000);
  }, []);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const carregarCatalogo = useCallback(async (signal?: AbortSignal) => {
    try {
      const resp = await classesAcessoApi.catalogo(signal);
      setCatalogo(resp.permissoes);
    } catch {
      // Catálogo pode não estar disponível se o ator só tiver classes.consultar sem classes.consultar_catalogo
    }
  }, []);

  const carregarClassesAtivas = useCallback(async (signal?: AbortSignal) => {
    try {
      const resp = await classesAcessoApi.listar({ estado: 'ATIVO', limite: 100 }, signal);
      setClassesAtivas(resp.dados);
    } catch {
      // Ignora erro secundário
    }
  }, []);

  const carregarLista = useCallback(async () => {
    const idReq = ++reqListaRef.current;
    setCarregando(true);
    try {
      const resp = await classesAcessoApi.listar({
        pagina,
        limite: 20,
        busca: busca.trim() || undefined,
        estado: filtroEstado === 'TODOS' ? undefined : filtroEstado,
      });
      if (idReq !== reqListaRef.current) return;
      setClasses(resp.dados);
      setTotal(resp.paginacao.total);
      setErroCarga(null);
    } catch (err) {
      if (idReq !== reqListaRef.current) return;
      setErroCarga(mensagemDeErro(err));
    } finally {
      if (idReq === reqListaRef.current) setCarregando(false);
    }
  }, [pagina, busca, filtroEstado]);

  useEffect(() => {
    const controller = new AbortController();
    void carregarCatalogo(controller.signal);
    void carregarClassesAtivas(controller.signal);
    return () => controller.abort();
  }, [carregarCatalogo, carregarClassesAtivas]);

  useEffect(() => {
    void carregarLista();
  }, [carregarLista]);

  const metricas = useMemo(() => {
    const ativas = classes.filter((c) => c.estado === 'ATIVO').length;
    const personalizadas = classes.filter((c) => c.personalizada).length;
    const inativasOuArquivadas = classes.filter((c) => c.estado !== 'ATIVO').length;
    return { ativas, personalizadas, inativasOuArquivadas };
  }, [classes]);

  const solicitarAlteracaoEstado = (classe: ClasseAcessoResumo, estado: EstadoClasseAcesso) => {
    if (estado !== 'ATIVO' && (classe.usuarios_vinculados ?? 0) > 0) {
      setRealocacao({ classe, estadoAlvo: estado });
      return;
    }
    setConfirmacaoEstado({ classe, estado });
  };

  const confirmarAlteracaoEstado = async () => {
    if (!confirmacaoEstado) return;
    const { classe, estado } = confirmacaoEstado;
    setConfirmacaoEstado(null);
    try {
      await classesAcessoApi.alterarEstado(classe.id, estado);
      exibirFeedback(
        estado === 'ATIVO'
          ? `Classe "${classe.nome}" reativada com sucesso.`
          : estado === 'DESATIVADO'
            ? `Classe "${classe.nome}" desativada com sucesso.`
            : `Classe "${classe.nome}" arquivada definitivamente.`,
      );
      void carregarLista();
      void carregarClassesAtivas();
    } catch (err) {
      if (err instanceof ApiError && err.codigo === 'CLASSE_EM_USO' && estado !== 'ATIVO') {
        setRealocacao({ classe, estadoAlvo: estado });
        return;
      }
      exibirFeedback(mensagemDeErro(err), true);
    }
  };

  return (
    <div className="grid gap-6">
      {(mensagemSucesso || mensagemErro || erroCarga) && (
        <Alert tone={mensagemErro || erroCarga ? 'danger' : 'success'}>
          {mensagemErro || erroCarga || mensagemSucesso}
        </Alert>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
        <MetricCard label="Total de Classes" value={total} tone="neutral" className="px-5 py-4" />
        <MetricCard label="Ativas na página" value={metricas.ativas} tone="success" className="px-5 py-4" />
        <MetricCard
          label="Personalizadas"
          value={metricas.personalizadas}
          tone="info"
          className="px-5 py-4"
        />
        <MetricCard
          label="Desativadas / Arquivadas"
          value={metricas.inativasOuArquivadas}
          tone="warning"
          className="px-5 py-4"
        />
      </div>

      <Card>
        <TableToolbar
          title="Classes de Usuário"
          subtitle={
            carregando
              ? 'Carregando classes de acesso...'
              : `${total} classe${total === 1 ? '' : 's'} cadastrada${total === 1 ? '' : 's'}`
          }
          newLabel={podeCriar ? 'Nova Classe' : undefined}
          onNew={podeCriar ? () => setModalClasse({ modo: 'criar' }) : undefined}
          onFilter={() => setFiltrosAbertosMobile((v) => !v)}
          isFilterActive={filtroEstado !== 'TODOS' || Boolean(busca) || filtrosAbertosMobile}
        />

        <TableFilterCollapse isOpen={filtrosAbertosMobile}>
          <SearchInput
            value={busca}
            onChange={(val) => {
              setBusca(val);
              setPagina(1);
            }}
            placeholder="Buscar classe por nome ou descrição..."
          />
          <FilterSelect
            aria-label="Filtrar por estado da classe"
            value={filtroEstado}
            onChange={(val) => {
              setFiltroEstado(val as FiltroEstado);
              setPagina(1);
            }}
            options={[
              { value: 'TODOS', label: 'Todos os estados' },
              { value: 'ATIVO', label: 'Somente ativas' },
              { value: 'DESATIVADO', label: 'Desativadas' },
              { value: 'ARQUIVADO', label: 'Arquivadas' },
            ]}
          />
          {(filtroEstado !== 'TODOS' || busca) && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setBusca('');
                setFiltroEstado('TODOS');
                setPagina(1);
              }}
            >
              Limpar
            </Button>
          )}
        </TableFilterCollapse>

        <Table>
          <thead>
            <tr>
              <th>Classe</th>
              <th>Tipo</th>
              <th>Estado</th>
              <th>Contas vinculadas</th>
              <th>Ações</th>
            </tr>
          </thead>
          <tbody>
            {carregando ? (
              <tr>
                <td colSpan={5} className="p-9 text-center text-text-muted">
                  Carregando classes de acesso...
                </td>
              </tr>
            ) : erroCarga ? (
              <tr>
                <td colSpan={5} className="p-9 text-center text-danger">
                  <div className="flex flex-col items-center gap-2">
                    <p className="font-medium">Falha ao carregar classes: {erroCarga}</p>
                    <Button variant="outline" size="sm" onClick={() => void carregarLista()}>
                      Tentar novamente
                    </Button>
                  </div>
                </td>
              </tr>
            ) : classes.length === 0 ? (
              <tr>
                <td colSpan={5} className="p-9 text-center text-text-muted">
                  Nenhuma classe encontrada para os filtros selecionados.
                </td>
              </tr>
            ) : (
              classes.map((c) => (
                <tr key={c.id}>
                  <td>
                    <div className="flex flex-wrap items-center gap-1.5 font-semibold text-text-strong">
                      <span>{c.nome}</span>
                      {c.protegida && (
                        <Badge tone="purple">
                          <Lock size={11} className="mr-1 inline" aria-hidden="true" />
                          Protegida
                        </Badge>
                      )}
                    </div>
                    <div className="text-[0.6875rem] text-text-muted">
                      ID #{c.id}
                      {c.versao_permissoes !== undefined ? ` • v${c.versao_permissoes}` : ''}
                      {!c.concessoes_visiveis ? ' • Acima da sua autoridade' : ''}
                    </div>
                  </td>
                  <td>
                    <Badge tone={c.personalizada ? 'info' : 'neutral'}>
                      {c.personalizada ? 'Personalizada' : 'Padrão'}
                    </Badge>
                  </td>
                  <td>
                    <Badge tone={badgeEstadoClasse(c.estado)}>
                      {LABELS_ESTADO_CLASSE[c.estado]}
                    </Badge>
                  </td>
                  <td>
                    {c.usuarios_vinculados !== undefined ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setRealocacao({ classe: c, estadoAlvo: null })}
                        title="Ver contas vinculadas a esta classe"
                      >
                        <Users size={13} aria-hidden="true" />
                        <span>{c.usuarios_vinculados}</span>
                      </Button>
                    ) : (
                      <span className="text-xs text-slate-400">Restrito</span>
                    )}
                  </td>
                  <td className="text-right">
                    {(() => {
                      const itensMenu: ItemMenuAcao[] = [];
                      if (c.acoes.renomear) {
                        itensMenu.push({
                          id: 'renomear',
                          label: 'Renomear',
                          icon: <Pencil size={14} />,
                          onClick: () => setModalClasse({ modo: 'renomear', classeId: c.id }),
                        });
                      }
                      if (c.acoes.duplicar) {
                        itensMenu.push({
                          id: 'duplicar',
                          label: 'Duplicar',
                          icon: <Copy size={14} />,
                          onClick: () => setClasseDuplicando(c),
                        });
                      }
                      if (c.acoes.administrar_delegacao) {
                        itensMenu.push({
                          id: 'delegacao',
                          label: 'Delegação',
                          icon: <ShieldCheck size={14} />,
                          onClick: () => setClasseDelegando(c.id),
                        });
                      }
                      if (!c.protegida && c.concessoes_visiveis && pode('classes.arquivar')) {
                        if (c.estado === 'ATIVO') {
                          itensMenu.push({
                            id: 'desativar',
                            label: 'Desativar',
                            icon: <Power size={14} />,
                            onClick: () => solicitarAlteracaoEstado(c, 'DESATIVADO'),
                          });
                        }
                        if (c.estado === 'DESATIVADO') {
                          itensMenu.push({
                            id: 'reativar',
                            label: 'Reativar',
                            icon: <Power size={14} />,
                            onClick: () => solicitarAlteracaoEstado(c, 'ATIVO'),
                          });
                        }
                        if (c.estado !== 'ARQUIVADO') {
                          itensMenu.push({
                            id: 'arquivar',
                            label: 'Arquivar',
                            icon: <Archive size={14} />,
                            tone: 'danger',
                            onClick: () => solicitarAlteracaoEstado(c, 'ARQUIVADO'),
                          });
                        }
                      }
                      return (
                        <div className="inline-flex items-center justify-start gap-1.5">
                          {c.acoes.consultar && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() =>
                                setModalClasse({
                                  modo: c.acoes.editar ? 'editar' : 'visualizar',
                                  classeId: c.id,
                                })
                              }
                            >
                              {c.acoes.editar ? <Pencil size={13} aria-hidden="true" /> : <Eye size={13} aria-hidden="true" />}
                              {c.acoes.editar ? 'Editar' : 'Ver'}
                            </Button>
                          )}
                          {itensMenu.length > 0 && (
                            <MenuAcoesViagem
                              ariaLabel={`Ações da classe ${c.nome}`}
                              itens={itensMenu}
                            />
                          )}
                        </div>
                      );
                    })()}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </Table>

        <Pagination
          currentPage={pagina}
          pageSize={20}
          totalItems={total}
          onPageChange={setPagina}
        />
      </Card>

      {modalClasse && (
        <ModalClasseAcesso
          modo={modalClasse.modo}
          classeId={modalClasse.classeId}
          catalogo={catalogo}
          onClose={() => setModalClasse(null)}
          onSalvo={(msg) => {
            exibirFeedback(msg);
            void carregarLista();
            void carregarClassesAtivas();
          }}
        />
      )}

      {classeDuplicando && (
        <ModalDuplicarClasse
          origem={classeDuplicando}
          onClose={() => setClasseDuplicando(null)}
          onDuplicada={(resultado) => {
            const omitidas = resultado.capacidades_omitidas.length;
            exibirFeedback(
              `Classe "${resultado.classe.nome}" duplicada com sucesso.${
                omitidas > 0
                  ? ` ${omitidas} capacidade(s) reservada(s) ou delegada(s) foram omitidas por segurança.`
                  : ''
              }`,
            );
            void carregarLista();
            void carregarClassesAtivas();
          }}
        />
      )}

      {classeDelegando !== null && (
        <ModalDelegacaoClasse
          classeId={classeDelegando}
          onClose={() => setClasseDelegando(null)}
          onSalvo={(msg) => {
            exibirFeedback(msg);
            void carregarLista();
          }}
        />
      )}

      {realocacao && (
        <ModalRealocacaoClasse
          classe={realocacao.classe}
          estadoAlvo={realocacao.estadoAlvo}
          classesDestino={classesAtivas}
          podeAtribuir={podeAtribuir}
          onClose={() => setRealocacao(null)}
          onAtualizado={(msg) => {
            exibirFeedback(msg);
            void carregarLista();
            void carregarClassesAtivas();
          }}
        />
      )}

      {confirmacaoEstado && (
        <ConfirmDialog
          isOpen
          title={
            confirmacaoEstado.estado === 'ARQUIVADO'
              ? `Arquivar classe "${confirmacaoEstado.classe.nome}"?`
              : confirmacaoEstado.estado === 'DESATIVADO'
                ? `Desativar classe "${confirmacaoEstado.classe.nome}"?`
                : `Reativar classe "${confirmacaoEstado.classe.nome}"?`
          }
          description={
            confirmacaoEstado.estado === 'ARQUIVADO'
              ? 'O arquivamento é irreversível: a classe não poderá ser reativada nem atribuída a novas contas, preservando apenas o histórico de auditoria.'
              : confirmacaoEstado.estado === 'DESATIVADO'
                ? 'Classes desativadas não podem ser atribuídas a usuários até serem reativadas.'
                : 'A classe voltará a ficar disponível para edição e atribuição.'
          }
          confirmLabel={
            confirmacaoEstado.estado === 'ARQUIVADO'
              ? 'Arquivar definitivamente'
              : confirmacaoEstado.estado === 'DESATIVADO'
                ? 'Desativar'
                : 'Reativar'
          }
          variant={confirmacaoEstado.estado === 'ARQUIVADO' ? 'danger' : 'primary'}
          onClose={() => setConfirmacaoEstado(null)}
          onConfirm={() => void confirmarAlteracaoEstado()}
        />
      )}
    </div>
  );
}
