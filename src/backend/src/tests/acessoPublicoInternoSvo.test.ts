import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../app';
import { env } from '../config/env';
import { carregarRecursosOperacionais } from '../config/recursosOperacionais';
import { PERFIS, type Perfil } from '../constants/perfis';
import { UNIDADES } from '../constants/unidades';
import {
  CODIGO_USAR_FLUXO_INTERNO_SVO,
  DESTINO_FLUXO_INTERNO_SVO,
} from '../middlewares/verificarAcessoPortalSvo';
import { unidadeModel } from '../models/unidadeModel';
import { usuarioModel, type UsuarioComSenha } from '../models/usuarioModel';
import { acompanhamentoExternoSvoService } from '../services/acompanhamentoExternoSvoService';
import { JWT_ALGORITMO, JWT_EMISSOR, JWT_PUBLICO } from '../services/authService';
import { solicitacaoSvoExternaService } from '../services/solicitacaoSvoExternaService';

vi.mock('../models/usuarioModel', () => ({
  usuarioModel: {
    buscarPorIdComSenha: vi.fn(),
  },
}));
vi.mock('../models/classesAcessoModel', async () => {
  const { concessoesLegadasDoPerfil } = await import('./helpers/rbacCatalogoTeste.js');
  const { usuarioModel: uModel } = await import('../models/usuarioModel.js');
  async function usuarioAtual(id?: number) {
    const fn = vi.mocked(uModel.buscarPorIdComSenha);
    const results = fn.mock.results;
    if (results.length) {
      for (let i = results.length - 1; i >= 0; i--) {
        if (results[i]!.type === 'return') {
          const v = await results[i]!.value;
          if (v && typeof v === 'object' && 'perfil' in v) return v;
        }
      }
    }
    return id !== undefined ? uModel.buscarPorIdComSenha(id) : undefined;
  }
  return {
    classesAcessoModel: {
      buscarAtor: async (id: number) => {
        const u = await usuarioAtual(id);
        if (!u) return undefined;
        return {
          id: u.id, nome: u.nome, perfilLegado: u.perfil, ativo: u.ativo,
          estadoClasse: 'ATIVO', codigoLegado: u.perfil, perfilAcessoId: u.id,
          nomeClasse: u.perfil, versaoPermissoes: 1, versaoAutorizacao: 1,
        };
      },
      buscarConcessoes: async (perfilAcessoId: number) => {
        const u = await usuarioAtual(perfilAcessoId);
        return u ? concessoesLegadasDoPerfil(u.perfil) : [];
      },
    },
  };
});

vi.mock('../models/unidadeModel', () => ({
  unidadeModel: {
    estaAssociadoPorNome: vi.fn(),
  },
}));

vi.mock('../services/solicitacaoSvoExternaService', () => ({
  solicitacaoSvoExternaService: {
    registrar: vi.fn(),
  },
}));

vi.mock('../services/acompanhamentoExternoSvoService', () => ({
  acompanhamentoExternoSvoService: {
    consultarAcompanhamentoPublico: vi.fn(),
    recuperarComprovanteTentativa: vi.fn(),
    revogarCredencial: vi.fn(),
  },
}));

vi.mock('../middlewares/protegerPortalSvo', async (importOriginal) => {
  const original = await importOriginal<typeof import('../middlewares/protegerPortalSvo')>();
  // Estes casos exercitam a política de acesso público/interno (SCRUM-272); cotas têm suíte própria com PostgreSQL real.
  const executarSemCotas: typeof original.protegerTrabalhoPortalSvo = (_operacao, executar) => executar;
  return { ...original, protegerTrabalhoPortalSvo: executarSemCotas };
});

const URL_EXTERNA = '/api/solicitacoes-svo/externas';
const URL_ACOMPANHAMENTO = '/api/solicitacoes-svo/externas/acompanhamento';
const CABECALHOS_TENTATIVA = {
  'Idempotency-Key': 'tentativa-scrum-272-0001',
  'X-Prova-Tentativa': 'P'.repeat(43),
};

