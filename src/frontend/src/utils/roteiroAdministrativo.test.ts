import { describe, expect, it } from 'vitest';
import {
  MAXIMO_PARADAS,
  moverParada,
  novaParada,
  pontosDoRoteiro,
  roteiroParaEnvio,
  roteiroVazio,
  validarRoteiro,
  type RoteiroEditavel,
} from './roteiroAdministrativo';

const A = { latitude: -10.9, longitude: -37.05 };
const B = { latitude: -10.95, longitude: -37.07 };

function roteiro(paradas: string[] = []): RoteiroEditavel {
  return {
    origem: { endereco: 'HEMOSE', coordenadas: A },
    destino: { endereco: 'LACEN', coordenadas: B },
    paradas: paradas.map((endereco, i) => ({ ...novaParada(), endereco, id: i + 1 })),
    retornarOrigem: false,
  };
}

describe('roteiroAdministrativo', () => {
  it('cria paradas com chaves diferentes', () => {
    expect(novaParada().chave).not.toBe(novaParada().chave);
  });

  it('move a parada para cima e para baixo sem mudar o original', () => {
    const r = roteiro(['P1', 'P2', 'P3']);
    const desceu = moverParada(r, 0, 1);
    expect(desceu.paradas.map((p) => p.endereco)).toEqual(['P2', 'P1', 'P3']);
    expect(r.paradas.map((p) => p.endereco)).toEqual(['P1', 'P2', 'P3']);
    expect(moverParada(r, 2, -1).paradas.map((p) => p.endereco)).toEqual(['P1', 'P3', 'P2']);
  });

  it('não move além das pontas', () => {
    const r = roteiro(['P1', 'P2']);
    expect(moverParada(r, 0, -1)).toBe(r);
    expect(moverParada(r, 1, 1)).toBe(r);
  });

  it('não move parada realizada nem passa por cima dela (Q17)', () => {
    const r = roteiro(['P1', 'P2', 'P3']);
    const realizadas = new Set([1]);
    expect(moverParada(r, 0, 1, realizadas)).toBe(r);
    expect(moverParada(r, 1, -1, realizadas)).toBe(r);
    expect(moverParada(r, 1, 1, realizadas).paradas.map((p) => p.endereco)).toEqual(['P1', 'P3', 'P2']);
  });

  it('valida endereços obrigatórios, tamanho e limite de paradas', () => {
    expect(validarRoteiro(roteiro(['P1']))).toEqual([]);
    const vazio = roteiroVazio();
    vazio.paradas = [novaParada()];
    expect(validarRoteiro(vazio).map((p) => p.mensagem)).toEqual([
      'Informe o endereço de origem.',
      'Informe o endereço da parada 1.',
      'Informe o endereço de destino.',
    ]);
    const longo = roteiro();
    longo.destino.endereco = 'x'.repeat(256);
    expect(validarRoteiro(longo)).toEqual([{ campo: 'destino', mensagem: 'O endereço de destino passa de 255 caracteres.' }]);
    const demais = roteiro(Array.from({ length: MAXIMO_PARADAS + 1 }, (_, i) => `P${i}`));
    expect(validarRoteiro(demais).map((p) => p.campo)).toEqual(['paradas']);
  });

  it('lista os pontos na ordem do percurso, com null onde falta coordenada', () => {
    expect(pontosDoRoteiro(roteiro(['P1']))).toEqual([A, null, B]);
  });

  it('monta o corpo da SCRUM-281 sem as chaves da tela', () => {
    const r = roteiro(['  P1  ']);
    r.paradas.push({ ...novaParada(), endereco: 'Nova' });
    r.retornarOrigem = true;
    expect(roteiroParaEnvio(r, '2026-12-01T08:00:00-03:00', '2026-12-01T12:00:00-03:00')).toEqual({
      origem: { endereco: 'HEMOSE', coordenadas: A },
      destino: { endereco: 'LACEN', coordenadas: B },
      paradas: [
        { endereco: 'P1', coordenadas: null, id: 1 },
        { endereco: 'Nova', coordenadas: null },
      ],
      retornarOrigem: true,
      inicioPrevisto: '2026-12-01T08:00:00-03:00',
      fimPrevisto: '2026-12-01T12:00:00-03:00',
    });
  });
});
