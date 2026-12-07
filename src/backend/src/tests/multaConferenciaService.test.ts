import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PERFIS } from '../constants/perfis';

const { estado } = vi.hoisted(() => ({
  estado: { tipoFrota: 'ADMINISTRATIVA', tipoMotorista: 'FROTA', perfilAutor: undefined as string | undefined },
}));

// Autor, veículo e motorista consultados pelo escopo; a transação repassa o mesmo construtor.
vi.mock('../config/database', () => {
  const tabela = (nome: string) => ({
    where: ({ id }: { id: number }) => ({
      forShare: () => ({
        first: async () => {
          if (nome === 'usuarios') return { ativo: true, perfil: estado.perfilAutor ?? (id === 98 ? PERFIS.ADMINISTRADOR : PERFIS.GESTOR_FROTA) };
          if (nome === 'motoristas') return { id, tipo_motorista: estado.tipoMotorista };
          return { id, tipo_frota: estado.tipoFrota, placa: 'ABC1D23' };
        },
      }),
    }),
  });
  const db: any = Object.assign(vi.fn(tabela), {
    transaction: vi.fn(async (callback: (trx: any) => Promise<any>) => callback(Object.assign(vi.fn(tabela), { raw: vi.fn() }))),
  });
  return { db };
});

vi.mock('../models/auditoriaModel', () => ({
  MODULOS_AUDITORIA: { MULTAS: 'MULTAS' },
  auditoriaModel: { registrar: vi.fn() },
}));

vi.mock('../models/classesAcessoModel', async () => {
  const { criarClassesAcessoMockPorMapa } = await import('./helpers/rbacCatalogoTeste.js');
  return {
    classesAcessoModel: criarClassesAcessoMockPorMapa((id) =>
      estado.perfilAutor ?? (id === 98 ? 'ADMINISTRADOR' : 'GESTOR_FROTA'),
    ),
  };
});

vi.mock('../models/multaModel', () => ({
  STATUS_PAGAMENTO_MULTA: ['PENDENTE', 'PAGO', 'CANCELADO'],
  multaModel: {
    atualizar: vi.fn(),
    listar: vi.fn(),
    resumo: vi.fn(),
    buscarParaAtualizar: vi.fn(),
    avaliarInstanteConsulta: vi.fn(),
    registrarConferencia: vi.fn(),
    buscarConferenciaPorChave: vi.fn(),
    buscarConferencia: vi.fn(),
    listarConferencias: vi.fn(),
    buscarVerificacao: vi.fn(),
  },
}));

import type { AppError } from '../errors/AppError';
import { auditoriaModel } from '../models/auditoriaModel';
import { multaModel, type Multa } from '../models/multaModel';
import { multaService } from '../services/multaService';
import type { RegistrarConferenciaInput } from '../validators/multaSchemas';

const multaLida = (extra: Partial<Multa> = {}): Multa => ({
  id: 7,
  veiculo_id: 1,
  motorista_id: null,
  data_infracao: new Date('2026-11-15T11:00:00Z'),
  valor: 130.16,
  pontos: 4,
  status_pagamento: 'PENDENTE',
  orgao_autuador: '  DER/MG \n',
  id_infracao: 'A00123',
  versao_identificacao: 2,
  ...extra,
});

const conferenciaValida: RegistrarConferenciaInput = {
  chave_idempotencia: '5eb9596c-a09d-4ea2-89d2-6983a65e81bd',
  fonte: 'DER_MG',
  resultado: 'CORRESPONDENTE',
  situacao_fonte: 'EM_ABERTO',
  consultado_em: '2026-11-20T10:00',
  referencia: 'Protocolo 2026/77',
  observacao: null,
  versao_identificacao: 2,
};

async function erroDe(promessa: Promise<unknown>): Promise<AppError> {
  try {
    await promessa;
  } catch (erro) {
    return erro as AppError;
  }
  throw new Error('A operação deveria ter falhado');
}