const payloadExterno = {
  tipo_solicitante: 'PESSOA_FISICA',
  nome_solicitante: 'Cidadao Sintetico Teste',
  telefone_solicitante: '(79) 99999-0000',
  email_solicitante: 'cidadao.sintetico@example.com',
  cpf_solicitante: '529.982.247-25',
  nome_falecido: 'Falecido Sintetico Teste',
  local_ocorrencia: 'Rua Sintetica dos Testes',
  numero_imovel: '42',
  descricao_ocorrencia: 'Ocorrencia sintetica para validacao de acesso.',
  data_hora_ocorrencia: '2026-11-29T10:00:00-03:00',
  ciencia_aviso_privacidade: true,
  versao_aviso_privacidade: '2026-11-v1',
};

const resultadoCriacao = {
  criada: true,
  protocolo: 'SVO-20261130-ABCDEFGHJKLM',
  credencial: 'C'.repeat(43),
  registradaEm: '2026-11-30T14:00:00.000Z',
};

const resultadoConsulta = {
  protocolo: resultadoCriacao.protocolo,
  status: 'RECEBIDA',
  status_label: 'Recebida',
  mensagem_publica: null,
  atualizada_em: '2026-11-30T14:00:00.000Z',
  consulta_disponivel_ate: null,
};

function usuarioSintetico(
  id: number,
  perfil: Perfil,
  overrides: Partial<UsuarioComSenha> = {},
): UsuarioComSenha {
  return {
    id,
    nome: `Usuario ${perfil}`,
    email: `${perfil.toLowerCase()}@example.com`,
    tipo_usuario:
      perfil === PERFIS.MOTORISTA_FROTA || perfil === PERFIS.MOTORISTA_SVO ? 'MOTORISTA' : perfil,
    perfil,
    ativo: true,
    senha: 'hash-nao-utilizado',
    versao_sessao: 1,
    versao_autorizacao: 1,
    ...overrides,
  };
}

function emitirToken(
  usuario: Pick<UsuarioComSenha, 'id' | 'perfil' | 'versao_sessao'>,
  opcoes: {
    expiraEmSegundos?: number;
    typ?: 'access' | 'refresh';
    segredo?: string;
    versaoNoToken?: number;
  } = {},
): string {
  const agora = Math.floor(Date.now() / 1000);
  const expira = opcoes.expiraEmSegundos ?? 900;
  return jwt.sign(
    {
      typ: opcoes.typ ?? 'access',
      perfil: usuario.perfil,
      sv: opcoes.versaoNoToken ?? usuario.versao_sessao,
      sessao_exp: agora + 3600,
    },
    opcoes.segredo ?? env.jwtSecret,
    {
      algorithm: JWT_ALGORITMO,
      issuer: JWT_EMISSOR,
      audience: JWT_PUBLICO,
      subject: String(usuario.id),
      expiresIn: expira,
    },
  );
}

const recursosOriginais = env.recursosOperacionais;

beforeEach(() => {
  vi.clearAllMocks();
  env.recursosOperacionais = carregarRecursosOperacionais({
    PORTAL_SVO_ATIVO: 'true',
    ACOMPANHAMENTO_EXTERNO_SVO_ATIVO: 'true',
  });
  vi.mocked(solicitacaoSvoExternaService.registrar).mockResolvedValue(resultadoCriacao);
  vi.mocked(acompanhamentoExternoSvoService.consultarAcompanhamentoPublico).mockResolvedValue(
    resultadoConsulta as never,
  );
  vi.mocked(unidadeModel.estaAssociadoPorNome).mockResolvedValue(false);
});

afterEach(() => {
  env.recursosOperacionais = recursosOriginais;
  vi.restoreAllMocks();
});

