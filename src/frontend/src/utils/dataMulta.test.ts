import { describe, expect, it } from 'vitest';
import { dataCivilLocalMulta } from './dataMulta';

describe('data civil da multa', () => {
  it('converte instante UTC para o dia civil de São Paulo', () => {
    expect(dataCivilLocalMulta('2026-11-20T02:30:00.123456Z')).toBe('2026-11-19');
  });

  it('preserva uma data civil sem fuso', () => {
    expect(dataCivilLocalMulta('2026-11-20')).toBe('2026-11-20');
  });
});
