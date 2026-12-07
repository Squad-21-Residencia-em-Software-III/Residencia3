import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

// Os serviços são simulados; o veículo consultado pelo controle de frota também.
const { frota } = vi.hoisted(() => ({ frota: { tipo: 'ADMINISTRATIVA' } }));
vi.mock('../config/database', () => ({ db: () => ({ where: () => ({ first: async () => ({ veiculo_id: 1, tipo_frota: frota.tipo }) }) }) }));

import { PERFIS, type Perfil } from '../constants/perfis';
import { contemDocumentoPessoal } from '../constants/conferenciaMulta';

vi.mock('../services/authService', () => ({
  authService: { usuarioDoToken: vi.fn() },
}));
vi.mock('../models/classesAcessoModel', async () => {
  const { criarClassesAcessoMock } = await import('./helpers/rbacCatalogoTeste.js');
  const { authService: auth } = await import('../services/authService.js');
  return { classesAcessoModel: criarClassesAcessoMock(auth) };
});

vi.mock('../services/multaService', () => ({
  multaService: {
    listar: vi.fn(),
    resumo: vi.fn(),
    fontesConferencia: vi.fn(),
    listarConferencias: vi.fn(),
    registrarConferencia: vi.fn(),
  },
}));

import { app } from '../app';
import { AppError } from '../errors/AppError';
import { authService } from '../services/authService';
import { multaService } from '../services/multaService';

const autenticarComo = (perfil: Perfil, id = 1) =>
  vi.mocked(authService.usuarioDoToken).mockResolvedValue({
    id,
    perfil,
  } as Awaited<ReturnType<typeof authService.usuarioDoToken>>);

const token = 'Bearer token-teste';

const conferencia = {
  chave_idempotencia: '5eb9596c-a09d-4ea2-89d2-6983a65e81bd',
  fonte: 'ORGAO_AUTUADOR',
  resultado: 'CORRESPONDENTE',
  situacao_fonte: 'EM_ABERTO',
  consultado_em: '2026-11-20T10:00',
  referencia: 'Protocolo 2026/77',
  versao_identificacao: 1,
};