describe('multaService - acompanhamento e conferência por órgão', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    estado.tipoFrota = 'ADMINISTRATIVA';
    estado.tipoMotorista = 'FROTA';
    estado.perfilAutor = undefined;
    vi.mocked(multaModel.buscarParaAtualizar).mockResolvedValue(multaLida());
    vi.mocked(multaModel.avaliarInstanteConsulta).mockResolvedValue({ no_futuro: false, anterior_infracao: false });
    vi.mocked(multaModel.registrarConferencia).mockImplementation(async (dados) => ({
      ...dados,
      id: 30,
      auto_conferido: 'A00123', placa_conferida: 'ABC1D23', veiculo_conferido_id: 1,
      canal: 'MANUAL',
      registrado_em: '2026-11-20T13:01:00.000Z',
      identificacao_vigente: true,
      autor_nome: 'Gestor sintético',
    }));
    vi.mocked(multaModel.buscarVerificacao).mockResolvedValue({
      situacao: 'CONFERIDA_MANUALMENTE',
      origem: 'CONFERENCIA_MANUAL',
      versao_identificacao: 2,
      ultima_conferencia: null,
    });
  });

  it('registra a conferência com o órgão normalizado e sem tocar no pagamento interno', async () => {
    const resultado = await multaService.registrarConferencia(7, conferenciaValida, 99, PERFIS.GESTOR_FROTA);

    expect(multaModel.registrarConferencia).toHaveBeenCalledWith(expect.objectContaining({
      multa_id: 7,
      fonte: 'DER_MG',
      resultado: 'CORRESPONDENTE',
      situacao_fonte: 'EM_ABERTO',
      orgao_autuador_conferido: 'DER/MG',
      versao_identificacao: 2,
      autor_id: 99,
    }), expect.anything());
    expect(multaModel.atualizar).not.toHaveBeenCalled();
    expect(resultado.verificacao.situacao).toBe('CONFERIDA_MANUALMENTE');
  });

  it('audita só a fonte e o resultado, sem referência, observação ou identificadores', async () => {
    await multaService.registrarConferencia(
      7,
      { ...conferenciaValida, resultado: 'DIVERGENTE', observacao: 'Valor diferente no portal' },
      99,
      PERFIS.GESTOR_FROTA
    );

    const [registro] = vi.mocked(auditoriaModel.registrar).mock.calls[0];
    expect(registro.acao).toBe('Multa 7: conferência registrada (DER_MG, DIVERGENTE)');
    expect(registro.acao).not.toMatch(/Protocolo|Valor diferente|A00123|ABC1D23/);
  });

  it('impede confirmação em fonte mineira para órgão explicitamente de outro estado', async () => {
    vi.mocked(multaModel.buscarParaAtualizar).mockResolvedValue(multaLida({ orgao_autuador: 'DETRAN/SE' }));
    const erro = await erroDe(multaService.registrarConferencia(7, conferenciaValida, 99, PERFIS.GESTOR_FROTA));
    expect(erro.codigo).toBe('FONTE_FORA_COMPETENCIA');
    await multaService.registrarConferencia(7, { ...conferenciaValida, resultado: 'FORA_DA_COMPETENCIA', situacao_fonte: null }, 99, PERFIS.GESTOR_FROTA);
  });

  it('recusa conferência sobre identificação desatualizada', async () => {
    const erro = await erroDe(multaService.registrarConferencia(
      7, { ...conferenciaValida, versao_identificacao: 1 }, 99, PERFIS.GESTOR_FROTA
    ));

    expect(erro.statusCode).toBe(409);
    expect(erro.codigo).toBe('IDENTIFICACAO_DESATUALIZADA');
    expect(multaModel.registrarConferencia).not.toHaveBeenCalled();
  });

  it('recusa consulta futura ou anterior à infração', async () => {
    vi.mocked(multaModel.avaliarInstanteConsulta).mockResolvedValueOnce({ no_futuro: true, anterior_infracao: false });
    expect((await erroDe(multaService.registrarConferencia(7, conferenciaValida, 99, PERFIS.GESTOR_FROTA))).codigo)
      .toBe('CONSULTA_NO_FUTURO');

    vi.mocked(multaModel.avaliarInstanteConsulta).mockResolvedValueOnce({ no_futuro: false, anterior_infracao: true });
    expect((await erroDe(multaService.registrarConferencia(7, conferenciaValida, 99, PERFIS.GESTOR_FROTA))).codigo)
      .toBe('CONSULTA_ANTERIOR_A_INFRACAO');
    expect(multaModel.registrarConferencia).not.toHaveBeenCalled();
  });

  it('recusa fonte não habilitada mesmo fora da validação HTTP', async () => {
    const erro = await erroDe(multaService.registrarConferencia(
      7, { ...conferenciaValida, fonte: 'SENATRAN_SERPRO' as never }, 99, PERFIS.ADMINISTRADOR
    ));

    expect(erro.name).toBe('ZodError');
    expect(multaModel.registrarConferencia).not.toHaveBeenCalled();
  });

  it('aplica o escopo do gestor de frota no servidor, inclusive em multa com vínculo SVO', async () => {
    estado.tipoFrota = 'SVO';
    expect((await erroDe(multaService.registrarConferencia(7, conferenciaValida, 99, PERFIS.GESTOR_FROTA))).codigo)
      .toBe('ESCOPO_FROTA_NAO_AUTORIZADO');

    estado.tipoFrota = 'ADMINISTRATIVA';
    estado.tipoMotorista = 'SVO';
    vi.mocked(multaModel.buscarParaAtualizar).mockResolvedValue(multaLida({ motorista_id: 5 }));
    expect((await erroDe(multaService.listarConferencias(7, 99, PERFIS.GESTOR_FROTA))).codigo)
      .toBe('ESCOPO_MOTORISTA_NAO_AUTORIZADO');
    expect(multaModel.registrarConferencia).not.toHaveBeenCalled();
    expect(multaModel.listarConferencias).not.toHaveBeenCalled();
  });

  it('recusa autor inativo ou com perfil divergente do token', async () => {
    estado.perfilAutor = PERFIS.GESTOR_SVO;
    const erro = await erroDe(multaService.registrarConferencia(7, conferenciaValida, 99, PERFIS.GESTOR_FROTA));
    expect(erro.statusCode).toBe(403);
  });

  it('responde 404 para multa inexistente', async () => {
    vi.mocked(multaModel.buscarParaAtualizar).mockResolvedValue(undefined);
    expect((await erroDe(multaService.registrarConferencia(7, conferenciaValida, 99, PERFIS.GESTOR_FROTA))).statusCode)
      .toBe(404);
  });

  it('lista e resume no escopo do perfil com os filtros validados', async () => {
    vi.mocked(multaModel.listar).mockResolvedValue([]);
    await multaService.listar(99, PERFIS.GESTOR_FROTA, { situacao_vencimento: 'VENCIDA', de: '2026-11-01' });
    expect(multaModel.listar).toHaveBeenCalledWith(undefined, 'ADMINISTRATIVA', { situacao_vencimento: 'VENCIDA', de: '2026-11-01' }, undefined, expect.any(Function));

    await multaService.resumo(98, PERFIS.ADMINISTRADOR, {});
    expect(multaModel.resumo).toHaveBeenCalledWith(false, {}, undefined, expect.any(Function));

    estado.perfilAutor = PERFIS.GESTOR_SVO;
    expect((await erroDe(multaService.listar(99, PERFIS.GESTOR_SVO))).statusCode).toBe(403);
    estado.perfilAutor = PERFIS.SOLICITANTE;
    expect((await erroDe(multaService.resumo(99, PERFIS.SOLICITANTE))).statusCode).toBe(403);
  });

  it('expõe o catálogo de fontes com a integração nacional desabilitada', () => {
    const fontes = multaService.fontesConferencia(PERFIS.GESTOR_FROTA);
    expect(fontes.filter((f) => f.habilitada).map((f) => f.codigo).sort()).toEqual(['DER_MG', 'ORGAO_AUTUADOR', 'PORTAL_MG']);
    expect(fontes.find((f) => f.codigo === 'SENATRAN_SERPRO')).toMatchObject({ canal: 'INTEGRACAO', habilitada: false });
  });
});
