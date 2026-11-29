import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TipoUnidade } from '../constants/unidades';

const { transaction } = vi.hoisted(() => {
  const trx = { fn: { now: vi.fn(() => new Date().toISOString()) } };
  return { transaction: vi.fn(async (callback: (conn: unknown) => unknown) => callback(trx)) };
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

vi.mock('../models/unidadeModel', () => ({
  unidadeModel: {
    listar: vi.fn(),
    listarComGestores: vi.fn(),
    buscarPorId: vi.fn(),
    buscarComGestores: vi.fn(),
    buscarLocalizacaoPorId: vi.fn(),
    buscarParaAtualizarLocalizacao: vi.fn(),
    atualizarLocalizacao: vi.fn(),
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
  },
}));

import { app } from '../app';
import { auditoriaModel } from '../models/auditoriaModel';
import { unidadeModel } from '../models/unidadeModel';
import { authService } from '../services/authService';

const tokenHeader = 'Bearer token-teste';
const tipoPadrao = 'UNIDADE' as TipoUnidade;

function autenticarComo(id: number, perfil: string) {
  vi.mocked(authService.usuarioDoToken).mockResolvedValue({
    id,
    nome: `Usuário ${perfil}`,
    email: `${perfil.toLowerCase()}@fsph.se.gov.br`,
    perfil: perfil as 'ADMINISTRADOR',
    perfil_gestor: null,
    tipo_usuario: 'SERVIDOR',
    ativo: true,
  } as Awaited<ReturnType<typeof authService.usuarioDoToken>>);
}

describe('Localização auditada de unidades (/api/unidades/:id/localizacao)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('retorna 200 com localização e versão na leitura para ADMINISTRADOR', async () => {
    autenticarComo(1, 'ADMINISTRADOR');

    vi.mocked(unidadeModel.buscarLocalizacaoPorId).mockResolvedValueOnce({
      id: 1,
      nome: 'SVO' as const,
      tipo: tipoPadrao,
      endereco: 'Rua Frei Luís Canelo de Noronha, 42',
      latitude: -10.9112,
      longitude: -37.0543,
    });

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
    });
    expect(typeof resposta.body.versao).toBe('number');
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

    const estadoAnterior = {
      id: 2,
      nome: 'HEMOSE' as const,
      tipo: tipoPadrao,
      endereco: 'Av. Tancredo Neves, s/n - Capucho, Aracaju - SE',
      latitude: -10.9167,
      longitude: -37.0712,
    };

    const estadoNovo = {
      id: 2,
      nome: 'HEMOSE' as const,
      tipo: tipoPadrao,
      endereco: 'Av. Tancredo Neves, 1200 - Capucho, Aracaju - SE',
      latitude: -10.9175,
      longitude: -37.0721,
    };

    vi.mocked(unidadeModel.buscarLocalizacaoPorId).mockResolvedValueOnce(estadoAnterior);
    vi.mocked(unidadeModel.buscarParaAtualizarLocalizacao).mockResolvedValueOnce(estadoAnterior);
    vi.mocked(unidadeModel.atualizarLocalizacao).mockResolvedValueOnce(estadoNovo);
    vi.mocked(auditoriaModel.registrar).mockResolvedValueOnce(undefined);

    const consultaInicial = await request(app)
      .get('/api/unidades/2/localizacao')
      .set('Authorization', tokenHeader);

    expect(consultaInicial.status).toBe(200);
    const versaoInicial = consultaInicial.body.versao;
    expect(typeof versaoInicial).toBe('number');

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
    });
    expect(resposta.body.versao).not.toBe(versaoInicial);

    expect(auditoriaModel.registrar).toHaveBeenCalledTimes(1);
    const [payloadAuditoria, trxRecebida] = vi.mocked(auditoriaModel.registrar).mock.calls[0];
    expect(trxRecebida).toBeDefined();
    expect(payloadAuditoria).toMatchObject({
      usuario_id: 1,
      modulo: 'UNIDADES',
    });
    expect(String(payloadAuditoria.acao)).toContain('"antes"');
    expect(String(payloadAuditoria.acao)).toContain('"depois"');
    expect(String(payloadAuditoria.acao)).toContain(String(versaoInicial));
  });

  it('permite atualizar apenas o endereço preservando coordenadas existentes', async () => {
    autenticarComo(1, 'ADMINISTRADOR');

    const estadoAnterior = {
      id: 2,
      nome: 'HEMOSE' as const,
      tipo: tipoPadrao,
      endereco: 'Endereço Antigo',
      latitude: -10.9167,
      longitude: -37.0712,
    };

    const estadoNovo = {
      id: 2,
      nome: 'HEMOSE' as const,
      tipo: tipoPadrao,
      endereco: 'Endereço Atualizado',
      latitude: -10.9167,
      longitude: -37.0712,
    };

    vi.mocked(unidadeModel.buscarParaAtualizarLocalizacao).mockResolvedValueOnce(estadoAnterior);
    vi.mocked(unidadeModel.atualizarLocalizacao).mockResolvedValueOnce(estadoNovo);
    vi.mocked(auditoriaModel.registrar).mockResolvedValueOnce(undefined);

    const resposta = await request(app)
      .patch('/api/unidades/2/localizacao')
      .set('Authorization', tokenHeader)
      .send({ endereco: 'Endereço Atualizado' });

    expect(resposta.status).toBe(200);
    expect(unidadeModel.atualizarLocalizacao).toHaveBeenCalledWith(
      2,
      {
        endereco: 'Endereço Atualizado',
        latitude: -10.9167,
        longitude: -37.0712,
      },
      expect.anything()
    );
    expect(auditoriaModel.registrar).toHaveBeenCalledTimes(1);
  });

  it('retorna 404 na atualização quando a unidade não existe', async () => {
    autenticarComo(1, 'ADMINISTRADOR');
    vi.mocked(unidadeModel.buscarParaAtualizarLocalizacao).mockResolvedValueOnce(undefined);

    const resposta = await request(app)
      .patch('/api/unidades/999/localizacao')
      .set('Authorization', tokenHeader)
      .send({ endereco: 'Endereço Novo' });

    expect(resposta.status).toBe(404);
    expect(unidadeModel.atualizarLocalizacao).not.toHaveBeenCalled();
    expect(auditoriaModel.registrar).not.toHaveBeenCalled();
  });

  it.each([
    ['GESTOR_FROTA', 2],
    ['GESTOR_SVO', 3],
    ['SOLICITANTE', 4],
    ['MOTORISTA_FROTA', 5],
    ['MOTORISTA_SVO', 6],
  ])('nega atualização para perfil %s com status 403 sem alterar nem auditar', async (perfil, id) => {
    autenticarComo(id, perfil);

    const resposta = await request(app)
      .patch('/api/unidades/1/localizacao')
      .set('Authorization', tokenHeader)
      .send({
        endereco: 'Rua Nova, 100 - Aracaju - SE',
        latitude: -10.91,
        longitude: -37.07,
      });

    expect(resposta.status).toBe(403);
    expect(unidadeModel.atualizarLocalizacao).not.toHaveBeenCalled();
    expect(auditoriaModel.registrar).not.toHaveBeenCalled();
  });

  it('rejeita coordenada incompleta, fora do intervalo ou endereço inválido antes de tocar o banco', async () => {
    autenticarComo(1, 'ADMINISTRADOR');

    const semLongitude = await request(app)
      .patch('/api/unidades/1/localizacao')
      .set('Authorization', tokenHeader)
      .send({ latitude: -10.91 });
    expect(semLongitude.status).toBe(400);

    const latitudeInvalida = await request(app)
      .patch('/api/unidades/1/localizacao')
      .set('Authorization', tokenHeader)
      .send({ latitude: -95, longitude: -37.07 });
    expect(latitudeInvalida.status).toBe(400);

    const longitudeInvalida = await request(app)
      .patch('/api/unidades/1/localizacao')
      .set('Authorization', tokenHeader)
      .send({ latitude: -10.91, longitude: 190 });
    expect(longitudeInvalida.status).toBe(400);

    const enderecoCurto = await request(app)
      .patch('/api/unidades/1/localizacao')
      .set('Authorization', tokenHeader)
      .send({ endereco: 'ab' });
    expect(enderecoCurto.status).toBe(400);

    expect(unidadeModel.buscarParaAtualizarLocalizacao).not.toHaveBeenCalled();
    expect(unidadeModel.atualizarLocalizacao).not.toHaveBeenCalled();
  });

  it('retorna 409 em conflito de versão concorrente sem aplicar atualização nem auditoria', async () => {
    autenticarComo(1, 'ADMINISTRADOR');

    vi.mocked(unidadeModel.buscarParaAtualizarLocalizacao).mockResolvedValueOnce({
      id: 1,
      nome: 'SVO',
      tipo: tipoPadrao,
      endereco: 'Endereço Atualizado por Outro Admin',
      latitude: -10.92,
      longitude: -37.06,
    });

    const resposta = await request(app)
      .patch('/api/unidades/1/localizacao')
      .set('Authorization', tokenHeader)
      .send({
        endereco: 'Tentativa Desatualizada',
        versao_esperada: 123456,
      });

    expect(resposta.status).toBe(409);
    expect(unidadeModel.atualizarLocalizacao).not.toHaveBeenCalled();
    expect(auditoriaModel.registrar).not.toHaveBeenCalled();
  });

  it('propaga erro e não conclui atualização se registro de auditoria falhar na transação', async () => {
    autenticarComo(1, 'ADMINISTRADOR');

    vi.mocked(unidadeModel.buscarParaAtualizarLocalizacao).mockResolvedValueOnce({
      id: 3,
      nome: 'LACEN',
      tipo: tipoPadrao,
      endereco: 'Rua Campo do Brito, 551',
      latitude: -10.925,
      longitude: -37.058,
    });

    vi.mocked(unidadeModel.atualizarLocalizacao).mockResolvedValueOnce({
      id: 3,
      nome: 'LACEN',
      tipo: tipoPadrao,
      endereco: 'Rua Campo do Brito, 600',
      latitude: -10.926,
      longitude: -37.059,
    });

    vi.mocked(auditoriaModel.registrar).mockRejectedValueOnce(new Error('Falha ao gravar auditoria'));

    const resposta = await request(app)
      .patch('/api/unidades/3/localizacao')
      .set('Authorization', tokenHeader)
      .send({
        endereco: 'Rua Campo do Brito, 600',
        latitude: -10.926,
        longitude: -37.059,
      });

    expect(resposta.status).toBe(500);
    expect(transaction).toHaveBeenCalledTimes(1);
  });
});