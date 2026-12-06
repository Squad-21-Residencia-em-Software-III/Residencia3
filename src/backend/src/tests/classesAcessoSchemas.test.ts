import { describe, expect, it } from 'vitest';
import {
  atualizarClasseAcessoSchema,
  criarClasseAcessoSchema,
  delegacaoClasseAcessoSchema,
} from '../validators/classesAcessoSchemas';
import { concessoesDentroDaAutoridade } from '../services/classesAcessoService';
import type { ConcessaoRBAC } from '../models/classesAcessoModel';

function grant(
  codigo: string,
  operacao: 'ADM' | 'SVO' | 'GLOBAL',
  alcance: 'OPERACAO' | 'PROPRIO' | 'VINCULADO' | 'UNIDADES' | 'GLOBAL',
  extras: Partial<ConcessaoRBAC> = {},
): ConcessaoRBAC {
  return {
    permissao_id: 1, codigo, modulo: 'veiculos', operacao, alcance,
    sensivel: false, reservada: false, bloqueada: false, ...extras,
  };
}

describe('esquemas de classes RBAC', () => {
  it('rejeita dois alcances para a mesma capacidade e operação', () => {
    const entrada = criarClasseAcessoSchema.safeParse({
      nome: 'Fiscalização',
      concessoes: [
        { codigo: 'veiculos.consultar', operacao: 'ADM', alcance: 'OPERACAO' },
        { codigo: 'veiculos.consultar', operacao: 'ADM', alcance: 'PROPRIO' },
      ],
    });
    expect(entrada.success).toBe(false);
    expect(criarClasseAcessoSchema.safeParse({
      nome: 'Duas frotas',
      concessoes: [
        { codigo: 'veiculos.consultar', operacao: 'ADM', alcance: 'OPERACAO' },
        { codigo: 'veiculos.consultar', operacao: 'SVO', alcance: 'OPERACAO' },
      ],
    }).success).toBe(true);
  });

  it('permite operação GLOBAL com alcance próprio, mas não alcance GLOBAL em outra operação', () => {
    expect(criarClasseAcessoSchema.safeParse({
      nome: 'Consulta própria',
      concessoes: [{ codigo: 'veiculos.consultar', operacao: 'GLOBAL', alcance: 'PROPRIO' }],
    }).success).toBe(true);
  });

  it('rejeita tupla duplicada e alcance GLOBAL fora da operação GLOBAL', () => {
    expect(criarClasseAcessoSchema.safeParse({
      nome: 'Fiscalização',
      concessoes: [
        { codigo: 'veiculos.consultar', operacao: 'ADM', alcance: 'OPERACAO' },
        { codigo: 'veiculos.consultar', operacao: 'ADM', alcance: 'OPERACAO' },
      ],
    }).success).toBe(false);
    expect(criarClasseAcessoSchema.safeParse({
      nome: 'Fiscalização',
      concessoes: [{ codigo: 'veiculos.consultar', operacao: 'ADM', alcance: 'GLOBAL' }],
    }).success).toBe(false);
  });

  it('exige versaoEsperada para substituir concessões e rejeita propriedades extras', () => {
    expect(atualizarClasseAcessoSchema.safeParse({
      concessoes: [{ codigo: 'veiculos.consultar', operacao: 'ADM', alcance: 'OPERACAO' }],
    }).success).toBe(false);
    expect(criarClasseAcessoSchema.safeParse({ nome: 'Fiscalização', administrador: true }).success).toBe(false);
  });

  it('não permite delegar a própria capacidade reservada', () => {
    expect(delegacaoClasseAcessoSchema.safeParse({
      capacidades: ['classes.delegar'],
      versaoEsperada: 2,
    }).success).toBe(false);
    expect(delegacaoClasseAcessoSchema.safeParse({
      capacidades: ['classes.editar', 'classes.editar'],
      versaoEsperada: 2,
    }).success).toBe(false);
  });
});

describe('autoridade efetiva por tupla exata', () => {
  const autoridade = {
    administradorOriginal: false,
    concessoes: [
      grant('veiculos.editar', 'ADM', 'OPERACAO'),
      grant('veiculos.editar', 'SVO', 'UNIDADES'),
      grant('relatorios.consultar', 'ADM', 'GLOBAL', { reservada: true }),
      grant('multas.editar', 'ADM', 'OPERACAO', { bloqueada: true }),
    ],
  };

  it('aceita uma concessão exatamente concedida e rejeita operação ou alcance mais amplo', () => {
    expect(concessoesDentroDaAutoridade(autoridade, [
      { codigo: 'veiculos.editar', operacao: 'SVO', alcance: 'UNIDADES' },
    ])).toBe(true);
    expect(concessoesDentroDaAutoridade(autoridade, [
      { codigo: 'veiculos.editar', operacao: 'SVO', alcance: 'GLOBAL' },
    ])).toBe(false);
    expect(concessoesDentroDaAutoridade(autoridade, [
      { codigo: 'veiculos.editar', operacao: 'GLOBAL', alcance: 'GLOBAL' },
    ])).toBe(false);
  });

  it('ignora permissões bloqueadas ou reservadas na autoridade delegada', () => {
    expect(concessoesDentroDaAutoridade(autoridade, [
      { codigo: 'relatorios.consultar', operacao: 'ADM', alcance: 'GLOBAL' },
    ])).toBe(false);
    expect(concessoesDentroDaAutoridade(autoridade, [
      { codigo: 'multas.editar', operacao: 'ADM', alcance: 'OPERACAO' },
    ])).toBe(false);
  });

  it('reconhece a identidade da Administradora original como autoridade integral', () => {
    expect(concessoesDentroDaAutoridade({
      administradorOriginal: true,
      concessoes: [],
    }, [{ codigo: 'qualquer.modulo', operacao: 'GLOBAL', alcance: 'GLOBAL' }])).toBe(true);
  });
});
