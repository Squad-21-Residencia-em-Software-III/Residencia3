import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { KeyRound, Power, Trash2 } from 'lucide-react';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  FilterSelect,
  MetricCard,
  Pagination,
  SearchInput,
  Table,
  TableFilterCollapse,
  TableToolbar,
} from '../components/ui';
import {
  type Perfil,
  type ResultadoRemocaoUsuario,
  type Usuario,
} from '../types/usuario';
import { usePermissao } from '../utils/permissoes';
import { mensagemDeErro } from '../services/api/http';
import { usuariosApi } from '../services/api/usuariosApi';
import { motoristasApi } from '../services/api/motoristasApi';
import { useAuth } from '../contexts/AuthContext';
import { ModalUsuario, type DadosCnhInicial } from './usuarios/ModalUsuario';
import { ModalRedefinirSenha } from './usuarios/ModalRedefinirSenha';
import { ModalRemoverUsuario } from './usuarios/ModalRemoverUsuario';
import { GestoresUnidadesSecao } from './usuarios/GestoresUnidadesSecao';
import { LocalizacaoUnidadesSecao } from './usuarios/LocalizacaoUnidadesSecao';
import { MenuAcoesViagem, type ItemMenuAcao } from './viagens/MenuAcoesViagem';

type FiltroCategoria =
  | 'TODOS'
  | 'ADMINISTRADOR'
  | 'GESTOR_FROTA'
  | 'GESTOR_SVO'
  | 'MOTORISTA_FROTA'
  | 'MOTORISTA_SVO'
  | 'INTEGRANTE_SVO'
  | 'SOLICITANTE'
  | 'INATIVOS'
  | 'REMOVIDOS';

export default function UsuariosPage() {
  const { usuario, versaoSessao, geracaoSessao } = useAuth();
  return <GestaoUsuarios key={`${usuario?.id}:${usuario?.perfil}:${versaoSessao}:${geracaoSessao}`} />;
}

