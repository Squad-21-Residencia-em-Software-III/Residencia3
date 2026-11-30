import { beforeEach, describe, expect, it, vi } from 'vitest';

// SCRUM-310: regras do serviço com banco simulado. O comportamento transacional real está em conferenciaCnhPostgres.test.ts.
const trx = { id: 'trx' };
vi.mock('../config/database', () => ({ db: { transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(trx)) } }));
vi.mock('../models/auditoriaModel', () => ({
  auditoriaModel: { registrar: vi.fn() },
  MODULOS_AUDITORIA: { MOTORISTAS: 'MOTORISTAS' },
}));
vi.mock('../models/unidadeModel', () => ({ unidadeModel: { estaAssociadoPorNome: vi.fn(async () => true) } }));
vi.mock('../models/motoristaModel', () => ({
  motoristaModel: { buscarDetalhe: vi.fn(), travarAutorAtivo: vi.fn(), listar: vi.fn() },
}));
vi.mock('../models/conferenciaCnhModel', () => ({
  conferenciaCnhModel: {
    listarPorMotorista: vi.fn(),
    buscarPorChave: vi.fn(),
    inserir: vi.fn(),
    ultimasPorMotoristas: vi.fn(),
  },
}));

import { configConferenciaCnh } from '../config/conferenciaCnh';
import { contemSequenciaDeDigitos, estadoConferencia } from '../constants/conferenciaCnh';
import { PERFIS } from '../constants/perfis';
import { auditoriaModel } from '../models/auditoriaModel';
import { conferenciaCnhModel } from '../models/conferenciaCnhModel';
import { motoristaModel } from '../models/motoristaModel';
import { conferenciaCnhService } from '../services/conferenciaCnhService';
import { motoristaService, versaoCnh } from '../services/motoristaService';

const GF = { id: 2, perfil: PERFIS.GESTOR_FROTA };
const CHAVE = '7d8f2c1e-3b4a-4c5d-8e6f-1a2b3c4d5e6f';
const motorista = {
  id: 9, usuario_id: 5, nome: 'Sintético', numero_cnh: '01234567890', categoria_cnh: 'B',
  validade_cnh: '2030-12-31', tipo_motorista: 'FROTA' as const, status: 'DISPONIVEL' as const, revisao_cnh: 2,
};
const dados = { fonte: 'PORTAL_SENATRAN', resultado: 'INCONCLUSIVA', data_conferencia: '2026-11-28', justificativa: 'Portal fora do ar' } as const;
const gravada = {
  id: 40, motorista_id: 9, revisao_cnh: 2, modo: 'MANUAL' as const, fonte: dados.fonte, resultado: dados.resultado,
  data_conferencia: dados.data_conferencia, registrado_em: '2026-11-30T12:00:00Z', autor_id: GF.id, autor_nome: 'Gestor',
  justificativa: dados.justificativa, chave_idempotencia: CHAVE,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(motoristaModel.travarAutorAtivo).mockResolvedValue(true);
  vi.mocked(motoristaModel.buscarDetalhe).mockResolvedValue(motorista);
  vi.mocked(conferenciaCnhModel.inserir).mockResolvedValue(40);
});

describe('estadoConferencia', () => {
  it('sem conferência é não verificada', () => {
    expect(estadoConferencia(undefined, 1)).toBe('NAO_VERIFICADA');
  });

  it('só CONFERE na revisão atual é positivo', () => {
    expect(estadoConferencia({ resultado: 'CONFERE', revisao_cnh: 3 }, 3)).toBe('CONFERIDA_MANUALMENTE');
    expect(estadoConferencia({ resultado: 'INCONCLUSIVA', revisao_cnh: 3 }, 3)).toBe('INCONCLUSIVA');
    expect(estadoConferencia({ resultado: 'FONTE_INDISPONIVEL', revisao_cnh: 3 }, 3)).toBe('FONTE_INDISPONIVEL');
    expect(estadoConferencia({ resultado: 'DIVERGENTE', revisao_cnh: 3 }, 3)).toBe('DIVERGENTE');
  });

  it('alteração posterior da CNH torna a conferência não aplicável, mesmo positiva', () => {
    expect(estadoConferencia({ resultado: 'CONFERE', revisao_cnh: 2 }, 3)).toBe('NAO_APLICAVEL_APOS_ALTERACAO');
  });

  it('detecta sequências que parecem CPF, CNH ou código', () => {
    expect(contemSequenciaDeDigitos('CPF 123.456.789-00')).toBe(true);
    expect(contemSequenciaDeDigitos('código 123456')).toBe(true);
    expect(contemSequenciaDeDigitos('validade 31/12/2030 diverge')).toBe(false);
  });
});

