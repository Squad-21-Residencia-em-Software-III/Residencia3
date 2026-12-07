import { auditarReatribuicao } from './auditoriaReatribuicao';
import type { Knex } from 'knex';
import { authService } from './authService';
import { db } from '../config/database';
import {
  DESCRICAO_PERFIS,
  LISTA_PERFIS,
  PERFIS,
  PERFIS_IDENTIDADE_PERSONALIZADA,
  tipoUsuarioDoPerfil,
  type Perfil,
} from '../constants/perfis';
import { AppError } from '../errors/AppError';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import { classesAcessoModel, type ConcessaoRBAC } from '../models/classesAcessoModel';
import { concessoesDentroDaAutoridade } from './classesAcessoService';
import {
  usuarioModel,
  type AlteracoesUsuario,
  type BloqueioRemocaoUsuario,
  type DependenciaHistoricaUsuario,
  type Usuario,
} from '../models/usuarioModel';
import type {
  AtualizarUsuarioInput,
  CriarUsuarioInput,
  ListarUsuariosInput,
  RemoverUsuarioInput,
} from '../validators/usuarioSchemas';
import { travarAgendaSvo } from './agendaSvoService';
import { senhaService } from './senhaService';
import {
  carregarAutorizacao,
  concessaoDaOperacao,
  permiteCapacidade,
  vinculacaoUnidadeSvo,
} from './autorizacaoService';
import { manterVinculosNaTransicao } from './transicaoPerfilUsuario';

export interface ListaPaginada<T> {
  dados: T[];
  paginacao: { pagina: number; limite: number; total: number; totalPaginas: number };
}

export type EstrategiaEfetivaRemocao = 'EXCLUSAO_FISICA' | 'ARQUIVAMENTO_DEFINITIVO';

export interface ElegibilidadeRemocaoUsuario {
  usuario_id: number;
  pode_remover: boolean;
  estrategia_permitida: EstrategiaEfetivaRemocao | 'BLOQUEADO';
  bloqueios: BloqueioRemocaoUsuario[];
  dependencias_historicas: DependenciaHistoricaUsuario[];
  possui_assinaturas_push: number;
}

export interface ResultadoRemocaoUsuario {
  id: number;
  estrategia: EstrategiaEfetivaRemocao;
  removido_em: string;
  sessoes_revogadas: true;
  push_removidos: number;
}

const EMAIL_EM_USO = 'Já existe um usuário cadastrado com este e-mail';
const CONTA_REMOVIDA = 'Esta conta foi removida definitivamente e não pode ser alterada ou reativada';

function garantirSemCompromissos(bloqueios: BloqueioRemocaoUsuario[]): void {
  if (bloqueios.length) {
    throw new AppError(bloqueios[0]!.mensagem, 409, 'COMPROMISSO_OPERACIONAL_ATIVO', { bloqueios });
  }
}