function GestaoUsuarios() {
  const { usuario: usuarioLogado, versaoSessao, geracaoSessao } = useAuth();
  const { pode, temCapacidade } = usePermissao();
  const temCapacidadeAtualRef = useRef(temCapacidade);
  temCapacidadeAtualRef.current = temCapacidade;
  const podeCriarUsuario = pode('usuarios.criar');
  const podeEditarUsuario = pode('usuarios.editar');
  const podeAlterarAtividade = pode('usuarios.alterarAtividade');
  const podeRedefinirSenha = pode('usuarios.redefinirSenha');
  const podeRemoverUsuario = pode('usuarios.remover');
  const podeGerenciarGestores = pode('unidades.gerenciarGestores');
  const podeEditarLocalizacao = pode('unidades.editarLocalizacao');
  const usuarioLogadoId = usuarioLogado?.id ?? 1;
  const chaveSessao = `${usuarioLogado?.id ?? ''}:${usuarioLogado?.perfil ?? ''}:${versaoSessao ?? ''}:${geracaoSessao ?? ''}`;

  const [usuarios, setUsuarios] = useState<Usuario[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erroCarga, setErroCarga] = useState<string | null>(null);

  const [filtro, setFiltro] = useState<FiltroCategoria>('TODOS');
  const [busca, setBusca] = useState('');
  const [pagina, setPagina] = useState(1);
  // SCRUM-326: força nova consulta mesmo quando filtros e busca não mudam.
  const [recarga, setRecarga] = useState(0);
  const [totalRegistros, setTotalRegistros] = useState(0);
  const [filtrosAbertosMobile, setFiltrosAbertosMobile] = useState(false);

  const [modalUsuarioAberto, setModalUsuarioAberto] = useState(false);
  const [usuarioEditando, setUsuarioEditando] = useState<Usuario | null>(null);
  const [usuarioRedefinirSenha, setUsuarioRedefinirSenha] = useState<Usuario | null>(null);
  const [usuarioRemovendo, setUsuarioRemovendo] = useState<Usuario | null>(null);
  const [mensagemSucesso, setMensagemSucesso] = useState<string | null>(null);
  const [mensagemErro, setMensagemErro] = useState<string | null>(null);
  const timerFeedbackRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requisicaoListaRef = useRef(0);
  const requisicaoMetricasRef = useRef(0);
  const montadoRef = useRef(true);
  const sessaoAtivaRef = useRef(chaveSessao);

  const contextoValido = useCallback(
    (sessaoInicial: string) => montadoRef.current && sessaoAtivaRef.current === sessaoInicial,
    [],
  );

  useEffect(() => {
    montadoRef.current = true;
    return () => {
      montadoRef.current = false;
      requisicaoListaRef.current += 1;
      requisicaoMetricasRef.current += 1;
      if (timerFeedbackRef.current) clearTimeout(timerFeedbackRef.current);
    };
  }, []);

  useEffect(() => {
    sessaoAtivaRef.current = chaveSessao;
    requisicaoListaRef.current += 1;
    requisicaoMetricasRef.current += 1;
  }, [chaveSessao]);

  const exibirFeedback = (msg: string, isError = false) => {
    if (timerFeedbackRef.current) clearTimeout(timerFeedbackRef.current);
    if (isError) {
      setMensagemErro(msg);
      setMensagemSucesso(null);
    } else {
      setMensagemSucesso(msg);
      setMensagemErro(null);
    }
    timerFeedbackRef.current = setTimeout(() => {
      setMensagemSucesso(null);
      setMensagemErro(null);
    }, 4000);
  };

  const [totaisGlobais, setTotaisGlobais] = useState({
    total: 0,
    ativos: 0,
    inativos: 0,
    motoristas: 0,
  });

  const carregarMetricasGlobais = useCallback(async () => {
    const idReq = ++requisicaoMetricasRef.current;
    const sessaoInicial = sessaoAtivaRef.current;
    try {
      const [resAtivos, resInativos, resMotFrota, resMotSvo] = await Promise.all([
        usuariosApi.listar({ ativo: true, limite: 1 }),
        usuariosApi.listar({ ativo: false, limite: 1 }),
        usuariosApi.listar({ perfil: 'MOTORISTA_FROTA', limite: 1 }),
        usuariosApi.listar({ perfil: 'MOTORISTA_SVO', limite: 1 }),
      ]);
      if (!contextoValido(sessaoInicial) || idReq !== requisicaoMetricasRef.current) return;
      const totalAtivos = resAtivos.paginacao.total;
      const totalInativos = resInativos.paginacao.total;
      const totalMotoristas = resMotFrota.paginacao.total + resMotSvo.paginacao.total;
      setTotaisGlobais({
        total: totalAtivos + totalInativos,
        ativos: totalAtivos,
        inativos: totalInativos,
        motoristas: totalMotoristas,
      });
    } catch {
      // Ignora erro ao obter métricas secundárias
    }
  }, [contextoValido]);

  const carregarUsuarios = useCallback(async () => {
    const idReq = ++requisicaoListaRef.current;
    const sessaoInicial = sessaoAtivaRef.current;
    try {
      setCarregando(true);
      let perfilQuery: Perfil | undefined;
      let ativoQuery: boolean | undefined;
      let somenteRemovidosQuery: boolean | undefined;

      if (filtro === 'REMOVIDOS') {
        somenteRemovidosQuery = true;
      } else if (filtro === 'INATIVOS') {
        ativoQuery = false;
      } else if (filtro !== 'TODOS') {
        perfilQuery = filtro as Perfil;
      }

      const resposta = await usuariosApi.listar({
        pagina,
        limite: 50,
        busca: busca.trim() || undefined,
        perfil: perfilQuery,
        ativo: ativoQuery,
        somente_removidos: somenteRemovidosQuery,
      });
      if (!contextoValido(sessaoInicial) || idReq !== requisicaoListaRef.current) return;
      setUsuarios(resposta.dados);
      setTotalRegistros(resposta.paginacao.total);
      setErroCarga(null);
    } catch (error) {
      if (!contextoValido(sessaoInicial) || idReq !== requisicaoListaRef.current) return;
      setErroCarga(mensagemDeErro(error));
    } finally {
      if (contextoValido(sessaoInicial) && idReq === requisicaoListaRef.current) {
        setCarregando(false);
      }
    }
  }, [pagina, busca, filtro, recarga, contextoValido]);

  useEffect(() => {
    carregarUsuarios();
  }, [carregarUsuarios]);

  useEffect(() => {
    carregarMetricasGlobais();
  }, [carregarMetricasGlobais]);

  const emailsExistentes = useMemo(() => usuarios.map((u) => u.email), [usuarios]);

  const handleSalvarUsuario = async (dados: {
    nome: string;
    email: string;
    senha?: string;
    perfil?: Perfil;
    perfil_acesso_id?: number;
    ativo?: boolean;
    dadosCnh?: DadosCnhInicial;
  }) => {
    const sessaoInicial = sessaoAtivaRef.current;
    try {
      if (usuarioEditando) {
        const classeMudou =
          dados.perfil_acesso_id !== undefined &&
          dados.perfil_acesso_id !== usuarioEditando.perfil_acesso_id;
        await usuariosApi.atualizar(usuarioEditando.id, {
          nome: dados.nome,
          email: dados.email,
          perfil: dados.perfil,
          perfil_acesso_id: dados.perfil_acesso_id,
          ativo: dados.ativo,
        });
        if (!contextoValido(sessaoInicial)) return;
        const buscaAtiva = busca.trim().toLowerCase();
        const ocultoPorBusca =
          Boolean(buscaAtiva) &&
          !dados.nome.toLowerCase().includes(buscaAtiva) &&
          !dados.email.toLowerCase().includes(buscaAtiva);
        const ocultoPorFiltro =
          (filtro === 'INATIVOS' && dados.ativo !== false) ||
          filtro === 'REMOVIDOS' ||
          (filtro !== 'TODOS' && filtro !== 'INATIVOS' && filtro !== dados.perfil);
        const avisoD49 = classeMudou
          ? ' O access token anterior foi invalidado para aplicar a nova classe (D49).'
          : '';
        exibirFeedback(
          ocultoPorFiltro || ocultoPorBusca
            ? `Usuário "${dados.nome}" atualizado com sucesso.${avisoD49} O registro não aparece nesta listagem devido aos filtros ativos.`
            : `Usuário "${dados.nome}" atualizado com sucesso.${avisoD49}`,
        );
      } else {
        const criado = await usuariosApi.criar({
          nome: dados.nome,
          email: dados.email,
          senha: dados.senha || '',
          perfil: dados.perfil,
          perfil_acesso_id: dados.perfil_acesso_id,
        });
        if (!contextoValido(sessaoInicial)) return;
        const motorista = dados.perfil === 'MOTORISTA_FROTA' || dados.perfil === 'MOTORISTA_SVO';
        const operacaoMotorista = dados.perfil === 'MOTORISTA_SVO' ? 'SVO' : 'ADM';
        const podeCriarMotorista = temCapacidadeAtualRef.current('motoristas.criar', {
          operacao: operacaoMotorista,
        });
        if (motorista && dados.dadosCnh && criado?.id && podeCriarMotorista) {
          try {
            await motoristasApi.criar({
              usuario_id: criado.id,
              numero_cnh: dados.dadosCnh.numero_cnh,
              categoria_cnh: dados.dadosCnh.categoria_cnh,
              validade_cnh: dados.dadosCnh.validade_cnh,
            });
            if (!contextoValido(sessaoInicial)) return;
            exibirFeedback(`Usuário e motorista "${dados.nome}" cadastrados com sucesso.`);
          } catch (erroCnh) {
            if (!contextoValido(sessaoInicial)) return;
            exibirFeedback(
              `Usuário "${dados.nome}" criado, mas não foi possível salvar a CNH (${mensagemDeErro(erroCnh)}). Complete o cadastro na aba Motoristas.`,
              true,
            );
          }
        } else {
          // SCRUM-314: o perfil de motorista só entra na lista de Motoristas depois da CNH.
          exibirFeedback(
            motorista
              ? `Usuário "${dados.nome}" cadastrado com sucesso. Para aparecer em Motoristas e ser escalado, cadastre a CNH em Motoristas.`
              : `Usuário "${dados.nome}" cadastrado com sucesso.`,
          );
        }
      }
      setUsuarioEditando(null);
      if (!usuarioEditando) {
        // SCRUM-326: a lista é paginada por nome e pode estar filtrada; o novo cadastro só aparece
        // garantido buscando pelo e-mail (único), na primeira página e sem filtro de perfil.
        setFiltro('TODOS');
        setBusca(dados.email);
        setPagina(1);
      }
      setRecarga((n) => n + 1);
      carregarMetricasGlobais();
    } catch (error) {
      if (!contextoValido(sessaoInicial)) return;
      exibirFeedback(mensagemDeErro(error), true);
      throw error;
    }
  };

  const handleAlternarStatus = async (usuario: Usuario) => {
    if (usuario.id === usuarioLogadoId) {
      exibirFeedback('Você não pode desativar a sua própria conta de administrador.', true);
      return;
    }
    const sessaoInicial = sessaoAtivaRef.current;
    try {
      await usuariosApi.atualizar(usuario.id, { ativo: !usuario.ativo });
      if (!contextoValido(sessaoInicial)) return;
      exibirFeedback(
        `Usuário "${usuario.nome}" foi ${!usuario.ativo ? 'ativado' : 'desativado'} com sucesso.`,
      );
      carregarUsuarios();
      carregarMetricasGlobais();
    } catch (error) {
      if (!contextoValido(sessaoInicial)) return;
      exibirFeedback(mensagemDeErro(error), true);
    }
  };

  const handleSalvarNovaSenha = async (novaSenha: string) => {
    if (!usuarioRedefinirSenha) return;
    const sessaoInicial = sessaoAtivaRef.current;
    const nomeUsuario = usuarioRedefinirSenha.nome;
    try {
      await usuariosApi.redefinirSenha(usuarioRedefinirSenha.id, novaSenha);
      if (!contextoValido(sessaoInicial)) return;
      exibirFeedback(`Senha do usuário "${nomeUsuario}" redefinida com sucesso.`);
      setUsuarioRedefinirSenha(null);
    } catch (error) {
      if (!contextoValido(sessaoInicial)) return;
      exibirFeedback(mensagemDeErro(error), true);
      throw error;
    }
  };

  const handleUsuarioRemovido = (resultado: ResultadoRemocaoUsuario) => {
    const nome = usuarioRemovendo?.nome ?? `#${resultado.id}`;
    setUsuarioRemovendo(null);
    exibirFeedback(
      resultado.estrategia === 'EXCLUSAO_FISICA'
        ? `Usuário "${nome}" excluído definitivamente com registro em auditoria.`
        : `Usuário "${nome}" arquivado definitivamente. Histórico, vínculos e auditoria foram preservados.`,
    );
    void carregarUsuarios();
    void carregarMetricasGlobais();
  };

  return (
    <div className="grid gap-6">
      {/* Feedback de sucesso e erro */}
      {(mensagemSucesso || mensagemErro || erroCarga) && (
        <Alert tone={mensagemErro || erroCarga ? 'danger' : 'success'}>
          {mensagemErro || erroCarga || mensagemSucesso}
        </Alert>
      )}

      {/* 4 Cards de Resumo (2x2 no mobile) */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
        <MetricCard
          label="Total de Usuários"
          value={totaisGlobais.total || totalRegistros}
          tone="neutral"
          className="px-5 py-4"
        />
        <MetricCard label="Ativos" value={totaisGlobais.ativos} tone="success" className="px-5 py-4" />
        <MetricCard label="Inativos" value={totaisGlobais.inativos} tone="danger" className="px-5 py-4" />
        <MetricCard
          label="Motoristas Operacionais"
          value={totaisGlobais.motoristas}
          tone="warning"
          className="px-5 py-4"
        />
      </div>

      <Card>
        <TableToolbar
          title="Gestão de Usuários"
          subtitle={
            carregando
              ? 'Carregando usuários...'
              : `${totalRegistros} usuário${totalRegistros === 1 ? '' : 's'} encontrado${totalRegistros === 1 ? '' : 's'}`
          }
          newLabel={podeCriarUsuario ? 'Novo Usuário' : undefined}
          onNew={
            podeCriarUsuario
              ? () => {
                  setUsuarioEditando(null);
                  setModalUsuarioAberto(true);
                }
              : undefined
          }
          onFilter={() => setFiltrosAbertosMobile((f) => !f)}
          isFilterActive={filtro !== 'TODOS' || Boolean(busca) || filtrosAbertosMobile}
        />

        {/* Barra de Filtros e Busca */}
        <TableFilterCollapse isOpen={filtrosAbertosMobile}>
          <SearchInput
            value={busca}
            onChange={(val) => {
              setBusca(val);
              setPagina(1);
            }}
            placeholder="Buscar por nome ou e-mail..."
          />

          <FilterSelect
            aria-label="Filtrar por perfil"
            value={filtro}
            onChange={(val) => {
              setFiltro(val as FiltroCategoria);
              setPagina(1);
            }}
            options={[
              { value: 'TODOS', label: 'Todos os perfis' },
              { value: 'ADMINISTRADOR', label: 'Administradores' },
              { value: 'GESTOR_FROTA', label: 'Gestores de Frota' },
              { value: 'GESTOR_SVO', label: 'Gestores SVO' },
              { value: 'MOTORISTA_FROTA', label: 'Motoristas de Frota' },
              { value: 'MOTORISTA_SVO', label: 'Motoristas SVO' },
              { value: 'INTEGRANTE_SVO', label: 'Integrantes SVO' },
              { value: 'SOLICITANTE', label: 'Solicitantes' },
              { value: 'INATIVOS', label: 'Usuários Inativos' },
              { value: 'REMOVIDOS', label: 'Arquivados / Removidos' },
            ]}
          />

          {(filtro !== 'TODOS' || busca) && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setBusca('');
                setFiltro('TODOS');
                setPagina(1);
              }}
            >
              Limpar
            </Button>
          )}
        </TableFilterCollapse>

        {/* Tabela de Usuários */}
        <Table>
          <thead>
            <tr>
              <th>Usuário</th>
              <th>E-mail</th>
              <th>Categoria</th>
              <th>Status</th>
              <th>Ações</th>
            </tr>
          </thead>
          <tbody>
            {carregando ? (
              <tr>
                <td colSpan={5} className="p-9 text-center text-text-muted">
                  Carregando lista de usuários da API...
                </td>
              </tr>
            ) : erroCarga ? (
              <tr>
                <td colSpan={5} className="p-9 text-center text-danger">
                  <div className="flex flex-col items-center justify-center gap-2">
                    <p className="font-medium">Falha na comunicação com o servidor: {erroCarga}</p>
                    <Button variant="outline" size="sm" onClick={carregarUsuarios}>
                      Tentar novamente
                    </Button>
                  </div>
                </td>
              </tr>
            ) : usuarios.length === 0 ? (
              <tr>
                <td colSpan={5} className="p-9 text-center text-text-muted">
                  Nenhum usuário encontrado com os filtros selecionados.
                </td>
              </tr>
            ) : (
              usuarios.map((u) => {
                const isProprio = u.id === usuarioLogadoId;
                const isRemovido = Boolean(u.removido_em);
                return (
                  <tr key={u.id}>
                    <td>
                      <div className="flex min-w-[10rem] items-center gap-2.5">
                        <Avatar name={u.nome} size={32} />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5 font-semibold break-normal text-text">
                            <span>{u.nome}</span>
                            {isProprio && (
                              <span className="shrink-0 whitespace-nowrap rounded-full border border-border bg-surface-alt px-1.5 py-0.5 text-[0.625rem] text-text-muted">
                                Você
                              </span>
                            )}
                          </div>
                          <div className="text-[0.6875rem] text-text-muted">
                            ID #{u.id}
                            {isRemovido && u.motivo_remocao ? ` • ${u.motivo_remocao}` : ''}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td>
                      <span className="text-[0.8125rem] text-text-muted">
                        {isRemovido ? 'E-mail liberado (arquivado)' : u.email}
                      </span>
                    </td>
                    <td>
                      <span className="rounded border border-border bg-surface-alt px-2 py-0.5 text-[0.6875rem] font-semibold text-text-muted">
                        {u.tipo_usuario}
                      </span>
                    </td>
                    <td>
                      <Badge tone={isRemovido ? 'danger' : u.ativo ? 'success' : 'neutral'}>
                        {isRemovido ? 'Arquivado' : u.ativo ? 'Ativo' : 'Inativo'}
                      </Badge>
                    </td>
                    <td>
                      {isRemovido ? (
                        <span className="text-xs text-text-muted">Somente rastreabilidade</span>
                      ) : (() => {
                        const itensMenu: ItemMenuAcao[] = [];
                        if (podeRedefinirSenha) {
                          itensMenu.push({
                            id: 'senha',
                            label: 'Redefinir senha',
                            icon: <KeyRound size={14} />,
                            onClick: () => setUsuarioRedefinirSenha(u),
                          });
                        }
                        if (podeAlterarAtividade) {
                          itensMenu.push({
                            id: 'status',
                            label: u.ativo ? 'Desativar' : 'Ativar',
                            icon: <Power size={14} />,
                            tone: u.ativo ? 'danger' : 'default',
                            disabled: isProprio,
                            onClick: () => handleAlternarStatus(u),
                          });
                        }
                        if (podeRemoverUsuario) {
                          itensMenu.push({
                            id: 'remover',
                            label: 'Remover',
                            icon: <Trash2 size={14} />,
                            tone: 'danger',
                            disabled: isProprio,
                            onClick: () => setUsuarioRemovendo(u),
                          });
                        }
                        return (
                          <div className="inline-flex items-center justify-start gap-1.5">
                            {podeEditarUsuario && (
                              <Button
                                variant="outline"
                                size="sm"
                                title="Editar dados cadastrais"
                                onClick={() => {
                                  setUsuarioEditando(u);
                                  setModalUsuarioAberto(true);
                                }}
                              >
                                Editar
                              </Button>
                            )}
                            {itensMenu.length > 0 && (
                              <MenuAcoesViagem
                                ariaLabel={`Ações do usuário ${u.nome}`}
                                itens={itensMenu}
                              />
                            )}
                          </div>
                        );
                      })()}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </Table>

        <Pagination
          currentPage={pagina}
          pageSize={50}
          totalItems={totalRegistros}
          onPageChange={(novaPagina) => setPagina(novaPagina)}
        />
      </Card>

      {/* Associação de gestores às unidades (BL15) — dados vêm da API */}
      {podeGerenciarGestores && <GestoresUnidadesSecao onFeedback={exibirFeedback} />}

      {/* Endereço e coordenadas das unidades (SCRUM-279) */}
      {podeEditarLocalizacao && <LocalizacaoUnidadesSecao onFeedback={exibirFeedback} />}

      {/* Modal de Cadastro / Edição */}
      {modalUsuarioAberto && (
        <ModalUsuario
          usuarioEditando={usuarioEditando}
          emailsExistentes={emailsExistentes}
          usuarioLogadoId={usuarioLogadoId}
          onClose={() => {
            setModalUsuarioAberto(false);
            setUsuarioEditando(null);
          }}
          onSalvar={handleSalvarUsuario}
        />
      )}

      {/* Modal de Redefinição de Senha */}
      {usuarioRedefinirSenha && (
        <ModalRedefinirSenha
          usuario={usuarioRedefinirSenha}
          onClose={() => setUsuarioRedefinirSenha(null)}
          onSalvar={handleSalvarNovaSenha}
        />
      )}

      {/* Modal de Remoção Segura de Usuário (SCRUM-408) */}
      {usuarioRemovendo && podeRemoverUsuario && (
        <ModalRemoverUsuario
          key={usuarioRemovendo.id}
          usuario={usuarioRemovendo}
          onClose={() => setUsuarioRemovendo(null)}
          onRemovido={handleUsuarioRemovido}
          onDesativado={(usuario) => {
            setUsuarioRemovendo(null);
            exibirFeedback(`Usuário "${usuario.nome}" desativado com sucesso.`);
            void carregarUsuarios();
            void carregarMetricasGlobais();
          }}
        />
      )}
    </div>
  );
}
