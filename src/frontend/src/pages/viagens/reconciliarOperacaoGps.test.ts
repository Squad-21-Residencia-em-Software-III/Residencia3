import { beforeEach, describe, expect, it, vi } from 'vitest';
import { marcoGpsApi } from '../../services/api/marcoGpsApi';
import { viagensApi } from '../../services/api/viagensApi';
import type { Viagem } from '../../types/viagem';
import { reconciliarOperacaoGps } from './reconciliarOperacaoGps';
import type { ContextoReconciliacaoOperacao } from './useMarcoGps';

vi.mock('../../services/api/marcoGpsApi', () => ({ marcoGpsApi: { consultarPolitica: vi.fn() } }));
vi.mock('../../services/api/viagensApi', () => ({ viagensApi: { listar: vi.fn() } }));

const viagem: Viagem = {
  id: 312,
  tipo_operacao: 'SVO',
  solicitacao_id: 51,
  origem: null,
  destino: 'Coleta A',
  finalidade: null,
  solicitante_nome: null,
  veiculo_id: 3,
  veiculo_placa: 'SVO1A22',
  veiculo_modelo: 'Fiorino',
  motorista_id: 4,
  motorista_nome: 'Motorista',
  km_inicial: 12000,
  status: 'EM_ANDAMENTO',
};

const contexto = (etapa: ContextoReconciliacaoOperacao['etapa']): ContextoReconciliacaoOperacao => ({
  operacao: 'SVO',
  registroId: viagem.id,
  etapa,
  versao: 2,
  deslocamentoId: 80,
});

describe('reconciliarOperacaoGps', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(viagensApi.listar).mockResolvedValue([viagem]);
    vi.mocked(marcoGpsApi.consultarPolitica).mockResolvedValue({
      versao: 3,
      gpsObrigatorio: true,
      deslocamentoId: 80,
      saidaFisicaRegistrada: true,
      ordemReferenciaFinal: null,
    });
  });

  it.each([
    ['SAIDA concluída', 'SAIDA', 'EM_ANDAMENTO', 'CONCLUIDO'],
    ['CHEGADA concluída', 'CHEGADA', 'NO_LOCAL', 'CONCLUIDO'],
    ['ENTREGA concluída', 'ENTREGA', 'CONCLUIDA', 'CONCLUIDO'],
    ['SAIDA pendente', 'SAIDA', 'AGENDADA', 'PENDENTE'],
    ['CHEGADA pendente', 'CHEGADA', 'EM_ANDAMENTO', 'PENDENTE'],
    ['ENTREGA pendente', 'ENTREGA', 'NO_LOCAL', 'PENDENTE'],
    ['cancelada', 'FINAL', 'CANCELADA', 'OBSOLETO'],
  ] as const)(
    'usa o estado canônico para %s, mesmo com a política GPS na versão atual',
    async (_nome, etapa, status, esperado) => {
      vi.mocked(viagensApi.listar).mockResolvedValue([{ ...viagem, status }]);

      const resultado = await reconciliarOperacaoGps(
        viagem,
        contexto(etapa),
        new AbortController().signal,
      );

      expect(resultado.status).toBe(esperado);
      expect(resultado).toMatchObject({
        operacao: 'SVO',
        registroId: 312,
        etapa,
        versao: 3,
        deslocamentoId: 80,
      });
      expect(marcoGpsApi.consultarPolitica).toHaveBeenCalledWith(
        'SVO',
        312,
        expect.any(AbortSignal),
      );
    },
  );

  it('encerra o contexto pendente quando a alocação ou o deslocamento canônico mudou', async () => {
    vi.mocked(marcoGpsApi.consultarPolitica).mockResolvedValueOnce({
      versao: 3,
      gpsObrigatorio: true,
      deslocamentoId: 81,
      saidaFisicaRegistrada: true,
      ordemReferenciaFinal: null,
    });
    const resultado = await reconciliarOperacaoGps(
      viagem,
      contexto('CHEGADA'),
      new AbortController().signal,
    );
    expect(resultado.status).toBe('OBSOLETO');

    vi.mocked(marcoGpsApi.consultarPolitica).mockResolvedValueOnce({
      versao: 3,
      gpsObrigatorio: true,
      deslocamentoId: 80,
      saidaFisicaRegistrada: true,
      ordemReferenciaFinal: null,
    });
    vi.mocked(viagensApi.listar).mockResolvedValueOnce([{ ...viagem, motorista_id: 9 }]);
    const realocada = await reconciliarOperacaoGps(
      viagem,
      contexto('CHEGADA'),
      new AbortController().signal,
    );
    expect(realocada.status).toBe('OBSOLETO');
  });
});
