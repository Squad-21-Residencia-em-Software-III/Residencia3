import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../config/database';
import { PERFIS } from '../constants/perfis';
import { auditoriaModel } from '../models/auditoriaModel';
import { usuarioModel } from '../models/usuarioModel';
import { classesAcessoModel } from '../models/classesAcessoModel';
import { authService } from '../services/authService';
import { usuarioService } from '../services/usuarioService';
import { concessoesLegadasDoPerfil } from './helpers/rbacCatalogoTeste';

vi.mock('../models/auditoriaModel', () => ({
  MODULOS_AUDITORIA: { USUARIOS: 'USUARIOS', AUTENTICACAO: 'AUTENTICACAO' },
  auditoriaModel: { registrar: vi.fn() },
}));

vi.mock('../models/unidadeModel', () => ({
  unidadeModel: { removerAssociacoesInvalidas: vi.fn() },
}));

vi.mock('../models/usuarioModel', () => ({
  usuarioModel: {
    buscarPorId: vi.fn(),
    buscarPorIdParaAtualizar: vi.fn(),
    travarAdministracao: vi.fn(),
    contarAdminsAtivos: vi.fn(),
    inspecionarDependenciasRemocao: vi.fn(),
    removerPushSubscriptions: vi.fn(),
    excluirFisicamente: vi.fn(),
    arquivarDefinitivamente: vi.fn(),
    atualizar: vi.fn(),
    existeEmail: vi.fn(),
    incrementarVersaoSessao: vi.fn(),
  },
}));

