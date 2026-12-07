import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PERFIS } from '../constants/perfis';

vi.mock('../models/classesAcessoModel', async () => {
  const { criarClassesAcessoMockPorMapa } = await import('./helpers/rbacCatalogoTeste.js');
  return {
    classesAcessoModel: criarClassesAcessoMockPorMapa({
      99: 'ADMINISTRADOR',
    }),
  };
});

type LinhaTabela = Record<string, any>;

const estado = {
  veiculos: [] as LinhaTabela[],
  viagens_frota: [] as LinhaTabela[],
  ordens_svo: [] as LinhaTabela[],
  deslocamentos_svo: [] as LinhaTabela[],
  deslocamentos_svo_ordens: [] as LinhaTabela[],
  ordens_svo_integrantes: [] as LinhaTabela[],
  fornecedores: [] as LinhaTabela[],
  travaAgendaChamada: 0,
  auditorias: [] as LinhaTabela[],
};

function obterTabela(tabela: string): LinhaTabela[] {
  const chaveBase = tabela.split(' as ')[0];
  const lista = (estado as Record<string, unknown>)[chaveBase];
  return Array.isArray(lista) ? lista : [];
}

function resolverCampo(linha: LinhaTabela, campo: string): unknown {
  if (campo in linha) return linha[campo];
  const semPrefixo = campo.includes('.') ? campo.split('.')[1] : campo;
  return linha[semPrefixo];
}

function aplicarFiltros(linhas: LinhaTabela[], condicoes: Array<(r: LinhaTabela) => boolean>) {
  return linhas.filter((r) => condicoes.every((fn) => fn(r)));
}

