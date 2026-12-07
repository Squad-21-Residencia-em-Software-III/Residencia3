import { describe, expect, it } from 'vitest';

import { LISTA_PERFIS, PERFIS } from '../types/usuario';
import type { Perfil } from '../types/usuario';
import {
  abasDeVeiculos,
  abasDeViagens,
  autorizacaoPode,
  operacoesAgendaveis,
  PERMISSOES,
  perfilPode,
  podeEditarFrota,
  podeGerenciarMotorista,
  podeVerDetalhesDaFrota,
} from './permissoes';
import type { Permissao } from './permissoes';
import type { AutorizacaoEfetiva } from '../types/classesAcesso';

const { ADMINISTRADOR, GESTOR_FROTA, GESTOR_SVO, SOLICITANTE, MOTORISTA_FROTA, MOTORISTA_SVO } =
  PERFIS;

/** Perfis que têm a permissão, na ordem de LISTA_PERFIS. */
const quemPode = (permissao: Permissao): Perfil[] =>
  LISTA_PERFIS.filter((perfil) => perfilPode(perfil, permissao));

const ordenar = (perfis: Perfil[]) => [...perfis].sort();

// Documento "Permissões e acesso a telas do sistema" + regras confirmadas com o líder
describe('matriz de permissões por perfil', () => {
  it('Administrador tem acesso a tudo, exceto executar coletas SVO (do Motorista SVO)', () => {
    for (const permissao of Object.keys(PERMISSOES) as Permissao[]) {
      expect(perfilPode(ADMINISTRADOR, permissao), permissao).toBe(!['coletasProprias.acessar', 'viagens.executarSvo'].includes(permissao));
    }
  });

  it('sem usuário logado, nada é permitido', () => {
    expect(perfilPode(null, 'veiculos.acessar')).toBe(false);
    expect(perfilPode(undefined, 'inicio.painelGerencial')).toBe(false);
  });

  it('Dashboard gerencial: Gestor de Frota, Gestor SVO e Administrador', () => {
    expect(ordenar(quemPode('inicio.painelGerencial'))).toEqual(
      ordenar([ADMINISTRADOR, GESTOR_FROTA, GESTOR_SVO]),
    );
  });

  it('Solicitações de viagem: o Solicitante cria e consulta as próprias', () => {
    expect(perfilPode(SOLICITANTE, 'solicitacoes.acessar')).toBe(true);
    expect(perfilPode(SOLICITANTE, 'solicitacoes.criar')).toBe(true);
    expect(perfilPode(SOLICITANTE, 'solicitacoes.listarTodas')).toBe(false);
    expect(perfilPode(SOLICITANTE, 'solicitacoes.analisar')).toBe(false);
  });

  it('Gestor SVO solicita e acompanha só as próprias; não aprova, recusa nem agenda', () => {
    expect(perfilPode(GESTOR_SVO, 'solicitacoes.criar')).toBe(true);
    expect(perfilPode(GESTOR_SVO, 'solicitacoes.listarTodas')).toBe(false);
    expect(perfilPode(GESTOR_SVO, 'solicitacoes.analisar')).toBe(false);
    expect(perfilPode(GESTOR_SVO, 'solicitacoes.agendar')).toBe(false);
    expect(perfilPode(GESTOR_SVO, 'viagens.agendar')).toBe(false);
  });

  it('só Administrador e Gestor de Frota aprovam, recusam e agendam', () => {
    for (const permissao of [
      'solicitacoes.analisar',
      'solicitacoes.agendar',
      'viagens.agendar',
    ] as const) {
      expect(ordenar(quemPode(permissao)), permissao).toEqual(
        ordenar([ADMINISTRADOR, GESTOR_FROTA]),
      );
    }
  });

  it('consulta de todas as solicitações: só Administrador e Gestor de Frota', () => {
    expect(ordenar(quemPode('solicitacoes.listarTodas'))).toEqual(
      ordenar([ADMINISTRADOR, GESTOR_FROTA]),
    );
  });

  it('alocação SVO é separada do agendamento administrativo', () => {
    expect(ordenar(quemPode('viagens.agendar'))).toEqual(ordenar([ADMINISTRADOR, GESTOR_FROTA]));
    expect(ordenar(quemPode('viagens.alocarSvo'))).toEqual(ordenar([ADMINISTRADOR, GESTOR_SVO]));
    // Uma operação não libera a outra
    expect(perfilPode(GESTOR_FROTA, 'viagens.alocarSvo')).toBe(false);
    expect(perfilPode(GESTOR_SVO, 'viagens.agendar')).toBe(false);
  });

  it('operações abertas no agendamento de viagens, por perfil', () => {
    expect(operacoesAgendaveis(ADMINISTRADOR)).toEqual(['ADMINISTRATIVA', 'SVO']);
    expect(operacoesAgendaveis(GESTOR_FROTA)).toEqual(['ADMINISTRATIVA']);
    expect(operacoesAgendaveis(GESTOR_SVO)).toEqual(['SVO']);
    for (const perfil of [MOTORISTA_FROTA, MOTORISTA_SVO, SOLICITANTE, null]) {
      expect(operacoesAgendaveis(perfil), String(perfil)).toEqual([]);
    }
  });

  it('executar viagem administrativa: Administrador, Gestor de Frota e Motorista de Frota', () => {
    expect(ordenar(quemPode('viagens.executar'))).toEqual(
      ordenar([ADMINISTRADOR, GESTOR_FROTA, MOTORISTA_FROTA]),
    );
  });

  it('executar coleta SVO (iniciar e finalizar): só o Motorista SVO', () => {
    expect(quemPode('viagens.executarSvo')).toEqual([MOTORISTA_SVO]);
    for (const perfil of [ADMINISTRADOR, GESTOR_SVO, GESTOR_FROTA, MOTORISTA_FROTA, SOLICITANTE]) {
      expect(perfilPode(perfil, 'viagens.executarSvo'), perfil).toBe(false);
    }
  });

  it('Motoristas executam viagens e registram abastecimentos, sem agendar nem cancelar', () => {
    for (const motorista of [MOTORISTA_FROTA, MOTORISTA_SVO]) {
      expect(perfilPode(motorista, 'viagens.acessar')).toBe(true);
      expect(
        perfilPode(motorista, motorista === MOTORISTA_SVO ? 'viagens.executarSvo' : 'viagens.executar'),
      ).toBe(true);
      expect(perfilPode(motorista, 'abastecimentos.registrar')).toBe(true);
      expect(perfilPode(motorista, 'viagens.agendar')).toBe(false);
      expect(perfilPode(motorista, 'viagens.alocarSvo')).toBe(false);
      expect(perfilPode(motorista, 'viagens.cancelar')).toBe(false);
      expect(perfilPode(motorista, 'solicitacoes.acessar')).toBe(false);
      expect(perfilPode(motorista, 'manutencoes.acessar')).toBe(false);
      expect(perfilPode(motorista, 'multas.acessar')).toBe(false);
    }
  });

  it('Veículos: gestores e motoristas consultam, como na API; o Solicitante não; gestores cadastram', () => {
    // SCRUM-326: espelha `GET /veiculos` (matrizAcesso.test.ts no backend)
    expect(quemPode('veiculos.acessar')).toEqual(
      LISTA_PERFIS.filter((perfil) => perfil !== PERFIS.INTEGRANTE_SVO && perfil !== SOLICITANTE),
    );
    expect(perfilPode(SOLICITANTE, 'veiculos.detalhes')).toBe(false);
    expect(ordenar(quemPode('veiculos.cadastrar'))).toEqual(
      ordenar([ADMINISTRADOR, GESTOR_FROTA, GESTOR_SVO]),
    );
  });

  it('Manutenções e multas: só Administrador e Gestor de Frota (sem o Gestor SVO)', () => {
    for (const permissao of [
      'manutencoes.acessar',
      'manutencoes.gerenciar',
      'multas.acessar',
      'multas.gerenciar',
    ] as const) {
      expect(ordenar(quemPode(permissao)), permissao).toEqual(
        ordenar([ADMINISTRADOR, GESTOR_FROTA]),
      );
    }
  });

  it('Abastecimentos: Administrador, Gestor de Frota e motoristas (sem o Gestor SVO)', () => {
    for (const permissao of ['abastecimentos.acessar', 'abastecimentos.registrar'] as const) {
      expect(ordenar(quemPode(permissao)), permissao).toEqual(
        ordenar([ADMINISTRADOR, GESTOR_FROTA, MOTORISTA_FROTA, MOTORISTA_SVO]),
      );
    }
  });

  it('Disponibilidade da frota: Administrador, Gestor de Frota e Gestor SVO', () => {
    expect(ordenar(quemPode('agenda.acessar'))).toEqual(
      ordenar([ADMINISTRADOR, GESTOR_FROTA, GESTOR_SVO]),
    );
  });

  it('Triagem SVO: Administrador e Gestor SVO', () => {
    expect(ordenar(quemPode('triagemSvo.acessar'))).toEqual(ordenar([ADMINISTRADOR, GESTOR_SVO]));
  });

  it('Recusar ou confirmar chamado SVO: Administrador e Gestor SVO', () => {
    expect(ordenar(quemPode('triagemSvo.analisar'))).toEqual(ordenar([ADMINISTRADOR, GESTOR_SVO]));
  });

  it('Usuários e Auditoria: só o Administrador', () => {
    expect(quemPode('usuarios.gerenciar')).toEqual([ADMINISTRADOR]);
    expect(quemPode('auditoria.acessar')).toEqual([ADMINISTRADOR]);
  });
});