describe('SCRUM-408 — usuarioService remoção segura e proteções', () => {
  const trxMock = { isTransaction: true, raw: vi.fn() } as never;

  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(db, 'transaction').mockImplementation((async (fn: (trx: unknown) => Promise<unknown>) => fn(trxMock)) as never);
    vi.mocked(usuarioModel.buscarPorId).mockImplementation(async (id) => ({
      id, nome: 'Administrador', email: 'admin@exemplo.invalid', perfil: PERFIS.ADMINISTRADOR,
      tipo_usuario: PERFIS.ADMINISTRADOR, ativo: true, removido_em: null,
    }));
    const admin = { id: 1, perfil: PERFIS.ADMINISTRADOR, perfil_acesso_id: 1, ativo: true };
    vi.spyOn(classesAcessoModel, 'buscarUsuario').mockImplementation(async (id) => ({ ...admin, id }) as never);
    vi.spyOn(classesAcessoModel, 'buscarPerfil').mockResolvedValue({ id: 1, estado: 'ATIVO', codigo_legado: PERFIS.ADMINISTRADOR } as never);
    vi.spyOn(classesAcessoModel, 'travarAutorParaAutorizacao').mockResolvedValue(undefined);
    vi.spyOn(classesAcessoModel, 'buscarAtor').mockImplementation(async (id) => ({
      id,
      nome: 'Administrador',
      perfilLegado: PERFIS.ADMINISTRADOR,
      ativo: true,
      estadoClasse: 'ATIVO' as const,
      codigoLegado: PERFIS.ADMINISTRADOR,
      perfilAcessoId: 1,
      nomeClasse: 'Administrador',
      versaoPermissoes: 1,
      versaoAutorizacao: 1,
    }));
    vi.spyOn(classesAcessoModel, 'buscarConcessoes').mockResolvedValue(concessoesLegadasDoPerfil(PERFIS.ADMINISTRADOR));
    vi.spyOn(classesAcessoModel, 'bloquearPerfis').mockResolvedValue([{ id: 1, estado: 'ATIVO', codigo_legado: PERFIS.ADMINISTRADOR }] as never);
    vi.spyOn(classesAcessoModel, 'bloquearUsuarios').mockImplementation(async (ids) => ids.map((id) => ({ ...admin, id })) as never);
    vi.spyOn(authService, 'sessaoDeCaptura').mockImplementation(async (token) => ({ usuario: { ...admin, id: Number(token) } }) as never);
    vi.mocked(auditoriaModel.registrar).mockResolvedValue(undefined as never);
    vi.mocked(usuarioModel.removerPushSubscriptions).mockResolvedValue(1);
    vi.mocked(usuarioModel.contarAdminsAtivos).mockResolvedValue(2);
  });

  it('bloqueia remoção da própria conta (422) e do último administrador ativo (409)', async () => {
    await expect(
      usuarioService.remover(1, { motivo: 'Tentativa própria', estrategia: 'AUTOMATICA' }, 1, '1'),
    ).rejects.toMatchObject({ statusCode: 422, codigo: 'AUTO_REMOCAO_PROIBIDA' });

    vi.mocked(usuarioModel.buscarPorIdParaAtualizar).mockResolvedValueOnce({
      id: 2,
      nome: 'Admin Único',
      email: 'admin@exemplo.invalid',
      senha: 'hash',
      perfil: PERFIS.ADMINISTRADOR,
      tipo_usuario: PERFIS.ADMINISTRADOR,
      ativo: true,
      versao_sessao: 1,
      versao_autorizacao: 1,
      removido_em: null,
    });
    vi.mocked(usuarioModel.contarAdminsAtivos).mockResolvedValueOnce(1);

    await expect(
      usuarioService.remover(2, { motivo: 'Tentativa no último admin', estrategia: 'AUTOMATICA' }, 99, '99'),
    ).rejects.toMatchObject({ statusCode: 409, codigo: 'ULTIMO_ADMINISTRADOR_ATIVO' });
  });

  it('bloqueia remoção quando há compromissos operacionais ativos (409)', async () => {
    vi.mocked(usuarioModel.buscarPorIdParaAtualizar).mockResolvedValueOnce({
      id: 10,
      nome: 'Gestor Vinculado',
      email: 'gestor@exemplo.invalid',
      senha: 'hash',
      perfil: PERFIS.GESTOR_FROTA,
      tipo_usuario: PERFIS.GESTOR_FROTA,
      ativo: true,
      versao_sessao: 1,
      versao_autorizacao: 1,
      removido_em: null,
    });
    vi.mocked(usuarioModel.inspecionarDependenciasRemocao).mockResolvedValueOnce({
      bloqueios: [{ codigo: 'GESTOR_UNIDADE_VINCULADO', mensagem: 'Gestor associado a 1 unidade.' }],
      dependencias_historicas: [],
      possui_assinaturas_push: 0,
    });

    await expect(
      usuarioService.remover(10, { motivo: 'Remoção com unidade ativa', estrategia: 'AUTOMATICA' }, 1, '1'),
    ).rejects.toMatchObject({ statusCode: 409, codigo: 'COMPROMISSO_OPERACIONAL_ATIVO' });
  });

  it('executa exclusão física quando sem dependências, limpa push e audita sem PII', async () => {
    vi.mocked(usuarioModel.buscarPorIdParaAtualizar).mockResolvedValueOnce({
      id: 25,
      nome: 'Conta Engano',
      email: 'engano@exemplo.invalid',
      senha: 'hash',
      perfil: PERFIS.SOLICITANTE,
      tipo_usuario: PERFIS.SOLICITANTE,
      ativo: true,
      versao_sessao: 1,
      versao_autorizacao: 1,
      removido_em: null,
    });
    vi.mocked(usuarioModel.inspecionarDependenciasRemocao).mockResolvedValueOnce({
      bloqueios: [],
      dependencias_historicas: [],
      possui_assinaturas_push: 1,
    });
    vi.mocked(usuarioModel.excluirFisicamente).mockResolvedValueOnce('REMOVIDO');

    const res = await usuarioService.remover(
      25,
      { motivo: 'Cadastro duplicado por engano', estrategia: 'EXCLUSAO_FISICA' },
      1, '1',
    );

    expect(res).toMatchObject({
      id: 25,
      estrategia: 'EXCLUSAO_FISICA',
      sessoes_revogadas: true,
      push_removidos: 1,
    });
    expect(usuarioModel.removerPushSubscriptions).toHaveBeenCalledWith(25, trxMock);
    const audit = vi.mocked(auditoriaModel.registrar).mock.calls[0]![0];
    expect(audit.acao).toBe('REMOVEU_USUARIO_FISICAMENTE id=25 motivo=Cadastro duplicado por engano');
    expect(audit.acao).not.toContain('engano@exemplo.invalid');
    expect(audit.acao).not.toContain('Conta Engano');
  });

  it('bloqueia exclusão física quando há histórico (409) e realiza arquivamento definitivo preservando vínculos', async () => {
    const conta = {
      id: 30,
      nome: 'Motorista Histórico',
      email: 'motorista.hist@exemplo.invalid',
      senha: 'hash',
      perfil: PERFIS.MOTORISTA_FROTA,
      tipo_usuario: 'MOTORISTA',
      ativo: false,
      versao_sessao: 3,
      versao_autorizacao: 1,
      removido_em: null,
    };
    const inspecao = {
      bloqueios: [],
      dependencias_historicas: [
        { categoria: 'AUDITORIA', quantidade: 4, descricao: '4 registro(s) de auditoria' },
        { categoria: 'MOTORISTA', quantidade: 1, descricao: '1 cadastro(s) de motorista' },
      ],
      possui_assinaturas_push: 2,
    };

    vi.mocked(usuarioModel.buscarPorIdParaAtualizar).mockResolvedValueOnce(conta);
    vi.mocked(usuarioModel.inspecionarDependenciasRemocao).mockResolvedValueOnce(inspecao);
    await expect(
      usuarioService.remover(30, { motivo: 'Tentativa física indevida', estrategia: 'EXCLUSAO_FISICA' }, 1, '1'),
    ).rejects.toMatchObject({ statusCode: 409, codigo: 'EXCLUSAO_FISICA_BLOQUEADA' });

    vi.mocked(usuarioModel.buscarPorIdParaAtualizar).mockResolvedValueOnce(conta);
    vi.mocked(usuarioModel.inspecionarDependenciasRemocao).mockResolvedValueOnce(inspecao);
    vi.mocked(usuarioModel.arquivarDefinitivamente).mockResolvedValueOnce({
      id: 30,
      removido_em: '2026-12-06T15:00:00.000Z',
    });

    const res = await usuarioService.remover(
      30,
      { motivo: 'Desligamento definitivo com preservação de histórico', estrategia: 'AUTOMATICA' },
      1, '1',
    );
    expect(res).toMatchObject({ id: 30, estrategia: 'ARQUIVAMENTO_DEFINITIVO', sessoes_revogadas: true });
    expect(usuarioModel.arquivarDefinitivamente).toHaveBeenCalledWith(
      expect.objectContaining({ id: 30, autorId: 1, emailOriginal: 'motorista.hist@exemplo.invalid' }),
      trxMock,
    );
    const audit = vi.mocked(auditoriaModel.registrar).mock.calls[0]![0];
    expect(audit.acao).toBe('ARQUIVOU_USUARIO_DEFINITIVAMENTE id=30 motivo=Desligamento definitivo com preservação de histórico');
    expect(audit.acao).not.toContain('motorista.hist@exemplo.invalid');
  });

  it('impede editar ou redefinir senha de conta já arquivada definitivamente (409 USUARIO_REMOVIDO)', async () => {
    vi.mocked(usuarioModel.buscarPorId).mockResolvedValue({
      id: 44,
      nome: 'Conta Arquivada',
      email: 'removido+44@arquivado.fsph.invalid',
      perfil: PERFIS.SOLICITANTE,
      tipo_usuario: PERFIS.SOLICITANTE,
      ativo: false,
      removido_em: '2026-12-06T12:00:00.000Z',
    });

    await expect(usuarioService.atualizar(44, { ativo: true }, 1, '1')).rejects.toMatchObject({
      statusCode: 409,
      codigo: 'USUARIO_REMOVIDO',
    });
    await expect(usuarioService.redefinirSenha(44, 'NovaSenha@123', 1, '1')).rejects.toMatchObject({
      statusCode: 409,
      codigo: 'USUARIO_REMOVIDO',
    });
  });
});
