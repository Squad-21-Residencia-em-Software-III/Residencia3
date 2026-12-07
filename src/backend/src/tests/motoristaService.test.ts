import { beforeEach, describe, expect, it, vi } from 'vitest';

const trx = { id: 'trx' };
vi.mock('../config/database', () => ({ db: { transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(trx)) } }));
vi.mock('../models/auditoriaModel', () => ({
  auditoriaModel: { registrar: vi.fn() },
  MODULOS_AUDITORIA: { MOTORISTAS: 'MOTORISTAS' },
}));
vi.mock('../models/unidadeModel', () => ({ unidadeModel: { estaAssociadoPorNome: vi.fn(async () => true) } }));
vi.mock('../models/classesAcessoModel', async () => {
  const { criarClassesAcessoMockPorMapa } = await import('./helpers/rbacCatalogoTeste.js');
  return {
    classesAcessoModel: criarClassesAcessoMockPorMapa({
      1: 'ADMINISTRADOR',
      2: 'GESTOR_FROTA',
      3: 'GESTOR_SVO',
      4: 'SOLICITANTE',
      5: 'MOTORISTA_FROTA',
    }),
  };
});
vi.mock('../models/motoristaModel', () => ({
  motoristaModel: {
    travarUsuarioElegivel: vi.fn(),
    tipoCadastradoParaUsuario: vi.fn(),
    travarNumeroCnh: vi.fn(),
    existeCnhCanonica: vi.fn(),
    criar: vi.fn(),
    buscarDetalhe: vi.fn(),
    travarAutorAtivo: vi.fn(),
    atualizarCnh: vi.fn(),
    listarUsuariosElegiveis: vi.fn(),
  },
}));

import { PERFIS } from '../constants/perfis';
import { auditoriaModel } from '../models/auditoriaModel';
import { motoristaModel } from '../models/motoristaModel';
import { motoristaService, tiposGerenciaveis } from '../services/motoristaService';

const ADM = { id: 1, perfil: PERFIS.ADMINISTRADOR };
const GF = { id: 2, perfil: PERFIS.GESTOR_FROTA };
const GS = { id: 3, perfil: PERFIS.GESTOR_SVO };
const novo = { usuario_id: 5, numero_cnh: '01234567890', categoria_cnh: 'B', validade_cnh: '2030-12-31' } as const;
const detalhe = { id: 9, usuario_id: 5, nome: 'Sintético', numero_cnh: '01234567890', categoria_cnh: 'B', validade_cnh: '2030-12-31', tipo_motorista: 'FROTA' as const, status: 'DISPONIVEL' as const, revisao_cnh: 1, cnh_revisada_em: null };

const erroUnique = (constraint: string) => Object.assign(new Error('duplicate key'), { code: '23505', constraint });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(motoristaModel.travarAutorAtivo).mockResolvedValue(true);
  vi.mocked(motoristaModel.travarUsuarioElegivel).mockResolvedValue({ id: 5, perfil: 'MOTORISTA_FROTA' });
  vi.mocked(motoristaModel.tipoCadastradoParaUsuario).mockResolvedValue(undefined);
  vi.mocked(motoristaModel.existeCnhCanonica).mockResolvedValue(false);
  vi.mocked(motoristaModel.criar).mockResolvedValue(9);
  vi.mocked(motoristaModel.buscarDetalhe).mockResolvedValue(detalhe);
});

describe('tiposGerenciaveis', () => {
  it('segue a regra 6 da matriz', () => {
    expect(tiposGerenciaveis(PERFIS.ADMINISTRADOR)).toEqual(['FROTA', 'SVO']);
    expect(tiposGerenciaveis(PERFIS.GESTOR_FROTA)).toEqual(['FROTA']);
    expect(tiposGerenciaveis(PERFIS.GESTOR_SVO)).toEqual(['SVO']);
    for (const perfil of [PERFIS.SOLICITANTE, PERFIS.MOTORISTA_FROTA, PERFIS.MOTORISTA_SVO, PERFIS.INTEGRANTE_SVO]) {
      expect(tiposGerenciaveis(perfil)).toEqual([]);
    }
  });
});