describe('abas Administrativo/SVO (SCRUM-166)', () => {
  it('Viagens: cada perfil vê só a operação que a API lhe devolve', () => {
    expect(abasDeViagens(ADMINISTRADOR, false)).toEqual(['ADMINISTRATIVA', 'SVO']);
    expect(abasDeViagens(GESTOR_FROTA, false)).toEqual(['ADMINISTRATIVA']);
    expect(abasDeViagens(MOTORISTA_FROTA, false)).toEqual(['ADMINISTRATIVA']);
    expect(abasDeViagens(GESTOR_SVO, false)).toEqual(['SVO']);
    expect(abasDeViagens(MOTORISTA_SVO, false)).toEqual(['SVO']);
    expect(abasDeViagens(SOLICITANTE, false)).toEqual([]);
    expect(abasDeViagens(null, true)).toEqual([]);
  });

  it('Viagens: com a consulta própria (SCRUM-179) o Gestor SVO ganha a aba Administrativo', () => {
    expect(abasDeViagens(GESTOR_SVO, true)).toEqual(['SVO', 'ADMINISTRATIVA']);
    // Os demais não mudam
    expect(abasDeViagens(GESTOR_FROTA, true)).toEqual(['ADMINISTRATIVA']);
    expect(abasDeViagens(MOTORISTA_SVO, true)).toEqual(['SVO']);
  });

  it('Veículos: as duas frotas para quem vê detalhes, a do perfil primeiro', () => {
    expect(abasDeVeiculos(ADMINISTRADOR)).toEqual(['ADMINISTRATIVA', 'SVO']);
    expect(abasDeVeiculos(GESTOR_FROTA)).toEqual(['ADMINISTRATIVA']);
    expect(abasDeVeiculos(GESTOR_SVO)).toEqual(['SVO', 'ADMINISTRATIVA']);
    expect(abasDeVeiculos(MOTORISTA_SVO)).toEqual(['SVO']);
    expect(abasDeVeiculos(MOTORISTA_FROTA)).toEqual(['ADMINISTRATIVA']);
    // O Solicitante tem a tela reduzida, sem abas
    expect(abasDeVeiculos(SOLICITANTE)).toEqual([]);
  });
});

