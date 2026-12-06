import type { Knex } from 'knex';
import { db } from '../config/database';
import { DESCRICAO_PERFIS, LISTA_PERFIS, PERFIS, tipoUsuarioDoPerfil, type Perfil } from '../constants/perfis';
import { AppError } from '../errors/AppError';
import { unidadesQuePodeGerir } from '../constants/unidades';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import { unidadeModel } from '../models/unidadeModel';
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
import { authService } from './authService';
import { senhaService } from './senhaService';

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

async function validarAdministrador(autorId: number, trx: Knex.Transaction, token?: string): Promise<void> {
  const autor = token ? await authService.usuarioDoToken(token, trx) : await usuarioModel.buscarPorId(autorId, trx);
  if (autor?.id !== autorId || !autor.ativo || autor.removido_em || autor.perfil !== PERFIS.ADMINISTRADOR) {
    throw new AppError('A operação exige um administrador ativo', 403);
  }
}

function garantirSemCompromissos(bloqueios: BloqueioRemocaoUsuario[]): void {
  if (bloqueios.length) {
    throw new AppError(bloqueios[0]!.mensagem, 409, 'COMPROMISSO_OPERACIONAL_ATIVO', { bloqueios });
  }
}

export const usuarioService = {
  listarPerfis(): { perfil: Perfil; descricao: string }[] {
    return LISTA_PERFIS.map((perfil) => ({ perfil, descricao: DESCRICAO_PERFIS[perfil] }));
  },

  async listar(filtros: ListarUsuariosInput): Promise<ListaPaginada<Usuario>> {
    const { dados, total } = await usuarioModel.listar(filtros);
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

  async buscarPorId(id: number): Promise<Usuario> {
    const usuario = await usuarioModel.buscarPorId(id);
    if (!usuario) {
      throw new AppError('Usuário não encontrado', 404);
    }
    return usuario;
  },

  async criar(dados: CriarUsuarioInput, autorId: number): Promise<Usuario> {
    if (await usuarioModel.existeEmail(dados.email)) {
      throw new AppError(EMAIL_EM_USO, 409);
    }

    const hash = await senhaService.gerarHash(dados.senha);
    return db.transaction(async (trx) => {
      const usuario = await usuarioModel.criar(
        {
          nome: dados.nome,
          email: dados.email,
          senha: hash,
          perfil: dados.perfil,
          tipo_usuario: tipoUsuarioDoPerfil(dados.perfil),
          ativo: true,
        },
        trx,
      );
      await auditoriaModel.registrar(
        { usuario_id: autorId, acao: `CRIOU_USUARIO id=${usuario.id}`, modulo: MODULOS_AUDITORIA.USUARIOS },
        trx,
      );
      return usuario;
    });
  },

  async atualizar(id: number, dados: AtualizarUsuarioInput, autorId: number): Promise<Usuario> {
    const atual = await this.buscarPorId(id);
    if (atual.removido_em) {
      throw new AppError(CONTA_REMOVIDA, 409, 'USUARIO_REMOVIDO');
    }

    if (id === autorId) {
      if (dados.ativo === false) {
        throw new AppError('Você não pode desativar a sua própria conta', 422);
      }
      if (dados.perfil && dados.perfil !== PERFIS.ADMINISTRADOR) {
        throw new AppError('Você não pode remover o perfil de administrador da sua própria conta', 422);
      }
    }

    if (dados.email && (await usuarioModel.existeEmail(dados.email, id))) {
      throw new AppError(EMAIL_EM_USO, 409);
    }

    const alteracoes: AlteracoesUsuario = { ...dados };
    if (dados.perfil) {
      alteracoes.tipo_usuario = tipoUsuarioDoPerfil(dados.perfil);
    }

    return db.transaction(async (trx) => {
      if (dados.ativo === false || dados.perfil) await travarAgendaSvo(trx);
      await usuarioModel.travarAdministracao(trx);
      await validarAdministrador(autorId, trx);
      const travado = await usuarioModel.buscarPorIdParaAtualizar(id, trx);
      if (!travado) {
        throw new AppError('Usuário não encontrado', 404);
      }
      if (travado.removido_em) {
        throw new AppError(CONTA_REMOVIDA, 409, 'USUARIO_REMOVIDO');
      }

      const perdePrivilegioAdminAtivo =
        travado.perfil === PERFIS.ADMINISTRADOR &&
        travado.ativo &&
        (dados.ativo === false || (dados.perfil !== undefined && dados.perfil !== PERFIS.ADMINISTRADOR));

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

      if ((travado.ativo && dados.ativo === false) || (dados.perfil && dados.perfil !== travado.perfil)) {
        const { bloqueios } = await usuarioModel.inspecionarDependenciasRemocao(id, trx);
        garantirSemCompromissos(bloqueios);
      }
      const usuario = await usuarioModel.atualizar(id, alteracoes, trx);
      if (!usuario) {
        throw new AppError('Usuário não encontrado', 404);
      }
      if (travado.ativo && dados.ativo === false) await usuarioModel.incrementarVersaoSessao(id, trx);
      if (dados.perfil) {
        // O novo perfil pode não gerir mais as unidades associadas ao usuário
        await unidadeModel.removerAssociacoesInvalidas(id, unidadesQuePodeGerir(dados.perfil), trx);
      }
      await auditoriaModel.registrar(
        {
          usuario_id: autorId,
          acao: `ATUALIZOU_USUARIO id=${id} campos=${Object.keys(dados).join(',')}`,
          modulo: MODULOS_AUDITORIA.USUARIOS,
        },
        trx,
      );
      return usuario;
    });
  },

  async redefinirSenha(id: number, novaSenha: string, autorId: number): Promise<void> {
    const atual = await this.buscarPorId(id);
    if (atual.removido_em) {
      throw new AppError(CONTA_REMOVIDA, 409, 'USUARIO_REMOVIDO');
    }
    const hash = await senhaService.gerarHash(novaSenha);

    await db.transaction(async (trx) => {
      await usuarioModel.travarAdministracao(trx);
      await validarAdministrador(autorId, trx);
      const travado = await usuarioModel.buscarPorIdParaAtualizar(id, trx);
      if (!travado) throw new AppError('Usuário não encontrado', 404);
      if (travado.removido_em) throw new AppError(CONTA_REMOVIDA, 409, 'USUARIO_REMOVIDO');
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

    if (usuario.perfil === PERFIS.ADMINISTRADOR && usuario.ativo) {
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
  async remover(id: number, input: RemoverUsuarioInput, autorId: number, token?: string): Promise<ResultadoRemocaoUsuario> {
    if (id === autorId) {
      throw new AppError('Você não pode remover a sua própria conta', 422, 'AUTO_REMOCAO_PROIBIDA');
    }

    const motivoLimpo = input.motivo.trim();

    return db.transaction(async (trx) => {
      await travarAgendaSvo(trx);
      await usuarioModel.travarAdministracao(trx);
      await validarAdministrador(autorId, trx, token);
      const alvo = await usuarioModel.buscarPorIdParaAtualizar(id, trx);
      if (!alvo) {
        throw new AppError('Usuário não encontrado', 404);
      }
      if (alvo.removido_em) {
        throw new AppError('Esta conta já foi removida definitivamente', 409, 'USUARIO_JA_REMOVIDO');
      }

      if (alvo.perfil === PERFIS.ADMINISTRADOR && alvo.ativo) {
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
