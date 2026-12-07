import { describe, expect, it, vi } from 'vitest';
import type { Knex } from 'knex';
import { buscarVinculosViagemAdministrativa, buscarDestinatariosViagemAdministrativa } from '../services/avisosViagem';

function criarTransacaoSimulada(resultado: unknown) {
  const consulta = {
    join: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
    first: vi.fn().mockResolvedValue(resultado),
  };

  const executar = vi.fn().mockReturnValue(consulta);
  const trx = executar as unknown as Knex.Transaction;

  return { trx, consulta, executar };
}

describe('Avisos de viagens administrativas A5-A8', () => {
  describe('buscarVinculosViagemAdministrativa', () => {
    it('identifica o usuario do motorista e o solicitante', async () => {
      const { trx, consulta, executar } = criarTransacaoSimulada({
        motoristaUsuarioId: 12,
        solicitanteUsuarioId: 25,
        unidadeId: 3,
      });

      const resultado = await buscarVinculosViagemAdministrativa(trx, 50);

      expect(resultado).toEqual({
        motoristaUsuarioId: 12,
        solicitanteUsuarioId: 25,
        unidadeId: 3,
      });

      expect(executar).toHaveBeenCalledWith('viagens_frota as vf');
      expect(consulta.join).toHaveBeenCalledWith(
        'motoristas as m',
        'm.id',
        'vf.motorista_id'
      );
      expect(consulta.join).toHaveBeenCalledWith(
        'solicitacoes_viagem as sv',
        'sv.id',
        'vf.solicitacao_id'
      );
      expect(consulta.where).toHaveBeenCalledWith('vf.id', 50);
    });

    it('rejeita uma viagem administrativa inexistente', async () => {
      const { trx } = criarTransacaoSimulada(undefined);

      await expect(
        buscarVinculosViagemAdministrativa(trx, 999)
      ).rejects.toThrow('Viagem administrativa nao encontrada');
    });
  });
});

function criarTransacaoDestinatarios(
  vinculos: {
    motoristaUsuarioId: number;
    solicitanteUsuarioId: number;
    unidadeId: number | null;
  },
  usuarios: { id: number; perfil: string; ativo: boolean }[],
  gestores: number[]
) {
  const consultaViagem = {
    join: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
    first: vi.fn().mockResolvedValue(vinculos),
  };

  const filtrosUsuarios: Record<string, unknown>[] = [];
  const consultaUsuarios = {
    join: vi.fn().mockReturnThis(),
    where: vi.fn((filtro: Record<string, unknown>) => {
      if (filtro && typeof filtro === 'object') filtrosUsuarios.push(filtro);
      return consultaUsuarios;
    }),
    whereNull: vi.fn().mockReturnThis(),
    andWhere: vi.fn().mockReturnThis(),
    whereIn: vi.fn().mockReturnThis(),
    distinct: vi.fn().mockReturnThis(),
    orderBy: vi.fn().mockReturnThis(),
    pluck: vi.fn(async () => {
      const ultimo = filtrosUsuarios.at(-1);
      if (ultimo?.['p.codigo'] === 'viagens.consultar') {
        return usuarios.filter((u) => u.id === vinculos.motoristaUsuarioId && u.ativo && u.perfil === 'MOTORISTA_FROTA').map((u) => u.id);
      }
      if (ultimo?.['p.codigo'] === 'solicitacoes_adm.consultar_proprias') {
        return usuarios.filter((u) => u.id === vinculos.solicitanteUsuarioId && u.ativo && u.perfil === 'SOLICITANTE').map((u) => u.id);
      }
      if (ultimo?.['p.codigo'] === 'viagens.agendar') {
        return gestores;
      }
      return [];
    }),
  };

  const executar = vi.fn((tabela: string) => {
    if (tabela === 'viagens_frota as vf') return consultaViagem;
    if (tabela === 'usuarios as u') return consultaUsuarios;
    throw new Error(`Tabela inesperada: ${tabela}`);
  });

  return {
    trx: executar as unknown as Knex.Transaction,
    consultaUsuarios,
    filtrosUsuarios,
    executar,
  };
}

describe('buscarDestinatariosViagemAdministrativa', () => {
  it('seleciona motorista, solicitante e gestores ativos', async () => {
    const { trx } = criarTransacaoDestinatarios(
      {
        motoristaUsuarioId: 12,
        solicitanteUsuarioId: 25,
        unidadeId: 3,
      },
      [
        { id: 12, perfil: 'MOTORISTA_FROTA', ativo: true },
        { id: 25, perfil: 'SOLICITANTE', ativo: true },
      ],
      [30, 31]
    );

    const resultado = await buscarDestinatariosViagemAdministrativa(trx, 50);

    expect(resultado).toEqual({
      motorista: [12],
      solicitante: [25],
      gestores: [30, 31],
    });
  });
});


describe('Restricoes de destinatarios administrativos', () => {
  it('exclui motorista inativo e solicitante com perfil incompatível', async () => {
    const { trx, filtrosUsuarios } = criarTransacaoDestinatarios(
      {
        motoristaUsuarioId: 12,
        solicitanteUsuarioId: 25,
        unidadeId: 3,
      },
      [
        { id: 12, perfil: 'MOTORISTA_FROTA', ativo: false },
        { id: 25, perfil: 'MOTORISTA_SVO', ativo: true },
      ],
      []
    );

    const resultado = await buscarDestinatariosViagemAdministrativa(trx, 50);

    expect(resultado).toEqual({
      motorista: [],
      solicitante: [],
      gestores: [],
    });

    expect(filtrosUsuarios).toEqual(expect.arrayContaining([
      expect.objectContaining({ 'u.ativo': true, 'pa.estado': 'ATIVO', 'p.codigo': 'viagens.consultar', 'pp.operacao': 'ADM' }),
      expect.objectContaining({ 'u.ativo': true, 'pa.estado': 'ATIVO', 'p.codigo': 'solicitacoes_adm.consultar_proprias', 'pp.operacao': 'ADM' }),
      expect.objectContaining({ 'u.ativo': true, 'pa.estado': 'ATIVO', 'p.codigo': 'viagens.agendar', 'pp.operacao': 'ADM' }),
    ]));
  });
});
