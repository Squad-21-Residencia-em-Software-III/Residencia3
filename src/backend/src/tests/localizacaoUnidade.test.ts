import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TipoUnidade } from '../constants/unidades';
import type { LocalizacaoUnidade } from '../models/unidadeModel';

const { transaction } = vi.hoisted(() => {
  const trx = {};
  return {
    transaction: vi.fn(async (callback: (conn: unknown) => unknown) => callback(trx)),
  };
});

vi.mock('../config/database', () => ({
  db: Object.assign(vi.fn(), {
    transaction,
    fn: { now: vi.fn(() => new Date().toISOString()) },
  }),
  verificarConexaoBanco: vi.fn(),
  fecharConexaoBanco: vi.fn(),
}));

vi.mock('../services/authService', () => ({
  authService: {
    usuarioDoToken: vi.fn(),
  },
}));

vi.mock('../models/classesAcessoModel', () => ({ classesAcessoModel: {
  travarAutorParaAutorizacao: async () => undefined,
  buscarAtor: async () => {
    const { id, perfil } = await authService.usuarioDoToken('token-teste');
    return { id, ativo: true, estadoClasse: 'ATIVO', codigoLegado: perfil, perfilAcessoId: id };
  },
  buscarConcessoes: async () => {
    const { perfil } = await authService.usuarioDoToken('token-teste');
    if (perfil === 'INTEGRANTE_SVO') return [];
    const codigos = perfil === 'ADMINISTRADOR'
      ? ['unidades.consultar', 'unidades.consultar_gestores', 'unidades.consultar_localizacao', 'unidades.consultar_historico',
          'unidades.editar_localizacao', 'unidades.associar_gestor', 'unidades.remover_gestor']
      : ['unidades.consultar'];
    return codigos.map((codigo) => ({ codigo, operacao: 'GLOBAL', alcance: 'GLOBAL' }));
  },
} }));

vi.mock('../models/unidadeModel', () => ({
  unidadeModel: {
    listar: vi.fn(),
    listarComGestores: vi.fn(),
    buscarPorId: vi.fn(),
    buscarComGestores: vi.fn(),
    buscarLocalizacaoPorId: vi.fn(),
    buscarLocalizacaoPorNome: vi.fn(),
    buscarParaAtualizarLocalizacao: vi.fn(),
    atualizarLocalizacao: vi.fn(),
    registrarDetalheAuditoriaLocalizacao: vi.fn(),
    estaAssociado: vi.fn(),
    estaAssociadoPorNome: vi.fn(),
    idsDasUnidadesDoGestor: vi.fn(),
    associar: vi.fn(),
    desassociar: vi.fn(),
    removerAssociacoesInvalidas: vi.fn(),
  },
}));

vi.mock('../models/usuarioModel', () => ({
  usuarioModel: {
    buscarPorId: vi.fn(),
  },
}));

vi.mock('../models/auditoriaModel', () => ({
  MODULOS_AUDITORIA: {
    UNIDADES: 'UNIDADES',
  },
  auditoriaModel: {
    registrar: vi.fn(),
    registrarComId: vi.fn(),
    listar: vi.fn(),
  },
}));

import { app } from '../app';
import { comSessaoTeste } from './helpers/rbacCatalogoTeste';
import { auditoriaModel } from '../models/auditoriaModel';
import { unidadeModel } from '../models/unidadeModel';
import { authService } from '../services/authService';

const tokenHeader = 'Bearer token-teste';
const tipoPadrao = 'ADMINISTRATIVA' as TipoUnidade;

function criarLocalizacao(overrides: Partial<LocalizacaoUnidade> = {}): LocalizacaoUnidade {
  return {
    id: 1,
    nome: 'SVO',
    tipo: tipoPadrao,
    endereco: 'Rua Frei Luís Canelo de Noronha, 42',
    latitude: -10.9112,
    longitude: -37.0543,
    versao_localizacao: 1,
    ...overrides,
  };
}

function autenticarComo(id: number, perfil: string) {
  vi.mocked(authService.usuarioDoToken).mockResolvedValue(comSessaoTeste({
    id,
    nome: `Usuário ${perfil}`,
    email: `${perfil.toLowerCase()}@fsph.se.gov.br`,
    perfil: perfil as 'ADMINISTRADOR',
    perfil_gestor: null,
    tipo_usuario: 'SERVIDOR',
    ativo: true,
  }) as Awaited<ReturnType<typeof authService.usuarioDoToken>>);
}

