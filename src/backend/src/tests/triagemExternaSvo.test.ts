import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PERFIS, type Perfil } from '../constants/perfis';
import { AppError } from '../errors/AppError';

const { estadoMock, transaction } = vi.hoisted(() => {
  const estadoMock = {
    associadoSvo: true,
    solicitacao: null as Record<string, unknown> | null,
    dadosExternos: null as Record<string, unknown> | null,
    verificacaoId: null as number | null,
    auditorias: [] as Array<{ usuario_id: number | null; acao: string; modulo: string }>,
  };

  const criarTrx = () => {
    const trx = ((tabela: string) => ({
      where: (_filtro: unknown) => ({
        forShare: () => ({
          first: async () => {
            if (tabela === 'usuarios') return { id: 1 };
            if (tabela === 'solicitacoes_svo_dados_externos') return estadoMock.dadosExternos;
            return undefined;
          },
        }),
        forUpdate: () => ({
          first: async () => (tabela === 'solicitacoes_svo_dados_externos' ? estadoMock.dadosExternos : undefined),
        }),
        first: async () => {
          if (tabela === 'auditorias') return estadoMock.verificacaoId ? { id: estadoMock.verificacaoId } : undefined;
          return undefined;
        },
      }),
    })) as unknown;
    return trx;
  };

  const transaction = vi.fn(async (callback: (trx: unknown) => Promise<unknown>) => callback(criarTrx()));
  return { estadoMock, transaction };
});

vi.mock('../config/database', () => ({ db: { transaction } }));

vi.mock('../models/unidadeModel', async (importOriginal) => {
  const original = await importOriginal<typeof import('../models/unidadeModel')>();
  return {
    ...original,
    unidadeModel: {
      ...original.unidadeModel,
      estaAssociadoPorNome: vi.fn(async () => estadoMock.associadoSvo),
    },
  };
});

vi.mock('../models/solicitacaoSvoModel', async (importOriginal) => {
  const original = await importOriginal<typeof import('../models/solicitacaoSvoModel')>();
  return {
    ...original,
    solicitacaoSvoModel: {
      ...original.solicitacaoSvoModel,
      buscarParaAtualizar: vi.fn(async () => estadoMock.solicitacao),
    },
  };
});

vi.mock('../models/auditoriaModel', async (importOriginal) => {
  const original = await importOriginal<typeof import('../models/auditoriaModel')>();
  return {
    ...original,
    auditoriaModel: {
      registrar: vi.fn(async (registro: { usuario_id: number | null; acao: string; modulo: string }) => {
        estadoMock.auditorias.push(registro);
      }),
    },
  };
});

vi.mock('../services/authService', () => ({
  authService: {
    usuarioDoToken: vi.fn(),
  },
}));
vi.mock('../models/classesAcessoModel', async () => {
  const { criarClassesAcessoMock } = await import('./helpers/rbacCatalogoTeste.js');
  const { authService: auth } = await import('../services/authService.js');
  return { classesAcessoModel: criarClassesAcessoMock(auth) };
});

import { app } from '../app';
import { authService } from '../services/authService';

const autenticarComo = (perfil: Perfil, id = 10) =>
  vi.mocked(authService.usuarioDoToken).mockResolvedValue({
    id,
    perfil,
    ativo: true,
  } as Awaited<ReturnType<typeof authService.usuarioDoToken>>);

const dadosInstituicaoCnpj = {
  tipo_solicitante: 'INSTITUICAO',
  nome_instituicao: 'Hospital Regional Sintetico',
  nome_solicitante: 'Enfermeira Sentinela',
  telefone_solicitante: '(79) 99999-1122',
  email_solicitante: 'triagem.hospital@example.invalid',
  cpf_solicitante: null,
  cnpj_solicitante: '00ABC123000186',
  nome_falecido: 'Paciente Falecido Sintetico',
  documento_falecido: 'PRONT-98765432',
  data_hora_ocorrencia: '2026-12-05T14:00:00.000Z',
  descricao_ocorrencia: 'Obito hospitalar encaminhado para verificacao.',
  numero_imovel: '400',
  sem_numero_imovel: false,
  complemento_ocorrencia: 'Ala Norte',
  ponto_referencia: 'Portaria de urgencia',
  latitude_ocorrencia: -10.9167,
  longitude_ocorrencia: -37.0717,
  fora_area_cobertura: false,
  informacoes_medicas: 'Suspeita clinica sentinela restrita',
  versao_aviso_privacidade: '2026-11-v1',
  versao_dados: 2,
  anonimizado_em: null,
  expurgado_em: null,
};

