import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { Alert, Button, Input, Modal, Select } from '../../components/ui';
import { useAuthOpcional } from '../../contexts/AuthContext';
import { autorizacaoTemCapacidade } from '../../utils/permissoes';
import { classesAcessoApi } from '../../services/api/classesAcessoApi';
import { mensagemDeErro } from '../../services/api/http';
import type { ClasseAcessoResumo } from '../../types/classesAcesso';
import {
  DESCRICAO_PERFIS,
  LABELS_PERFIS,
  LISTA_PERFIS,
  type Perfil,
  type Usuario,
} from '../../types/usuario';
import { autorizacaoPode, perfilPode } from '../../utils/permissoes';
import {
  alternarLetraCategoria,
  combinarCategorias,
  erroCategoriaCnh,
  erroNumeroCnh,
  erroValidadeCnh,
  LETRAS_CATEGORIA_CNH,
  normalizarCnh,
} from '../../utils/cnh';
import { cn } from '../../utils/cn';

export interface DadosCnhInicial {
  numero_cnh: string;
  categoria_cnh: string;
  validade_cnh: string;
}

interface ModalUsuarioProps {
  usuarioEditando?: Usuario | null;
  emailsExistentes: string[];
  usuarioLogadoId?: number;
  onClose: () => void;
  onSalvar: (dados: {
    nome: string;
    email: string;
    senha?: string;
    perfil?: Perfil;
    perfil_acesso_id?: number;
    ativo?: boolean;
    dadosCnh?: DadosCnhInicial;
  }) => Promise<void> | void;
}

const IDENTIDADES_OPERACIONAIS: Array<{ valor: Perfil; rotulo: string }> = [
  { valor: 'PERSONALIZADO', rotulo: 'Conta padrão (sem vínculo de motorista/integrante)' },
  { valor: 'MOTORISTA_FROTA', rotulo: 'Motorista da Frota Administrativa' },
  { valor: 'MOTORISTA_SVO', rotulo: 'Motorista do SVO' },
  { valor: 'INTEGRANTE_SVO', rotulo: 'Integrante de Equipe SVO' },
];

function validarSenhaForte(senha: string): string | null {
  if (senha.length < 8) return 'A senha deve ter no mínimo 8 caracteres.';
  if (senha.length > 72) return 'A senha deve ter no máximo 72 caracteres.';
  if (new TextEncoder().encode(senha).length > 72) {
    return 'A senha deve ter no máximo 72 bytes (caracteres acentuados ou símbolos podem ocupar mais espaço).';
  }
  if (!/[A-Z]/.test(senha)) return 'A senha deve conter ao menos uma letra maiúscula.';
  if (!/[a-z]/.test(senha)) return 'A senha deve conter ao menos uma letra minúscula.';
  if (!/[0-9]/.test(senha)) return 'A senha deve conter ao menos um número.';
  if (!/[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]/.test(senha)) {
    return 'A senha deve conter ao menos um caractere especial (!@#$%...).';
  }
  return null;
}