describe('conferenciaCnhService.listar', () => {
  it('devolve histórico com aplicabilidade e versão, sem o número da CNH', async () => {
    vi.mocked(conferenciaCnhModel.listarPorMotorista).mockResolvedValue([
      { ...gravada, id: 41, resultado: 'CONFERE', justificativa: null },
      { ...gravada, revisao_cnh: 1 },
    ]);

    const r = await conferenciaCnhService.listar(9, GF);

    expect(r.estado).toBe('CONFERIDA_MANUALMENTE');
    expect(r.historico.map((c) => c.aplicavel)).toEqual([true, false]);
    expect(r.motorista.versao_cnh).toBe(versaoCnh(motorista));
    expect(JSON.stringify(r)).not.toContain('01234567890');
  });

  it('motorista fora do escopo responde 404 sem dados', async () => {
    vi.mocked(motoristaModel.buscarDetalhe).mockResolvedValue(undefined);
    await expect(conferenciaCnhService.listar(9, GF)).rejects.toMatchObject({ statusCode: 404, message: 'Motorista não encontrado' });
    expect(conferenciaCnhModel.listarPorMotorista).not.toHaveBeenCalled();
  });

  it('autor inativo recebe 403', async () => {
    vi.mocked(motoristaModel.travarAutorAtivo).mockResolvedValue(false);
    await expect(conferenciaCnhService.listar(9, GF)).rejects.toMatchObject({ statusCode: 403 });
  });
});

