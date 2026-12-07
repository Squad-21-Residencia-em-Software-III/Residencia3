import jwt from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import { db } from '../config/database';
import { env } from '../config/env';
import type { Perfil } from '../constants/perfis';
import { AppError } from '../errors/AppError';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import { usuarioModel, type Usuario, type UsuarioComSenha } from '../models/usuarioModel';
import type { AlterarSenhaInput, LoginInput } from '../validators/authSchemas';
import { anexarContextoSessao } from './contextoSessao';
import { HASH_FICTICIO, senhaService } from './senhaService';

// Política de sessão (docs/seguranca-sessoes.md): somente HS256, emissor e público fixos
export const JWT_ALGORITMO = 'HS256';
export const JWT_EMISSOR = 'fsph-frotas-api';
export const JWT_PUBLICO = 'fsph-frotas-web';

type TipoToken = 'access' | 'refresh';

interface PayloadToken {
  sub: string;
  typ: TipoToken;
  perfil: Perfil;
  // Versão da sessão do usuário (usuarios.versao_sessao): muda ao alterar ou redefinir a senha
  sv: number;
  av?: number;
  sid?: string;
  // Fim absoluto da sessão (segundos); a renovação não o estende
  sessao_exp: number;
  iat: number;
  exp: number;
}

// Corpo JSON devolvido ao cliente: o refresh token nunca vai no corpo, só no cookie HttpOnly
export interface ResultadoLogin {
  token: string;
  tipo: 'Bearer';
  expiraEm: string;
  sessaoExpiraEm: string;
  versaoAutorizacao: number;
  usuario: Usuario;
}

export interface SessaoEmitida {
  resposta: ResultadoLogin;
  refreshToken: string;
  // Fim absoluto da sessão, em segundos (define o Max-Age do cookie)
  sessaoExp: number;
}

const CREDENCIAIS_INVALIDAS = 'E-mail ou senha inválidos';
const TOKEN_INVALIDO = 'Token inválido ou expirado';
export const CODIGO_USUARIO_INATIVO = 'USUARIO_INATIVO';

// Tentativas recusadas também são eventos de segurança (RN18). O e-mail digitado não é
// gravado: pode conter erro de digitação com dados sensíveis (ex.: a própria senha).
// Uma falha ao auditar não pode trocar a resposta de erro original por um 500.
async function registrarTentativaRecusada(usuarioId: number | null, acao: string): Promise<void> {
  try {
    await auditoriaModel.registrar({ usuario_id: usuarioId, acao, modulo: MODULOS_AUDITORIA.AUTENTICACAO });
  } catch {
    console.error(JSON.stringify({ timestamp: new Date().toISOString(), level: 'ERROR', codigo: 'AUDITORIA_AUTENTICACAO_FALHOU' }));
  }
}

const agoraEmSegundos = () => Math.floor(Date.now() / 1000);

function semDadosSensiveis(usuario: UsuarioComSenha): Usuario {
  const { id, nome, email, tipo_usuario, perfil, ativo } = usuario;
  return { id, nome, email, tipo_usuario, perfil, ativo };
}

function assinar(usuario: UsuarioComSenha, typ: TipoToken, expiraEm: number, sessaoExp: number, sid: string): string {
  return jwt.sign(
    { typ, perfil: usuario.perfil, sv: usuario.versao_sessao, av: usuario.versao_autorizacao, sessao_exp: sessaoExp, sid },
    env.jwtSecret,
    {
      algorithm: JWT_ALGORITMO,
      issuer: JWT_EMISSOR,
      audience: JWT_PUBLICO,
      subject: String(usuario.id),
      expiresIn: expiraEm,
    }
  );
}

