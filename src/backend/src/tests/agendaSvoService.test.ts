import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Knex } from 'knex';
vi.mock('../config/env', () => ({ env: { jwtSecret: 'segredo-local-de-teste-com-mais-de-32-caracteres' } }));
import { validarAgendaSvo, type DadosAgendaSvo, type ReservaSvo } from '../services/agendaSvoService';

const reserva: ReservaSvo = {
  id: 8, status: 'ALOCADA', veiculo_id: 2, motorista_id: 3, equipe_id: 4,
  inicio_previsto: '2099-01-01T14:00:00Z', fim_previsto: '2099-01-01T16:00:00Z',
};
const dados = (minutos: number): DadosAgendaSvo => ({
  ordemId: 9, autorId: 12, veiculoId: 2, motoristaId: 3, equipeId: 4,
  inicio: new Date(Date.parse('2099-01-01T16:00:00Z') + minutos * 60_000),
  fim: new Date(Date.parse('2099-01-01T17:00:00Z') + minutos * 60_000),
});
interface DeslocamentoMock {
  id: number;
  veiculo_id?: number;
  motorista_id?: number;
  data_hora_saida?: string | null;
  inicio_previsto?: string | null;
  fim_previsto?: string | null;
  ordem_referencia_id?: number | null;
}

function conexao(reservas: ReservaSvo[], deslocamentosEmCurso: DeslocamentoMock[] = []): Knex.Transaction {
  let linhas = [...reservas];
  const q: Record<string, any> = {
    whereIn(campo: keyof ReservaSvo, valores: unknown[]) { linhas = linhas.filter((r) => valores.includes(r[campo])); return q; },
    whereNot(filtro: Partial<ReservaSvo>) {
      linhas = linhas.filter((r) => !Object.entries(filtro).every(([c, v]) => r[c as keyof ReservaSvo] === v)); return q;
    },
    andWhere(callback: Function) {
      const filtros: ((r: ReservaSvo) => boolean)[] = [];
      const grupo: Record<string, any> = {};
      grupo.where = grupo.orWhere = (campo: keyof ReservaSvo, valor: unknown) => {
        filtros.push((r) => r[campo] === valor); return grupo;
      };
      callback(grupo);
      linhas = linhas.filter((r) => filtros.some((f) => f(r)));
      return q;
    },
    select() { return q; },
    async orderBy() { return linhas; },
  };
  const deslocamentos = {
    join: () => deslocamentos,
    leftJoin: () => deslocamentos,
    where: () => deslocamentos,
    andWhere: () => deslocamentos,
    modify: () => deslocamentos,
    groupBy: () => deslocamentos,
    orderBy: () => deslocamentos,
    select: async () => deslocamentosEmCurso.map((d) => ({
      veiculo_id: 2,
      motorista_id: 3,
      data_hora_saida: '2099-01-01T11:30:00Z',
      inicio_previsto: '2099-01-01T11:30:00Z',
      fim_previsto: null,
      ordem_referencia_id: 8,
      ...d,
    })),
  };
  const trx = ((tabela: string) => tabela === 'deslocamentos_svo as d' ? deslocamentos : q) as unknown as Knex.Transaction;
  (trx as unknown as { raw: (sql: string) => string }).raw = (sql: string) => sql;
  return trx;
}
async function desafio(input: DadosAgendaSvo, reservas = [reserva]) {
  try { await validarAgendaSvo(conexao(reservas), input); throw new Error('Deveria exigir confirmação'); }
  catch (erro) { return erro as { codigo: string; contexto: { token_confirmacao: string; conflitos: unknown[] } }; }
}