describe('Localização auditada de unidades (/api/unidades/:id/localizacao)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('retorna 200 com localização e versão na leitura para ADMINISTRADOR', async () => {
    autenticarComo(1, 'ADMINISTRADOR');

    vi.mocked(unidadeModel.buscarLocalizacaoPorId).mockResolvedValueOnce(
      criarLocalizacao({
        id: 1,
        nome: 'SVO',
        versao_localizacao: 2,
      })
    );

    const resposta = await request(app)
      .get('/api/unidades/1/localizacao')
      .set('Authorization', tokenHeader);

    expect(resposta.status).toBe(200);
    expect(resposta.body).toMatchObject({
      id: 1,
      nome: 'SVO',
      tipo: tipoPadrao,
      endereco: 'Rua Frei Luís Canelo de Noronha, 42',
      latitude: -10.9112,
      longitude: -37.0543,
      versao: 2,
    });
  });

  it('retorna 404 na leitura quando a unidade não existe', async () => {
    autenticarComo(1, 'ADMINISTRADOR');
    vi.mocked(unidadeModel.buscarLocalizacaoPorId).mockResolvedValueOnce(undefined);

    const resposta = await request(app)
      .get('/api/unidades/999/localizacao')
      .set('Authorization', tokenHeader);

    expect(resposta.status).toBe(404);
  });

  it('retorna 400 na leitura quando o ID da unidade é inválido', async () => {
    autenticarComo(1, 'ADMINISTRADOR');

    const resposta = await request(app)
      .get('/api/unidades/abc/localizacao')
      .set('Authorization', tokenHeader);

    expect(resposta.status).toBe(400);
    expect(unidadeModel.buscarLocalizacaoPorId).not.toHaveBeenCalled();
  });

  it.each([
    ['GESTOR_FROTA', 2],
    ['GESTOR_SVO', 3],
    ['SOLICITANTE', 4],
    ['MOTORISTA_FROTA', 5],
    ['MOTORISTA_SVO', 6],
    ['INTEGRANTE_SVO', 7],
  ])('nega leitura para perfil %s com status 403', async (perfil, id) => {
    autenticarComo(id, perfil);

    const resposta = await request(app)
      .get('/api/unidades/1/localizacao')
      .set('Authorization', tokenHeader);

    expect(resposta.status).toBe(403);
    expect(unidadeModel.buscarLocalizacaoPorId).not.toHaveBeenCalled();
  });

  it('permite ao ADMINISTRADOR atualizar endereço e coordenadas mantendo identidade e registrando antes/depois', async () => {
    autenticarComo(1, 'ADMINISTRADOR');

    const estadoAnterior = criarLocalizacao({
      id: 2,
      nome: 'HEMOSE',
      endereco: 'Av. Tancredo Neves, s/n - Capucho, Aracaju - SE',
      latitude: -10.9167,
      longitude: -37.0712,
      versao_localizacao: 1,
    });

    const estadoNovo = criarLocalizacao({
      id: 2,
      nome: 'HEMOSE',
      endereco: 'Av. Tancredo Neves, 1200 - Capucho, Aracaju - SE',
      latitude: -10.9175,
      longitude: -37.0721,
      versao_localizacao: 2,
    });

    vi.mocked(unidadeModel.buscarLocalizacaoPorId).mockResolvedValueOnce(estadoAnterior);
    vi.mocked(unidadeModel.buscarParaAtualizarLocalizacao).mockResolvedValueOnce(estadoAnterior);
    vi.mocked(unidadeModel.atualizarLocalizacao).mockResolvedValueOnce(estadoNovo);
    vi.mocked(auditoriaModel.registrarComId).mockResolvedValueOnce(101);
    vi.mocked(unidadeModel.registrarDetalheAuditoriaLocalizacao).mockResolvedValueOnce(undefined);

    const consultaInicial = await request(app)
      .get('/api/unidades/2/localizacao')
      .set('Authorization', tokenHeader);

    expect(consultaInicial.status).toBe(200);
    const versaoInicial = consultaInicial.body.versao;
    expect(versaoInicial).toBe(1);

    const resposta = await request(app)
      .patch('/api/unidades/2/localizacao')
      .set('Authorization', tokenHeader)
      .send({
        endereco: '  Av. Tancredo Neves, 1200 - Capucho, Aracaju - SE  ',
        latitude: -10.9175,
        longitude: -37.0721,
        versao_esperada: versaoInicial,
      });

    expect(resposta.status).toBe(200);
    expect(resposta.body).toMatchObject({
      id: 2,
      nome: 'HEMOSE',
      tipo: tipoPadrao,
      endereco: 'Av. Tancredo Neves, 1200 - Capucho, Aracaju - SE',
      latitude: -10.9175,
      longitude: -37.0721,
      versao: 2,
    });

    expect(auditoriaModel.registrarComId).toHaveBeenCalledTimes(1);
    expect(unidadeModel.registrarDetalheAuditoriaLocalizacao).toHaveBeenCalledTimes(1);
    expect(unidadeModel.registrarDetalheAuditoriaLocalizacao).toHaveBeenCalledWith(
      expect.objectContaining({
        auditoria_id: 101,
        unidade_id: 2,
        versao_anterior: 1,
        versao_nova: 2,
        estado_antes: expect.objectContaining({
          endereco: 'Av. Tancredo Neves, s/n - Capucho, Aracaju - SE',
          latitude: -10.9167,
          longitude: -37.0712,
          versao: 1,
        }),
        estado_depois: expect.objectContaining({
          endereco: 'Av. Tancredo Neves, 1200 - Capucho, Aracaju - SE',
          latitude: -10.9175,
          longitude: -37.0721,
          versao: 2,
        }),
      }),
      expect.anything()
    );
  });

  it('permite atualizar apenas o endereço preservando coordenadas existentes', async () => {
    autenticarComo(1, 'ADMINISTRADOR');

    const estadoAnterior = criarLocalizacao({
      id: 2,
      nome: 'HEMOSE',
      endereco: 'Endereço Antigo',
      latitude: -10.9167,
      longitude: -37.0712,
      versao_localizacao: 3,
    });

    const estadoNovo = criarLocalizacao({
      id: 2,
      nome: 'HEMOSE',
      endereco: 'Endereço Atualizado',
      latitude: -10.9167,
      longitude: -37.0712,
      versao_localizacao: 4,
    });

    vi.mocked(unidadeModel.buscarParaAtualizarLocalizacao).mockResolvedValueOnce(estadoAnterior);
    vi.mocked(unidadeModel.atualizarLocalizacao).mockResolvedValueOnce(estadoNovo);
    vi.mocked(auditoriaModel.registrarComId).mockResolvedValueOnce(102);
    vi.mocked(unidadeModel.registrarDetalheAuditoriaLocalizacao).mockResolvedValueOnce(undefined);

    const resposta = await request(app)
      .patch('/api/unidades/2/localizacao')
      .set('Authorization', tokenHeader)
      .send({ endereco: 'Endereço Atualizado', versao_esperada: 3 });

    expect(resposta.status).toBe(200);
    expect(resposta.body.versao).toBe(4);
    expect(unidadeModel.atualizarLocalizacao).toHaveBeenCalledWith(
      2,
      {
        endereco: 'Endereço Atualizado',
        latitude: -10.9167,
        longitude: -37.0712,
      },
      expect.anything()
    );
    expect(auditoriaModel.registrarComId).toHaveBeenCalledTimes(1);
    expect(unidadeModel.registrarDetalheAuditoriaLocalizacao).toHaveBeenCalledTimes(1);
  });

  it('retorna 404 na atualização quando a unidade não existe', async () => {
    autenticarComo(1, 'ADMINISTRADOR');
    vi.mocked(unidadeModel.buscarParaAtualizarLocalizacao).mockResolvedValueOnce(undefined);

    const resposta = await request(app)
      .patch('/api/unidades/999/localizacao')
      .set('Authorization', tokenHeader)
      .send({ endereco: 'Endereço Novo', versao_esperada: 1 });

    expect(resposta.status).toBe(404);
    expect(unidadeModel.atualizarLocalizacao).not.toHaveBeenCalled();
    expect(auditoriaModel.registrarComId).not.toHaveBeenCalled();
  });

  it.each([
    ['GESTOR_FROTA', 2],
    ['GESTOR_SVO', 3],
    ['SOLICITANTE', 4],
    ['MOTORISTA_FROTA', 5],
    ['MOTORISTA_SVO', 6],
    ['INTEGRANTE_SVO', 7],
  ])('nega atualização para perfil %s com status 403 sem alterar nem auditar', async (perfil, id) => {
    autenticarComo(id, perfil);

    const resposta = await request(app)
      .patch('/api/unidades/1/localizacao')
      .set('Authorization', tokenHeader)
      .send({
        endereco: 'Rua Nova, 100 - Aracaju - SE',
        latitude: -10.91,
        longitude: -37.07,
        versao_esperada: 1,
      });

    expect(resposta.status).toBe(403);
    expect(unidadeModel.atualizarLocalizacao).not.toHaveBeenCalled();
    expect(auditoriaModel.registrarComId).not.toHaveBeenCalled();
  });

  it('rejeita coordenada incompleta, versão ausente, campos extras ou payload vazio antes de tocar o banco', async () => {
    autenticarComo(1, 'ADMINISTRADOR');

    const semVersao = await request(app)
      .patch('/api/unidades/1/localizacao')
      .set('Authorization', tokenHeader)
      .send({ endereco: 'Rua Válida, 10' });
    expect(semVersao.status).toBe(400);

    const payloadVazio = await request(app)
      .patch('/api/unidades/1/localizacao')
      .set('Authorization', tokenHeader)
      .send({});
    expect(payloadVazio.status).toBe(400);

    const campoExtra = await request(app)
      .patch('/api/unidades/1/localizacao')
      .set('Authorization', tokenHeader)
      .send({ endereco: 'Rua Válida, 10', versao_esperada: 1, campo_desconhecido: true });
    expect(campoExtra.status).toBe(400);

    const semLongitude = await request(app)
      .patch('/api/unidades/1/localizacao')
      .set('Authorization', tokenHeader)
      .send({ latitude: -10.91, versao_esperada: 1 });
    expect(semLongitude.status).toBe(400);

    const latitudeInvalida = await request(app)
      .patch('/api/unidades/1/localizacao')
      .set('Authorization', tokenHeader)
      .send({ latitude: -95, longitude: -37.07, versao_esperada: 1 });
    expect(latitudeInvalida.status).toBe(400);

    const longitudeInvalida = await request(app)
      .patch('/api/unidades/1/localizacao')
      .set('Authorization', tokenHeader)
      .send({ latitude: -10.91, longitude: 190, versao_esperada: 1 });
    expect(longitudeInvalida.status).toBe(400);

    const enderecoCurto = await request(app)
      .patch('/api/unidades/1/localizacao')
      .set('Authorization', tokenHeader)
      .send({ endereco: 'ab', versao_esperada: 1 });
    expect(enderecoCurto.status).toBe(400);

    expect(unidadeModel.buscarParaAtualizarLocalizacao).not.toHaveBeenCalled();
    expect(unidadeModel.atualizarLocalizacao).not.toHaveBeenCalled();
  });

  it('retorna 409 em conflito de versão concorrente sem aplicar atualização nem auditoria', async () => {
    autenticarComo(1, 'ADMINISTRADOR');

    vi.mocked(unidadeModel.buscarParaAtualizarLocalizacao).mockResolvedValueOnce(
      criarLocalizacao({
        id: 1,
        nome: 'SVO',
        endereco: 'Endereço Atualizado por Outro Admin',
        latitude: -10.92,
        longitude: -37.06,
        versao_localizacao: 2,
      })
    );

    const resposta = await request(app)
      .patch('/api/unidades/1/localizacao')
      .set('Authorization', tokenHeader)
      .send({
        endereco: 'Tentativa Desatualizada',
        versao_esperada: 1,
      });

    expect(resposta.status).toBe(409);
    expect(unidadeModel.atualizarLocalizacao).not.toHaveBeenCalled();
    expect(auditoriaModel.registrarComId).not.toHaveBeenCalled();
  });

  it('propaga erro e não conclui atualização se registro de auditoria falhar na transação', async () => {
    autenticarComo(1, 'ADMINISTRADOR');

    vi.mocked(unidadeModel.buscarParaAtualizarLocalizacao).mockResolvedValueOnce(
      criarLocalizacao({
        id: 3,
        nome: 'LACEN',
        endereco: 'Rua Campo do Brito, 551',
        latitude: -10.925,
        longitude: -37.058,
        versao_localizacao: 1,
      })
    );

    vi.mocked(unidadeModel.atualizarLocalizacao).mockResolvedValueOnce(
      criarLocalizacao({
        id: 3,
        nome: 'LACEN',
        endereco: 'Rua Campo do Brito, 600',
        latitude: -10.926,
        longitude: -37.059,
        versao_localizacao: 2,
      })
    );

    vi.mocked(auditoriaModel.registrarComId).mockRejectedValueOnce(
      new Error('Falha ao gravar auditoria')
    );

    const resposta = await request(app)
      .patch('/api/unidades/3/localizacao')
      .set('Authorization', tokenHeader)
      .send({
        endereco: 'Rua Campo do Brito, 600',
        latitude: -10.926,
        longitude: -37.059,
        versao_esperada: 1,
      });

    expect(resposta.status).toBe(500);
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(unidadeModel.registrarDetalheAuditoriaLocalizacao).not.toHaveBeenCalled();
  });
});