describe('Acompanhamento e conferência de multas (/api/multas)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    frota.tipo = 'ADMINISTRATIVA';
    autenticarComo(PERFIS.GESTOR_FROTA);
  });

  describe('GET /api/multas com filtros', () => {
    it('repassa filtros válidos e ignora parâmetros vazios', async () => {
      vi.mocked(multaService.listar).mockResolvedValueOnce([]);

      const resposta = await request(app)
        .get('/api/multas')
        .query({ situacao_vencimento: 'VENCE_HOJE', origem_verificacao: '', de: '2026-11-01', ate: '2026-11-30', ordenar: 'vencimento_asc' })
        .set('Authorization', token);

      expect(resposta.status).toBe(200);
      expect(multaService.listar).toHaveBeenCalledWith(1, PERFIS.GESTOR_FROTA, {
        situacao_vencimento: 'VENCE_HOJE',
        de: '2026-11-01',
        ate: '2026-11-30',
        ordenar: 'vencimento_asc',
      });
    });

    it.each(['codigo_asc', 'condutor_desc', 'descricao_asc', 'pontos_desc', 'status_asc', 'verificacao_desc', 'infracao_desc'])(
      'aceita a ordenação por coluna %s',
      async (ordenar) => {
        vi.mocked(multaService.listar).mockResolvedValueOnce([]);
        const resposta = await request(app).get('/api/multas').query({ ordenar }).set('Authorization', token);
        expect(resposta.status).toBe(200);
        expect(multaService.listar).toHaveBeenCalledWith(1, PERFIS.GESTOR_FROTA, { ordenar });
      },
    );

    it.each([
      [{ situacao_vencimento: 'ATRASADA' }, 'situacao_vencimento'],
      [{ situacao_verificacao: 'PAGA' }, 'situacao_verificacao'],
      [{ de: '2026-02-30' }, 'de'],
      [{ de: '2026-11-30', ate: '2026-11-01' }, 'ate'],
      [{ ordenar: 'placa' }, 'ordenar'],
      [{ ordenar: 'm.id' }, 'ordenar'],
      [{ ordenar: 'pontos_up' }, 'ordenar'],
      [{ ordenar: 'vencimento_desc' }, 'ordenar'],
      [{ pagina: '0' }, 'pagina'],
    ])('rejeita filtro inválido %j', async (query, campo) => {
      const resposta = await request(app).get('/api/multas').query(query).set('Authorization', token);

      expect(resposta.status).toBe(400);
      if (campo) expect(resposta.body.detalhes[0].campo).toBe(campo);
      expect(multaService.listar).not.toHaveBeenCalled();
    });

    it('resume com os mesmos filtros e mantém o Gestor SVO sem acesso', async () => {
      vi.mocked(multaService.resumo).mockResolvedValueOnce({ total: 3, total_filtrado: 1 } as never);

      const resposta = await request(app)
        .get('/api/multas/resumo')
        .query({ situacao_verificacao: 'INCONCLUSIVA' })
        .set('Authorization', token);
      expect(resposta.status).toBe(200);
      expect(multaService.resumo).toHaveBeenCalledWith(1, PERFIS.GESTOR_FROTA, { situacao_verificacao: 'INCONCLUSIVA' });

      autenticarComo(PERFIS.GESTOR_SVO);
      expect((await request(app).get('/api/multas/resumo').set('Authorization', token)).status).toBe(403);
    });
  });

  it('rejeita documentos com separadores sem confundi-los com protocolo longo', async () => {
    expect(contemDocumentoPessoal('123 456 789 01')).toBe(true);
    expect(contemDocumentoPessoal('CNH: 01 234 567 890')).toBe(true);
    expect(contemDocumentoPessoal('Protocolo 2026/000123456789')).toBe(false);
  });

  describe('GET /api/multas/conferencias/fontes', () => {
    it('lista o inventário de fontes para os perfis autorizados', async () => {
      vi.mocked(multaService.fontesConferencia).mockReturnValueOnce([]);
      const resposta = await request(app).get('/api/multas/conferencias/fontes').set('Authorization', token);
      expect(resposta.status).toBe(200);

      autenticarComo(PERFIS.MOTORISTA_FROTA);
      expect((await request(app).get('/api/multas/conferencias/fontes').set('Authorization', token)).status).toBe(403);
    });
  });

  describe('POST /api/multas/:id/conferencias', () => {
    it('registra a conferência manual e devolve 201', async () => {
      vi.mocked(multaService.registrarConferencia).mockResolvedValueOnce({ conferencia: { id: 3 }, verificacao: {} } as never);

      const resposta = await request(app)
        .post('/api/multas/7/conferencias')
        .set('Authorization', token)
        .send(conferencia);

      expect(resposta.status).toBe(201);
      expect(multaService.registrarConferencia).toHaveBeenCalledWith(
        7,
        { ...conferencia, fonte: 'ORGAO_AUTUADOR' },
        1,
        PERFIS.GESTOR_FROTA
      );
    });

    it.each([
      ['situação ausente com registro localizado', { situacao_fonte: undefined }, 'situacao_fonte'],
      ['situação sem registro localizado', { resultado: 'SEM_CORRESPONDENCIA' }, 'situacao_fonte'],
      ['divergência sem descrição', { resultado: 'DIVERGENTE' }, 'observacao'],
      ['integração não habilitada', { fonte: 'SENATRAN_SERPRO' }, 'fonte'],
      ['CPF na referência', { referencia: 'Consulta 123.456.789-01' }, 'referencia'],
      ['Renavam na observação', { resultado: 'DIVERGENTE', observacao: 'Renavam 01234567890' }, 'observacao'],
      ['data sem hora', { consultado_em: '2026-11-20' }, 'consultado_em'],
      ['versão ausente', { versao_identificacao: undefined }, 'versao_identificacao'],
      ['alteração do pagamento interno', { status_pagamento: 'PAGO' }, ''],
    ])('rejeita %s', async (_caso, ajuste, campo) => {
      const resposta = await request(app)
        .post('/api/multas/7/conferencias')
        .set('Authorization', token)
        .send({ ...conferencia, ...ajuste });

      expect(resposta.status).toBe(400);
      if (campo) expect(resposta.body.detalhes.map((d: { campo: string }) => d.campo)).toContain(campo);
      expect(multaService.registrarConferencia).not.toHaveBeenCalled();
    });

    it('aceita fonte indisponível sem situação e mantém o resultado distinto', async () => {
      vi.mocked(multaService.registrarConferencia).mockResolvedValueOnce({ conferencia: {}, verificacao: {} } as never);
      const resposta = await request(app)
        .post('/api/multas/7/conferencias')
        .set('Authorization', token)
        .send({ ...conferencia, resultado: 'FONTE_INDISPONIVEL', situacao_fonte: null, referencia: '' });

      expect(resposta.status).toBe(201);
      expect(vi.mocked(multaService.registrarConferencia).mock.calls[0][1]).toMatchObject({
        resultado: 'FONTE_INDISPONIVEL',
        situacao_fonte: null,
        referencia: null,
      });
    });

    it('bloqueia o gestor de frota em multa de veículo SVO antes do serviço', async () => {
      frota.tipo = 'SVO';
      const resposta = await request(app)
        .post('/api/multas/7/conferencias')
        .set('Authorization', token)
        .send(conferencia);

      expect(resposta.status).toBe(403);
      expect(multaService.registrarConferencia).not.toHaveBeenCalled();
    });

    it('rejeita ID inválido e perfis sem acesso', async () => {
      expect((await request(app).post('/api/multas/0/conferencias').set('Authorization', token).send(conferencia)).status)
        .toBe(400);
      autenticarComo(PERFIS.GESTOR_SVO);
      expect((await request(app).post('/api/multas/7/conferencias').set('Authorization', token).send(conferencia)).status)
        .toBe(403);
      expect(multaService.registrarConferencia).not.toHaveBeenCalled();
    });

    it('devolve o conflito de identificação desatualizada', async () => {
      vi.mocked(multaService.registrarConferencia).mockRejectedValueOnce(
        new AppError('A identificação da multa foi alterada.', 409, 'IDENTIFICACAO_DESATUALIZADA')
      );
      const resposta = await request(app)
        .post('/api/multas/7/conferencias')
        .set('Authorization', token)
        .send(conferencia);

      expect(resposta.status).toBe(409);
      expect(resposta.body.codigo).toBe('IDENTIFICACAO_DESATUALIZADA');
    });
  });

  describe('GET /api/multas/:id/conferencias', () => {
    it('lista o histórico para o administrador', async () => {
      autenticarComo(PERFIS.ADMINISTRADOR, 5);
      vi.mocked(multaService.listarConferencias).mockResolvedValueOnce([]);

      const resposta = await request(app).get('/api/multas/7/conferencias').set('Authorization', token);

      expect(resposta.status).toBe(200);
      expect(multaService.listarConferencias).toHaveBeenCalledWith(7, 5, PERFIS.ADMINISTRADOR);
    });
  });
});