// Emite o par de tokens. Na renovação, mantém o fim absoluto da sessão original.
function emitirSessao(usuario: UsuarioComSenha, sessaoExp?: number, sid: string = randomUUID()): SessaoEmitida {
  const agora = agoraEmSegundos();
  const fimDaSessao = sessaoExp ?? agora + env.jwtRefreshExpiraEmSegundos;
  const restante = fimDaSessao - agora;

  return {
    resposta: {
      token: assinar(usuario, 'access', Math.min(env.jwtExpiraEmSegundos, restante), fimDaSessao, sid),
      tipo: 'Bearer',
      expiraEm: env.jwtExpiresIn,
      sessaoExpiraEm: new Date(fimDaSessao * 1000).toISOString(),
      versaoAutorizacao: usuario.versao_autorizacao,
      usuario: semDadosSensiveis(usuario),
    },
    refreshToken: assinar(usuario, 'refresh', restante, fimDaSessao, sid),
    sessaoExp: fimDaSessao,
  };
}

function payloadValido(payload: unknown, typ: TipoToken): payload is PayloadToken {
  if (typeof payload !== 'object' || payload === null) return false;
  const p = payload as Record<string, unknown>;
  return (
    p.typ === typ &&
    typeof p.sub === 'string' &&
    /^[1-9]\d*$/.test(p.sub) &&
    typeof p.sv === 'number' &&
    Number.isInteger(p.sv) &&
    p.sv >= 1 &&
    (p.av === undefined || (typeof p.av === 'number' && Number.isSafeInteger(p.av) && p.av >= 1)) &&
    (p.sid === undefined || (typeof p.sid === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(p.sid))) &&
    typeof p.iat === 'number' &&
    typeof p.exp === 'number' &&
    typeof p.sessao_exp === 'number' &&
    p.exp <= p.sessao_exp &&
    p.sessao_exp > agoraEmSegundos()
  );
}

// Assinatura, algoritmo, emissor, público, expiração e formato do payload.
// O motivo da recusa não é exposto nem registrado em log.
function verificar(token: string, typ: TipoToken): PayloadToken {
  let payload: unknown;
  try {
    payload = jwt.verify(token, env.jwtSecret, {
      algorithms: [JWT_ALGORITMO],
      issuer: JWT_EMISSOR,
      audience: JWT_PUBLICO,
      clockTolerance: 5,
    });
  } catch {
    throw new AppError(TOKEN_INVALIDO, 401);
  }
  if (!payloadValido(payload, typ)) {
    throw new AppError(TOKEN_INVALIDO, 401);
  }
  return payload;
}

// Confere no banco que o usuário existe, continua ativo e que a versão da sessão não mudou
// desde a emissão (ela é incrementada ao alterar ou redefinir a senha)
async function usuarioDaSessao(payload: PayloadToken, trx?: Knex.Transaction, bloquear = true): Promise<UsuarioComSenha> {
  const id = Number(payload.sub);
  const usuario = trx
    ? await (bloquear ? usuarioModel.buscarPorIdComSenha(id, trx) : usuarioModel.buscarPorIdComSenha(id, trx, false))
    : await usuarioModel.buscarPorIdComSenha(id);
  if (!usuario || usuario.removido_em || usuario.versao_sessao !== payload.sv) {
    throw new AppError(TOKEN_INVALIDO, 401);
  }
  // Tokens anteriores à versão de autorização só valem para contas ainda na versão inicial.
  if (payload.typ === 'access' && (payload.av ?? 1) !== usuario.versao_autorizacao) {
    throw new AppError(TOKEN_INVALIDO, 401);
  }
  if (!usuario.ativo) {
    throw new AppError('Usuário inativo. Procure o administrador do sistema.', 403, CODIGO_USUARIO_INATIVO);
  }
  return usuario;
}

