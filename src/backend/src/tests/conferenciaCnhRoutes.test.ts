import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { app } from '../app';
import { conferenciaCnhLigada, configConferenciaCnh } from '../config/conferenciaCnh';
import { PERFIS, type Perfil } from '../constants/perfis';
import { authService } from '../services/authService';
import { conferenciaCnhService } from '../services/conferenciaCnhService';

vi.mock('../services/authService', () => ({ authService: { usuarioDoToken: vi.fn() } }));
vi.mock('../models/classesAcessoModel', async () => {
  const { criarClassesAcessoMock } = await import('./helpers/rbacCatalogoTeste.js');
  const { authService: auth } = await import('../services/authService.js');
  return { classesAcessoModel: criarClassesAcessoMock(auth) };
});
vi.mock('../services/conferenciaCnhService', () => ({
  conferenciaCnhService: { listar: vi.fn(), registrar: vi.fn() },
}));

const token = 'Bearer token-teste';
const CHAVE = '7d8f2c1e-3b4a-4c5d-8e6f-1a2b3c4d5e6f';
const VERSAO = 'a'.repeat(43);
const valido = { fonte: 'CNH_DIGITAL_APRESENTADA', resultado: 'CONFERE', data_conferencia: '2026-11-28' };

const autenticarComo = (perfil: Perfil, id = 3) =>
  vi.mocked(authService.usuarioDoToken).mockResolvedValue({ id, perfil } as Awaited<ReturnType<typeof authService.usuarioDoToken>>);

function enviar(corpo: unknown, chave: string | null = CHAVE) {
  const req = request(app).post('/api/motoristas/9/conferencias').set('Authorization', token).set('X-Versao-CNH', VERSAO);
  if (chave !== null) req.set('Idempotency-Key', chave);
  return req.send(corpo as object);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-30T12:00:00Z'));
  autenticarComo(PERFIS.GESTOR_FROTA);
  configConferenciaCnh.ativa = true;
  vi.mocked(conferenciaCnhService.registrar).mockResolvedValue({
    conferencia: { id: 40 } as Awaited<ReturnType<typeof conferenciaCnhService.registrar>>['conferencia'],
    repetida: false,
  });
});

afterEach(() => {
  configConferenciaCnh.ativa = false;
  vi.useRealTimers();
});

describe('flag CONFERENCIA_CNH_ATIVA', () => {
  it('ativa por padrão com kill switch false e validação estrita', () => {
    expect(conferenciaCnhLigada(undefined)).toBe(true);
    expect(conferenciaCnhLigada('')).toBe(true);
    expect(conferenciaCnhLigada('false')).toBe(false);
    expect(conferenciaCnhLigada('true')).toBe(true);
    expect(() => conferenciaCnhLigada('sim')).toThrow('CONFERENCIA_CNH_ATIVA');
  });

  it('desligada responde 404 aos permitidos e 403 aos demais', async () => {
    configConferenciaCnh.ativa = false;
    expect((await request(app).get('/api/motoristas/9/conferencias').set('Authorization', token)).status).toBe(404);
    expect((await enviar(valido)).status).toBe(404);
    autenticarComo(PERFIS.MOTORISTA_FROTA);
    expect((await enviar(valido)).status).toBe(403);
    expect(conferenciaCnhService.registrar).not.toHaveBeenCalled();
  });
});

describe('POST /api/motoristas/:id/conferencias', () => {
  it('201 na primeira gravação e 200 num retry da mesma chave', async () => {
    const primeira = await enviar(valido);
    expect(primeira.status).toBe(201);
    expect(conferenciaCnhService.registrar).toHaveBeenCalledWith(
      9, valido, { id: 3, perfil: PERFIS.GESTOR_FROTA }, VERSAO, CHAVE,
    );

    vi.mocked(conferenciaCnhService.registrar).mockResolvedValueOnce({
      conferencia: { id: 40 } as Awaited<ReturnType<typeof conferenciaCnhService.registrar>>['conferencia'],
      repetida: true,
    });
    expect((await enviar(valido)).status).toBe(200);
  });

  it('exige Idempotency-Key em UUID', async () => {
    for (const chave of [null, 'abc', '123']) {
      const r = await enviar(valido, chave);
      expect(r.status).toBe(400);
      expect(r.body.codigo).toBe('IDEMPOTENCIA_INVALIDA');
    }
  });

  it.each([
    ['modo enviado pelo cliente', { ...valido, modo: 'INTEGRACAO_OFICIAL' }],
    ['autor enviado pelo cliente', { ...valido, autor_id: 1 }],
    ['CPF no corpo', { ...valido, cpf: '12345678900' }],
    ['fonte de integração não ativada', { ...valido, fonte: 'INTEGRACAO_OFICIAL' }],
    ['resultado desconhecido', { ...valido, resultado: 'REGULAR' }],
    ['data futura', { ...valido, data_conferencia: '2026-12-01' }],
    ['data impossível', { ...valido, data_conferencia: '2026-02-30' }],
    ['data antes de 2000', { ...valido, data_conferencia: '1999-12-31' }],
    ['inconclusiva sem justificativa', { ...valido, resultado: 'INCONCLUSIVA' }],
    ['justificativa só com espaços', { ...valido, resultado: 'FONTE_INDISPONIVEL', justificativa: '   ' }],
    ['justificativa com CPF', { ...valido, resultado: 'DIVERGENTE', justificativa: 'CPF 123.456.789-00 diverge' }],
    ['justificativa longa', { ...valido, resultado: 'DIVERGENTE', justificativa: 'x'.repeat(281) }],
  ])('rejeita %s com 400', async (_caso, corpo) => {
    const r = await enviar(corpo);
    expect(r.status).toBe(400);
    expect(conferenciaCnhService.registrar).not.toHaveBeenCalled();
  });

  it('aceita a data de hoje em Brasília e justificativa curta', async () => {
    vi.setSystemTime(new Date('2026-12-01T02:59:00Z')); // 23:59 de 30/11 em Brasília
    const r = await enviar({ ...valido, resultado: 'INCONCLUSIVA', data_conferencia: '2026-11-30', justificativa: ' Foto ilegível ' });
    expect(r.status).toBe(201);
    expect(vi.mocked(conferenciaCnhService.registrar).mock.calls[0]![1]).toMatchObject({ justificativa: 'Foto ilegível' });
  });

  it('não registra a justificativa nem o corpo no log de acesso', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await enviar({ ...valido, resultado: 'DIVERGENTE', justificativa: 'Categoria impressa diferente' });
    expect(JSON.stringify(log.mock.calls)).not.toContain('Categoria impressa');
    expect(JSON.stringify(log.mock.calls)).not.toContain('conferencias');
    log.mockRestore();
  });
});

describe('GET /api/motoristas/:id/conferencias', () => {
  it('repassa o autor autenticado e o id', async () => {
    vi.mocked(conferenciaCnhService.listar).mockResolvedValue({ estado: 'NAO_VERIFICADA' } as Awaited<ReturnType<typeof conferenciaCnhService.listar>>);
    const r = await request(app).get('/api/motoristas/9/conferencias').set('Authorization', token);
    expect(r.status).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(conferenciaCnhService.listar).toHaveBeenCalledWith(9, { id: 3, perfil: PERFIS.GESTOR_FROTA });
  });

  it('id inválido responde 400', async () => {
    expect((await request(app).get('/api/motoristas/abc/conferencias').set('Authorization', token)).status).toBe(400);
  });
});