describe('agenda temporal SVO', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2099-01-01T12:00:00Z')); });
  afterEach(() => vi.useRealTimers());

  it.each(['EM_DESLOCAMENTO', 'NO_LOCAL'] as const)('bloqueia cada recurso ocupado por coleta atrasada em %s', async (status) => {
    vi.setSystemTime(new Date('2099-01-01T16:40:00Z'));
    for (const recurso of ['veiculo', 'motorista', 'equipe']) {
      const ocupada = { ...reserva, status,
        veiculo_id: recurso === 'veiculo' ? 2 : 20,
        motorista_id: recurso === 'motorista' ? 3 : 30,
        equipe_id: recurso === 'equipe' ? 4 : 40 };
      await expect(validarAgendaSvo(conexao([ocupada]), dados(45)))
        .rejects.toMatchObject({ statusCode: 409, codigo: 'CONFLITO_AGENDA' });
    }
  });

  it('bloqueia reserva sobreposta ao deslocamento físico ativo mesmo sem ordens em curso', async () => {
    await expect(
      validarAgendaSvo(conexao([], [{ id: 1, fim_previsto: '2099-01-01T17:00:00Z' }]), dados(30))
    ).rejects.toMatchObject({ statusCode: 409, codigo: 'CONFLITO_AGENDA' });
  });

  it('bloqueia reserva futura quando o deslocamento físico em curso está atrasado', async () => {
    await expect(
      validarAgendaSvo(conexao([], [{ id: 1, fim_previsto: '2099-01-01T11:50:00Z' }]), dados(30))
    ).rejects.toMatchObject({ statusCode: 409, codigo: 'CONFLITO_AGENDA' });
  });

  it('permite reserva futura fora da janela do deslocamento físico em curso no prazo', async () => {
    await expect(
      validarAgendaSvo(conexao([], [{ id: 1, fim_previsto: '2099-01-01T14:00:00Z' }]), dados(30))
    ).resolves.toEqual([]);
  });

  it('exige confirmação para folga menor que 20 minutos após deslocamento físico em curso', async () => {
    await expect(
      validarAgendaSvo(conexao([], [{ id: 1, fim_previsto: '2099-01-01T16:20:00Z' }]), dados(30))
    ).rejects.toMatchObject({ statusCode: 409, codigo: 'CONFIRMACAO_INTERVALO_REDUZIDO' });
  });

  it('ignora recursos diferentes', async () => {
    expect(await validarAgendaSvo(conexao([{ ...reserva, veiculo_id: 20, motorista_id: 30, equipe_id: 40 }]), dados(-10))).toEqual([]);
  });

  it.each([0, 10, 19])('exige confirmação para folga de %i minutos', async (minutos) => {
    const erro = await desafio(dados(minutos));
    expect(erro.codigo).toBe('CONFIRMACAO_INTERVALO_REDUZIDO');
    expect(erro.contexto.conflitos).toHaveLength(3);
    expect(await validarAgendaSvo(conexao([reserva]), {
      ...dados(minutos), confirmar: true, token: erro.contexto.token_confirmacao,
    })).toHaveLength(3);
  });
  it.each([20, 30])('aceita folga de %i minutos sem confirmação', async (minutos) => {
    expect(await validarAgendaSvo(conexao([reserva]), dados(minutos))).toEqual([]);
  });
  it('bloqueia sobreposição mesmo quando o cliente envia confirmação', async () => {
    const token = (await desafio(dados(10))).contexto.token_confirmacao;
    await expect(validarAgendaSvo(conexao([reserva]), { ...dados(-10), confirmar: true, token }))
      .rejects.toMatchObject({ statusCode: 409, codigo: 'CONFLITO_AGENDA' });
  });
  it('não aceita desafio de outro autor, outro horário ou reservas alteradas', async () => {
    const token = (await desafio(dados(10))).contexto.token_confirmacao;
    for (const alterado of [
      { ...dados(10), autorId: 13, confirmar: true, token },
      { ...dados(11), confirmar: true, token },
    ]) await expect(validarAgendaSvo(conexao([reserva]), alterado))
      .rejects.toMatchObject({ codigo: 'CONFIRMACAO_INTERVALO_REDUZIDO' });
    await expect(validarAgendaSvo(conexao([{ ...reserva, id: 10 }]), { ...dados(10), confirmar: true, token }))
      .rejects.toMatchObject({ codigo: 'CONFIRMACAO_INTERVALO_REDUZIDO' });
  });
  it('não aceita desafio expirado nem booleano isolado', async () => {
    const token = (await desafio(dados(10))).contexto.token_confirmacao;
    vi.advanceTimersByTime(301_000);
    await expect(validarAgendaSvo(conexao([reserva]), { ...dados(10), confirmar: true, token }))
      .rejects.toMatchObject({ codigo: 'CONFIRMACAO_INTERVALO_REDUZIDO' });
    await expect(validarAgendaSvo(conexao([reserva]), { ...dados(10), confirmar: true }))
      .rejects.toMatchObject({ codigo: 'CONFIRMACAO_INTERVALO_REDUZIDO' });
  });
  it('bloqueia reservas legadas sem período e datas inválidas', async () => {
    await expect(validarAgendaSvo(conexao([{ ...reserva, inicio_previsto: null }]), dados(30)))
      .rejects.toMatchObject({ codigo: 'CONFLITO_AGENDA' });
    await expect(validarAgendaSvo(conexao([]), { ...dados(30), fim: new Date('2099-01-01T13:00:00Z') }))
      .rejects.toMatchObject({ statusCode: 400 });
  });
});