async function bloquearMutacaoLegada(
  trx: Knex.Transaction, autorId: number, token: string,
  capacidades: string[],
  destino?: { perfil?: Perfil; perfilAcessoId?: number },
  alvoId?: number, cadastroSvo = false,
) {
  await usuarioModel.travarAdministracao(trx);
  const ids = [...new Set([autorId, ...(alvoId === undefined ? [] : [alvoId])])];
  const iniciais = await Promise.all(ids.map((id) => classesAcessoModel.buscarUsuario(id, trx)));
  const alvoInicial = alvoId === undefined ? undefined : iniciais.find((u) => u?.id === alvoId);
  const consultarClasseAlvoParaIdentidade =
    destino !== undefined &&
    destino.perfilAcessoId === undefined &&
    destino.perfil !== undefined &&
    alvoInicial !== undefined;
  const classeAlvoInicial = consultarClasseAlvoParaIdentidade
    ? await classesAcessoModel.buscarPerfil(alvoInicial.perfil_acesso_id, trx)
    : undefined;

  // Se o alvo já está em uma classe personalizada e o chamador informa apenas "perfil" (identidade
  // operacional) sem informar perfil_acesso_id, a classe de destino permanece a própria classe
  // personalizada — jamais promove implicitamente para uma classe predefinida.
  const apenasIdentidadeEmPersonalizada =
    destino !== undefined &&
    destino.perfilAcessoId === undefined &&
    destino.perfil !== undefined &&
    classeAlvoInicial?.codigo_legado === null;

  if (
    destino !== undefined &&
    destino.perfilAcessoId === undefined &&
    destino.perfil === PERFIS.PERSONALIZADO &&
    !apenasIdentidadeEmPersonalizada
  ) {
    throw new AppError('Informe explicitamente a classe personalizada (perfil_acesso_id)', 422, 'CLASSE_OBRIGATORIA');
  }

  const classeDestino = apenasIdentidadeEmPersonalizada
    ? classeAlvoInicial
    : destino?.perfilAcessoId !== undefined
      ? await classesAcessoModel.buscarPerfil(destino.perfilAcessoId, trx)
      : destino?.perfil !== undefined
        ? await classesAcessoModel.buscarPerfilLegado(destino.perfil, trx)
        : undefined;
  if (destino?.perfilAcessoId !== undefined && !classeDestino) {
    throw new AppError('Classe de acesso não encontrada', 404, 'CLASSE_NAO_ENCONTRADA');
  }
  const classes = await classesAcessoModel.bloquearPerfis([
    ...iniciais.flatMap((usuario) => usuario ? [usuario.perfil_acesso_id] : []),
    ...(classeDestino ? [classeDestino.id] : []),
  ], trx);
  const trocandoDeClasse = Boolean(classeDestino && (!alvoInicial || classeDestino.id !== alvoInicial.perfil_acesso_id));
  if (trocandoDeClasse && !classes.some((classe) => classe.id === classeDestino?.id && classe.estado === 'ATIVO')) {
    throw new AppError('A classe de destino precisa estar ativa', 409, 'CLASSE_INATIVA');
  }

  const usuarios = await classesAcessoModel.bloquearUsuarios(ids, trx);
  const alvo = usuarios.find((usuario) => usuario.id === alvoId);
  if (alvoId !== undefined && !alvo) throw new AppError('Usuário não encontrado', 404);
  if (iniciais.some((inicial) => inicial &&
      usuarios.find((usuario) => usuario.id === inicial.id)?.perfil_acesso_id !== inicial.perfil_acesso_id)) {
    throw new AppError('A classe do usuário mudou durante a operação; tente novamente', 409);
  }
  const bloqueado = usuarios.find((usuario) => usuario.id === autorId);
  if (!bloqueado?.ativo || bloqueado.removido_em) {
    throw new AppError('Você não tem permissão para acessar este recurso', 403);
  }
  const { usuario: autor } = await authService.sessaoDeCaptura(token, trx, false);
  const ator = await carregarAutorizacao(autorId, trx);
  let autorizado = autor.id === autorId;
  if (autorizado) {
    for (const codigo of capacidades) {
      if (cadastroSvo) {
        const concessao = concessaoDaOperacao(ator, codigo, 'SVO');
        const unidadeAssociada = concessao?.alcance === 'UNIDADES'
          ? await vinculacaoUnidadeSvo(ator, trx, true)
          : undefined;
        if (!permiteCapacidade(ator, codigo, { operacao: 'SVO', unidadeAssociada })) {
          autorizado = false;
          break;
        }
      } else if (!permiteCapacidade(ator, codigo, { operacao: 'GLOBAL' })) {
        autorizado = false;
        break;
      }
    }
  }
  const classeAlvo = classes.find((classe) => classe.id === alvo?.perfil_acesso_id);
  // Protege contas do Administrador original e classes fora da autoridade contra alterações por delegados (D26/D29/D32).
  if (autorizado && !ator.administradorOriginal && (
    classeAlvo?.codigo_legado === PERFIS.ADMINISTRADOR || classeDestino?.codigo_legado === PERFIS.ADMINISTRADOR
  )) {
    autorizado = false;
  }
  const precisaChecarSvoDelegado =
    !ator.administradorOriginal &&
    ator.concessoes.some((c) => c.operacao === 'SVO' && c.alcance === 'UNIDADES');
  const atorAssociadoSvo = precisaChecarSvoDelegado ? await vinculacaoUnidadeSvo(ator, trx, true) : true;
  const atorEfetivoParaAutoridade = atorAssociadoSvo
    ? ator
    : { ...ator, concessoes: ator.concessoes.filter((c) => !(c.operacao === 'SVO' && c.alcance === 'UNIDADES')) };

  let concessoesDestino: ConcessaoRBAC[] | undefined;
  if (autorizado && classeDestino) {
    concessoesDestino = await classesAcessoModel.buscarConcessoes(classeDestino.id, trx);
    if (!ator.administradorOriginal) {
      // D28/D31: delegado não pode atribuir/criar conta com delegação administrativa (subdelegação proibida).
      if (trocandoDeClasse && concessoesDestino.some((c) => c.modulo === 'classes')) {
        autorizado = false;
      } else if (!concessoesDentroDaAutoridade(atorEfetivoParaAutoridade, concessoesDestino)) {
        autorizado = false;
      }
    }
  }
  if (autorizado && classeAlvo && !ator.administradorOriginal) {
    const concessoesAlvo = await classesAcessoModel.buscarConcessoes(classeAlvo.id, trx);
    if (!concessoesDentroDaAutoridade(atorEfetivoParaAutoridade, concessoesAlvo)) {
      autorizado = false;
    }
  }
  if (!autorizado) {
    throw new AppError('Você não tem permissão para acessar este recurso', 403);
  }
  return { alvo, autor: bloqueado, ator, classeAlvo, classeDestino, concessoesDestino };
}

