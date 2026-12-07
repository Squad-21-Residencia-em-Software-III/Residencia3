import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../app';
import { db } from '../config/database';
import { env } from '../config/env';
import { carregarRecursosOperacionais } from '../config/recursosOperacionais';
import { PERFIS } from '../constants/perfis';
import { acompanhamentoExternoSvoModel } from '../models/acompanhamentoExternoSvoModel';
import { auditoriaModel } from '../models/auditoriaModel';
import { unidadeModel } from '../models/unidadeModel';
import { limitarTentativasRecuperacaoAcesso } from '../routes/acompanhamentoExternoSvoRoutes';
import {
  MENSAGEM_RECUPERACAO_ACESSO_INVALIDA,
  calcularDigestCodigoRecuperacao,
  gerarCodigoRecuperacaoAcesso,
} from '../services/acompanhamentoExternoSvoService';
import { authService } from '../services/authService';
import { ipKeyGenerator } from 'express-rate-limit';

vi.mock('../services/authService', () => ({
  authService: { usuarioDoToken: vi.fn() },
}));
vi.mock('../models/classesAcessoModel', async () => {
  const { criarClassesAcessoMock } = await import('./helpers/rbacCatalogoTeste.js');
  const { authService: auth } = await import('../services/authService.js');
  return { classesAcessoModel: criarClassesAcessoMock(auth) };
});

vi.mock('../models/unidadeModel', () => ({
  unidadeModel: { estaAssociadoPorNome: vi.fn() },
}));

vi.mock('../models/auditoriaModel', () => ({
  MODULOS_AUDITORIA: { SOLICITACOES_SVO: 'SOLICITACOES_SVO' },
  auditoriaModel: { registrar: vi.fn() },
}));

vi.mock('../models/acompanhamentoExternoSvoModel', () => ({
  acompanhamentoExternoSvoModel: {
    buscarDadosElegibilidadeRecuperacao: vi.fn(),
    contarEmissoesRecentesRecuperacao: vi.fn(),
    cancelarRecuperacoesAtivas: vi.fn(),
    inserirRecuperacaoAcesso: vi.fn(),
    buscarRecuperacaoPorDigestsParaAtualizar: vi.fn(),
    registrarTentativaFalhaRecuperacao: vi.fn(),
    concluirRecuperacaoERotacionarCredencial: vi.fn(),
  },
}));

const autenticarComo = (id: number, perfil: (typeof PERFIS)[keyof typeof PERFIS]) => {
  vi.mocked(authService.usuarioDoToken).mockResolvedValue({
    id,
    nome: 'Atendente Sintético',
    email: 'atendente@exemplo.invalid',
    perfil,
    tipo_usuario: perfil,
    ativo: true,
  } as never);
};