describe('motoristaService.criar', () => {
  it('deriva o tipo do perfil do usuário, grava e audita sem o número', async () => {
    const res = await motoristaService.criar(novo, ADM);

    expect(motoristaModel.criar).toHaveBeenCalledWith({ ...novo, tipo_motorista: 'FROTA' }, trx);
    expect(motoristaModel.travarNumeroCnh).toHaveBeenCalledWith('01234567890', trx);
    expect(auditoriaModel.registrar).toHaveBeenCalledWith(
      { usuario_id: 1, acao: 'CADASTROU_MOTORISTA id=9 usuario_id=5', modulo: 'MOTORISTAS' },
      trx
    );
    expect(JSON.stringify(vi.mocked(auditoriaModel.registrar).mock.calls)).not.toContain('01234567890');
    expect(res).toMatchObject({ id: 9, cnh_vencida: false });
  });

  it('marca a CNH vencida como condição, não como erro', async () => {
    vi.mocked(motoristaModel.buscarDetalhe).mockResolvedValue({ ...detalhe, validade_cnh: '2001-01-01' });

    await expect(motoristaService.criar({ ...novo, validade_cnh: '2001-01-01' }, ADM)).resolves.toMatchObject({ cnh_vencida: true });
  });

  it.each([
    ['inexistente', undefined],

    ['sem perfil de motorista', { id: 5, perfil: 'SOLICITANTE' }],
  ])('recusa usuário %s com 422', async (_caso, usuario) => {
    vi.mocked(motoristaModel.travarUsuarioElegivel).mockResolvedValue(usuario);

    await expect(motoristaService.criar(novo, ADM)).rejects.toMatchObject({ statusCode: 422, codigo: 'USUARIO_NAO_ELEGIVEL' });
    expect(motoristaModel.criar).not.toHaveBeenCalled();
  });

  it('envia apenas tipos da operação do autor para a consulta de elegibilidade', async () => {
    vi.mocked(motoristaModel.travarUsuarioElegivel).mockResolvedValueOnce(undefined);
    await expect(motoristaService.criar(novo, GF)).rejects.toMatchObject({ statusCode: 422, codigo: 'USUARIO_NAO_ELEGIVEL' });
    expect(motoristaModel.travarUsuarioElegivel).toHaveBeenCalledWith(novo.usuario_id, ['FROTA'], trx);
    expect(motoristaModel.criar).not.toHaveBeenCalled();

    vi.mocked(motoristaModel.travarUsuarioElegivel).mockResolvedValueOnce({ id: 5, perfil: 'MOTORISTA_SVO' });
    await motoristaService.criar(novo, GS);
    expect(motoristaModel.travarUsuarioElegivel).toHaveBeenCalledWith(novo.usuario_id, ['SVO'], trx);
    expect(motoristaModel.criar).toHaveBeenCalledWith(expect.objectContaining({ tipo_motorista: 'SVO' }), trx);
  });

  it('pré-checagem: usuário já cadastrado vira 409', async () => {
    vi.mocked(motoristaModel.tipoCadastradoParaUsuario).mockResolvedValue('FROTA');

    await expect(motoristaService.criar(novo, ADM)).rejects.toMatchObject({ statusCode: 409, codigo: 'MOTORISTA_JA_CADASTRADO' });
  });

  it('pré-checagem: CNH equivalente vira 409 sem identificar o titular', async () => {
    vi.mocked(motoristaModel.existeCnhCanonica).mockResolvedValue(true);

    const erro = await motoristaService.criar(novo, ADM).catch((e) => e);
    expect(erro).toMatchObject({ statusCode: 409, codigo: 'CNH_DUPLICADA', message: 'Já existe um motorista cadastrado com esta CNH' });
    expect(erro.contexto).toBeUndefined();
  });

  it.each([
    ['uq_motoristas_numero_cnh_canonico', 'CNH_DUPLICADA'],
    ['motoristas_numero_cnh_unique', 'CNH_DUPLICADA'],
    ['uq_motoristas_usuario_id', 'MOTORISTA_JA_CADASTRADO'],
  ])('corrida que viola %s no banco vira 409 %s', async (constraint, codigo) => {
    vi.mocked(motoristaModel.criar).mockRejectedValue(erroUnique(constraint));

    await expect(motoristaService.criar(novo, ADM)).rejects.toMatchObject({ statusCode: 409, codigo });
  });

  it('outros erros do banco não são mascarados como 409', async () => {
    vi.mocked(motoristaModel.criar).mockRejectedValue(erroUnique('outra_restricao'));

    await expect(motoristaService.criar(novo, ADM)).rejects.toMatchObject({ code: '23505' });
  });
});