function resolverPerfilDaClasse(
  classeDestino: { codigo_legado: Perfil | null },
  perfilSolicitado?: Perfil,
  perfilAtual?: Perfil,
): Perfil {
  if (classeDestino.codigo_legado !== null) {
    if (perfilSolicitado !== undefined && perfilSolicitado !== classeDestino.codigo_legado) {
      throw new AppError(
        'O perfil operacional informado é incompatível com a classe de acesso selecionada',
        422,
        'IDENTIDADE_INCOMPATIVEL_COM_CLASSE',
      );
    }
    return classeDestino.codigo_legado;
  }
  if (perfilSolicitado !== undefined) {
    if (!PERFIS_IDENTIDADE_PERSONALIZADA.includes(perfilSolicitado)) {
      throw new AppError(
        'Contas vinculadas a classes personalizadas não podem utilizar perfil gerencial legado',
        422,
        'IDENTIDADE_INCOMPATIVEL_COM_CLASSE',
      );
    }
    return perfilSolicitado;
  }
  if (perfilAtual && PERFIS_IDENTIDADE_PERSONALIZADA.includes(perfilAtual)) {
    return perfilAtual;
  }
  return PERFIS.PERSONALIZADO;
}

async function criarUsuario(dados: CriarUsuarioInput, autorId: number, token: string, cadastroSvo: boolean): Promise<Usuario> {
  if (await usuarioModel.existeEmail(dados.email)) {
    throw new AppError(EMAIL_EM_USO, 409);
  }

  const hash = await senhaService.gerarHash(dados.senha);
  return db.transaction(async (trx) => {
    const { classeDestino } = await bloquearMutacaoLegada(
      trx,
      autorId,
      token,
      [cadastroSvo ? 'equipes_svo.criar_integrante' : 'usuarios.criar'],
      { perfil: dados.perfil, perfilAcessoId: dados.perfil_acesso_id },
      undefined,
      cadastroSvo,
    );
    if (!classeDestino) {
      throw new AppError('Informe uma classe de usuário ativa', 422);
    }
    const perfilEfetivo = resolverPerfilDaClasse(classeDestino, dados.perfil);
    const usuario = await usuarioModel.criar(
      {
        nome: dados.nome,
        email: dados.email,
        senha: hash,
        perfil: perfilEfetivo,
        perfil_acesso_id: classeDestino.id,
        tipo_usuario: tipoUsuarioDoPerfil(perfilEfetivo),
        ativo: true,
      },
      trx,
    );
    await auditoriaModel.registrar(
      { usuario_id: autorId, acao: `CRIOU_USUARIO id=${usuario.id}`, modulo: MODULOS_AUDITORIA.USUARIOS },
      trx,
    );
    return { ...usuario, classe_nome: classeDestino.nome };
  });
}