describe('regra de frota (podeEditarFrota)', () => {
  it('Gestor SVO só altera itens da frota SVO', () => {
    expect(podeEditarFrota(GESTOR_SVO, 'SVO')).toBe(true);
    expect(podeEditarFrota(GESTOR_SVO, 'ADMINISTRATIVA')).toBe(false);
    // Frota desconhecida (veículo não encontrado): não libera
    expect(podeEditarFrota(GESTOR_SVO, undefined)).toBe(false);
  });

  it('Gestor de Frota só altera itens da frota administrativa', () => {
    expect(podeEditarFrota(GESTOR_FROTA, 'ADMINISTRATIVA')).toBe(true);
    expect(podeEditarFrota(GESTOR_FROTA, 'SVO')).toBe(false);
  });

  it('Administrador altera as duas frotas', () => {
    expect(podeEditarFrota(ADMINISTRADOR, 'ADMINISTRATIVA')).toBe(true);
    expect(podeEditarFrota(ADMINISTRADOR, 'SVO')).toBe(true);
    expect(podeEditarFrota(ADMINISTRADOR, undefined)).toBe(false);
  });

  it('motoristas só registram na própria frota', () => {
    expect(podeEditarFrota(MOTORISTA_FROTA, 'ADMINISTRATIVA')).toBe(true);
    expect(podeEditarFrota(MOTORISTA_FROTA, 'SVO')).toBe(false);
    expect(podeEditarFrota(MOTORISTA_SVO, 'SVO')).toBe(true);
    expect(podeEditarFrota(MOTORISTA_SVO, 'ADMINISTRATIVA')).toBe(false);
  });

  it('detalhes (km, custos, históricos): gestor só da própria frota', () => {
    expect(podeVerDetalhesDaFrota(ADMINISTRADOR, 'SVO')).toBe(true);
    expect(podeVerDetalhesDaFrota(ADMINISTRADOR, 'ADMINISTRATIVA')).toBe(true);
    expect(podeVerDetalhesDaFrota(GESTOR_FROTA, 'ADMINISTRATIVA')).toBe(true);
    expect(podeVerDetalhesDaFrota(GESTOR_FROTA, 'SVO')).toBe(false);
    expect(podeVerDetalhesDaFrota(GESTOR_SVO, 'SVO')).toBe(true);
    expect(podeVerDetalhesDaFrota(GESTOR_SVO, 'ADMINISTRATIVA')).toBe(false);
    expect(podeVerDetalhesDaFrota(SOLICITANTE, 'ADMINISTRATIVA')).toBe(false);
    expect(podeVerDetalhesDaFrota(null, 'SVO')).toBe(false);
  });

  it('Solicitante não altera nenhuma frota', () => {
    expect(podeEditarFrota(SOLICITANTE, 'ADMINISTRATIVA')).toBe(false);
    expect(podeEditarFrota(SOLICITANTE, 'SVO')).toBe(false);
  });

  it('sem usuário, nada é permitido', () => {
    expect(podeEditarFrota(null, 'SVO')).toBe(false);
  });
});