describe('motoristaService.atualizar', () => {
  it('atualiza só os campos enviados e audita os nomes dos campos', async () => {
    await motoristaService.atualizar(9, { validade_cnh: '2031-01-15' }, GF, (await motoristaService.buscarDetalhe(9, GF)).versao_cnh);

    expect(motoristaModel.atualizarCnh).toHaveBeenCalledWith(9, { validade_cnh: '2031-01-15' }, trx);
    expect(motoristaModel.travarNumeroCnh).not.toHaveBeenCalled();
    expect(auditoriaModel.registrar).toHaveBeenCalledWith(
      { usuario_id: 2, acao: 'ATUALIZOU_MOTORISTA id=9 campos=validade_cnh', modulo: 'MOTORISTAS' },
      trx
    );
  });

  it('troca de número verifica duplicidade ignorando o próprio registro', async () => {
    await motoristaService.atualizar(9, { numero_cnh: '00011122233' }, ADM, (await motoristaService.buscarDetalhe(9, ADM)).versao_cnh);

    expect(motoristaModel.travarNumeroCnh).toHaveBeenCalledWith('00011122233', trx);
    expect(motoristaModel.existeCnhCanonica).toHaveBeenCalledWith('00011122233', trx, 9);
    expect(JSON.stringify(vi.mocked(auditoriaModel.registrar).mock.calls)).not.toContain('00011122233');
  });

  it.each([undefined, '', 'A'.repeat(42) + 'B', 'inválida'])('rejeita revisão ausente ou malformada (%s)', async (versao) => {
    await expect(motoristaService.atualizar(9, { categoria_cnh: 'D' }, ADM, versao))
      .rejects.toMatchObject({ statusCode: 400, codigo: 'VERSAO_CNH_INVALIDA' });
    expect(motoristaModel.buscarDetalhe).toHaveBeenCalledWith(9, ['FROTA', 'SVO'], trx, true);
    expect(motoristaModel.atualizarCnh).not.toHaveBeenCalled();
    expect(auditoriaModel.registrar).not.toHaveBeenCalled();
  });

  it('404 quando o motorista não existe', async () => {
    vi.mocked(motoristaModel.buscarDetalhe).mockResolvedValue(undefined);

    await expect(motoristaService.atualizar(9, { categoria_cnh: 'D' }, ADM, undefined)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('Gestor SVO não edita motorista FROTA', async () => {
    vi.mocked(motoristaModel.buscarDetalhe).mockResolvedValueOnce(undefined);
    await expect(motoristaService.atualizar(9, { categoria_cnh: 'D' }, GS, undefined)).rejects.toMatchObject({ statusCode: 404 });
    expect(motoristaModel.buscarDetalhe).toHaveBeenCalledWith(9, ['SVO'], trx, true);
    expect(motoristaModel.atualizarCnh).not.toHaveBeenCalled();
  });

  it('CNH de outro motorista vira 409', async () => {
    vi.mocked(motoristaModel.existeCnhCanonica).mockResolvedValue(true);

    await expect(motoristaService.atualizar(9, { numero_cnh: '00011122233' }, ADM, (await motoristaService.buscarDetalhe(9, ADM)).versao_cnh)).rejects.toMatchObject({ statusCode: 409 });
    expect(motoristaModel.atualizarCnh).not.toHaveBeenCalled();
  });
});

describe('motoristaService.buscarDetalhe e elegíveis', () => {
  it('aplica a competência ao detalhe', async () => {
    vi.mocked(motoristaModel.buscarDetalhe).mockResolvedValueOnce(undefined);
    await expect(motoristaService.buscarDetalhe(9, GS)).rejects.toMatchObject({ statusCode: 404 });
    expect(motoristaModel.buscarDetalhe).toHaveBeenCalledWith(9, ['SVO'], trx);
    await expect(motoristaService.buscarDetalhe(9, GF)).resolves.toMatchObject({ numero_cnh: '01234567890' });
  });

  it('404 para detalhe inexistente', async () => {
    vi.mocked(motoristaModel.buscarDetalhe).mockResolvedValue(undefined);

    await expect(motoristaService.buscarDetalhe(9, ADM)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('elegíveis filtrados pelos tipos que o autor gerencia', async () => {
    await motoristaService.listarUsuariosElegiveis(GS);

    expect(motoristaModel.listarUsuariosElegiveis).toHaveBeenCalledWith(['SVO'], trx);
  });
});
