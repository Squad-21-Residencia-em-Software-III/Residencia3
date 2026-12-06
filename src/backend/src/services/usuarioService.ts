import type { Knex } from 'knex';
import { authService } from './authService';
import { db } from '../config/database';
import { DESCRICAO_PERFIS, LISTA_PERFIS, PERFIS, tipoUsuarioDoPerfil, type Perfil } from '../constants/perfis';
import { AppError } from '../errors/AppError';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import { classesAcessoModel } from '../models/classesAcessoModel';
import { usuarioModel, type AlteracoesUsuario, type Usuario } from '../models/usuarioModel';
import type { AtualizarUsuarioInput, CriarUsuarioInput, ListarUsuariosInput } from '../validators/usuarioSchemas';
import { senhaService } from './senhaService';
import { manterVinculosNaTransicao } from './transicaoPerfilUsuario';

export interface ListaPaginada<T> {
  dados: T[];
  paginacao: { pagina: number; limite: number; total: number; totalPaginas: number };
}

const EMAIL_EM_USO = 'Já existe um usuário cadastrado com este e-mail';

async function bloquearMutacaoLegada(
  trx: Knex.Transaction, autorId: number, destino?: Perfil, alvoId?: number, token?: string,
) {
  const ids = [...new Set([autorId, ...(alvoId === undefined ? [] : [alvoId])])];
  const iniciais = await Promise.all(ids.map((id) => classesAcessoModel.buscarUsuario(id, trx)));
  const classeDestino = destino === undefined ? undefined : await classesAcessoModel.buscarPerfilLegado(destino, trx);
  const classes = await classesAcessoModel.bloquearPerfis([
    ...iniciais.flatMap((usuario) => usuario ? [usuario.perfil_acesso_id] : []),
    ...(classeDestino ? [classeDestino.id] : []),
  ], trx);
  if (destino && !classes.some((classe) => classe.id === classeDestino?.id && classe.estado === 'ATIVO')) {
    throw new AppError('A classe legada não está disponível', 409);
  }

  const usuarios = await classesAcessoModel.bloquearUsuarios(ids, trx);
  const alvo = usuarios.find((usuario) => usuario.id === alvoId);
  if (alvoId !== undefined && !alvo) throw new AppError('Usuário não encontrado', 404);
  if (iniciais.some((inicial) => inicial &&
      usuarios.find((usuario) => usuario.id === inicial.id)?.perfil_acesso_id !== inicial.perfil_acesso_id)) {
    throw new AppError('A classe do usuário mudou durante a operação; tente novamente', 409);
  }
  if (token) {
    const autor = await authService.usuarioDoToken(token, trx);
    const bloqueado = usuarios.find((usuario) => usuario.id === autorId);
    if (autor.id !== autorId || autor.perfil !== PERFIS.ADMINISTRADOR || !bloqueado ||
        !classes.some((classe) => classe.id === bloqueado.perfil_acesso_id &&
          classe.codigo_legado === PERFIS.ADMINISTRADOR && classe.estado === 'ATIVO')) {
      throw new AppError('Você não tem permissão para acessar este recurso', 403);
    }
  }
  return alvo;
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

  async criar(dados: CriarUsuarioInput, autorId: number, token?: string): Promise<Usuario> {
    if (await usuarioModel.existeEmail(dados.email)) {
      throw new AppError(EMAIL_EM_USO, 409);
    }

    const hash = await senhaService.gerarHash(dados.senha);
    return db.transaction(async (trx) => {
      await bloquearMutacaoLegada(trx, autorId, dados.perfil, undefined, token);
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

  async atualizar(id: number, dados: AtualizarUsuarioInput, autorId: number, token?: string): Promise<Usuario> {
    await this.buscarPorId(id);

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
      const alvo = await bloquearMutacaoLegada(trx, autorId, dados.perfil, id, token);
      if (dados.perfil && alvo) await manterVinculosNaTransicao(trx, id, alvo.perfil, dados.perfil);
      const usuario = await usuarioModel.atualizar(id, alteracoes, trx);
      if (!usuario) {
        throw new AppError('Usuário não encontrado', 404);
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

  async redefinirSenha(id: number, novaSenha: string, autorId: number, token?: string): Promise<void> {
    await this.buscarPorId(id);
    const hash = await senhaService.gerarHash(novaSenha);

    await db.transaction(async (trx) => {
      if (token) await bloquearMutacaoLegada(trx, autorId, undefined, id, token);
      await usuarioModel.atualizar(id, { senha: hash }, trx);
      // Derruba todas as sessões do usuário (access e refresh emitidos antes da redefinição)
      await usuarioModel.incrementarVersaoSessao(id, trx);
      await auditoriaModel.registrar(
        { usuario_id: autorId, acao: `REDEFINIU_SENHA id=${id}`, modulo: MODULOS_AUDITORIA.USUARIOS },
        trx,
      );
    });
  },
};