describe('SCRUM-272: distinção de acesso público e interno no Portal SVO', () => {
  it('visitante anônimo cria solicitação EXTERNA sem JWT e sem cache', async () => {
    const res = await request(app)
      .post(URL_EXTERNA)
      .set(CABECALHOS_TENTATIVA)
      .send(payloadExterno);

    expect(res.status).toBe(201);
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.body.protocolo).toBe(resultadoCriacao.protocolo);
    expect(solicitacaoSvoExternaService.registrar).toHaveBeenCalledTimes(1);
    expect(usuarioModel.buscarPorIdComSenha).not.toHaveBeenCalled();
  });

  it('ADMINISTRADOR autenticado é bloqueado (403) e orientado ao fluxo interno', async () => {
    const admin = usuarioSintetico(1, PERFIS.ADMINISTRADOR);
    vi.mocked(usuarioModel.buscarPorIdComSenha).mockResolvedValue(admin);

    const res = await request(app)
      .post(URL_EXTERNA)
      .set({ ...CABECALHOS_TENTATIVA, Authorization: `Bearer ${emitirToken(admin)}` })
      .send(payloadExterno);

    expect(res.status).toBe(403);
    expect(res.body.codigo).toBe(CODIGO_USAR_FLUXO_INTERNO_SVO);
    expect(res.body.contexto).toEqual({ destino_interno: DESTINO_FLUXO_INTERNO_SVO });
    expect(solicitacaoSvoExternaService.registrar).not.toHaveBeenCalled();
  });

  it('GESTOR_SVO associado à unidade SVO é bloqueado (403) e orientado ao fluxo interno', async () => {
    const gestorSvo = usuarioSintetico(2, PERFIS.GESTOR_SVO);
    vi.mocked(usuarioModel.buscarPorIdComSenha).mockResolvedValue(gestorSvo);
    vi.mocked(unidadeModel.estaAssociadoPorNome).mockResolvedValue(true);

    const res = await request(app)
      .post(URL_EXTERNA)
      .set({ ...CABECALHOS_TENTATIVA, Authorization: `Bearer ${emitirToken(gestorSvo)}` })
      .send(payloadExterno);

    expect(res.status).toBe(403);
    expect(res.body.codigo).toBe(CODIGO_USAR_FLUXO_INTERNO_SVO);
    expect(unidadeModel.estaAssociadoPorNome).toHaveBeenCalledWith(UNIDADES.SVO, gestorSvo.id, expect.anything(), expect.any(Boolean));
    expect(solicitacaoSvoExternaService.registrar).not.toHaveBeenCalled();
  });

  it('GESTOR_SVO sem associação à unidade SVO (sem permissão efetiva interna) pode usar o portal como cidadão', async () => {
    const gestorSemVinculo = usuarioSintetico(3, PERFIS.GESTOR_SVO);
    vi.mocked(usuarioModel.buscarPorIdComSenha).mockResolvedValue(gestorSemVinculo);
    vi.mocked(unidadeModel.estaAssociadoPorNome).mockResolvedValue(false);

    const res = await request(app)
      .post(URL_EXTERNA)
      .set({ ...CABECALHOS_TENTATIVA, Authorization: `Bearer ${emitirToken(gestorSemVinculo)}` })
      .send(payloadExterno);

    expect(res.status).toBe(201);
    expect(unidadeModel.estaAssociadoPorNome).toHaveBeenCalledWith(UNIDADES.SVO, gestorSemVinculo.id, expect.anything(), expect.any(Boolean));
    expect(solicitacaoSvoExternaService.registrar).toHaveBeenCalledTimes(1);
  });

  it.each([
    PERFIS.MOTORISTA_FROTA,
    PERFIS.MOTORISTA_SVO,
    PERFIS.INTEGRANTE_SVO,
    PERFIS.SOLICITANTE,
    PERFIS.GESTOR_FROTA,
  ])('perfil %s sem permissão SVO interna pode criar solicitação EXTERNA como cidadão', async (perfil) => {
    const usuario = usuarioSintetico(10, perfil);
    vi.mocked(usuarioModel.buscarPorIdComSenha).mockResolvedValue(usuario);

    const res = await request(app)
      .post(URL_EXTERNA)
      .set({ ...CABECALHOS_TENTATIVA, Authorization: `Bearer ${emitirToken(usuario)}` })
      .send(payloadExterno);

    expect(res.status).toBe(201);
    expect(res.body.protocolo).toBe(resultadoCriacao.protocolo);
    expect(solicitacaoSvoExternaService.registrar).toHaveBeenCalledTimes(1);
  });

  it('não confia no perfil enviado no token: usa sempre o perfil vigente do banco (privilégio revogado/elevado)', async () => {
    // Token antigo diz MOTORISTA_SVO, mas no banco o usuário agora é ADMINISTRADOR
    const adminNoBanco = usuarioSintetico(20, PERFIS.ADMINISTRADOR);
    vi.mocked(usuarioModel.buscarPorIdComSenha).mockResolvedValue(adminNoBanco);
    const tokenDesatualizado = emitirToken({ id: 20, perfil: PERFIS.MOTORISTA_SVO, versao_sessao: 1 });

    const res = await request(app)
      .post(URL_EXTERNA)
      .set({ ...CABECALHOS_TENTATIVA, Authorization: `Bearer ${tokenDesatualizado}` })
      .send(payloadExterno);

    expect(res.status).toBe(403);
    expect(res.body.codigo).toBe(CODIGO_USAR_FLUXO_INTERNO_SVO);
    expect(solicitacaoSvoExternaService.registrar).not.toHaveBeenCalled();
  });

  describe('sessão inválida, expirada, revogada ou conta inativa', () => {
    it('rejeita header Authorization malformado ou vazio com 401', async () => {
      for (const valor of ['', 'Bearer', 'Basic abc', 'Bearer a b']) {
        const res = await request(app)
          .post(URL_EXTERNA)
          .set({ ...CABECALHOS_TENTATIVA, Authorization: valor })
          .send(payloadExterno);

        expect(res.status).toBe(401);
      }
      expect(solicitacaoSvoExternaService.registrar).not.toHaveBeenCalled();
    });

    it('rejeita token expirado com 401 explícito', async () => {
      const motorista = usuarioSintetico(30, PERFIS.MOTORISTA_SVO);
      const expirado = emitirToken(motorista, { expiraEmSegundos: -10 });

      const res = await request(app)
        .post(URL_EXTERNA)
        .set({ ...CABECALHOS_TENTATIVA, Authorization: `Bearer ${expirado}` })
        .send(payloadExterno);

      expect(res.status).toBe(401);
      expect(solicitacaoSvoExternaService.registrar).not.toHaveBeenCalled();
    });

    it('rejeita token adulterado (assinatura inválida) e token de refresh com 401', async () => {
      const motorista = usuarioSintetico(31, PERFIS.MOTORISTA_SVO);
      const adulterado = emitirToken(motorista, { segredo: 'segredo-diferente-do-servidor' });
      const refresh = emitirToken(motorista, { typ: 'refresh' });

      for (const token of [adulterado, refresh]) {
        const res = await request(app)
          .post(URL_EXTERNA)
          .set({ ...CABECALHOS_TENTATIVA, Authorization: `Bearer ${token}` })
          .send(payloadExterno);

        expect(res.status).toBe(401);
      }
      expect(solicitacaoSvoExternaService.registrar).not.toHaveBeenCalled();
    });

    it('rejeita sessão revogada (versao_sessao divergente) com 401', async () => {
      const motorista = usuarioSintetico(32, PERFIS.MOTORISTA_SVO, { versao_sessao: 4 });
      vi.mocked(usuarioModel.buscarPorIdComSenha).mockResolvedValue(motorista);
      const tokenAntigo = emitirToken(motorista, { versaoNoToken: 3 });

      const res = await request(app)
        .post(URL_EXTERNA)
        .set({ ...CABECALHOS_TENTATIVA, Authorization: `Bearer ${tokenAntigo}` })
        .send(payloadExterno);

      expect(res.status).toBe(401);
      expect(solicitacaoSvoExternaService.registrar).not.toHaveBeenCalled();
    });

    it('rejeita usuário desativado com 403 explícito', async () => {
      const inativo = usuarioSintetico(33, PERFIS.MOTORISTA_SVO, { ativo: false });
      vi.mocked(usuarioModel.buscarPorIdComSenha).mockResolvedValue(inativo);

      const res = await request(app)
        .post(URL_EXTERNA)
        .set({ ...CABECALHOS_TENTATIVA, Authorization: `Bearer ${emitirToken(inativo)}` })
        .send(payloadExterno);

      expect(res.status).toBe(403);
      expect(res.body.codigo).toBe('USUARIO_INATIVO');
      expect(solicitacaoSvoExternaService.registrar).not.toHaveBeenCalled();
    });
  });

  it('cookie refreshToken isolado não altera comportamento nem exige CSRF na rota pública', async () => {
    const res = await request(app)
      .post(URL_EXTERNA)
      .set({ ...CABECALHOS_TENTATIVA, Cookie: 'refreshToken=cookie-qualquer' })
      .send(payloadExterno);

    expect(res.status).toBe(201);
    expect(usuarioModel.buscarPorIdComSenha).not.toHaveBeenCalled();
  });

  it('com flag portalSvo desligada bloqueia o endpoint (404) antes mesmo de validar sessão', async () => {
    env.recursosOperacionais = carregarRecursosOperacionais({ PORTAL_SVO_ATIVO: 'false' });
    const admin = usuarioSintetico(1, PERFIS.ADMINISTRADOR);

    const res = await request(app)
      .post(URL_EXTERNA)
      .set({ ...CABECALHOS_TENTATIVA, Authorization: `Bearer ${emitirToken(admin)}` })
      .send(payloadExterno);

    expect(res.status).toBe(404);
    expect(res.body.codigo).toBe('RECURSO_DESATIVADO');
    expect(usuarioModel.buscarPorIdComSenha).not.toHaveBeenCalled();
  });

  describe('acompanhamento público independente de sessão e isolamento das rotas internas', () => {
    it('consulta pública funciona sem sessão, com sessão de qualquer perfil ou com token expirado', async () => {
      const admin = usuarioSintetico(1, PERFIS.ADMINISTRADOR);
      const tokenExpirado = emitirToken(admin, { expiraEmSegundos: -60 });

      const semSessao = await request(app)
        .post(URL_ACOMPANHAMENTO)
        .send({ protocolo: resultadoCriacao.protocolo, credencial: resultadoCriacao.credencial });
      const comExpirado = await request(app)
        .post(URL_ACOMPANHAMENTO)
        .set('Authorization', `Bearer ${tokenExpirado}`)
        .send({ protocolo: resultadoCriacao.protocolo, credencial: resultadoCriacao.credencial });

      expect(semSessao.status).toBe(200);
      expect(comExpirado.status).toBe(200);
      expect(usuarioModel.buscarPorIdComSenha).not.toHaveBeenCalled();
    });

    it('possuir protocolo e credencial públicos nunca libera acesso às listas/detalhes internos do SVO', async () => {
      const motorista = usuarioSintetico(40, PERFIS.MOTORISTA_SVO);
      vi.mocked(usuarioModel.buscarPorIdComSenha).mockResolvedValue(motorista);

      const anonimoLista = await request(app)
        .get('/api/solicitacoes-svo')
        .set('X-Credencial-Acompanhamento', resultadoCriacao.credencial);
      const motoristaLista = await request(app)
        .get('/api/solicitacoes-svo')
        .set({
          Authorization: `Bearer ${emitirToken(motorista)}`,
          'X-Credencial-Acompanhamento': resultadoCriacao.credencial,
        });
      const motoristaDetalhe = await request(app)
        .get('/api/solicitacoes-svo/1')
        .set({
          Authorization: `Bearer ${emitirToken(motorista)}`,
          'X-Credencial-Acompanhamento': resultadoCriacao.credencial,
        });

      expect(anonimoLista.status).toBe(401);
      expect(motoristaLista.status).toBe(403);
      expect(motoristaDetalhe.status).toBe(403);
    });
  });

  describe('GET /api/auth/me — capacidade efetiva pode_registrar_svo_interno (SCRUM-272)', () => {
    it('retorna true para ADMINISTRADOR e GESTOR_SVO associado à unidade SVO', async () => {
      const admin = usuarioSintetico(1, PERFIS.ADMINISTRADOR);
      vi.mocked(usuarioModel.buscarPorIdComSenha).mockResolvedValueOnce(admin);
      const resAdmin = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${emitirToken(admin)}`);

      expect(resAdmin.status).toBe(200);
      expect(resAdmin.body.pode_registrar_svo_interno).toBe(true);
      expect(unidadeModel.estaAssociadoPorNome).not.toHaveBeenCalled();

      const gestor = usuarioSintetico(2, PERFIS.GESTOR_SVO);
      vi.mocked(usuarioModel.buscarPorIdComSenha).mockResolvedValueOnce(gestor);
      vi.mocked(unidadeModel.estaAssociadoPorNome).mockResolvedValueOnce(true);
      const resGestor = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${emitirToken(gestor)}`);

      expect(resGestor.status).toBe(200);
      expect(resGestor.body.pode_registrar_svo_interno).toBe(true);
      expect(unidadeModel.estaAssociadoPorNome).toHaveBeenCalledWith(UNIDADES.SVO, gestor.id, expect.anything(), expect.any(Boolean));
    });

    it('retorna false para GESTOR_SVO sem associação (e reflete revogação durante a sessão)', async () => {
      const gestor = usuarioSintetico(3, PERFIS.GESTOR_SVO);
      const token = emitirToken(gestor);
      vi.mocked(usuarioModel.buscarPorIdComSenha).mockResolvedValue(gestor);

      vi.mocked(unidadeModel.estaAssociadoPorNome).mockResolvedValueOnce(true);
      const antes = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
      expect(antes.status).toBe(200);
      expect(antes.body.pode_registrar_svo_interno).toBe(true);

      vi.mocked(unidadeModel.estaAssociadoPorNome).mockResolvedValueOnce(false);
      const depois = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
      expect(depois.status).toBe(200);
      expect(depois.body.pode_registrar_svo_interno).toBe(false);
    });

    it.each([
      PERFIS.MOTORISTA_FROTA,
      PERFIS.MOTORISTA_SVO,
      PERFIS.INTEGRANTE_SVO,
      PERFIS.SOLICITANTE,
      PERFIS.GESTOR_FROTA,
    ])('retorna false para %s sem consultar unidade SVO', async (perfil) => {
      const usuario = usuarioSintetico(50, perfil);
      vi.mocked(usuarioModel.buscarPorIdComSenha).mockResolvedValueOnce(usuario);

      const res = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${emitirToken(usuario)}`);

      expect(res.status).toBe(200);
      expect(res.body.pode_registrar_svo_interno).toBe(false);
      expect(unidadeModel.estaAssociadoPorNome).not.toHaveBeenCalled();
    });

    it('retorna 403 com codigo USUARIO_INATIVO quando a conta foi desativada', async () => {
      const inativo = usuarioSintetico(99, PERFIS.MOTORISTA_SVO, { ativo: false });
      vi.mocked(usuarioModel.buscarPorIdComSenha).mockResolvedValueOnce(inativo);

      const res = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${emitirToken(inativo)}`);

      expect(res.status).toBe(403);
      expect(res.body.codigo).toBe('USUARIO_INATIVO');
    });
  });
});
