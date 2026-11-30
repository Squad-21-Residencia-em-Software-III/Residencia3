import { describe, expect, it } from 'vitest';
import type { Knex } from 'knex';
import {
  contextoAgendaRoteiroSvo,
  filtrarRoteiroParaIntegrante,
  validarAtualizacaoRoteiroSvo,
  validarRoteiroSvo,
} from '../services/roteiroSvoService';

const sede = {
  endereco: 'Sede SVO - Aracaju',
  coordenadas: { latitude: -10.9098, longitude: -37.0931 },
};

describe('Roteiro compartilhado SVO (SCRUM-283)', () => {
  it('aceita roteiro compartilhado com coleta antes da entrega e rejeita entrega antes da coleta', () => {
    const valido = validarRoteiroSvo({
      origem: sede,
      etapas: [
        { ordemId: 10, tipo: 'COLETA', endereco: 'Hospital A', coordenadas: null },
        { ordemId: 11, tipo: 'COLETA', endereco: 'Hospital B', coordenadas: null },
        { ordemId: 10, tipo: 'ENTREGA', endereco: 'Sede SVO', coordenadas: null },
        { ordemId: 11, tipo: 'ENTREGA', endereco: 'IML', coordenadas: null },
      ],
      destinoFinal: sede,
    });
    expect(valido.etapas).toHaveLength(4);

    expect(() =>
      validarRoteiroSvo({
        origem: sede,
        etapas: [
          { ordemId: 10, tipo: 'ENTREGA', endereco: 'Sede SVO', coordenadas: null },
          { ordemId: 10, tipo: 'COLETA', endereco: 'Hospital A', coordenadas: null },
        ],
        destinoFinal: sede,
      })
    ).toThrow(/não pode ocorrer antes da coleta/);
  });

  it('bloqueia atualização com versão desatualizada ou alteração de etapa já realizada', () => {
    const vigente = {
      versao: 2,
      etapas: [
        { id: 1, ordemId: 10, tipo: 'COLETA' as const, endereco: 'Hospital A', coordenadas: null, realizadaEm: '2026-11-29T01:00:00Z' },
        { id: 2, ordemId: 10, tipo: 'ENTREGA' as const, endereco: 'Sede SVO', coordenadas: null, realizadaEm: null },
      ],
    };

    expect(() =>
      validarAtualizacaoRoteiroSvo(
        {
          versao: 1,
          justificativa: 'Reordenação',
          roteiro: { origem: sede, etapas: vigente.etapas.map(({ realizadaEm: _r, ...e }) => e), destinoFinal: sede },
        },
        vigente
      )
    ).toThrow(/versão do roteiro SVO foi alterada/);

    expect(() =>
      validarAtualizacaoRoteiroSvo(
        {
          versao: 2,
          justificativa: 'Tentativa de mover etapa realizada',
          roteiro: {
            origem: sede,
            etapas: [
              { id: 1, ordemId: 10, tipo: 'COLETA', endereco: 'Outro Hospital', coordenadas: null },
              { id: 2, ordemId: 10, tipo: 'ENTREGA', endereco: 'Sede SVO', coordenadas: null },
            ],
            destinoFinal: sede,
          },
        },
        vigente
      )
    ).toThrow(/Etapa SVO já realizada/);
  });

  it('filtra estritamente as etapas para que integrante SVO veja apenas ordens da própria designação', () => {
    const filtrado = filtrarRoteiroParaIntegrante(
      {
        origem: sede,
        etapas: [
          { ordemId: 10, tipo: 'COLETA', endereco: 'Local A', coordenadas: null },
          { ordemId: 11, tipo: 'COLETA', endereco: 'Local B', coordenadas: null },
          { ordemId: 10, tipo: 'ENTREGA', endereco: 'Sede SVO', coordenadas: null },
          { ordemId: 11, tipo: 'ENTREGA', endereco: 'Sede SVO', coordenadas: null },
        ],
        destinoFinal: sede,
      },
      new Set([10])
    );

    expect(filtrado.etapas.map((e) => e.ordemId)).toEqual([10, 10]);
  });

  it('impede incluir ordem futura fora do período em execução em deslocamento EM_CURSO', async () => {
    const agora = Date.now();
    const fimEmCurso = new Date(agora + 60 * 60_000).toISOString();

    const criarTrx = (fimPrevisto: string | null) => {
      const trx = ((tabela: string) => {
        if (tabela === 'deslocamentos_svo') {
          const q = {
            where: () => q,
            forUpdate: () => q,
            forShare: () => q,
            first: async () => ({
              id: 7,
              veiculo_id: 2,
              motorista_id: 3,
              status: 'EM_CURSO',
              versao_roteiro_saida: 1,
            }),
          };
          return q;
        }
        if (tabela === 'deslocamentos_svo_ordens as v') {
          const q = {
            join: () => q,
            where: () => q,
            modify: () => q,
            first: async () => ({ fim_previsto: fimPrevisto }),
          };
          return q;
        }
        return {
          where: () => ({ pluck: async () => [10] }),
        };
      }) as unknown as Knex.Transaction;
      (trx as unknown as { raw: (sql: string) => string }).raw = (sql: string) => sql;
      return trx;
    };

    // Ordem que cabe no período em execução é aceita
    const aceita = await contextoAgendaRoteiroSvo(criarTrx(fimEmCurso), 7, 2, 3, {
      inicio: new Date(agora + 15 * 60_000),
      fim: new Date(agora + 45 * 60_000),
    });
    expect(aceita).toEqual([10]);

    // Ordem marcada para a semana que vem é rejeitada com 409
    await expect(
      contextoAgendaRoteiroSvo(criarTrx(fimEmCurso), 7, 2, 3, {
        inicio: new Date(agora + 7 * 24 * 60 * 60_000),
        fim: new Date(agora + 7 * 24 * 60 * 60_000 + 60 * 60_000),
      })
    ).rejects.toMatchObject({ statusCode: 409 });

    // Deslocamento em curso já expirado também recusa novas ordens
    await expect(
      contextoAgendaRoteiroSvo(criarTrx(new Date(agora - 10 * 60_000).toISOString()), 7, 2, 3, {
        inicio: new Date(agora + 15 * 60_000),
        fim: new Date(agora + 45 * 60_000),
      })
    ).rejects.toMatchObject({ statusCode: 409 });
  });
});