function criarQuery(tabela: string) {
  const condicoes: Array<(r: LinhaTabela) => boolean> = [];
  let colsSelecionadas: string[] | null = null;
  let ordemColuna: string | null = null;
  let ordemDirecao: 'asc' | 'desc' = 'asc';
  let distinctAtivo = false;
  let joinDeslocamentosOrdens = false;
  let joinDeslocamentosEmCurso = false;
  let joinOrdensAtivas = false;

  const builder: any = {
    forUpdate: () => builder,
    select: (...args: any[]) => {
      if (args.length > 0 && typeof args[0] !== 'string') {
        colsSelecionadas = args.flat().filter((c) => typeof c === 'string');
      } else if (args.length > 0) {
        colsSelecionadas = args.filter((c) => typeof c === 'string');
      }
      return builder;
    },
    distinct: (...args: any[]) => {
      distinctAtivo = true;
      if (args.length) colsSelecionadas = args.filter((c) => typeof c === 'string');
      return builder;
    },
    orderBy: (col: string, dir: 'asc' | 'desc' = 'asc') => {
      ordemColuna = col.includes('.') ? col.split('.')[1] : col;
      ordemDirecao = dir;
      return builder;
    },
    where: (arg1: any, arg2?: any) => {
      if (typeof arg1 === 'function') {
        condicoes.push((r) => Boolean(arg1(r)));
      } else if (typeof arg1 === 'string') {
        condicoes.push((r) => resolverCampo(r, arg1) === arg2);
      } else if (arg1 && typeof arg1 === 'object') {
        for (const [k, v] of Object.entries(arg1)) {
          condicoes.push((r) => resolverCampo(r, k) === v);
        }
      }
      return builder;
    },
    whereIn: (campo: string, valores: any[]) => {
      condicoes.push((r) => valores.includes(resolverCampo(r, campo)));
      return builder;
    },
    whereNull: (campo: string) => {
      condicoes.push((r) => {
        const val = resolverCampo(r, campo);
        return val === null || val === undefined;
      });
      return builder;
    },
    join: (alvo: string) => {
      if (alvo.includes('ordens_svo')) joinOrdensAtivas = true;
      return builder;
    },
    leftJoin: (alvo: string) => {
      if (alvo.includes('deslocamentos_svo_ordens')) joinDeslocamentosOrdens = true;
      if (alvo.includes('deslocamentos_svo as desc')) joinDeslocamentosEmCurso = true;
      return builder;
    },
    update: (valores: Record<string, any>) => {
      const base = obterTabela(tabela);
      const alvos = aplicarFiltros(base, condicoes);
      for (const row of alvos) {
        Object.assign(row, valores);
      }
      const promessa = Promise.resolve(alvos.length);
      return Object.assign(promessa, {
        returning: async () => alvos.map((r) => ({ ...r })),
      });
    },
    insert: (dados: any) => {
      const base = obterTabela(tabela);
      const lista = Array.isArray(dados) ? dados : [dados];
      const inseridos = lista.map((item, idx) => ({
        id: (base[base.length - 1]?.id ?? 0) + idx + 1,
        ...item,
      }));
      base.push(...inseridos);
      const promessa = Promise.resolve(inseridos.length);
      return Object.assign(promessa, {
        returning: async () => inseridos.map((r) => ({ ...r })),
      });
    },
    first: async (...cols: string[]) => {
      const rows = await builder.select(...cols);
      return rows[0];
    },
    then: async (resolve: any, reject?: any) => {
      try {
        let rows = obterTabela(tabela).map((r) => ({ ...r }));

        if (tabela.startsWith('ordens_svo_integrantes') && joinOrdensAtivas) {
          rows = rows.flatMap((d) => {
            const ordem = estado.ordens_svo.find((o) => o.id === d.ordem_id);
            if (!ordem) return [];
            const vinculo = joinDeslocamentosOrdens
              ? estado.deslocamentos_svo_ordens.find((v) => v.ordem_svo_id === ordem.id)
              : null;
            const desc =
              joinDeslocamentosEmCurso && vinculo
                ? estado.deslocamentos_svo.find(
                    (ds) => ds.id === vinculo.deslocamento_svo_id && ds.status === 'EM_CURSO'
                  )
                : null;
            return [
              {
                ...d,
                veiculo_id: ordem.veiculo_id,
                status: ordem.status,
                inicio_previsto: ordem.inicio_previsto,
                fim_previsto: ordem.fim_previsto,
                deslocamento_em_curso: Boolean(desc),
              },
            ];
          });
        }

        let filtradas = aplicarFiltros(rows, condicoes);
        if (ordemColuna) {
          filtradas.sort((a, b) => {
            const av = a[ordemColuna!];
            const bv = b[ordemColuna!];
            if (av === bv) return 0;
            return ordemDirecao === 'asc' ? (av > bv ? 1 : -1) : av < bv ? 1 : -1;
          });
        }

        if (distinctAtivo && colsSelecionadas?.length) {
          const vistos = new Set();
          filtradas = filtradas.filter((r) => {
            const chave = colsSelecionadas!
              .map((c) => resolverCampo(r, c))
              .join('|');
            if (vistos.has(chave)) return false;
            vistos.add(chave);
            return true;
          });
        }

        if (colsSelecionadas?.length) {
          filtradas = filtradas.map((r) => {
            const obj: Record<string, any> = {};
            for (const c of colsSelecionadas!) {
              const chave = c.includes('.') ? c.split('.')[1] : c;
              if (chave in r) obj[chave] = r[chave];
            }
            return obj;
          });
        }

        resolve(filtradas);
      } catch (err) {
        if (reject) reject(err);
        else throw err;
      }
    },
  };

  return builder;
}

const mockTrx: any = Object.assign(
  (tabela: string) => criarQuery(tabela),
  { raw: vi.fn((sql: string) => sql) }
);

vi.mock('../config/database', () => ({
  db: Object.assign((tabela: string) => criarQuery(tabela), {
    transaction: vi.fn(async (cb: (trx: any) => Promise<any>) => {
      const snapshot = structuredClone(estado);
      try {
        return await cb(mockTrx);
      } catch (err) {
        estado.veiculos = snapshot.veiculos;
        estado.viagens_frota = snapshot.viagens_frota;
        estado.ordens_svo = snapshot.ordens_svo;
        estado.deslocamentos_svo = snapshot.deslocamentos_svo;
        estado.deslocamentos_svo_ordens = snapshot.deslocamentos_svo_ordens;
        estado.ordens_svo_integrantes = snapshot.ordens_svo_integrantes;
        estado.fornecedores = snapshot.fornecedores;
        estado.travaAgendaChamada = snapshot.travaAgendaChamada;
        estado.auditorias = snapshot.auditorias;
        throw err;
      }
    }),
  }),
}));

vi.mock('../services/agendaSvoService', () => ({
  travarAgendaSvo: vi.fn(async () => {
    estado.travaAgendaChamada += 1;
  }),
}));

vi.mock('../models/auditoriaModel', () => ({
  auditoriaModel: {
    registrar: vi.fn(async (dados: any) => {
      estado.auditorias.push(dados);
    }),
  },
  MODULOS_AUDITORIA: { VEICULOS: 'VEICULOS' },
}));

import { veiculoService } from '../services/veiculoService';