describe('conferenciaCnhService.registrar', () => {
  it('grava com a revisão atual e audita na mesma transação, sem a justificativa', async () => {
    vi.mocked(conferenciaCnhModel.buscarPorChave).mockResolvedValueOnce(undefined).mockResolvedValueOnce(gravada);

    const r = await conferenciaCnhService.registrar(9, dados, GF, versaoCnh(motorista), CHAVE);

    expect(r).toMatchObject({ repetida: false, conferencia: { id: 40, aplicavel: true } });
    expect(motoristaModel.buscarDetalhe).toHaveBeenCalledWith(9, ['FROTA'], trx, true);
    expect(conferenciaCnhModel.inserir).toHaveBeenCalledWith(
      expect.objectContaining({ motorista_id: 9, revisao_cnh: 2, autor_id: GF.id, chave_idempotencia: CHAVE }),
      trx,
    );
    expect(auditoriaModel.registrar).toHaveBeenCalledWith(
      expect.objectContaining({ acao: 'CONFERIU_CNH motorista=9 conferencia=40 fonte=PORTAL_SENATRAN resultado=INCONCLUSIVA' }),
      trx,
    );
    expect(JSON.stringify(vi.mocked(auditoriaModel.registrar).mock.calls)).not.toContain('Portal fora do ar');
  });

  it('retry com a mesma chave devolve o registro existente sem gravar de novo', async () => {
    vi.mocked(conferenciaCnhModel.buscarPorChave).mockResolvedValue(gravada);

    const r = await conferenciaCnhService.registrar(9, dados, GF, 'versao-antiga-qualquer', CHAVE);

    expect(r).toMatchObject({ repetida: true, conferencia: { id: 40 } });
    expect(conferenciaCnhModel.inserir).not.toHaveBeenCalled();
    expect(auditoriaModel.registrar).not.toHaveBeenCalled();
  });

  it('a mesma chave com conteúdo diferente é conflito', async () => {
    vi.mocked(conferenciaCnhModel.buscarPorChave).mockResolvedValue(gravada);
    await expect(
      conferenciaCnhService.registrar(9, { ...dados, resultado: 'CONFERE' }, GF, versaoCnh(motorista), CHAVE),
    ).rejects.toMatchObject({ statusCode: 409, codigo: 'IDEMPOTENCIA_CONFLITO' });
  });

  it('exige a versão da CNH vista pelo gestor', async () => {
    vi.mocked(conferenciaCnhModel.buscarPorChave).mockResolvedValue(undefined);
    await expect(conferenciaCnhService.registrar(9, dados, GF, undefined, CHAVE))
      .rejects.toMatchObject({ statusCode: 400, codigo: 'VERSAO_CNH_INVALIDA' });
    await expect(conferenciaCnhService.registrar(9, dados, GF, versaoCnh({ ...motorista, validade_cnh: '2031-01-01' }), CHAVE))
      .rejects.toMatchObject({ statusCode: 409, codigo: 'CNH_DESATUALIZADA' });
    expect(conferenciaCnhModel.inserir).not.toHaveBeenCalled();
  });

  it('corrida entre retries: a violação da chave relê o registro do vencedor', async () => {
    vi.mocked(conferenciaCnhModel.buscarPorChave).mockResolvedValueOnce(undefined).mockResolvedValueOnce(gravada);
    vi.mocked(conferenciaCnhModel.inserir).mockRejectedValueOnce(
      Object.assign(new Error('duplicate'), { code: '23505', constraint: 'uq_conferencias_cnh_chave' }),
    );

    await expect(conferenciaCnhService.registrar(9, dados, GF, versaoCnh(motorista), CHAVE))
      .resolves.toMatchObject({ repetida: true, conferencia: { id: 40 } });
  });

  it('falha da auditoria propaga o erro (a transação real é desfeita)', async () => {
    vi.mocked(conferenciaCnhModel.buscarPorChave).mockResolvedValue(undefined);
    vi.mocked(auditoriaModel.registrar).mockRejectedValueOnce(new Error('falha'));
    await expect(conferenciaCnhService.registrar(9, dados, GF, versaoCnh(motorista), CHAVE)).rejects.toThrow('falha');
  });
});

describe('lista de motoristas', () => {
  const linha = {
    id: 9, usuario_id: 5, nome: 'Sintético', cnh_final: '7890', categoria_cnh: 'B', validade_cnh: '2030-12-31',
    tipo_motorista: 'FROTA' as const, status: 'DISPONIVEL' as const, numero_estrutural: true, revisao_cnh: 2,
  };

  it('com a flag desligada não consulta nem expõe conferências', async () => {
    configConferenciaCnh.ativa = false;
    vi.mocked(motoristaModel.listar).mockResolvedValue([linha]);
    const [item] = await motoristaService.listar({});
    expect(item).not.toHaveProperty('conferencia_cnh');
    expect(conferenciaCnhModel.ultimasPorMotoristas).not.toHaveBeenCalled();
  });

  it('com a flag ligada traz o resumo da última conferência', async () => {
    configConferenciaCnh.ativa = true;
    try {
      vi.mocked(motoristaModel.listar).mockResolvedValue([linha, { ...linha, id: 10 }]);
      vi.mocked(conferenciaCnhModel.ultimasPorMotoristas).mockResolvedValue([
        { motorista_id: 9, revisao_cnh: 1, fonte: 'PORTAL_SENATRAN', resultado: 'CONFERE', data_conferencia: '2026-11-01' },
      ]);
      const [com, sem] = await motoristaService.listar({});
      expect(com.conferencia_cnh).toMatchObject({ estado: 'NAO_APLICAVEL_APOS_ALTERACAO', modo: 'MANUAL' });
      expect(sem.conferencia_cnh).toMatchObject({ estado: 'NAO_VERIFICADA', data_conferencia: null });
    } finally {
      configConferenciaCnh.ativa = false;
    }
  });
});
