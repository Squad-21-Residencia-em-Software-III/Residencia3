import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../config/database', () => ({
  db: { transaction: vi.fn(async (callback: (trx: unknown) => unknown) => callback('trx')) },
}));

vi.mock('../services/senhaService', () => ({
  HASH_FICTICIO: 'hash-ficticio',
  senhaService: { comparar: vi.fn(), gerarHash: vi.fn(async () => 'hash-novo') },
}));

vi.mock('../models/auditoriaModel', async (importOriginal) => {
  const original = await importOriginal<typeof import('../models/auditoriaModel')>();
  return { ...original, auditoriaModel: { registrar: vi.fn() } };
});

import type { Knex } from 'knex';
import { usuarioModel } from '../models/usuarioModel';
import { authService } from '../services/authService';
import { classesAcessoModel } from '../models/classesAcessoModel';
import { usuarioService } from '../services/usuarioService';

// Conexão falsa que registra a consulta montada pelo model
function conexaoFalsa(linhas: unknown[]) {
  const consulta = {
    where: vi.fn(() => consulta),
    update: vi.fn(() => consulta),
    returning: vi.fn(async () => linhas),
    select: vi.fn(() => consulta),
    first: vi.fn(() => consulta),
  };
  const conn = Object.assign(
    vi.fn(() => consulta),
    { raw: vi.fn((sql: string) => ({ sql })) }
  );
  return { conn: conn as unknown as Knex, consulta, raw: conn.raw };
}

describe('usuarioModel.incrementarVersaoSessao', () => {
  it('incrementa no próprio UPDATE, sem ler e depois gravar, e devolve a nova versão', async () => {
    const { conn, consulta, raw } = conexaoFalsa([{ versao_sessao: 5 }]);

    await expect(usuarioModel.incrementarVersaoSessao(7, conn)).resolves.toBe(5);

    expect(consulta.where).toHaveBeenCalledWith({ id: 7 });
    expect(raw).toHaveBeenCalledWith('versao_sessao + 1');
    expect(consulta.update).toHaveBeenCalledWith({ versao_sessao: { sql: 'versao_sessao + 1' } });
    expect(consulta.returning).toHaveBeenCalledWith('versao_sessao');
    expect(consulta.select).not.toHaveBeenCalled();
    expect(consulta.first).not.toHaveBeenCalled();
  });

  it('falha quando o usuário não existe, para desfazer a transação', async () => {
    const { conn } = conexaoFalsa([]);

    await expect(usuarioModel.incrementarVersaoSessao(99, conn)).rejects.toThrow();
  });
});

describe('usuarioService.redefinirSenha', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    const admin = { id: 1, perfil: 'ADMINISTRADOR', perfil_acesso_id: 1, ativo: true };
    const alvo = { id: 2, perfil: 'SOLICITANTE', perfil_acesso_id: 2, ativo: true };
    vi.spyOn(classesAcessoModel, 'buscarUsuario').mockImplementation(async (id) => (id === 1 ? admin : alvo) as never);
    vi.spyOn(classesAcessoModel, 'buscarAtor').mockResolvedValue({
      id: 1, nome: 'Admin', ativo: true, perfilLegado: 'ADMINISTRADOR', perfilAcessoId: 1,
      codigoLegado: 'ADMINISTRADOR', nomeClasse: 'Administrador', estadoClasse: 'ATIVO',
      versaoPermissoes: 1, versaoAutorizacao: 1,
    } as never);
    vi.spyOn(classesAcessoModel, 'buscarConcessoes').mockResolvedValue([
      { permissao_id: 1, codigo: 'usuarios.redefinir_senha', modulo: 'usuarios', operacao: 'GLOBAL', alcance: 'GLOBAL', sensivel: false, reservada: false, bloqueada: false },
    ] as never);
    vi.spyOn(classesAcessoModel, 'bloquearPerfis').mockResolvedValue([{ id: 1, estado: 'ATIVO', codigo_legado: 'ADMINISTRADOR' }] as never);
    vi.spyOn(classesAcessoModel, 'bloquearUsuarios').mockResolvedValue([admin, alvo] as never);
    vi.spyOn(authService, 'sessaoDeCaptura').mockResolvedValue({ usuario: admin } as never);
    vi.spyOn(usuarioModel, 'travarAdministracao').mockResolvedValue(undefined);
    vi.spyOn(usuarioModel, 'buscarPorId').mockResolvedValue({ id: 2 } as never);
    vi.spyOn(usuarioModel, 'atualizar').mockResolvedValue({ id: 2 } as never);
  });

  it('incrementa a versão da sessão na mesma transação da nova senha', async () => {
    const incrementar = vi.spyOn(usuarioModel, 'incrementarVersaoSessao').mockResolvedValue(3);

    await usuarioService.redefinirSenha(2, 'NovaSenha@456', 1, 'token-teste');

    expect(usuarioModel.atualizar).toHaveBeenCalledWith(2, { senha: 'hash-novo' }, 'trx');
    expect(incrementar).toHaveBeenCalledWith(2, 'trx');
  });

  it('propaga a falha do incremento (a transação não é confirmada)', async () => {
    vi.spyOn(usuarioModel, 'incrementarVersaoSessao').mockRejectedValue(new Error('falha no banco'));

    await expect(usuarioService.redefinirSenha(2, 'NovaSenha@456', 1, 'token-teste')).rejects.toThrow('falha no banco');
  });
});