describe('Triagem externa SVO — detalhes protegidos e revelação auditada (SCRUM-411)', () => {
  const token = 'Bearer token-triagem-teste';

  beforeEach(() => {
    vi.clearAllMocks();
    estadoMock.associadoSvo = true;
    estadoMock.solicitacao = {
      id: 42,
      canal_origem: 'EXTERNA',
      status: 'EM_TRIAGEM',
      local_ocorrencia: 'Av. Principal Sintetica, Aracaju',
      local_lat: -10.9167,
      local_lng: -37.0717,
    };
    estadoMock.dadosExternos = { ...dadosInstituicaoCnpj };
    estadoMock.verificacaoId = null;
    estadoMock.auditorias = [];
    autenticarComo(PERFIS.GESTOR_SVO, 10);
  });

  it('retorna detalhes protegidos com CNPJ e documento do falecido mascarados, sem expor texto médico nem credenciais', async () => {
    const res = await request(app)
      .get('/api/solicitacoes-svo/42/detalhes-externos')
      .set('Authorization', token)
      .expect(200);

    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.headers.pragma).toBe('no-cache');
    expect(res.body).toMatchObject({
      tipo_solicitante: 'INSTITUICAO',
      nome_instituicao: 'Hospital Regional Sintetico',
      nome_solicitante: 'Enfermeira Sentinela',
      telefone_solicitante: '(79) 99999-1122',
      email_solicitante: 'triagem.hospital@example.invalid',
      documento_solicitante: {
        tipo: 'CNPJ',
        titular: 'INSTITUICAO',
        valor_mascarado: '**.***.123/0001-**',
      },
      nome_falecido: 'Paciente Falecido Sintetico',
      documento_falecido_mascarado: 'PR********32',
      possui_documento_falecido: true,
      descricao_ocorrencia: 'Obito hospitalar encaminhado para verificacao.',
      local_ocorrencia: 'Av. Principal Sintetica, Aracaju',
      possui_informacoes_medicas: true,
      versao_dados: 2,
      versao_conferida: null,
    });

    const serializado = JSON.stringify(res.body);
    expect(serializado).not.toContain('00ABC123000186');
    expect(serializado).not.toContain('00.ABC.123/0001-86');
    expect(serializado).not.toContain('PRONT-98765432');
    expect(serializado).not.toContain('Suspeita clinica sentinela restrita');
    expect(res.body).not.toHaveProperty('cpf_solicitante');
    expect(res.body).not.toHaveProperty('cnpj_solicitante');
    expect(res.body).not.toHaveProperty('informacoes_medicas');

    expect(estadoMock.auditorias).toEqual([
      {
        usuario_id: 10,
        modulo: 'SOLICITACOES_SVO',
        acao: 'CONSULTOU_DETALHES_EXTERNOS_SVO id=42',
      },
    ]);
  });

  it('distingue CPF do representante em instituição e trata campos opcionais ausentes sem falhar', async () => {
    estadoMock.dadosExternos = {
      ...dadosInstituicaoCnpj,
      cpf_solicitante: '01234567890',
      cnpj_solicitante: null,
      documento_falecido: null,
      complemento_ocorrencia: null,
      ponto_referencia: null,
      latitude_ocorrencia: null,
      longitude_ocorrencia: null,
      informacoes_medicas: null,
    };

    const res = await request(app)
      .get('/api/solicitacoes-svo/42/detalhes-externos')
      .set('Authorization', token)
      .expect(200);

    expect(res.body.documento_solicitante).toEqual({
      tipo: 'CPF',
      titular: 'REPRESENTANTE_INSTITUICAO',
      valor_mascarado: '***.345.678-**',
    });
    expect(res.body.documento_falecido_mascarado).toBeNull();
    expect(res.body.possui_documento_falecido).toBe(false);
    expect(res.body.possui_informacoes_medicas).toBe(false);
    expect(JSON.stringify(res.body)).not.toContain('01234567890');
  });

  it('revela documentos completos e informações médicas em chamadas explícitas, auditadas e sem valores pessoais na auditoria', async () => {
    const resDoc = await request(app)
      .post('/api/solicitacoes-svo/42/detalhes-externos/revelar')
      .set('Authorization', token)
      .send({ escopo: 'DOCUMENTOS', finalidade: 'CONFERENCIA_IDENTIFICACAO' })
      .expect(200);

    expect(resDoc.headers['cache-control']).toContain('no-store');
    expect(resDoc.body).toEqual({
      solicitacao_id: 42,
      escopo: 'DOCUMENTOS',
      documento_solicitante: {
        tipo: 'CNPJ',
        titular: 'INSTITUICAO',
        valor: '00ABC123000186',
        valor_formatado: '00.ABC.123/0001-86',
      },
      documento_falecido: 'PRONT-98765432',
    });
    expect(resDoc.body).not.toHaveProperty('informacoes_medicas');

    autenticarComo(PERFIS.ADMINISTRADOR, 1);
    const resMed = await request(app)
      .post('/api/solicitacoes-svo/42/detalhes-externos/revelar')
      .set('Authorization', token)
      .send({ escopo: 'INFORMACOES_MEDICAS', finalidade: 'TRIAGEM_CLINICA_SVO' })
      .expect(200);

    expect(resMed.headers['cache-control']).toContain('no-store');
    expect(resMed.body).toEqual({
      solicitacao_id: 42,
      escopo: 'INFORMACOES_MEDICAS',
      informacoes_medicas: 'Suspeita clinica sentinela restrita',
    });
    expect(resMed.body).not.toHaveProperty('documento_solicitante');

    expect(estadoMock.auditorias).toEqual([
      {
        usuario_id: 10,
        modulo: 'SOLICITACOES_SVO',
        acao: 'REVELOU_DOCUMENTOS_EXTERNOS_SVO id=42 finalidade=CONFERENCIA_IDENTIFICACAO',
      },
      {
        usuario_id: 1,
        modulo: 'SOLICITACOES_SVO',
        acao: 'REVELOU_INFORMACOES_MEDICAS_SVO id=42 finalidade=TRIAGEM_CLINICA_SVO',
      },
    ]);
    const trilha = JSON.stringify(estadoMock.auditorias);
    expect(trilha).not.toMatch(/00ABC123000186|PRONT-98765432|Suspeita clinica|Enfermeira/);
  });

  it('rejeita escopo/finalidade incompatíveis ou campos extras com 400 e sem auditar', async () => {
    await request(app)
      .post('/api/solicitacoes-svo/42/detalhes-externos/revelar')
      .set('Authorization', token)
      .send({ escopo: 'DOCUMENTOS', finalidade: 'TRIAGEM_CLINICA_SVO' })
      .expect(400);

    await request(app)
      .post('/api/solicitacoes-svo/42/detalhes-externos/revelar')
      .set('Authorization', token)
      .send({ escopo: 'INFORMACOES_MEDICAS', finalidade: 'CONFERENCIA_IDENTIFICACAO' })
      .expect(400);

    await request(app)
      .post('/api/solicitacoes-svo/42/detalhes-externos/revelar')
      .set('Authorization', token)
      .send({ escopo: 'DOCUMENTOS', finalidade: 'CONFERENCIA_IDENTIFICACAO', campo_extra: true })
      .expect(400);

    expect(estadoMock.auditorias).toHaveLength(0);
  });

  it('nega acesso sem autenticação (401), sessão expirada (401), outros perfis (403) e gestor sem associação SVO (403)', async () => {
    await request(app).get('/api/solicitacoes-svo/42/detalhes-externos').expect(401);
    await request(app)
      .post('/api/solicitacoes-svo/42/detalhes-externos/revelar')
      .send({ escopo: 'DOCUMENTOS', finalidade: 'CONFERENCIA_IDENTIFICACAO' })
      .expect(401);

    vi.mocked(authService.usuarioDoToken).mockRejectedValueOnce(new AppError('Sessão expirada', 401));
    await request(app)
      .post('/api/solicitacoes-svo/42/detalhes-externos/revelar')
      .set('Authorization', token)
      .send({ escopo: 'DOCUMENTOS', finalidade: 'CONFERENCIA_IDENTIFICACAO' })
      .expect(401);

    for (const perfil of [
      PERFIS.GESTOR_FROTA,
      PERFIS.MOTORISTA_SVO,
      PERFIS.MOTORISTA_FROTA,
      PERFIS.INTEGRANTE_SVO,
      PERFIS.SOLICITANTE,
    ]) {
      autenticarComo(perfil, 99);
      await request(app)
        .get('/api/solicitacoes-svo/42/detalhes-externos')
        .set('Authorization', token)
        .expect(403);
      await request(app)
        .post('/api/solicitacoes-svo/42/detalhes-externos/revelar')
        .set('Authorization', token)
        .send({ escopo: 'DOCUMENTOS', finalidade: 'CONFERENCIA_IDENTIFICACAO' })
        .expect(403);
    }

    autenticarComo(PERFIS.GESTOR_SVO, 15);
    estadoMock.associadoSvo = false;
    await request(app)
      .get('/api/solicitacoes-svo/42/detalhes-externos')
      .set('Authorization', token)
      .expect(403);
    await request(app)
      .post('/api/solicitacoes-svo/42/detalhes-externos/revelar')
      .set('Authorization', token)
      .send({ escopo: 'DOCUMENTOS', finalidade: 'CONFERENCIA_IDENTIFICACAO' })
      .expect(403);
  });

  it('responde 404 para solicitação interna (IDOR), inexistente, anonimizada ou expurgada', async () => {
    estadoMock.solicitacao = { id: 42, canal_origem: 'INTERNA', status: 'EM_TRIAGEM', local_ocorrencia: 'Rua Interna' };
    await request(app).get('/api/solicitacoes-svo/42/detalhes-externos').set('Authorization', token).expect(404);
    await request(app)
      .post('/api/solicitacoes-svo/42/detalhes-externos/revelar')
      .set('Authorization', token)
      .send({ escopo: 'DOCUMENTOS', finalidade: 'CONFERENCIA_IDENTIFICACAO' })
      .expect(404);

    estadoMock.solicitacao = { id: 42, canal_origem: 'EXTERNA', status: 'CONCLUIDA', local_ocorrencia: 'Endereço removido' };
    estadoMock.dadosExternos = { ...dadosInstituicaoCnpj, anonimizado_em: new Date().toISOString() };
    await request(app).get('/api/solicitacoes-svo/42/detalhes-externos').set('Authorization', token).expect(404);
    await request(app)
      .post('/api/solicitacoes-svo/42/detalhes-externos/revelar')
      .set('Authorization', token)
      .send({ escopo: 'DOCUMENTOS', finalidade: 'CONFERENCIA_IDENTIFICACAO' })
      .expect(404);

    estadoMock.dadosExternos = { ...dadosInstituicaoCnpj, expurgado_em: new Date().toISOString() };
    await request(app).get('/api/solicitacoes-svo/42/detalhes-externos').set('Authorization', token).expect(404);
    await request(app)
      .post('/api/solicitacoes-svo/42/detalhes-externos/revelar')
      .set('Authorization', token)
      .send({ escopo: 'INFORMACOES_MEDICAS', finalidade: 'TRIAGEM_CLINICA_SVO' })
      .expect(404);
  });
});