export function ModalUsuario({
  usuarioEditando,
  emailsExistentes,
  usuarioLogadoId = 1,
  onClose,
  onSalvar,
}: ModalUsuarioProps) {
  const isEdicao = Boolean(usuarioEditando);
  const authOpcional = useAuthOpcional();
  const podeConsultarClasses =
    authOpcional?.autorizacao !== undefined
      ? autorizacaoPode(authOpcional.autorizacao, 'classes.acessar')
      : perfilPode(authOpcional?.usuario?.perfil, 'classes.acessar');

  const autorizacao = authOpcional?.autorizacao;
  const [nome, setNome] = useState(usuarioEditando?.nome ?? '');
  const [email, setEmail] = useState(usuarioEditando?.email ?? '');
  const [senha, setSenha] = useState('');
  const [confirmarSenha, setConfirmarSenha] = useState('');
  const [perfil, setPerfil] = useState<Perfil>(usuarioEditando?.perfil ?? 'SOLICITANTE');
  const [classesAtivas, setClassesAtivas] = useState<ClasseAcessoResumo[]>([]);
  const [classeId, setClasseId] = useState<number | ''>(usuarioEditando?.perfil_acesso_id ?? '');
  const [identidadePersonalizada, setIdentidadePersonalizada] = useState<Perfil>(
    usuarioEditando &&
      ['MOTORISTA_FROTA', 'MOTORISTA_SVO', 'INTEGRANTE_SVO'].includes(usuarioEditando.perfil)
      ? usuarioEditando.perfil
      : 'PERSONALIZADO',
  );
  const [ativo, setAtivo] = useState(usuarioEditando?.ativo ?? true);
  const [numeroCnh, setNumeroCnh] = useState('');
  const [letrasCnh, setLetrasCnh] = useState<string[]>([]);
  const [validadeCnh, setValidadeCnh] = useState('');
  const [erro, setErro] = useState('');
  const [salvando, setSalvando] = useState(false);
  const envioAtivo = useRef(false);
  const fechar = () => {
    if (!envioAtivo.current) onClose();
  };

  const isProprioUsuario = isEdicao && usuarioEditando?.id === usuarioLogadoId;

  // D58: busca classes ativas dinamicamente da API
  useEffect(() => {
    if (!podeConsultarClasses) return;
    const controller = new AbortController();
    let cancelado = false;
    void classesAcessoApi
      .listar({ estado: 'ATIVO', limite: 100 }, controller.signal)
      .then((resp) => {
        if (cancelado) return;
        const disponiveis = resp.dados.filter(
          (c) =>
            c.estado === 'ATIVO' &&
            (c.acoes.atribuir || c.id === usuarioEditando?.perfil_acesso_id),
        );
        setClassesAtivas(disponiveis);
        if (usuarioEditando?.perfil_acesso_id) {
          setClasseId(usuarioEditando.perfil_acesso_id);
        } else if (usuarioEditando) {
          const porCodigo = disponiveis.find((c) => c.codigo_legado === usuarioEditando.perfil);
          if (porCodigo) setClasseId(porCodigo.id);
        } else {
          const padrao =
            disponiveis.find((c) => c.codigo_legado === 'SOLICITANTE') ?? disponiveis[0];
          if (padrao) setClasseId(padrao.id);
        }
      })
      .catch(() => {
        // Mantém fallback dos perfis legados caso o ator não possa listar classes
      });
    return () => {
      cancelado = true;
      controller.abort();
    };
  }, [podeConsultarClasses, usuarioEditando]);

  const classeSelecionada = useMemo(
    () => (classeId !== '' ? classesAtivas.find((c) => c.id === classeId) ?? null : null),
    [classesAtivas, classeId],
  );
  const usaSeletorDinamico = classesAtivas.length > 0;
  const classeEhPersonalizada = Boolean(classeSelecionada?.personalizada);

  const perfilEfetivo: Perfil = usaSeletorDinamico
    ? classeSelecionada?.codigo_legado
      ? (classeSelecionada.codigo_legado as Perfil)
      : identidadePersonalizada
    : perfil;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (envioAtivo.current) return;
    setErro('');

    const nomeTrim = nome.trim();
    const emailTrim = email.trim().toLowerCase();

    if (!nomeTrim || nomeTrim.length < 3) {
      setErro('O nome deve conter pelo menos 3 caracteres.');
      return;
    }

    if (!emailTrim || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTrim)) {
      setErro('Informe um e-mail válido.');
      return;
    }

    const emailJaExiste = emailsExistentes.some(
      (em) =>
        em.toLowerCase() === emailTrim &&
        em.toLowerCase() !== usuarioEditando?.email.toLowerCase(),
    );
    if (emailJaExiste) {
      setErro('Já existe um usuário cadastrado com este e-mail.');
      return;
    }

    if (isProprioUsuario) {
      if (!ativo) {
        setErro('Você não pode desativar a sua própria conta de administrador.');
        return;
      }
      if (
        (usaSeletorDinamico &&
          usuarioEditando?.perfil_acesso_id &&
          classeId !== usuarioEditando.perfil_acesso_id) ||
        (!usaSeletorDinamico && perfil !== usuarioEditando?.perfil)
      ) {
        setErro('Você não pode alterar a classe de acesso da sua própria conta.');
        return;
      }
    }

    if (!isEdicao) {
      const erroSenha = validarSenhaForte(senha);
      if (erroSenha) {
        setErro(erroSenha);
        return;
      }
      if (senha !== confirmarSenha) {
        setErro('A confirmação de senha não confere com a senha digitada.');
        return;
      }
    }

    let dadosCnh: DadosCnhInicial | undefined;
    const podeCriarMotoristaNaOperacao =
      authOpcional !== null &&
      ((perfilEfetivo === 'MOTORISTA_FROTA' &&
        autorizacaoTemCapacidade(autorizacao ?? null, 'motoristas.criar', { operacao: 'ADM' })) ||
        (perfilEfetivo === 'MOTORISTA_SVO' &&
          autorizacaoTemCapacidade(autorizacao ?? null, 'motoristas.criar', { operacao: 'SVO' })));
    const ehMotoristaNovo =
      !isEdicao &&
      (perfilEfetivo === 'MOTORISTA_FROTA' || perfilEfetivo === 'MOTORISTA_SVO') &&
      podeCriarMotoristaNaOperacao;
    if (ehMotoristaNovo) {
      const cnhLimpa = normalizarCnh(numeroCnh);
      const categoriaCnh = combinarCategorias(letrasCnh);
      const algumCampoCnh = Boolean(cnhLimpa || categoriaCnh || validadeCnh);
      if (algumCampoCnh) {
        const falhaCnh =
          erroNumeroCnh(cnhLimpa) ||
          erroCategoriaCnh(categoriaCnh) ||
          erroValidadeCnh(validadeCnh);
        if (falhaCnh) {
          setErro(falhaCnh);
          return;
        }
        dadosCnh = {
          numero_cnh: cnhLimpa,
          categoria_cnh: categoriaCnh,
          validade_cnh: validadeCnh,
        };
      }
    }

    try {
      envioAtivo.current = true;
      setSalvando(true);
      await onSalvar({
        nome: nomeTrim,
        email: emailTrim,
        ...(isEdicao ? { ativo } : { senha }),
        ...(usaSeletorDinamico && classeId !== ''
          ? {
              perfil_acesso_id: Number(classeId),
              perfil: perfilEfetivo,
            }
          : { perfil }),
        ...(dadosCnh ? { dadosCnh } : {}),
      });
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
      title={isEdicao ? 'Editar Usuário' : 'Cadastrar Usuário'}
      onClose={fechar}
      bloquearFechamento={salvando}
      fecharComEscape={false}
      maxWidth="36rem"
    >
      <form onSubmit={handleSubmit}>
        {erro && (
          <Alert tone="danger" className="mb-4">
            {erro}
          </Alert>
        )}

        {isProprioUsuario && (
          <Alert tone="info" className="mb-4">
            Você está editando sua própria conta. Por segurança, sua classe de acesso e status ativo
            estão fixados.
          </Alert>
        )}

        {/* Linha 1: Nome Completo (col-span-7) | Classe de Usuário (col-span-5) */}
        <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-12">
          <div className="sm:col-span-7">
            <Input
              label="Nome Completo *"
              placeholder="Ex: João Silva"
              value={nome}
              onChange={(e: ChangeEvent<HTMLInputElement>) => setNome(e.target.value)}
              minLength={3}
              maxLength={255}
              required
            />
          </div>

          <div className="sm:col-span-5">
            {usaSeletorDinamico ? (
              <Select
                label="Classe de Usuário *"
                value={String(classeId)}
                disabled={isProprioUsuario}
                onChange={(e: ChangeEvent<HTMLSelectElement>) => {
                  const novoId = Number(e.target.value);
                  setClasseId(novoId);
                  const encontrada = classesAtivas.find((c) => c.id === novoId);
                  if (encontrada?.codigo_legado) {
                    setPerfil(encontrada.codigo_legado as Perfil);
                  }
                }}
              >
                {classesAtivas.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.nome}
                    {c.personalizada ? ' (Personalizada)' : ''}
                  </option>
                ))}
              </Select>
            ) : (
              <Select
                label="Perfil de Acesso *"
                value={perfil}
                disabled={isProprioUsuario}
                onChange={(e: ChangeEvent<HTMLSelectElement>) => setPerfil(e.target.value as Perfil)}
              >
                {LISTA_PERFIS.map((p) => (
                  <option key={p} value={p}>
                    {LABELS_PERFIS[p]}
                  </option>
                ))}
              </Select>
            )}
          </div>
        </div>

        {/* Descrição curta da classe em 1 linha logo abaixo */}
        <p className="-mt-1 mb-3 text-xs leading-snug text-text-muted">
          {usaSeletorDinamico
            ? classeSelecionada?.codigo_legado
              ? DESCRICAO_PERFIS[classeSelecionada.codigo_legado as Perfil]
              : DESCRICAO_PERFIS.PERSONALIZADO
            : DESCRICAO_PERFIS[perfil]}
        </p>

        {usaSeletorDinamico && (
          <div
            aria-hidden={!classeEhPersonalizada}
            className={cn(
              'grid transition-[grid-template-rows,opacity,margin] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)]',
              classeEhPersonalizada ? 'mb-3 grid-rows-[1fr] opacity-100' : 'mb-0 grid-rows-[0fr] opacity-0 pointer-events-none',
            )}
          >
            <div className="min-h-0 overflow-hidden">
              <Select
                label="Identidade Operacional (D36)"
                value={identidadePersonalizada}
                disabled={isProprioUsuario || !classeEhPersonalizada}
                onChange={(e: ChangeEvent<HTMLSelectElement>) =>
                  setIdentidadePersonalizada(e.target.value as Perfil)
                }
              >
                {IDENTIDADES_OPERACIONAIS.map((op) => (
                  <option key={op.valor} value={op.valor}>
                    {op.rotulo}
                  </option>
                ))}
              </Select>
              <div className="mt-1 text-[0.6875rem] text-text-muted">
                Define apenas vínculos operacionais (CNH/equipe SVO). As permissões continuam
                sendo governadas exclusivamente pela classe selecionada.
              </div>
            </div>
          </div>
        )}

        {/* Dados da CNH (apenas se Motorista no cadastro, logo abaixo da 1ª fila) */}
        {!isEdicao && (() => {
          const podeCriarMotoristaNaOperacao =
            authOpcional !== null &&
            ((perfilEfetivo === 'MOTORISTA_FROTA' &&
              autorizacaoTemCapacidade(autorizacao ?? null, 'motoristas.criar', { operacao: 'ADM' })) ||
              (perfilEfetivo === 'MOTORISTA_SVO' &&
                autorizacaoTemCapacidade(autorizacao ?? null, 'motoristas.criar', { operacao: 'SVO' })));
          const mostrarCnh =
            (perfilEfetivo === 'MOTORISTA_FROTA' || perfilEfetivo === 'MOTORISTA_SVO') &&
            podeCriarMotoristaNaOperacao;
          return (
            <div
              aria-hidden={!mostrarCnh}
              className={cn(
                'grid transition-[grid-template-rows,opacity,margin] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)]',
                mostrarCnh ? 'mb-4 grid-rows-[1fr] opacity-100' : 'mb-0 grid-rows-[0fr] opacity-0 pointer-events-none',
              )}
            >
              <div className="min-h-0 overflow-hidden">
                <div className="border-t border-b border-divider pt-3.5 pb-0.5">
                  <div className="mb-3 text-xs font-semibold tracking-wide text-text uppercase">
                    Dados da CNH (Motorista)
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                    <div className="sm:col-span-4">
                      <Input
                        label="Número da CNH"
                        placeholder="11 dígitos"
                        inputMode="numeric"
                        maxLength={11}
                        disabled={!mostrarCnh}
                        value={numeroCnh}
                        onChange={(e: ChangeEvent<HTMLInputElement>) =>
                          setNumeroCnh(normalizarCnh(e.target.value))
                        }
                      />
                    </div>
                    <div className="sm:col-span-4">
                      <Input
                        label="Validade da CNH"
                        type="date"
                        disabled={!mostrarCnh}
                        value={validadeCnh}
                        onChange={(e: ChangeEvent<HTMLInputElement>) => setValidadeCnh(e.target.value)}
                      />
                    </div>
                    <div className="sm:col-span-4">
                      <span className="mb-1.5 block text-xs font-semibold text-text-strong">
                        Categoria
                      </span>
                      <div className="flex flex-nowrap gap-1">
                        {LETRAS_CATEGORIA_CNH.map((letra) => {
                          const ativa = letrasCnh.includes(letra);
                          return (
                            <button
                              key={letra}
                              type="button"
                              disabled={!mostrarCnh}
                              aria-pressed={ativa}
                              onClick={() => setLetrasCnh((atual) => alternarLetraCategoria(atual, letra))}
                              className={cn(
                                'flex h-9 flex-1 cursor-pointer items-center justify-center rounded-md border text-xs font-bold transition-colors',
                                ativa
                                  ? 'border-primary bg-primary text-on-action'
                                  : 'border-border bg-surface text-text-strong hover:border-primary/50 hover:bg-primary-soft',
                              )}
                            >
                              {letra}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          );
        })()}

        {/* Linha 2: Credenciais de Acesso (E-mail + Senhas, ou Status na edição) */}
        <Input
          label="E-mail Institucional *"
          type="email"
          placeholder="Ex: joao.silva@fsph.org.br"
          value={email}
          onChange={(e: ChangeEvent<HTMLInputElement>) => setEmail(e.target.value)}
          maxLength={255}
          required
        />

        {!isEdicao ? (
          <div>
            <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
              <Input
                label="Senha Inicial *"
                type="password"
                placeholder="Mínimo de 8 caracteres"
                value={senha}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setSenha(e.target.value)}
                required
              />

              <Input
                label="Confirmar Senha Inicial *"
                type="password"
                placeholder="Digite a mesma senha"
                value={confirmarSenha}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setConfirmarSenha(e.target.value)}
                required
              />
            </div>
            {senha && validarSenhaForte(senha) && (
              <div className="-mt-2 mb-3.5 text-[0.6875rem] font-medium text-danger">
                {validarSenhaForte(senha)}
              </div>
            )}
          </div>
        ) : (
          <div className="mb-4">
            <Select
              label="Status da Conta *"
              value={ativo ? 'true' : 'false'}
              disabled={isProprioUsuario}
              onChange={(e: ChangeEvent<HTMLSelectElement>) => setAtivo(e.target.value === 'true')}
            >
              <option value="true">Ativo (pode acessar o sistema)</option>
              <option value="false">Inativo (acesso bloqueado)</option>
            </Select>
          </div>
        )}

        <div className="mt-4 flex flex-col justify-end gap-2 border-t-0 p-0 md:mt-5 md:flex-row md:gap-3 [&>button]:w-full [&>button]:justify-center md:[&>button]:w-auto">
          <Button type="submit" disabled={salvando}>
            {salvando ? 'Salvando...' : isEdicao ? 'Salvar Alterações' : 'Cadastrar Usuário'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
