import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PERFIS } from '../constants/perfis';

const { estado } = vi.hoisted(() => ({
  estado: { tipoFrota: 'ADMINISTRATIVA' as string | undefined, tipoMotorista: 'FROTA' as string | undefined, perfilAutor: undefined as string | undefined },
}));

// Veículo consultado pelo escopo (tipo_frota); a transação repassa o mesmo construtor.
vi.mock('../config/database', () => {
  const tabela = (nome: string) => ({
    where: ({ id }: { id: number }) => ({
      forShare: () => ({
        first: async () => {
          if (nome === 'usuarios') return { ativo: true, perfil: estado.perfilAutor ?? (id === 98 ? PERFIS.ADMINISTRADOR : PERFIS.GESTOR_FROTA) };
          if (nome === 'motoristas') return estado.tipoMotorista ? { id, tipo_motorista: estado.tipoMotorista } : undefined;
          return estado.tipoFrota ? { id, tipo_frota: estado.tipoFrota, placa: 'ABC1D23' } : undefined;
        },
      }),
    }),
  });
  const db: any = Object.assign(vi.fn(tabela), {
    transaction: vi.fn(async (callback: (trx: any) => Promise<any>) => callback(vi.fn(tabela))),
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
    cadastrar: vi.fn(),
    buscarPossivelDuplicidadeFraca: vi.fn(),
    buscarPorId: vi.fn(),
    atualizar: vi.fn(),
    excluir: vi.fn(),
    listar: vi.fn(),
    buscarParaAtualizar: vi.fn(),
    aplicarVinculo: vi.fn(),
    registrarHistoricoVinculo: vi.fn(),
    listarHistoricoVinculo: vi.fn(),
    possuiHistoricoVinculo: vi.fn(),
    possuiConferencia: vi.fn(),
  },
}));

vi.mock('../models/viagemModel', () => ({
  viagemModel: {
    normalizarInstante: vi.fn(),
    buscarJanelasRealizadas: vi.fn(),
    contarSomentePlanejadas: vi.fn(),
  },
}));

import { AppError } from '../errors/AppError';
import { auditoriaModel } from '../models/auditoriaModel';
import { multaModel } from '../models/multaModel';
import { viagemModel } from '../models/viagemModel';
import { multaService } from '../services/multaService';
import type { JanelaRealizada } from '../services/sugestaoMotoristaMulta';

const INFRACAO = new Date('2026-11-15T11:00:00Z');

const janelaDe = (extra: Partial<JanelaRealizada> = {}): JanelaRealizada => ({
  origem: 'VIAGEM_ADMINISTRATIVA',
  registro_id: 50,
  motorista_id: 10,
  motorista_nome: 'Ana Souza',
  status: 'CONCLUIDA',
  inicio: new Date('2026-11-15T10:00:00Z'),
  fim: new Date('2026-11-15T12:00:00Z'),
  ...extra,
});

const multaLida = (extra: Record<string, unknown> = {}) => ({
  id: 7,
  veiculo_id: 1,
  motorista_id: null as number | null,
  versao_vinculo: 1,
  data_infracao: INFRACAO,
  precisao_data_infracao: 'INSTANTE' as const,
  ...extra,
});

const vinculoConfirmado = {
  motorista_id: 10,
  versao_vinculo: 1,
  origem_evidencia: 'VIAGEM_ADMINISTRATIVA' as const,
  evidencia_id: 50,
};

async function erroDe(promessa: Promise<unknown>): Promise<AppError> {
  try {
    await promessa;
  } catch (erro) {
    return erro as AppError;
  }
  throw new Error('A operação deveria ter falhado');
}