export const authService = {
  async login({ email, senha }: LoginInput): Promise<SessaoEmitida> {
    const usuario = await usuarioModel.buscarPorEmailComSenha(email);
    const contaValida = usuario && !usuario.removido_em ? usuario : undefined;
    const senhaConfere = await senhaService.comparar(senha, contaValida?.senha ?? HASH_FICTICIO);

    if (!contaValida) {
      await registrarTentativaRecusada(null, 'LOGIN_FALHOU motivo=USUARIO_NAO_ENCONTRADO');
      throw new AppError(CREDENCIAIS_INVALIDAS, 401);
    }
    if (!senhaConfere) {
      await registrarTentativaRecusada(contaValida.id, 'LOGIN_FALHOU motivo=SENHA_INCORRETA');
      throw new AppError(CREDENCIAIS_INVALIDAS, 401);
    }
    if (!contaValida.ativo) {
      await registrarTentativaRecusada(contaValida.id, 'LOGIN_RECUSADO motivo=USUARIO_INATIVO');
      throw new AppError('Usuário inativo. Procure o administrador do sistema.', 403);
    }

    const sessao = emitirSessao(contaValida);

    await auditoriaModel.registrar({
      usuario_id: contaValida.id,
      acao: 'LOGIN',
      modulo: MODULOS_AUDITORIA.AUTENTICACAO,
    });

    return sessao;
  },

  // Usuário e perfil vêm sempre do banco, nunca do payload do token
  async usuarioDoToken(token: string, trx?: Knex.Transaction, bloquear = true): Promise<Usuario> {
    const payload = verificar(token, 'access');
    const usuario = semDadosSensiveis(await usuarioDaSessao(payload, trx, bloquear));
    return anexarContextoSessao(usuario, {
      usuarioId: usuario.id,
      versaoSessao: payload.sv,
      versaoAutorizacao: payload.av ?? 1,
      sessaoExp: payload.sessao_exp,
    });
  },

  async sessaoDeCaptura(token: string, trx?: Knex.Transaction, bloquear = true) {
    const payload = verificar(token, 'access');
    if (!payload.sid) {
      throw new AppError(TOKEN_INVALIDO, 401);
    }
    const usuario = await usuarioDaSessao(payload, trx, bloquear);
    return { usuario: semDadosSensiveis(usuario), id: payload.sid, versao: payload.sv, expiraEm: payload.sessao_exp * 1000 };
  },

  // Emite um novo par de tokens sem estender o fim da sessão aberta no login
  async renovarSessao(refreshToken: string): Promise<SessaoEmitida> {
    const payload = verificar(refreshToken, 'refresh');
    const usuario = await usuarioDaSessao(payload);
    return emitirSessao(usuario, payload.sessao_exp, payload.sid);
  },

  // A troca de senha incrementa versao_sessao, invalidando as sessões anteriores; a sessão
  // atual recebe tokens novos com a versão atualizada
  async alterarPropriaSenha(usuarioId: number, { senhaAtual, novaSenha }: AlterarSenhaInput): Promise<SessaoEmitida> {
    const usuario = await usuarioModel.buscarPorIdComSenha(usuarioId);
    if (!usuario || !(await senhaService.comparar(senhaAtual, usuario.senha))) {
      await registrarTentativaRecusada(usuarioId, 'ALTERACAO_SENHA_RECUSADA motivo=SENHA_ATUAL_INCORRETA');
      throw new AppError('Senha atual incorreta', 400);
    }

    const hash = await senhaService.gerarHash(novaSenha);
    const versaoSessao = await db.transaction(async (trx) => {
      const atual = await usuarioModel.buscarPorIdParaAtualizar(usuarioId, trx);
      if (!atual?.ativo || atual.removido_em || atual.versao_sessao !== usuario.versao_sessao ||
          atual.versao_autorizacao !== usuario.versao_autorizacao) {
        throw new AppError(TOKEN_INVALIDO, 401);
      }
      await usuarioModel.atualizar(usuarioId, { senha: hash }, trx);
      const versao = await usuarioModel.incrementarVersaoSessao(usuarioId, trx);
      await auditoriaModel.registrar(
        { usuario_id: usuarioId, acao: 'ALTEROU_PROPRIA_SENHA', modulo: MODULOS_AUDITORIA.AUTENTICACAO },
        trx,
      );
      return versao;
    });

    return emitirSessao({ ...usuario, senha: hash, versao_sessao: versaoSessao });
  },
};
