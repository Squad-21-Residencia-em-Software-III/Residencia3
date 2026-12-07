import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// SCRUM-310: regras do serviço com banco simulado. O comportamento transacional real está em conferenciaCnhPostgres.test.ts.
const trx = { id: 'trx' };
vi.mock('../config/database', () => ({ db: { transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(trx)) } }));
vi.mock('../models/auditoriaModel', () => ({
  auditoriaModel: { registrar: vi.fn() },
  MODULOS_AUDITORIA: { MOTORISTAS: 'MOTORISTAS' },
}));
vi.mock('../models/unidadeModel', () => ({ unidadeModel: { estaAssociadoPorNome: vi.fn(async () => true) } }));
vi.mock('../models/classesAcessoModel', async () => {
  const { criarClassesAcessoMockPorMapa } = await import('./helpers/rbacCatalogoTeste.js');
  const base = criarClassesAcessoMockPorMapa({
    1: 'ADMINISTRADOR',
    2: 'GESTOR_FROTA',
    3: 'GESTOR_SVO',
    4: 'SOLICITANTE',
    5: 'MOTORISTA_FROTA',
  });
  return {
    classesAcessoModel: {
      ...base,
      buscarAtor: async (id: number) => {
        const ator = await base.buscarAtor(id);
        if (!ator) return undefined;
        const { motoristaModel: mm } = await import('../models/motoristaModel.js');
        const ativo = await mm.travarAutorAtivo(id, '' as never, {} as never);
        return { ...ator, ativo: ativo !== false };
      },
    },
  };
});
vi.mock('../models/motoristaModel', () => ({
  motoristaModel: { buscarDetalhe: vi.fn(), travarAutorAtivo: vi.fn(), listar: vi.fn(), idsNoEscopo: vi.fn() },
}));
vi.mock('../models/conferenciaCnhModel', () => ({
  conferenciaCnhModel: {
    listarPorMotorista: vi.fn(),
    buscarPorChave: vi.fn(),
    inserir: vi.fn(),
    ultimasPorMotoristas: vi.fn(),
    contarPorMotorista: vi.fn(),
  },
}));

import { configConferenciaCnh } from '../config/conferenciaCnh';
import { configMotoristas } from '../config/motoristas';
import { contemSequenciaDeDigitos, estadoConferencia } from '../constants/conferenciaCnh';
import { PERFIS } from '../constants/perfis';
import { auditoriaModel } from '../models/auditoriaModel';
import { conferenciaCnhModel } from '../models/conferenciaCnhModel';
import { motoristaModel } from '../models/motoristaModel';
import { unidadeModel } from '../models/unidadeModel';
import { conferenciaCnhService } from '../services/conferenciaCnhService';
import { motoristaService, versaoCnh } from '../services/motoristaService';

const ADM = { id: 1, perfil: PERFIS.ADMINISTRADOR };
const GF = { id: 2, perfil: PERFIS.GESTOR_FROTA };
const GS = { id: 3, perfil: PERFIS.GESTOR_SVO };
const CHAVE = '7d8f2c1e-3b4a-4c5d-8e6f-1a2b3c4d5e6f';
const motorista = {
  id: 9, usuario_id: 5, nome: 'Sintético', numero_cnh: '01234567890', categoria_cnh: 'B',
  validade_cnh: '2030-12-31', tipo_motorista: 'FROTA' as const, status: 'DISPONIVEL' as const, revisao_cnh: 2,
  cnh_revisada_em: '2026-11-20',
};
const dados = { fonte: 'PORTAL_SENATRAN', resultado: 'INCONCLUSIVA', data_conferencia: '2026-11-28', justificativa: 'Portal fora do ar' } as const;
const confere = { fonte: 'CNH_DIGITAL_APRESENTADA' as const, resultado: 'CONFERE' as const, data_conferencia: '2026-11-28', justificativa: undefined };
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
  vi.mocked(conferenciaCnhModel.ultimasPorMotoristas).mockResolvedValue([]);
  vi.mocked(conferenciaCnhModel.contarPorMotorista).mockResolvedValue(0);
  vi.mocked(unidadeModel.estaAssociadoPorNome).mockResolvedValue(true);
  configMotoristas.escritaAtiva = true;
});