export const usuarioService = {
  listarPerfis(): { perfil: Perfil; descricao: string }[] {
    return LISTA_PERFIS.map((perfil) => ({ perfil, descricao: DESCRICAO_PERFIS[perfil] }));
  },

  async listar(filtros: ListarUsuariosInput, conn?: Knex): Promise<ListaPaginada<Usuario>> {
    const { dados, total } = await usuarioModel.listar(filtros, conn);
    return {
      dados,
      paginacao: {
        pagina: filtros.pagina,
        limite: filtros.limite,
        total,
        totalPaginas: Math.ceil(total / filtros.limite),
      },
    };
  },

  async buscarPorId(
    id: number,
    conn?: Knex,
    opcoes?: { bloquear?: boolean; incluirRemovidos?: boolean },
  ): Promise<Usuario> {
    const usuario = await usuarioModel.buscarPorId(id, conn, opcoes);
    if (!usuario) {
      throw new AppError('Usuário não encontrado', 404);
    }
    return usuario;
  },

  criar(dados: CriarUsuarioInput, autorId: number, token: string): Promise<Usuario> {
    return criarUsuario(dados, autorId, token, false);
  },

  criarIntegranteSvo(dados: Omit<CriarUsuarioInput, 'perfil'>, autorId: number, token: string): Promise<Usuario> {
    return criarUsuario({ ...dados, perfil: PERFIS.INTEGRANTE_SVO }, autorId, token, true);
  },

  async atualizar(id: number, dados: AtualizarUsuarioInput, autorId: number, token: string): Promise<Usuario> {
    const atual = await this.buscarPorId(id);
    if (atual.removido_em) {
      throw new AppError(CONTA_REMOVIDA, 409, 'USUARIO_REMOVIDO');
    }

    if (id === autorId) {
      if (dados.ativo === false) {
        throw new AppError('Você não pode desativar a sua própria conta', 422);
      }
      if (
        (dados.perfil && dados.perfil !== atual.perfil) ||
        (dados.perfil_acesso_id !== undefined && dados.perfil_acesso_id !== atual.perfil_acesso_id)
      ) {
        throw new AppError('Você não pode alterar a classe de acesso da sua própria conta', 422);
      }
    }

    if (dados.email && (await usuarioModel.existeEmail(dados.email, id))) {
      throw new AppError(EMAIL_EM_USO, 409);
    }

    const alterandoClasse = dados.perfil_acesso_id !== undefined || dados.perfil !== undefined;
    const capacidadesExigidas: string[] = [];
    if (dados.nome !== undefined || dados.email !== undefined || alterandoClasse) {
      capacidadesExigidas.push('usuarios.editar');
    }
    if (dados.ativo !== undefined) capacidadesExigidas.push('usuarios.alterar_atividade');
    if (alterandoClasse) capacidadesExigidas.push('classes.atribuir');
    if (capacidadesExigidas.length === 0) capacidadesExigidas.push('usuarios.editar');

    return db.transaction(async (trx) => {
      if (dados.ativo === false || alterandoClasse) await travarAgendaSvo(trx);
      const { alvo: travado, autor, classeAlvo, classeDestino, concessoesDestino } = await bloquearMutacaoLegada(
        trx,
        autorId,
        token,
        capacidadesExigidas,
        alterandoClasse ? { perfil: dados.perfil, perfilAcessoId: dados.perfil_acesso_id } : undefined,
        id,
      );
      if (!travado) {
        throw new AppError('Usuário não encontrado', 404);
      }
      if (travado.removido_em) {
        throw new AppError(CONTA_REMOVIDA, 409, 'USUARIO_REMOVIDO');
      }

      const classeEfetiva = classeDestino ?? classeAlvo;
      if (!classeEfetiva) {
        throw new AppError('Classe de acesso não encontrada', 404, 'CLASSE_NAO_ENCONTRADA');
      }
      if (id === autorId) {
        if (dados.ativo === false) {
          throw new AppError('Você não pode desativar a sua própria conta', 422);
        }
        if (classeEfetiva.id !== travado.perfil_acesso_id) {
          throw new AppError('Você não pode alterar a classe de acesso da sua própria conta', 422);
        }
      }
      const perfilEfetivo = classeDestino
        ? resolverPerfilDaClasse(classeDestino, dados.perfil, travado.perfil)
        : (dados.perfil ?? travado.perfil);

      const perdePrivilegioAdminAtivo =
        classeAlvo?.codigo_legado === PERFIS.ADMINISTRADOR &&
        travado.ativo &&
        (dados.ativo === false || classeEfetiva.codigo_legado !== PERFIS.ADMINISTRADOR);

      if (perdePrivilegioAdminAtivo) {
        const adminsAtivos = await usuarioModel.contarAdminsAtivos(trx);
        if (adminsAtivos <= 1) {
          throw new AppError(
            'Não é possível desativar ou alterar o perfil do último administrador ativo do sistema',
            409,
            'ULTIMO_ADMINISTRADOR_ATIVO',
          );
        }
      }

      if (travado.ativo && dados.ativo === false) {
        const { bloqueios } = await usuarioModel.inspecionarDependenciasRemocao(id, trx);
        garantirSemCompromissos(bloqueios);
      }
      if (alterandoClasse) {
        const concessoesEfetivas =
          concessoesDestino ?? (await classesAcessoModel.buscarConcessoes(classeEfetiva.id, trx));
        await manterVinculosNaTransicao(
          trx,
          id,
          travado.perfil,
          perfilEfetivo,
          concessoesEfetivas,
          classeEfetiva.codigo_legado,
        );
      }

      const alteracoes: AlteracoesUsuario = {};
      if (dados.nome !== undefined) alteracoes.nome = dados.nome;
      if (dados.email !== undefined) alteracoes.email = dados.email;
      if (dados.ativo !== undefined) alteracoes.ativo = dados.ativo;
      if (alterandoClasse) {
        alteracoes.perfil = perfilEfetivo;
        alteracoes.tipo_usuario = tipoUsuarioDoPerfil(perfilEfetivo);
        alteracoes.perfil_acesso_id = classeEfetiva.id;
      }

      const usuario = await usuarioModel.atualizar(id, alteracoes, trx);
      if (!usuario) {
        throw new AppError('Usuário não encontrado', 404);
      }
      if (travado.ativo && dados.ativo === false) await usuarioModel.incrementarVersaoSessao(id, trx);

      const atualizado = await classesAcessoModel.buscarUsuario(id, trx);
      if (!atualizado) throw new Error('Usuário ausente após atualização');
      if (atualizado.perfil_acesso_id !== classeEfetiva.id) {
        throw new AppError(
          'Divergência de integridade: a classe persistida não corresponde à classe validada',
          409,
          'CLASSE_DIVERGENTE',
        );
      }
      const classeMudou = atualizado.perfil_acesso_id !== travado.perfil_acesso_id;
      if (classeMudou && autor) {
        await auditarReatribuicao(trx, autor, atualizado, travado.perfil_acesso_id);
        return { ...usuario, classe_nome: classeEfetiva.nome };
      }
      await auditoriaModel.registrar(
        {
          usuario_id: autorId,
          acao: `ATUALIZOU_USUARIO id=${id} campos=${Object.keys(dados).join(',')}`,
          modulo: MODULOS_AUDITORIA.USUARIOS,
        },
        trx,
      );
      return { ...usuario, classe_nome: classeEfetiva.nome };
    });
  },

  async redefinirSenha(id: number, novaSenha: string, autorId: number, token: string): Promise<void> {
    const atual = await this.buscarPorId(id);
    if (atual.removido_em) {
      throw new AppError(CONTA_REMOVIDA, 409, 'USUARIO_REMOVIDO');
    }
    const hash = await senhaService.gerarHash(novaSenha);

    await db.transaction(async (trx) => {
      const { alvo } = await bloquearMutacaoLegada(trx, autorId, token, ['usuarios.redefinir_senha'], undefined, id);
      if (alvo?.removido_em) throw new AppError(CONTA_REMOVIDA, 409, 'USUARIO_REMOVIDO');
      await usuarioModel.atualizar(id, { senha: hash }, trx);
      // Derruba todas as sessões do usuário (access e refresh emitidos antes da redefinição)
      await usuarioModel.incrementarVersaoSessao(id, trx);
      await auditoriaModel.registrar(
        { usuario_id: autorId, acao: `REDEFINIU_SENHA id=${id}`, modulo: MODULOS_AUDITORIA.USUARIOS },
        trx,
      );
    });
  },

  async avaliarElegibilidadeRemocao(id: number, autorId: number): Promise<ElegibilidadeRemocaoUsuario> {
    const usuario = await this.buscarPorId(id);
    if (usuario.removido_em) {
      return {
        usuario_id: id,
        pode_remover: false,
        estrategia_permitida: 'BLOQUEADO',
        bloqueios: [
          { codigo: 'USUARIO_JA_REMOVIDO', mensagem: 'Esta conta já foi removida definitivamente.' },
        ],
        dependencias_historicas: [],
        possui_assinaturas_push: 0,
      };
    }

    const bloqueios: BloqueioRemocaoUsuario[] = [];
    if (id === autorId) {
      bloqueios.push({
        codigo: 'AUTO_REMOCAO_PROIBIDA',
        mensagem: 'Você não pode remover a sua própria conta de administrador.',
      });
    }

    if (usuario.ativo && (await classesAcessoModel.buscarAtor(id))?.codigoLegado === PERFIS.ADMINISTRADOR) {
      const totalAdminsAtivos = await usuarioModel.contarAdminsAtivos();
      if (totalAdminsAtivos <= 1) {
        bloqueios.push({
          codigo: 'ULTIMO_ADMINISTRADOR_ATIVO',
          mensagem: 'Não é possível remover o último administrador ativo do sistema.',
        });
      }
    }

    const inspecao = await usuarioModel.inspecionarDependenciasRemocao(id);
    bloqueios.push(...inspecao.bloqueios);

    const podeRemover = bloqueios.length === 0;
    const estrategiaPermitida: ElegibilidadeRemocaoUsuario['estrategia_permitida'] = !podeRemover
      ? 'BLOQUEADO'
      : inspecao.dependencias_historicas.length > 0
        ? 'ARQUIVAMENTO_DEFINITIVO'
        : 'EXCLUSAO_FISICA';

    return {
      usuario_id: id,
      pode_remover: podeRemover,
      estrategia_permitida: estrategiaPermitida,
      bloqueios,
      dependencias_historicas: inspecao.dependencias_historicas,
      possui_assinaturas_push: inspecao.possui_assinaturas_push,
    };
  },

  /**
   * Remove com segurança uma conta de usuário (restrito ao ADMINISTRADOR - SCRUM-408):
   * - Revalida todas as regras e dependências dentro da mesma transação com lock FOR UPDATE.
   * - Nunca remove própria conta, último administrador ativo ou contas com compromissos operacionais em aberto.
   * - Exclui fisicamente apenas contas comprovadamente sem dependências históricas/auditoria (sem CASCADE sobre histórico).
   * - Arquiva definitivamente contas com histórico/auditoria, revogando sessões, removendo push e liberando o e-mail sem misturar identidades.
   */
  async remover(id: number, input: RemoverUsuarioInput, autorId: number, token: string): Promise<ResultadoRemocaoUsuario> {
    if (id === autorId) {
      throw new AppError('Você não pode remover a sua própria conta', 422, 'AUTO_REMOCAO_PROIBIDA');
    }

    const motivoLimpo = input.motivo.trim();

    return db.transaction(async (trx) => {
      await travarAgendaSvo(trx);
      const { classeAlvo } = await bloquearMutacaoLegada(trx, autorId, token, ['usuarios.remover'], undefined, id);
      const alvo = await usuarioModel.buscarPorIdParaAtualizar(id, trx);
      if (!alvo) {
        throw new AppError('Usuário não encontrado', 404);
      }
      if (alvo.removido_em) {
        throw new AppError('Esta conta já foi removida definitivamente', 409, 'USUARIO_JA_REMOVIDO');
      }

      if (classeAlvo?.codigo_legado === PERFIS.ADMINISTRADOR && alvo.ativo) {
        const adminsAtivos = await usuarioModel.contarAdminsAtivos(trx);
        if (adminsAtivos <= 1) {
          throw new AppError(
            'Não é possível remover o último administrador ativo do sistema',
            409,
            'ULTIMO_ADMINISTRADOR_ATIVO',
          );
        }
      }

      const inspecao = await usuarioModel.inspecionarDependenciasRemocao(id, trx);
      garantirSemCompromissos(inspecao.bloqueios);

      const possuiHistorico = inspecao.dependencias_historicas.length > 0;
      if (input.estrategia === 'EXCLUSAO_FISICA' && possuiHistorico) {
        throw new AppError(
          'Esta conta possui histórico ou vínculos preservados e não pode ser excluída fisicamente. Utilize o arquivamento definitivo ou a desativação.',
          409,
          'EXCLUSAO_FISICA_BLOQUEADA',
          { dependencias_historicas: inspecao.dependencias_historicas },
        );
      }

      const tentarExclusaoFisica = !possuiHistorico && input.estrategia !== 'ARQUIVAMENTO_DEFINITIVO';
      const pushRemovidos = await usuarioModel.removerPushSubscriptions(id, trx);
      const exclusao = tentarExclusaoFisica ? await usuarioModel.excluirFisicamente(id, trx) : undefined;
      if (exclusao === 'CONFLITO_FK' && input.estrategia === 'EXCLUSAO_FISICA') {
        throw new AppError(
          'A conta possui dependência referencial. Recarregue e utilize o arquivamento definitivo.',
          409,
          'DEPENDENCIA_CONCORRENTE',
        );
      }
      if (exclusao === 'REMOVIDO') {
        await auditoriaModel.registrar(
          {
            usuario_id: autorId,
            acao: `REMOVEU_USUARIO_FISICAMENTE id=${id} motivo=${motivoLimpo}`,
            modulo: MODULOS_AUDITORIA.USUARIOS,
          },
          trx,
        );

        return {
          id,
          estrategia: 'EXCLUSAO_FISICA',
          removido_em: new Date().toISOString(),
          sessoes_revogadas: true,
          push_removidos: pushRemovidos,
        };
      }

      const arquivado = await usuarioModel.arquivarDefinitivamente(
        {
          id,
          autorId,
          motivo: motivoLimpo,
          emailOriginal: alvo.email,
        },
        trx,
      );

      await auditoriaModel.registrar(
        {
          usuario_id: autorId,
          acao: `ARQUIVOU_USUARIO_DEFINITIVAMENTE id=${id} motivo=${motivoLimpo}`,
          modulo: MODULOS_AUDITORIA.USUARIOS,
        },
        trx,
      );

      return {
        id: arquivado.id,
        estrategia: 'ARQUIVAMENTO_DEFINITIVO',
        removido_em: arquivado.removido_em,
        sessoes_revogadas: true,
        push_removidos: pushRemovidos,
      };
    });
  },
};