describe('Edição de veículo — bloqueio por compromissos, cabine e frota', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    estado.veiculos = [
      {
        id: 1,
        placa: 'AAA1A11',
        modelo: 'Van SVO',
        tipo_frota: 'SVO',
        capacidade_maxima: 4,
        lotacao_cabine: 4,
        km_atual: 10000,
        status: 'DISPONIVEL',
      },
      {
        id: 2,
        placa: 'BBB2B22',
        modelo: 'Sedan Adm',
        tipo_frota: 'ADMINISTRATIVA',
        capacidade_maxima: 5,
        lotacao_cabine: null,
        km_atual: 20000,
        status: 'DISPONIVEL',
      },
    ];
    estado.viagens_frota = [];
    estado.ordens_svo = [];
    estado.deslocamentos_svo = [];
    estado.deslocamentos_svo_ordens = [];
    estado.ordens_svo_integrantes = [];
    estado.auditorias = [];
    estado.travaAgendaChamada = 0;
  });

  it('bloqueia redução de cabine de 4 para 2 lugares quando há 3 integrantes designados', async () => {
    estado.ordens_svo.push({
      id: 10,
      veiculo_id: 1,
      status: 'ALOCADA',
      capacidade_utilizada: 1,
      inicio_previsto: new Date('2026-12-10T10:00:00Z'),
      fim_previsto: new Date('2026-12-10T12:00:00Z'),
    });
    estado.ordens_svo_integrantes.push(
      { id: 1, ordem_id: 10, usuario_id: 101, revogado_em: null },
      { id: 2, ordem_id: 10, usuario_id: 102, revogado_em: null },
      { id: 3, ordem_id: 10, usuario_id: 103, revogado_em: null }
    );

    await expect(
      veiculoService.atualizar(1, { lotacao_cabine: 2 }, 99, PERFIS.ADMINISTRADOR)
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(estado.veiculos.find((v) => v.id === 1)?.lotacao_cabine).toBe(4);
    expect(estado.ordens_svo_integrantes.filter((i) => !i.revogado_em)).toHaveLength(3);
    expect(estado.auditorias).toHaveLength(0);
  });

  it('não soma compromissos consecutivos e não duplica integrante em ordens compartilhadas', async () => {
    estado.ordens_svo.push(
      {
        id: 10,
        veiculo_id: 1,
        status: 'ALOCADA',
        capacidade_utilizada: 1,
        inicio_previsto: new Date('2026-12-10T10:00:00Z'),
        fim_previsto: new Date('2026-12-10T12:00:00Z'),
      },
      {
        id: 11,
        veiculo_id: 1,
        status: 'ALOCADA',
        capacidade_utilizada: 1,
        inicio_previsto: new Date('2026-12-10T10:00:00Z'),
        fim_previsto: new Date('2026-12-10T12:00:00Z'),
      },
      {
        id: 12,
        veiculo_id: 1,
        status: 'ALOCADA',
        capacidade_utilizada: 1,
        inicio_previsto: new Date('2026-12-10T14:00:00Z'),
        fim_previsto: new Date('2026-12-10T16:00:00Z'),
      }
    );
    estado.ordens_svo_integrantes.push(
      { id: 1, ordem_id: 10, usuario_id: 101, revogado_em: null },
      { id: 2, ordem_id: 10, usuario_id: 102, revogado_em: null },
      { id: 3, ordem_id: 11, usuario_id: 101, revogado_em: null },
      { id: 4, ordem_id: 11, usuario_id: 102, revogado_em: null },
      { id: 5, ordem_id: 12, usuario_id: 103, revogado_em: null }
    );

    const atualizado = await veiculoService.atualizar(
      1,
      { lotacao_cabine: 3 },
      99,
      PERFIS.ADMINISTRADOR
    );
    expect(atualizado.lotacao_cabine).toBe(3);

    await expect(
      veiculoService.atualizar(1, { lotacao_cabine: 2 }, 99, PERFIS.ADMINISTRADOR)
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('bloqueia conversão SVO -> ADMINISTRATIVA com ordem/designação ativa e ADMINISTRATIVA -> SVO com viagem ativa', async () => {
    estado.ordens_svo.push({
      id: 20,
      veiculo_id: 1,
      status: 'ALOCADA',
      capacidade_utilizada: 1,
      inicio_previsto: null,
      fim_previsto: null,
    });

    await expect(
      veiculoService.atualizar(1, { tipo_frota: 'ADMINISTRATIVA' }, 99, PERFIS.ADMINISTRADOR)
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(estado.veiculos.find((v) => v.id === 1)?.tipo_frota).toBe('SVO');

    estado.viagens_frota.push({
      id: 30,
      veiculo_id: 2,
      status: 'EM_ANDAMENTO',
      inicio_previsto: new Date('2026-12-10T08:00:00Z'),
      fim_previsto: new Date('2026-12-10T18:00:00Z'),
    });

    await expect(
      veiculoService.atualizar(
        2,
        { tipo_frota: 'SVO', lotacao_cabine: 3, capacidade_maxima: 2 },
        99,
        PERFIS.ADMINISTRADOR
      )
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(estado.veiculos.find((v) => v.id === 2)?.tipo_frota).toBe('ADMINISTRATIVA');
  });

  it('permite conversão quando não há vínculos/compromissos conflitantes e registra auditoria', async () => {
    const convertido = await veiculoService.atualizar(
      2,
      { tipo_frota: 'SVO', lotacao_cabine: 3, capacidade_maxima: 2 },
      99,
      PERFIS.ADMINISTRADOR
    );

    expect(convertido.tipo_frota).toBe('SVO');
    expect(convertido.lotacao_cabine).toBe(3);
    expect(convertido.capacidade_maxima).toBe(2);
    expect(estado.auditorias).toHaveLength(1);
    expect(estado.travaAgendaChamada).toBeGreaterThanOrEqual(1);
  });

  it('protege veículo pelo deslocamento efetivo PLANEJADO/EM_CURSO mesmo com ordem terminal e sem duplicar vínculos históricos', async () => {
    // Ordem CANCELADA sem veiculo_id próprio, mas vinculada ao deslocamento PLANEJADO do veículo 1
    estado.ordens_svo.push({
      id: 40,
      veiculo_id: null,
      status: 'CANCELADA',
      capacidade_utilizada: 2,
      inicio_previsto: null,
      fim_previsto: null,
    });
    estado.ordens_svo_integrantes.push(
      { id: 10, ordem_id: 40, usuario_id: 201, revogado_em: null },
      { id: 11, ordem_id: 40, usuario_id: 202, revogado_em: null }
    );
    estado.deslocamentos_svo.push(
      { id: 100, veiculo_id: 1, status: 'CONCLUIDO' },
      { id: 101, veiculo_id: 1, status: 'CANCELADO' },
      { id: 102, veiculo_id: 1, status: 'PLANEJADO' }
    );
    estado.deslocamentos_svo_ordens.push(
      { id: 1, deslocamento_svo_id: 100, ordem_svo_id: 40 },
      { id: 2, deslocamento_svo_id: 101, ordem_svo_id: 40 },
      { id: 3, deslocamento_svo_id: 102, ordem_svo_id: 40 }
    );

    // Bloqueia conversão SVO -> ADM enquanto deslocamento PLANEJADO estiver vigente
    await expect(
      veiculoService.atualizar(1, { tipo_frota: 'ADMINISTRATIVA' }, 99, PERFIS.ADMINISTRADOR)
    ).rejects.toMatchObject({ statusCode: 409 });

    // Bloqueia redução de capacidade abaixo de 2 (sem duplicar pelos 3 vínculos)
    await expect(
      veiculoService.atualizar(1, { capacidade_maxima: 1 }, 99, PERFIS.ADMINISTRADOR)
    ).rejects.toMatchObject({ statusCode: 409 });

    // Permite reduzir capacidade para exatamente 2 (prova que não duplicou ocupação)
    const capAtualizada = await veiculoService.atualizar(
      1,
      { capacidade_maxima: 2 },
      99,
      PERFIS.ADMINISTRADOR
    );
    expect(capAtualizada.capacidade_maxima).toBe(2);

    // Bloqueia redução de cabine abaixo de 3 (motorista + 2 integrantes)
    await expect(
      veiculoService.atualizar(1, { lotacao_cabine: 2 }, 99, PERFIS.ADMINISTRADOR)
    ).rejects.toMatchObject({ statusCode: 409 });

    // Após encerramento do deslocamento, libera conversão
    estado.deslocamentos_svo[2].status = 'CONCLUIDO';
    const convertido = await veiculoService.atualizar(
      1,
      { tipo_frota: 'ADMINISTRATIVA' },
      99,
      PERFIS.ADMINISTRADOR
    );
    expect(convertido.tipo_frota).toBe('ADMINISTRATIVA');
  });
});