afterEach(() => {
  configMotoristas.escritaAtiva = false;
  configConferenciaCnh.ativa = false;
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
  it('devolve histórico com aplicabilidade, versão e recorte, sem o número da CNH', async () => {
    vi.mocked(conferenciaCnhModel.listarPorMotorista).mockResolvedValue([
      { ...gravada, id: 41, resultado: 'CONFERE', justificativa: null },
      { ...gravada, revisao_cnh: 1 },
    ]);
    vi.mocked(conferenciaCnhModel.ultimasPorMotoristas).mockResolvedValue([
      { id: 41, motorista_id: 9, revisao_cnh: 2, revisao_atual: 2, fonte: 'PORTAL_SENATRAN', resultado: 'CONFERE', data_conferencia: '2026-11-28' },
    ]);
    vi.mocked(conferenciaCnhModel.contarPorMotorista).mockResolvedValue(130);

    const r = await conferenciaCnhService.listar(9, GF);

    expect(r.estado).toBe('CONFERIDA_MANUALMENTE');
    expect(r.historico.map((c) => c.aplicavel)).toEqual([true, false]);
    expect(r.historico.map((c) => c.prevalente)).toEqual([true, false]);
    expect(r).toMatchObject({ total_registros: 130, limite_historico: 100 });
    expect(r.motorista).toMatchObject({ versao_cnh: versaoCnh(motorista), revisao_cnh: 2, cnh_revisada_em: '2026-11-20' });
    expect(JSON.stringify(r)).not.toContain('01234567890');
  });

  it('o estado segue a conferência que prevalece, não o último registro', async () => {
    // Registrada por último (id 41), mas observada antes da divergência (id 40): a divergência continua valendo.
    vi.mocked(conferenciaCnhModel.listarPorMotorista).mockResolvedValue([
      { ...gravada, id: 41, resultado: 'CONFERE', data_conferencia: '2026-11-21', justificativa: null },
      { ...gravada, id: 40, resultado: 'DIVERGENTE', data_conferencia: '2026-11-25' },
    ]);
    vi.mocked(conferenciaCnhModel.ultimasPorMotoristas).mockResolvedValue([
      { id: 40, motorista_id: 9, revisao_cnh: 2, revisao_atual: 2, fonte: 'PORTAL_SENATRAN', resultado: 'DIVERGENTE', data_conferencia: '2026-11-25' },
    ]);

    const r = await conferenciaCnhService.listar(9, GF);

    expect(r.estado).toBe('DIVERGENTE');
    expect(r.historico.map((c) => [c.id, c.prevalente])).toEqual([[41, false], [40, true]]);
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

  it('retry genuíno depois de uma edição devolve o original (aplicavel=false), sem nova auditoria nem novas checagens', async () => {
    configMotoristas.escritaAtiva = false;
    vi.mocked(motoristaModel.buscarDetalhe).mockResolvedValue({ ...motorista, revisao_cnh: 3, cnh_revisada_em: '2026-11-30' });
    vi.mocked(conferenciaCnhModel.buscarPorChave).mockResolvedValue(gravada);

    const r = await conferenciaCnhService.registrar(9, dados, GF, versaoCnh(motorista), CHAVE);

    expect(r).toMatchObject({ repetida: true, conferencia: { id: 40, revisao_cnh: 2, aplicavel: false } });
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

  it('a versão inclui a revisão e mantém o formato opaco de 43 caracteres', () => {
    const a = versaoCnh(motorista);
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(versaoCnh({ ...motorista, revisao_cnh: 4 })).not.toBe(a);
  });

  it('A→B→A: a versão lida na revisão A é recusada mesmo com os valores de volta aos de A', async () => {
    vi.mocked(conferenciaCnhModel.buscarPorChave).mockResolvedValue(undefined);
    const versaoA = versaoCnh({ ...motorista, revisao_cnh: 1 });
    // Mesmos número, categoria e validade de A, mas agora na revisão 3 (A→B→A)
    vi.mocked(motoristaModel.buscarDetalhe).mockResolvedValue({ ...motorista, revisao_cnh: 3 });
    await expect(conferenciaCnhService.registrar(9, confere, GF, versaoA, CHAVE))
      .rejects.toMatchObject({ statusCode: 409, codigo: 'CNH_DESATUALIZADA' });
    expect(conferenciaCnhModel.inserir).not.toHaveBeenCalled();
  });

  it('CONFERE exige a leitura cadastral da 308 disponível; resultados não positivos continuam possíveis', async () => {
    configMotoristas.escritaAtiva = false;
    vi.mocked(conferenciaCnhModel.buscarPorChave).mockResolvedValueOnce(undefined);
    await expect(conferenciaCnhService.registrar(9, confere, GF, versaoCnh(motorista), CHAVE))
      .rejects.toMatchObject({ statusCode: 422, codigo: 'CONFERENCIA_SEM_DADOS_CADASTRAIS' });
    expect(conferenciaCnhModel.inserir).not.toHaveBeenCalled();

    vi.mocked(conferenciaCnhModel.buscarPorChave).mockResolvedValueOnce(undefined).mockResolvedValueOnce(gravada);
    await expect(conferenciaCnhService.registrar(9, dados, GF, versaoCnh(motorista), CHAVE)).resolves.toMatchObject({ repetida: false });
  });

  it('recusa observação anterior ao início da revisão atual e aceita a do mesmo dia', async () => {
    vi.mocked(conferenciaCnhModel.buscarPorChave).mockResolvedValue(undefined);
    await expect(conferenciaCnhService.registrar(9, { ...confere, data_conferencia: '2026-11-19' }, GF, versaoCnh(motorista), CHAVE))
      .rejects.toMatchObject({ statusCode: 422, codigo: 'CONFERENCIA_ANTERIOR_A_REVISAO' });
    expect(conferenciaCnhModel.inserir).not.toHaveBeenCalled();

    vi.mocked(conferenciaCnhModel.buscarPorChave).mockReset().mockResolvedValueOnce(undefined).mockResolvedValueOnce(gravada);
    await expect(conferenciaCnhService.registrar(9, { ...confere, data_conferencia: '2026-11-20' }, GF, versaoCnh(motorista), CHAVE))
      .resolves.toMatchObject({ repetida: false });
  });

  it('na revisão 1 (início desconhecido) aceita o registro posterior de uma observação antiga', async () => {
    const original = { ...motorista, revisao_cnh: 1, cnh_revisada_em: null };
    vi.mocked(motoristaModel.buscarDetalhe).mockResolvedValue(original);
    vi.mocked(conferenciaCnhModel.buscarPorChave).mockResolvedValueOnce(undefined).mockResolvedValueOnce(gravada);
    await expect(conferenciaCnhService.registrar(9, { ...confere, data_conferencia: '2024-01-10' }, GF, versaoCnh(original), CHAVE))
      .resolves.toMatchObject({ repetida: false });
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

describe('lista de motoristas: resumo da conferência por escopo (SCRUM-310)', () => {
  const linha = {
    id: 9, usuario_id: 5, nome: 'Sintético', cnh_final: '7890', categoria_cnh: 'B', validade_cnh: '2030-12-31',
    tipo_motorista: 'FROTA' as const, status: 'DISPONIVEL' as const, numero_estrutural: true, revisao_cnh: 2,
  };
  const svo = { ...linha, id: 20, tipo_motorista: 'SVO' as const };
  const ultima = (motorista_id: number) => ({
    id: motorista_id * 10, motorista_id, revisao_cnh: 2, revisao_atual: 2,
    fonte: 'PORTAL_SENATRAN' as const, resultado: 'DIVERGENTE' as const, data_conferencia: '2026-11-01',
  });

  beforeEach(() => {
    vi.mocked(motoristaModel.idsNoEscopo).mockImplementation(async (ids) => ids);
    vi.mocked(conferenciaCnhModel.ultimasPorMotoristas).mockImplementation(async (ids) => ids.map(ultima));
  });

  it('com a flag desligada não consulta nem expõe conferências', async () => {
    vi.mocked(motoristaModel.listar).mockResolvedValue([linha]);
    const [item] = await motoristaService.listar({}, GF);
    expect(item).not.toHaveProperty('conferencia_cnh');
    expect(conferenciaCnhModel.ultimasPorMotoristas).not.toHaveBeenCalled();
  });

  it('com a flag ligada traz o resumo da conferência que prevalece', async () => {
    configConferenciaCnh.ativa = true;
    vi.mocked(motoristaModel.listar).mockResolvedValue([linha, { ...linha, id: 10 }]);
    vi.mocked(conferenciaCnhModel.ultimasPorMotoristas).mockResolvedValue([{ ...ultima(9), revisao_cnh: 1, resultado: 'CONFERE' }]);
    const [com, sem] = await motoristaService.listar({}, GF);
    expect(com.conferencia_cnh).toMatchObject({ estado: 'NAO_APLICAVEL_APOS_ALTERACAO', modo: 'MANUAL' });
    expect(sem.conferencia_cnh).toMatchObject({ estado: 'NAO_VERIFICADA', data_conferencia: null });
  });

  it('Gestor de Frota não recebe resumo de SVO, nem sem filtro nem pedindo o tipo SVO', async () => {
    configConferenciaCnh.ativa = true;
    vi.mocked(motoristaModel.listar).mockResolvedValue([linha, svo]);
    const [frota, deSvo] = await motoristaService.listar({}, GF);
    expect(frota.conferencia_cnh).toMatchObject({ estado: 'DIVERGENTE' });
    expect(deSvo).not.toHaveProperty('conferencia_cnh');
    expect(motoristaModel.idsNoEscopo).toHaveBeenCalledWith([9], ['FROTA'], trx);
    expect(conferenciaCnhModel.ultimasPorMotoristas).toHaveBeenCalledWith([9], trx);

    vi.mocked(motoristaModel.listar).mockResolvedValue([svo]);
    const [filtrado] = await motoristaService.listar({ tipo_motorista: 'SVO' }, GF);
    expect(filtrado).not.toHaveProperty('conferencia_cnh');
    expect(filtrado).toMatchObject({ id: 20, situacao_cnh: expect.any(Object) });
  });

  it('Gestor SVO associado recebe só SVO; sem associação não recebe nenhum resumo e a lista continua', async () => {
    configConferenciaCnh.ativa = true;
    vi.mocked(motoristaModel.listar).mockResolvedValue([linha, svo]);
    const [frota, deSvo] = await motoristaService.listar({}, GS);
    expect(frota).not.toHaveProperty('conferencia_cnh');
    expect(deSvo.conferencia_cnh).toMatchObject({ estado: 'DIVERGENTE' });

    vi.mocked(unidadeModel.estaAssociadoPorNome).mockResolvedValue(false);
    vi.mocked(conferenciaCnhModel.ultimasPorMotoristas).mockClear();
    const semUnidade = await motoristaService.listar({ tipo_motorista: 'SVO' }, GS);
    expect(semUnidade).toHaveLength(2);
    expect(semUnidade.some((m) => 'conferencia_cnh' in m)).toBe(false);
    expect(conferenciaCnhModel.ultimasPorMotoristas).not.toHaveBeenCalledWith([20], trx);
  });

  it('Administrador recebe os dois tipos; vínculo cadastral incompatível fica sem resumo', async () => {
    configConferenciaCnh.ativa = true;
    vi.mocked(motoristaModel.listar).mockResolvedValue([linha, svo, { ...linha, id: 30 }]);
    vi.mocked(motoristaModel.idsNoEscopo).mockResolvedValue([9, 20]);
    const r = await motoristaService.listar({}, ADM);
    expect(r.map((m) => m.conferencia_cnh?.estado)).toEqual(['DIVERGENTE', 'DIVERGENTE', undefined]);
    expect(r[2]).not.toHaveProperty('conferencia_cnh');
    expect(motoristaModel.idsNoEscopo).toHaveBeenCalledWith([9, 20, 30], ['FROTA', 'SVO'], trx);
  });

  it('autor inativo não recebe resumo, sem derrubar a lista', async () => {
    configConferenciaCnh.ativa = true;
    vi.mocked(motoristaModel.travarAutorAtivo).mockResolvedValue(false);
    vi.mocked(motoristaModel.listar).mockResolvedValue([linha]);
    const [item] = await motoristaService.listar({}, GF);
    expect(item).not.toHaveProperty('conferencia_cnh');
  });

  it('falha ao resumir omite o resumo (indisponível), sem NAO_VERIFICADA e sem derrubar a lista', async () => {
    configConferenciaCnh.ativa = true;
    const erro = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.mocked(motoristaModel.listar).mockResolvedValue([linha]);
    vi.mocked(conferenciaCnhModel.ultimasPorMotoristas).mockRejectedValue(new Error('relation does not exist'));
    const [item] = await motoristaService.listar({}, GF);
    expect(item).not.toHaveProperty('conferencia_cnh');
    expect(JSON.stringify(erro.mock.calls)).toContain('RESUMO_CONFERENCIA_CNH_FALHOU');
    erro.mockRestore();
  });
});