describe('multaService - sugestão e decisão de vínculo (BL25/RN17)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    estado.tipoFrota = 'ADMINISTRATIVA';
    estado.tipoMotorista = 'FROTA';
    estado.perfilAutor = undefined;
    vi.mocked(viagemModel.normalizarInstante).mockResolvedValue(INFRACAO.toISOString());
    vi.mocked(viagemModel.buscarJanelasRealizadas).mockResolvedValue([janelaDe()]);
    vi.mocked(viagemModel.contarSomentePlanejadas).mockResolvedValue(0);
    vi.mocked(multaModel.buscarParaAtualizar).mockResolvedValue(multaLida() as any);
    vi.mocked(multaModel.aplicarVinculo).mockResolvedValue({ id: 7, versao_vinculo: 2 } as any);
  });

  describe('sugerirMotoristas', () => {
    it('não transforma uma data sem horário em candidato à meia-noite', async () => {
      const resposta = await multaService.sugerirMotoristas(
        { veiculo_id: 1, data_infracao: '2026-11-15' }, 99, PERFIS.GESTOR_FROTA
      );

      expect(resposta.instante_consultado).toBeNull();
      expect(resposta.candidatos).toEqual([]);
      expect(resposta.avisos[0]?.codigo).toBe('HORARIO_INSUFICIENTE');
      expect(viagemModel.normalizarInstante).not.toHaveBeenCalled();
      expect(viagemModel.buscarJanelasRealizadas).not.toHaveBeenCalled();
    });

    const consulta = { veiculo_id: 1, data_infracao: '2026-11-15T08:00' };

    it('devolve candidato único como sugestão e não grava nada', async () => {
      const resposta = await multaService.sugerirMotoristas(consulta, 99, PERFIS.GESTOR_FROTA);

      expect(resposta.decisao_humana_obrigatoria).toBe(true);
      expect(resposta.modo).toBe('ADMINISTRATIVA');
      expect(resposta.fuso).toBe('America/Sao_Paulo');
      expect(resposta.instante_consultado).toBe('2026-11-15T11:00:00.000Z');
      expect(resposta.candidatos).toHaveLength(1);
      expect(resposta.avisos.map((a) => a.codigo)).toEqual(['CANDIDATO_UNICO']);
      expect(viagemModel.normalizarInstante).toHaveBeenCalledWith('2026-11-15T08:00', 'CIVIL', expect.anything());
      expect(multaModel.aplicarVinculo).not.toHaveBeenCalled();
      expect(multaModel.registrarHistoricoVinculo).not.toHaveBeenCalled();
    });

    it('usa o modo SVO apenas para veículo SVO e perfil Administrador', async () => {
      estado.tipoFrota = 'SVO';

      const resposta = await multaService.sugerirMotoristas(consulta, 98, PERFIS.ADMINISTRADOR);

      expect(resposta.modo).toBe('SVO');
      expect(viagemModel.buscarJanelasRealizadas).toHaveBeenCalledWith(1, INFRACAO.toISOString(), 'SVO', expect.anything());
    });

    it('barra o Gestor de Frota em veículo SVO antes de consultar viagens ou ordens', async () => {
      estado.tipoFrota = 'SVO';

      const erro = await erroDe(multaService.sugerirMotoristas(consulta, 99, PERFIS.GESTOR_FROTA));

      expect(erro.statusCode).toBe(403);
      expect(viagemModel.buscarJanelasRealizadas).not.toHaveBeenCalled();
    });

    it('não concede acesso ao Gestor SVO nem a outros perfis', async () => {
      for (const perfil of [PERFIS.GESTOR_SVO, PERFIS.MOTORISTA_FROTA, PERFIS.SOLICITANTE]) {
        estado.perfilAutor = perfil;
        const erro = await erroDe(multaService.sugerirMotoristas(consulta, 99, perfil));
        expect(erro.statusCode).toBe(403);
      }
      estado.perfilAutor = undefined;
      expect(viagemModel.buscarJanelasRealizadas).not.toHaveBeenCalled();
    });

    it('retorna 404 para veículo inexistente e rejeita horário inválido', async () => {
      estado.tipoFrota = undefined;
      expect((await erroDe(multaService.sugerirMotoristas(consulta, 98, PERFIS.ADMINISTRADOR))).statusCode).toBe(404);

      estado.tipoFrota = 'ADMINISTRATIVA';
      const invalido = { veiculo_id: 1, data_infracao: '31/02/2026' };
      await expect(multaService.sugerirMotoristas(invalido, 98, PERFIS.ADMINISTRADOR)).rejects.toHaveProperty('issues');
    });

    it('apresenta nenhum candidato e planejamento sem tratá-los como condutor', async () => {
      vi.mocked(viagemModel.buscarJanelasRealizadas).mockResolvedValue([]);
      vi.mocked(viagemModel.contarSomentePlanejadas).mockResolvedValue(1);

      const resposta = await multaService.sugerirMotoristas(consulta, 99, PERFIS.GESTOR_FROTA);

      expect(resposta.candidatos).toEqual([]);
      expect(resposta.avisos.map((a) => a.codigo)).toEqual(['NENHUM_CANDIDATO', 'SOMENTE_PLANEJAMENTO']);
    });
  });

  describe('decidirVinculo', () => {
    it('confirma o candidato com evidência e registra o histórico com autor e versões', async () => {
      await multaService.decidirVinculo(7, vinculoConfirmado, 99, PERFIS.GESTOR_FROTA);

      expect(multaModel.aplicarVinculo).toHaveBeenCalledWith(7, 10, 1, expect.anything());
      expect(multaModel.registrarHistoricoVinculo).toHaveBeenCalledWith(
        {
          multa_id: 7,
          motorista_anterior_id: null,
          motorista_novo_id: 10,
          tipo_decisao: 'VINCULO',
          precisao_data_infracao: 'INSTANTE',
          veiculo_id: 1, instante_infracao: INFRACAO, evidencia_inicio: janelaDe().inicio, evidencia_fim: janelaDe().fim,
          origem_evidencia: 'VIAGEM_ADMINISTRATIVA',
          evidencia_id: 50,
          motivo: null,
          versao_anterior: 1,
          versao_nova: 2,
          autor_id: 99,
        },
        expect.anything()
      );
      expect(auditoriaModel.registrar).toHaveBeenCalledTimes(1);
    });

    it('recusa com 409 quando outro gestor decidiu antes, sem sobrescrever', async () => {
      vi.mocked(multaModel.buscarParaAtualizar).mockResolvedValue(
        multaLida({ versao_vinculo: 2, motorista_id: 20 }) as any
      );

      const erro = await erroDe(multaService.decidirVinculo(7, vinculoConfirmado, 99, PERFIS.GESTOR_FROTA));

      expect(erro.statusCode).toBe(409);
      expect(erro.codigo).toBe('VINCULO_DESATUALIZADO');
      expect(erro.contexto).toBeUndefined();
      expect(multaModel.aplicarVinculo).not.toHaveBeenCalled();
      expect(multaModel.registrarHistoricoVinculo).not.toHaveBeenCalled();
    });

    it('recusa com 409 quando a gravação condicional perde a corrida', async () => {
      vi.mocked(multaModel.aplicarVinculo).mockResolvedValue(undefined);

      const erro = await erroDe(multaService.decidirVinculo(7, vinculoConfirmado, 99, PERFIS.GESTOR_FROTA));

      expect(erro.statusCode).toBe(409);
      expect(multaModel.registrarHistoricoVinculo).not.toHaveBeenCalled();
    });

    it('revalida a evidência na gravação: motorista sem janela no horário é recusado', async () => {
      vi.mocked(viagemModel.buscarJanelasRealizadas).mockResolvedValue([janelaDe({ motorista_id: 20 })]);

      const erro = await erroDe(multaService.decidirVinculo(7, vinculoConfirmado, 99, PERFIS.GESTOR_FROTA));

      expect(erro.statusCode).toBe(422);
      expect(erro.codigo).toBe('EVIDENCIA_NAO_CONFIRMA');
      expect(multaModel.aplicarVinculo).not.toHaveBeenCalled();
    });

    it('recusa evidência de registro diferente do que sustenta o candidato', async () => {
      const erro = await erroDe(
        multaService.decidirVinculo(7, { ...vinculoConfirmado, evidencia_id: 999 }, 99, PERFIS.GESTOR_FROTA)
      );

      expect(erro.codigo).toBe('EVIDENCIA_NAO_CONFIRMA');
    });

    it('exige motivo quando o candidato tem janela incompleta', async () => {
      vi.mocked(viagemModel.buscarJanelasRealizadas).mockResolvedValue([janelaDe({ fim: null })]);

      const semMotivo = await erroDe(multaService.decidirVinculo(7, vinculoConfirmado, 99, PERFIS.GESTOR_FROTA));
      expect(semMotivo.codigo).toBe('MOTIVO_OBRIGATORIO');

      await multaService.decidirVinculo(
        7,
        { ...vinculoConfirmado, motivo: '  Condutor confirmou por telefone  ' },
        99,
        PERFIS.GESTOR_FROTA
      );
      expect(multaModel.registrarHistoricoVinculo).toHaveBeenCalledWith(
        expect.objectContaining({ motivo: 'Condutor confirmou por telefone' }),
        expect.anything()
      );
    });

    it('correção exige motivo e preserva vínculo anterior e novo no histórico', async () => {
      vi.mocked(multaModel.buscarParaAtualizar).mockResolvedValue(
        multaLida({ motorista_id: 20, versao_vinculo: 3 }) as any
      );
      const dados = { ...vinculoConfirmado, versao_vinculo: 3 };

      const semMotivo = await erroDe(multaService.decidirVinculo(7, dados, 99, PERFIS.GESTOR_FROTA));
      expect(semMotivo.codigo).toBe('MOTIVO_OBRIGATORIO');
      expect(multaModel.aplicarVinculo).not.toHaveBeenCalled();

      await multaService.decidirVinculo(7, { ...dados, motivo: 'Escala trocada' }, 99, PERFIS.GESTOR_FROTA);
      expect(multaModel.registrarHistoricoVinculo).toHaveBeenCalledWith(
        expect.objectContaining({
          tipo_decisao: 'CORRECAO',
          motorista_anterior_id: 20,
          motorista_novo_id: 10,
          motivo: 'Escala trocada',
          versao_anterior: 3,
          versao_nova: 4,
        }),
        expect.anything()
      );
    });

    it('remoção exige motivo, é manual e registra o vínculo anterior', async () => {
      vi.mocked(multaModel.buscarParaAtualizar).mockResolvedValue(multaLida({ motorista_id: 10 }) as any);
      const remocao = { motorista_id: null, versao_vinculo: 1, origem_evidencia: 'MANUAL' as const };

      const semMotivo = await erroDe(multaService.decidirVinculo(7, remocao, 98, PERFIS.ADMINISTRADOR));
      expect(semMotivo.codigo).toBe('MOTIVO_OBRIGATORIO');

      await multaService.decidirVinculo(7, { ...remocao, motivo: 'Vínculo indevido' }, 98, PERFIS.ADMINISTRADOR);
      expect(multaModel.aplicarVinculo).toHaveBeenCalledWith(7, null, 1, expect.anything());
      expect(multaModel.registrarHistoricoVinculo).toHaveBeenCalledWith(
        expect.objectContaining({ tipo_decisao: 'REMOCAO', motorista_anterior_id: 10, motorista_novo_id: null }),
        expect.anything()
      );
    });

    it('permite manter sem vínculo com decisão manual justificada', async () => {
      await multaService.decidirVinculo(
        7,
        { motorista_id: null, versao_vinculo: 1, origem_evidencia: 'MANUAL', motivo: 'Condutor não identificável' },
        99,
        PERFIS.GESTOR_FROTA
      );

      expect(multaModel.registrarHistoricoVinculo).toHaveBeenCalledWith(
        expect.objectContaining({ tipo_decisao: 'SEM_VINCULO', motorista_anterior_id: null, motorista_novo_id: null }),
        expect.anything()
      );
    });

    it('decisão manual para um motorista exige motivo e não consulta evidências', async () => {
      const manual = { motorista_id: 10, versao_vinculo: 1, origem_evidencia: 'MANUAL' as const };

      const semMotivo = await erroDe(multaService.decidirVinculo(7, manual, 99, PERFIS.GESTOR_FROTA));
      expect(semMotivo.codigo).toBe('MOTIVO_OBRIGATORIO');

      await multaService.decidirVinculo(7, { ...manual, motivo: 'Informado pelo órgão autuador' }, 99, PERFIS.GESTOR_FROTA);
      expect(viagemModel.buscarJanelasRealizadas).not.toHaveBeenCalled();
    });

    it('barra multa de veículo de outra frota para o Gestor de Frota, sem gravar', async () => {
      estado.tipoFrota = 'SVO';

      const erro = await erroDe(multaService.decidirVinculo(7, vinculoConfirmado, 99, PERFIS.GESTOR_FROTA));

      expect(erro.statusCode).toBe(403);
      expect(multaModel.aplicarVinculo).not.toHaveBeenCalled();
      expect(multaModel.registrarHistoricoVinculo).not.toHaveBeenCalled();
    });

    it('barra o Gestor SVO e retorna 404 para multa ou motorista inexistente', async () => {
      estado.perfilAutor = PERFIS.GESTOR_SVO;
      expect((await erroDe(multaService.decidirVinculo(7, vinculoConfirmado, 99, PERFIS.GESTOR_SVO))).statusCode).toBe(403);
      estado.perfilAutor = undefined;

      vi.mocked(multaModel.buscarParaAtualizar).mockResolvedValue(undefined);
      expect((await erroDe(multaService.decidirVinculo(7, vinculoConfirmado, 99, PERFIS.GESTOR_FROTA))).statusCode).toBe(404);

      vi.mocked(multaModel.buscarParaAtualizar).mockResolvedValue(multaLida() as any);
      estado.tipoMotorista = undefined;
      expect((await erroDe(multaService.decidirVinculo(7, vinculoConfirmado, 99, PERFIS.GESTOR_FROTA))).statusCode).toBe(404);
    });

    it('recusa vincular o mesmo motorista já vinculado', async () => {
      vi.mocked(multaModel.buscarParaAtualizar).mockResolvedValue(multaLida({ motorista_id: 10 }) as any);

      const erro = await erroDe(multaService.decidirVinculo(7, vinculoConfirmado, 99, PERFIS.GESTOR_FROTA));

      expect(erro.codigo).toBe('VINCULO_SEM_ALTERACAO');
    });
  });

  describe('criar', () => {
    const base = {
      veiculo_id: 1,
      data_infracao: '2026-11-15T08:00',
      valor: 195.23,
      pontos: 5,
    };

    beforeEach(() => {
      vi.mocked(multaModel.cadastrar).mockResolvedValue({ id: 7, ...base, data_infracao: INFRACAO, precisao_data_infracao: 'INSTANTE', versao_vinculo: 1 } as any);
    });

    it('sem motorista, registra a multa sem decisão de vínculo', async () => {
      await multaService.criar(base, 99, PERFIS.GESTOR_FROTA);

      expect(multaModel.cadastrar).toHaveBeenCalledWith(
  { ...base, motorista_id: null, placa_veiculo: 'ABC1D23' },
  expect.anything()
);
      expect(multaModel.registrarHistoricoVinculo).not.toHaveBeenCalled();
    });

    it('com motorista e evidência, vincula na mesma transação e registra o histórico', async () => {
      await multaService.criar(
        {
          ...base,
          motorista_id: 10,
          vinculo: { origem_evidencia: 'VIAGEM_ADMINISTRATIVA', evidencia_id: 50 },
        },
        99,
        PERFIS.GESTOR_FROTA
      );

      expect(multaModel.cadastrar).toHaveBeenCalledWith(
  { ...base, motorista_id: null, placa_veiculo: 'ABC1D23' },
  expect.anything()
);
      expect(multaModel.aplicarVinculo).toHaveBeenCalledWith(7, 10, 1, expect.anything());
      expect(multaModel.registrarHistoricoVinculo).toHaveBeenCalledWith(
        expect.objectContaining({ tipo_decisao: 'VINCULO', versao_anterior: 1, versao_nova: 2, autor_id: 99 }),
        expect.anything()
      );
    });
  });

  describe('atualizar e excluir preservam o histórico', () => {
    beforeEach(() => {
      vi.mocked(multaModel.buscarParaAtualizar).mockResolvedValue(multaLida({ motorista_id: 10 }) as any);
      vi.mocked(multaModel.atualizar).mockResolvedValue({ id: 7 } as any);
    });

    it('não troca o motorista por atualização comum', async () => {
      const erro = await erroDe(multaService.atualizar(7, { motorista_id: 20 }, 99));

      expect(erro.statusCode).toBe(409);
      expect(erro.codigo).toBe('VINCULO_EXIGE_DECISAO');
      expect(multaModel.atualizar).not.toHaveBeenCalled();
    });

    it('não remove o motorista por atualização comum', async () => {
      const erro = await erroDe(multaService.atualizar(7, { motorista_id: null }, 99));

      expect(erro.codigo).toBe('VINCULO_EXIGE_DECISAO');
    });

    it('atualiza os demais campos e ignora o motorista quando ele não muda', async () => {
      await multaService.atualizar(7, { motorista_id: 10, status_pagamento: 'PAGO' }, 99);

      expect(multaModel.atualizar).toHaveBeenCalledWith(7, { status_pagamento: 'PAGO' }, expect.anything());
    });

    it('não exclui multa com histórico de vínculo', async () => {
      vi.mocked(multaModel.possuiHistoricoVinculo).mockResolvedValue(true);

      const erro = await erroDe(multaService.excluir(7, 99));

      expect(erro.statusCode).toBe(409);
      expect(erro.codigo).toBe('MULTA_COM_HISTORICO');
      expect(multaModel.excluir).not.toHaveBeenCalled();
    });

    it('barra decisão manual do gestor com motorista SVO', async () => {
      estado.tipoMotorista = 'SVO';
      const erro = await erroDe(multaService.decidirVinculo(7, {
        motorista_id: 10, versao_vinculo: 1, origem_evidencia: 'MANUAL', motivo: 'Conferência',
      }, 99, PERFIS.GESTOR_FROTA));
      expect(erro.codigo).toBe('ESCOPO_MOTORISTA_NAO_AUTORIZADO');
      expect(multaModel.aplicarVinculo).not.toHaveBeenCalled();
    });

    it('bloqueia mudança do contexto de vínculo existente', async () => {
      const erro = await erroDe(multaService.atualizar(7, { veiculo_id: 2 }, 99));
      expect(erro.codigo).toBe('CONTEXTO_VINCULO_PROTEGIDO');
      expect(multaModel.atualizar).not.toHaveBeenCalled();
    });

    it('exclui multa sem histórico', async () => {
      vi.mocked(multaModel.possuiHistoricoVinculo).mockResolvedValue(false);
      vi.mocked(multaModel.possuiConferencia).mockResolvedValue(false);

      await multaService.excluir(7, 99);

      expect(multaModel.excluir).toHaveBeenCalledWith(7, expect.anything());
    });

    it('preserva multa com conferência registrada', async () => {
      vi.mocked(multaModel.possuiHistoricoVinculo).mockResolvedValue(false);
      vi.mocked(multaModel.possuiConferencia).mockResolvedValue(true);

      const erro = await erroDe(multaService.excluir(7, 99));

      expect(erro.statusCode).toBe(409);
      expect(erro.codigo).toBe('MULTA_COM_CONFERENCIA');
      expect(multaModel.excluir).not.toHaveBeenCalled();
    });
  });
});
