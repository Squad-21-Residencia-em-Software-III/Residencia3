import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

import { PERFIS, type Perfil } from '../constants/perfis';

vi.mock('../config/database', () => ({ db: { transaction: (executar: (trx: object) => unknown) => executar({}) } }));
vi.mock('../models/classesAcessoModel', () => ({
  classesAcessoModel: {
    buscarAtor: async (id: number) => ({ id, ativo: true, estadoClasse: 'ATIVO', codigoLegado: null, perfilAcessoId: id }),
    buscarConcessoes: async () => {
      const { perfil } = await authService.usuarioDoToken('token-teste');
      const operacoes = perfil === 'ADMINISTRADOR' ? ['ADM', 'SVO'] : perfil === 'GESTOR_FROTA' ? ['ADM'] : [];
      return operacoes.map((operacao) => ({ codigo: 'documentos.consultar_vencimentos', operacao, alcance: 'OPERACAO' }));
    },
  },
}));

vi.mock('../services/authService', () => ({
  authService: {
    usuarioDoToken: vi.fn(),
  },
}));

vi.mock('../models/documentoModel', async (importOriginal) => {
  const original = await importOriginal<typeof import('../models/documentoModel')>();
  return { ...original, documentoModel: { listarVencimentos: vi.fn() } };
});

import { app } from '../app';
import { authService } from '../services/authService';
import { documentoModel, type PaginaVencimentos } from '../models/documentoModel';

const autenticarComo = (perfil: Perfil, id = 1) =>
  vi.mocked(authService.usuarioDoToken).mockResolvedValue({
    id,
    perfil,
  } as Awaited<ReturnType<typeof authService.usuarioDoToken>>);

const zerado = { VENCIDO: 0, PROXIMO_VENCIMENTO: 0, VALIDO: 0, REVISAO_CADASTRAL: 0 };

const pagina: PaginaVencimentos = {
  itens: [
    {
      id: 'MOTORISTA-2',
      documento_id: 2,
      origem: 'MOTORISTA',
      referencia_id: 2,
      identificacao: '•••••••1234',
      tipo_documento: 'CNH',
      data_vencimento: '2026-11-20',
      dias_para_vencimento: 12,
      status_vencimento: 'PROXIMO_VENCIMENTO',
    },
    {
      id: 'VEICULO-1',
      documento_id: 1,
      origem: 'VEICULO',
      referencia_id: 1,
      identificacao: 'ABC1D23',
      tipo_documento: 'CRLV',
      data_vencimento: '2026-10-01',
      dias_para_vencimento: -38,
      status_vencimento: 'VENCIDO',
    },
  ],
  resumo: {
    total: 250,
    por_status: { VENCIDO: 120, PROXIMO_VENCIMENTO: 90, VALIDO: 30, REVISAO_CADASTRAL: 10 },
    cnh: { ...zerado, PROXIMO_VENCIMENTO: 90 },
  },
  pagina: 1,
  limite: 200,
  total_filtrado: 250,
};

describe('Rotas de Documentos (/api/documentos)', () => {
  const token = 'Bearer token-teste';

  beforeEach(() => {
    vi.clearAllMocks();
    autenticarComo(PERFIS.GESTOR_FROTA);
    vi.mocked(documentoModel.listarVencimentos).mockResolvedValue(pagina);
  });

  describe('GET /api/documentos/vencimentos', () => {
    it('devolve a página e o resumo completo do escopo, mesmo acima do limite da página', async () => {
      const resposta = await request(app).get('/api/documentos/vencimentos').set('Authorization', token);

      expect(resposta.status).toBe(200);
      expect(resposta.headers['cache-control']).toBe('no-store');
      expect(resposta.body.itens).toHaveLength(2);
      expect(resposta.body.resumo.total).toBe(250);
      expect(resposta.body.resumo.por_status.VENCIDO).toBe(120);
      expect(resposta.body.total_filtrado).toBe(250);
    });

    it.each([
      [PERFIS.ADMINISTRADOR, ['ADMINISTRATIVA', 'SVO']],
      [PERFIS.GESTOR_FROTA, ['ADMINISTRATIVA']],
    ])('%s consulta só as frotas do próprio perfil', async (perfil, frotas) => {
      autenticarComo(perfil);

      await request(app).get('/api/documentos/vencimentos').set('Authorization', token);

      expect(documentoModel.listarVencimentos).toHaveBeenCalledWith(
        expect.objectContaining({ frotas, hoje: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) }), expect.any(Object)
      );
    });

    it('ignora escopo enviado pelo cliente', async () => {
      const resposta = await request(app)
        .get('/api/documentos/vencimentos?frotas=SVO,ADMINISTRATIVA&perfil=ADMINISTRADOR')
        .set('Authorization', token);

      expect(resposta.status).toBe(200);
      expect(documentoModel.listarVencimentos).toHaveBeenCalledWith(expect.objectContaining({ frotas: ['ADMINISTRATIVA'] }), expect.any(Object));
    });

    it('repassa situação, página e limite validados', async () => {
      const resposta = await request(app)
        .get('/api/documentos/vencimentos?situacao=ALERTAS&pagina=2&limite=50')
        .set('Authorization', token);

      expect(resposta.status).toBe(200);
      expect(documentoModel.listarVencimentos).toHaveBeenCalledWith(
        expect.objectContaining({ situacao: 'ALERTAS', pagina: 2, limite: 50 }), expect.any(Object)
      );
    });

    it.each([
      ['situacao=QUALQUER'],
      ['pagina=0'],
      ['limite=201'],
      ['limite=abc'],
    ])('rejeita parâmetro inválido (%s) com 400', async (query) => {
      const resposta = await request(app).get(`/api/documentos/vencimentos?${query}`).set('Authorization', token);

      expect(resposta.status).toBe(400);
      expect(documentoModel.listarVencimentos).not.toHaveBeenCalled();
    });

    it.each([PERFIS.SOLICITANTE, PERFIS.GESTOR_SVO, PERFIS.MOTORISTA_FROTA])('deve retornar 403 para %s', async (perfil) => {
      autenticarComo(perfil);

      const resposta = await request(app).get('/api/documentos/vencimentos').set('Authorization', token);

      expect(resposta.status).toBe(403);
      expect(documentoModel.listarVencimentos).not.toHaveBeenCalled();
    });
  });
});