describe('gestão de motoristas (SCRUM-308)', () => {
  it('cada gestor gerencia só a própria operação; o Administrador, as duas', () => {
    expect(podeGerenciarMotorista(ADMINISTRADOR, 'FROTA')).toBe(true);
    expect(podeGerenciarMotorista(ADMINISTRADOR, 'SVO')).toBe(true);
    expect(podeGerenciarMotorista(GESTOR_FROTA, 'FROTA')).toBe(true);
    expect(podeGerenciarMotorista(GESTOR_FROTA, 'SVO')).toBe(false);
    expect(podeGerenciarMotorista(GESTOR_SVO, 'SVO')).toBe(true);
    expect(podeGerenciarMotorista(GESTOR_SVO, 'FROTA')).toBe(false);
    expect(podeGerenciarMotorista(ADMINISTRADOR, 'OUTRO')).toBe(false);
  });

  it('motoristas e solicitantes não gerenciam', () => {
    for (const perfil of [SOLICITANTE, MOTORISTA_FROTA, MOTORISTA_SVO]) {
      expect(podeGerenciarMotorista(perfil, 'FROTA')).toBe(false);
      expect(podeGerenciarMotorista(perfil, 'SVO')).toBe(false);
    }
    expect(podeGerenciarMotorista(null, 'FROTA')).toBe(false);
  });
});

describe('autorizacaoPode — RBAC dinâmico (SCRUM-419)', () => {
  const baseAuth: AutorizacaoEfetiva = {
    modo: 'RBAC_DINAMICO',
    versao_autorizacao: 1,
    classe: { id: 10, nome: 'Personalizada', codigo_legado: null, versao_permissoes: 1, protegida: false },
    operacoes: ['SVO'],
    associado_svo: true,
    capacidades: [],
    condicionadas: [],
  };

  it('permite /solicitacoes (aba SVO) para classe exclusivamente SVO sem liberar listagem ADM', () => {
    const authSvo: AutorizacaoEfetiva = {
      ...baseAuth,
      capacidades: [
        { codigo: 'solicitacoes_svo.consultar', modulo: 'solicitacoes_svo', operacao: 'SVO', alcance: 'UNIDADES', reservada: false },
      ],
    };
    expect(autorizacaoPode(authSvo, 'solicitacoes.acessar')).toBe(true);
    expect(autorizacaoPode(authSvo, 'triagemSvo.acessar')).toBe(true);
    expect(autorizacaoPode(authSvo, 'solicitacoes.listarTodas')).toBe(false);
    expect(autorizacaoPode(authSvo, 'solicitacoes.criar')).toBe(false);
  });

  it('mantém /solicitacoes bloqueado para classe que só possui solicitacoes_adm.consultar_proprias (SCRUM-326)', () => {
    const authMotorista: AutorizacaoEfetiva = {
      ...baseAuth,
      operacoes: ['ADM'],
      associado_svo: false,
      capacidades: [
        { codigo: 'solicitacoes_adm.consultar_proprias', modulo: 'solicitacoes_adm', operacao: 'ADM', alcance: 'PROPRIO', reservada: false },
      ],
    };
    expect(autorizacaoPode(authMotorista, 'solicitacoes.acessar')).toBe(false);
  });
});
