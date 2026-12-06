import { beforeEach, describe, expect, it, vi } from 'vitest';
import { multasApi } from './multasApi';
import { documentosApi } from './documentosApi';

describe('multasApi e documentosApi', () => {
  const fetchMock = vi.fn();
  globalThis.fetch = fetchMock;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('multasApi', () => {
    it('deve buscar listagem de multas via GET /api/multas', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => [{ id: 1, valor: 195.23 }],
      });

      const multas = await multasApi.listar();
      expect(multas).toHaveLength(1);
      expect(fetchMock).toHaveBeenCalledWith(
        expect.objectContaining({ href: expect.stringContaining('/api/multas') }),
        expect.objectContaining({ method: 'GET' }),
      );
    });

    it('deve cadastrar uma multa via POST /api/multas', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({ id: 4, valor: 293.47 }),
      });

      const criada = await multasApi.criar({
        veiculo_id: 2,
        id_infracao: '\u00a0000X',
        data_infracao: '2026-11-09T14:00',
        valor: 293.47,
        pontos: 7,
        status_pagamento: 'PENDENTE',
      });

      expect(criada.id).toBe(4);
      expect(JSON.parse(fetchMock.mock.calls[0][1].body).id_infracao).toBe('\u00a0000X');
      expect(fetchMock).toHaveBeenCalledWith(
        expect.objectContaining({ href: expect.stringContaining('/api/multas') }),
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('"valor":293.47'),
        }),
      );
    });

    it('deve enviar o vínculo (origem da evidência) junto com o motorista ao registrar', async () => {
      fetchMock.mockResolvedValueOnce({ ok: true, status: 201, json: async () => ({ id: 5 }) });

      await multasApi.criar({
        veiculo_id: 2,
        motorista_id: 10,
        data_infracao: '2026-11-09T14:00',
        valor: 100,
        pontos: 3,
        status_pagamento: 'PENDENTE',
        vinculo: { origem_evidencia: 'VIAGEM_ADMINISTRATIVA', evidencia_id: 50, motivo: '  ' },
      });

      const corpo = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(corpo.motorista_id).toBe(10);
      expect(corpo.vinculo).toEqual({ origem_evidencia: 'VIAGEM_ADMINISTRATIVA', evidencia_id: 50, motivo: null });
    });

    it('envia a decisão explícita de manter sem motorista', async () => {
      fetchMock.mockResolvedValueOnce({ ok: true, status: 201, json: async () => ({ id: 6 }) });

      await multasApi.criar({
        veiculo_id: 2,
        data_infracao: '2026-11-09T14:00',
        valor: 100,
        pontos: 3,
        status_pagamento: 'PENDENTE',
        vinculo: { origem_evidencia: 'MANUAL', motivo: 'x' },
      });

      const corpo = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(corpo.motorista_id).toBeNull();
      expect(corpo.vinculo).toEqual({ origem_evidencia: 'MANUAL', evidencia_id: null, motivo: 'x' });
    });

    it('deve consultar candidatos via GET /api/multas/candidatos-motorista', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ candidatos: [], avisos: [], decisao_humana_obrigatoria: true }),
      });

      const resposta = await multasApi.candidatosMotorista(2, '2026-11-09T14:00');

      expect(resposta.decisao_humana_obrigatoria).toBe(true);
      const url = fetchMock.mock.calls[0][0].href as string;
      expect(url).toContain('/api/multas/candidatos-motorista');
      expect(url).toContain('veiculo_id=2');
      expect(url).toContain('data_infracao=2026-11-09T14%3A00');
      expect(fetchMock.mock.calls[0][1].method).toBe('GET');
    });

    it('deve decidir o vínculo via PUT com a versão vista e o motivo normalizado', async () => {
      fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ id: 5, versao_vinculo: 3 }) });

      await multasApi.decidirVinculo(5, {
        motorista_id: null,
        versao_vinculo: 2,
        origem_evidencia: 'MANUAL',
        motivo: '  Vínculo indevido  ',
      });

      expect(fetchMock.mock.calls[0][0].href).toContain('/api/multas/5/vinculo-motorista');
      expect(fetchMock.mock.calls[0][1].method).toBe('PUT');
      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
        motorista_id: null,
        versao_vinculo: 2,
        origem_evidencia: 'MANUAL',
        evidencia_id: null,
        motivo: 'Vínculo indevido',
      });
    });

    it('deve buscar o histórico via GET /api/multas/:id/historico-vinculo', async () => {
      fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => [] });

      await multasApi.historicoVinculo(5);

      expect(fetchMock.mock.calls[0][0].href).toContain('/api/multas/5/historico-vinculo');
    });
  });

  describe('documentosApi', () => {
    it('deve buscar vencimentos de documentos via GET /api/documentos/vencimentos', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ itens: [{ id: 1, status_vencimento: 'PROXIMO_VENCIMENTO' }], resumo: {}, pagina: 1, limite: 200, total_filtrado: 1 }),
      });

      const docs = await documentosApi.listarVencimentos();
      expect(docs.itens).toHaveLength(1);
      expect(docs.itens[0].status_vencimento).toBe('PROXIMO_VENCIMENTO');
    });

    it('envia situação, página e limite na query (SCRUM-403)', async () => {
      fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ itens: [] }) });

      await documentosApi.listarVencimentos({ situacao: 'ALERTAS', pagina: 2, limite: 50 });
      expect(String(fetchMock.mock.calls.at(-1)?.[0])).toContain('/documentos/vencimentos?situacao=ALERTAS&pagina=2&limite=50');
    });
  });
});