describe('SCRUM-322 — Recuperação assistida de acesso SVO externo (unitário + rotas)', () => {
  const recursosOriginais = env.recursosOperacionais;

  beforeEach(async () => {
    vi.clearAllMocks();
    env.recursosOperacionais = carregarRecursosOperacionais({
      PORTAL_SVO_ATIVO: 'true',
      ACOMPANHAMENTO_EXTERNO_SVO_ATIVO: 'true',
    });
    for (const ip of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
      await limitarTentativasRecuperacaoAcesso.resetKey(ipKeyGenerator(ip));
    }
    vi.spyOn(db, 'transaction').mockImplementation((async (fn: (trx: unknown) => Promise<unknown>) => {
      const tabela = vi.fn(() => ({
        where: vi.fn(() => ({
          forShare: vi.fn(() => ({ first: vi.fn(async () => ({ id: 1 })) })),
          forUpdate: vi.fn(() => ({ first: vi.fn(async () => ({ id: 1 })) })),
        })),
      }));
      const trx = Object.assign(tabela, {
        isTransaction: true,
        raw: vi.fn().mockResolvedValue({ rows: [{ agora: Math.floor(Date.now() / 1000) }], rowCount: 1 }),
      });
      return fn(trx);
    }) as never);
    vi.mocked(unidadeModel.estaAssociadoPorNome).mockResolvedValue(true);
    vi.mocked(auditoriaModel.registrar).mockResolvedValue(undefined as never);
    vi.mocked(acompanhamentoExternoSvoModel.contarEmissoesRecentesRecuperacao).mockResolvedValue(0);
  });

  afterEach(() => {
    env.recursosOperacionais = recursosOriginais;
    vi.restoreAllMocks();
  });

  describe('POST /api/solicitacoes-svo/:id/recuperacao-acesso/emitir', () => {
    it('emite código de uso único para GESTOR_SVO associado, audita sem segredo/PII e envia no-store', async () => {
      autenticarComo(12, PERFIS.GESTOR_SVO);
      vi.mocked(acompanhamentoExternoSvoModel.buscarDadosElegibilidadeRecuperacao).mockResolvedValue({
        solicitacao_id: 77,
        canal_origem: 'EXTERNA',
        protocolo: 'SVO-20261206-ABCDEFGHJKLM',
        status_solicitacao: 'EM_TRIAGEM',
        anonimizado_em: null,
        expurgado_em: null,
        encerrado_operacional_em: null,
        consulta_publica_expira_em: null,
        credencial_revogada_administrativamente: false,
        verificada_em: new Date('2026-12-06T12:00:00Z'),
      });
      vi.mocked(acompanhamentoExternoSvoModel.cancelarRecuperacoesAtivas).mockResolvedValue(0);
      vi.mocked(acompanhamentoExternoSvoModel.inserirRecuperacaoAcesso).mockImplementation(async (dados) => ({
        id: 501,
        solicitacao_id: dados.solicitacao_id,
        canal_verificacao: dados.canal_verificacao,
        emitido_em: dados.emitido_em,
        expira_em: dados.expira_em,
      }));

      const res = await request(app)
        .post('/api/solicitacoes-svo/77/recuperacao-acesso/emitir')
        .set('Authorization', 'Bearer token')
        .send({
          canal_verificacao: 'TELEFONE_CADASTRADO',
          identidade_verificada: true,
          motivo: 'Titular confirmou identidade via ligação institucional após perda do comprovante.',
        });

      expect(res.status).toBe(201);
      expect(res.headers['cache-control']).toContain('no-store');
      expect(res.body.protocolo).toBe('SVO-20261206-ABCDEFGHJKLM');
      expect(res.body.codigo_recuperacao).toMatch(/^[2-9A-HJ-NP-Z]{4}(?:-[2-9A-HJ-NP-Z]{4}){4}$/);

      // Código salvo apenas como digest HMAC, nunca em texto puro
      const inserido = vi.mocked(acompanhamentoExternoSvoModel.inserirRecuperacaoAcesso).mock.calls[0]![0];
      expect(inserido.codigo_digest).toBe(calcularDigestCodigoRecuperacao(res.body.codigo_recuperacao));
      expect(inserido.codigo_digest).not.toContain(res.body.codigo_recuperacao);

      // Auditoria sem código, sem segredo e sem PII
      const audit = vi.mocked(auditoriaModel.registrar).mock.calls[0]![0];
      expect(audit.acao).toBe('EMITIU_CODIGO_RECUPERACAO_SVO_EXTERNO solicitacao_id=77 canal=TELEFONE_CADASTRADO');
      expect(audit.acao).not.toContain(res.body.codigo_recuperacao);
    });

    it('rejeita solicitação retida/anonimizada (404), prazo público encerrado (409) e sem confirmação de identidade (400)', async () => {
      autenticarComo(1, PERFIS.ADMINISTRADOR);

      const semIdentidade = await request(app)
        .post('/api/solicitacoes-svo/77/recuperacao-acesso/emitir')
        .set('Authorization', 'Bearer token')
        .send({
          canal_verificacao: 'EMAIL_CADASTRADO',
          identidade_verificada: false,
          motivo: 'Tentativa sem verificação',
        });
      expect(semIdentidade.status).toBe(400);

      vi.mocked(acompanhamentoExternoSvoModel.buscarDadosElegibilidadeRecuperacao).mockResolvedValueOnce({
        solicitacao_id: 77,
        canal_origem: 'EXTERNA',
        protocolo: 'SVO-20261206-ABCDEFGHJKLM',
        status_solicitacao: 'CONCLUIDA',
        anonimizado_em: null,
        expurgado_em: new Date('2026-12-01T00:00:00Z'),
        encerrado_operacional_em: new Date('2025-11-01T00:00:00Z'),
        consulta_publica_expira_em: new Date('2025-12-01T00:00:00Z'),
        credencial_revogada_administrativamente: false,
        verificada_em: new Date('2026-12-06T12:00:00Z'),
      });
      const retida = await request(app)
        .post('/api/solicitacoes-svo/77/recuperacao-acesso/emitir')
        .set('Authorization', 'Bearer token')
        .send({
          canal_verificacao: 'PRESENCIAL_DOCUMENTAL',
          identidade_verificada: true,
          motivo: 'Solicitação já retida no ciclo Fase 3',
        });
      expect(retida.status).toBe(404);
      expect(retida.body.codigo).toBe('SOLICITACAO_RETIDA');

      vi.mocked(acompanhamentoExternoSvoModel.buscarDadosElegibilidadeRecuperacao).mockResolvedValueOnce({
        solicitacao_id: 77,
        canal_origem: 'EXTERNA',
        protocolo: 'SVO-20261206-ABCDEFGHJKLM',
        status_solicitacao: 'CONCLUIDA',
        anonimizado_em: null,
        expurgado_em: null,
        encerrado_operacional_em: new Date('2026-10-01T00:00:00Z'),
        consulta_publica_expira_em: new Date('2026-10-31T00:00:00Z'),
        credencial_revogada_administrativamente: false,
        verificada_em: new Date('2026-12-06T12:00:00Z'),
      });
      const expirada = await request(app)
        .post('/api/solicitacoes-svo/77/recuperacao-acesso/emitir')
        .set('Authorization', 'Bearer token')
        .send({
          canal_verificacao: 'PRESENCIAL_DOCUMENTAL',
          identidade_verificada: true,
          motivo: 'Solicitação fora da janela de 30 dias',
        });
      expect(expirada.status).toBe(409);
      expect(expirada.body.codigo).toBe('PRAZO_ACOMPANHAMENTO_ENCERRADO');

      vi.mocked(acompanhamentoExternoSvoModel.buscarDadosElegibilidadeRecuperacao).mockResolvedValueOnce({
        solicitacao_id: 77,
        canal_origem: 'EXTERNA',
        protocolo: 'SVO-20261206-ABCDEFGHJKLM',
        status_solicitacao: 'EM_TRIAGEM',
        anonimizado_em: null,
        expurgado_em: null,
        encerrado_operacional_em: null,
        consulta_publica_expira_em: null,
        credencial_revogada_administrativamente: true,
        verificada_em: new Date('2026-12-06T12:00:00Z'),
      });
      const revogada = await request(app)
        .post('/api/solicitacoes-svo/77/recuperacao-acesso/emitir')
        .set('Authorization', 'Bearer token')
        .send({
          canal_verificacao: 'PRESENCIAL_DOCUMENTAL',
          identidade_verificada: true,
          motivo: 'Tentativa após revogação administrativa',
        });
      expect(revogada.status).toBe(409);
      expect(revogada.body.codigo).toBe('CREDENCIAL_EXTERNA_REVOGADA');
    });

    it('bloqueia perfis não autorizados (403) e GESTOR_SVO sem associação à unidade SVO (403)', async () => {
      autenticarComo(5, PERFIS.SOLICITANTE);
      const rSol = await request(app)
        .post('/api/solicitacoes-svo/77/recuperacao-acesso/emitir')
        .set('Authorization', 'Bearer token')
        .send({
          canal_verificacao: 'TELEFONE_CADASTRADO',
          identidade_verificada: true,
          motivo: 'Motivo válido',
        });
      expect(rSol.status).toBe(403);

      autenticarComo(6, PERFIS.GESTOR_SVO);
      vi.mocked(unidadeModel.estaAssociadoPorNome).mockResolvedValue(false);
      const rSemSvo = await request(app)
        .post('/api/solicitacoes-svo/77/recuperacao-acesso/emitir')
        .set('Authorization', 'Bearer token')
        .send({
          canal_verificacao: 'TELEFONE_CADASTRADO',
          identidade_verificada: true,
          motivo: 'Motivo válido',
        });
      expect(rSemSvo.status).toBe(403);
    });
  });

  describe('POST /api/solicitacoes-svo/externas/recuperar-acesso', () => {
    const codigoValido = gerarCodigoRecuperacaoAcesso();
    const registroBase = () => ({
      id: 901,
      solicitacao_id: 77,
      codigo_digest: calcularDigestCodigoRecuperacao(codigoValido),
      versao_chave: env.credencialExternaSvo.versaoAtual,
      canal_verificacao: 'TELEFONE_CADASTRADO' as const,
      emitido_em: new Date('2026-12-06T12:00:00Z'),
      expira_em: new Date('2026-12-06T12:30:00Z'),
      tentativas_falhas: 0,
      usado_em: null,
      cancelado_em: null,
      protocolo: 'SVO-20261206-ABCDEFGHJKLM',
      canal_origem: 'EXTERNA' as const,
      status_solicitacao: 'EM_TRIAGEM' as const,
      email_solicitante: 'titular.sintetico@exemplo.invalid',
      telefone_solicitante: '(79) 99988-7766',
      anonimizado_em: null,
      expurgado_em: null,
      encerrado_operacional_em: null,
      consulta_publica_expira_em: null,
      credencial_revogada_administrativamente: false,
      verificada_em: new Date('2026-12-06T12:05:00Z'),
    });

    it('conclui recuperação com contato por e-mail ou telefone, rotaciona credencial e audita sem PII/segredo', async () => {
      vi.mocked(acompanhamentoExternoSvoModel.buscarRecuperacaoPorDigestsParaAtualizar).mockResolvedValue(
        registroBase(),
      );
      vi.mocked(acompanhamentoExternoSvoModel.concluirRecuperacaoERotacionarCredencial).mockResolvedValue({
        id: 20,
        solicitacao_id: 77,
        sequencia: 2,
        versao_credencial: 1,
        emitida_em: new Date('2026-12-06T12:05:00Z'),
      });

      const res = await request(app)
        .post('/api/solicitacoes-svo/externas/recuperar-acesso')
        .send({
          codigo_recuperacao: codigoValido,
          contato_confirmacao: '79999887766',
        });

      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toContain('no-store');
      expect(res.body).toMatchObject({
        protocolo: 'SVO-20261206-ABCDEFGHJKLM',
        sequencia: 2,
      });
      expect(res.body.credencial).toMatch(/^[A-Za-z0-9_-]{43}$/);

      const audit = vi.mocked(auditoriaModel.registrar).mock.calls[0]![0];
      expect(audit.usuario_id).toBeNull();
      expect(audit.acao).toBe('CONCLUIU_RECUPERACAO_ACESSO_SVO_EXTERNO solicitacao_id=77 sequencia=2');
      expect(audit.acao).not.toContain(res.body.credencial);
      expect(audit.acao).not.toContain('79999887766');
      expect(audit.acao).not.toContain('titular.sintetico');
    });

    it('retorna 401 uniforme (anti-enumeração) para contato inexistente, outro titular, código expirado/usado/inexistente e proíbe query string', async () => {
      // Query string -> 400
      const comQuery = await request(app)
        .post('/api/solicitacoes-svo/externas/recuperar-acesso?codigo=123')
        .send({ codigo_recuperacao: codigoValido, contato_confirmacao: 'titular.sintetico@exemplo.invalid' });
      expect(comQuery.status).toBe(400);
      expect(comQuery.body.codigo).toBe('CREDENCIAIS_NA_URL_PROIBIDAS');

      // Contato de outra pessoa -> 401 uniforme + registra tentativa falha
      vi.mocked(acompanhamentoExternoSvoModel.buscarRecuperacaoPorDigestsParaAtualizar).mockResolvedValueOnce(
        registroBase(),
      );
      const outroContato = await request(app)
        .post('/api/solicitacoes-svo/externas/recuperar-acesso')
        .send({ codigo_recuperacao: codigoValido, contato_confirmacao: 'terceiro@exemplo.invalid' });
      expect(outroContato.status).toBe(401);
      expect(outroContato.body.erro).toBe(MENSAGEM_RECUPERACAO_ACESSO_INVALIDA);
      expect(acompanhamentoExternoSvoModel.registrarTentativaFalhaRecuperacao).toHaveBeenCalledWith(
        901,
        5,
        undefined,
        expect.anything(),
      );

      // Código expirado -> mesmo 401 uniforme
      vi.mocked(acompanhamentoExternoSvoModel.buscarRecuperacaoPorDigestsParaAtualizar).mockResolvedValueOnce({
        ...registroBase(),
        expira_em: new Date('2026-12-06T12:04:00Z'),
      });
      const expirado = await request(app)
        .post('/api/solicitacoes-svo/externas/recuperar-acesso')
        .send({ codigo_recuperacao: codigoValido, contato_confirmacao: 'titular.sintetico@exemplo.invalid' });
      expect(expirado.status).toBe(401);
      expect(expirado.body.erro).toBe(MENSAGEM_RECUPERACAO_ACESSO_INVALIDA);

      // Código já usado -> mesmo 401 uniforme
      vi.mocked(acompanhamentoExternoSvoModel.buscarRecuperacaoPorDigestsParaAtualizar).mockResolvedValueOnce({
        ...registroBase(),
        usado_em: new Date('2026-12-06T12:03:00Z'),
      });
      const usado = await request(app)
        .post('/api/solicitacoes-svo/externas/recuperar-acesso')
        .send({ codigo_recuperacao: codigoValido, contato_confirmacao: 'titular.sintetico@exemplo.invalid' });
      expect(usado.status).toBe(401);
      expect(usado.body.erro).toBe(MENSAGEM_RECUPERACAO_ACESSO_INVALIDA);

      // Solicitação retida/anonimizada -> mesmo 401 uniforme
      vi.mocked(acompanhamentoExternoSvoModel.buscarRecuperacaoPorDigestsParaAtualizar).mockResolvedValueOnce({
        ...registroBase(),
        expurgado_em: new Date('2026-12-06T12:01:00Z'),
      });
      const retida = await request(app)
        .post('/api/solicitacoes-svo/externas/recuperar-acesso')
        .send({ codigo_recuperacao: codigoValido, contato_confirmacao: 'titular.sintetico@exemplo.invalid' });
      expect(retida.status).toBe(401);
      expect(retida.body.erro).toBe(MENSAGEM_RECUPERACAO_ACESSO_INVALIDA);

      // Código inexistente -> mesmo 401 uniforme
      vi.mocked(acompanhamentoExternoSvoModel.buscarRecuperacaoPorDigestsParaAtualizar).mockResolvedValueOnce(
        undefined,
      );
      const inexistente = await request(app)
        .post('/api/solicitacoes-svo/externas/recuperar-acesso')
        .send({ codigo_recuperacao: gerarCodigoRecuperacaoAcesso(), contato_confirmacao: 'naoexiste@exemplo.invalid' });
      expect(inexistente.status).toBe(401);
      expect(inexistente.body.erro).toBe(MENSAGEM_RECUPERACAO_ACESSO_INVALIDA);
    });

    it('aplica rate limit (429) após excesso de tentativas inválidas e respeita flag acompanhamentoExterno', async () => {
      vi.mocked(acompanhamentoExternoSvoModel.buscarRecuperacaoPorDigestsParaAtualizar).mockResolvedValue(undefined);

      for (let i = 0; i < 10; i += 1) {
        const resp = await request(app)
          .post('/api/solicitacoes-svo/externas/recuperar-acesso')
          .send({
            codigo_recuperacao: gerarCodigoRecuperacaoAcesso(),
            contato_confirmacao: 'invalido@exemplo.invalid',
          });
        expect(resp.status).toBe(401);
      }

      const bloqueado = await request(app)
        .post('/api/solicitacoes-svo/externas/recuperar-acesso')
        .send({
          codigo_recuperacao: gerarCodigoRecuperacaoAcesso(),
          contato_confirmacao: 'invalido@exemplo.invalid',
        });
      expect(bloqueado.status).toBe(429);
      expect(bloqueado.headers['retry-after']).toBeTruthy();

      // Flag desligada -> 404 RECURSO_DESATIVADO
      env.recursosOperacionais = carregarRecursosOperacionais({
        PORTAL_SVO_ATIVO: 'true',
        ACOMPANHAMENTO_EXTERNO_SVO_ATIVO: 'false',
      });
      const desativado = await request(app)
        .post('/api/solicitacoes-svo/externas/recuperar-acesso')
        .send({
          codigo_recuperacao: codigoValido,
          contato_confirmacao: 'titular.sintetico@exemplo.invalid',
        });
      expect(desativado.status).toBe(404);
      expect(desativado.body.codigo).toBe('RECURSO_DESATIVADO');
    });

    it('bloqueia emissões abusivas (429) e recusa emissão sem configuração criptográfica obrigatória (500)', async () => {
      autenticarComo(12, PERFIS.GESTOR_SVO);
      vi.mocked(acompanhamentoExternoSvoModel.buscarDadosElegibilidadeRecuperacao).mockResolvedValue({
        solicitacao_id: 77,
        canal_origem: 'EXTERNA',
        protocolo: 'SVO-20261206-ABCDEFGHJKLM',
        status_solicitacao: 'EM_TRIAGEM',
        anonimizado_em: null,
        expurgado_em: null,
        encerrado_operacional_em: null,
        consulta_publica_expira_em: null,
        credencial_revogada_administrativamente: false,
        verificada_em: new Date('2026-12-06T12:00:00Z'),
      });
      vi.mocked(acompanhamentoExternoSvoModel.contarEmissoesRecentesRecuperacao).mockResolvedValueOnce(5);

      const abuso = await request(app)
        .post('/api/solicitacoes-svo/77/recuperacao-acesso/emitir')
        .set('Authorization', 'Bearer token')
        .send({
          canal_verificacao: 'TELEFONE_CADASTRADO',
          identidade_verificada: true,
          motivo: 'Tentativa repetida além do limite por hora.',
        });
      expect(abuso.status).toBe(429);
      expect(abuso.body.codigo).toBe('LIMITE_EMISSOES_RECUPERACAO_ATINGIDO');
      expect(acompanhamentoExternoSvoModel.inserirRecuperacaoAcesso).not.toHaveBeenCalled();

      const configOriginal = env.credencialExternaSvo;
      try {
        env.credencialExternaSvo = { ...configOriginal, segredoAtual: '' };
        vi.mocked(acompanhamentoExternoSvoModel.contarEmissoesRecentesRecuperacao).mockResolvedValueOnce(0);
        const semChave = await request(app)
          .post('/api/solicitacoes-svo/77/recuperacao-acesso/emitir')
          .set('Authorization', 'Bearer token')
          .send({
            canal_verificacao: 'TELEFONE_CADASTRADO',
            identidade_verificada: true,
            motivo: 'Teste de falha segura sem segredo configurado.',
          });
        expect(semChave.status).toBe(500);
        expect(acompanhamentoExternoSvoModel.inserirRecuperacaoAcesso).not.toHaveBeenCalled();
      } finally {
        env.credencialExternaSvo = configOriginal;
      }
    });
  });
});
