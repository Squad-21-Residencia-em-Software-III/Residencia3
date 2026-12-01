import { describe, expect, it } from 'vitest';
import {
  moverEtapa,
  pontosDoRoteiroSvo,
  roteiroSvoInicial,
  sequenciaValida,
  validarRoteiroSvo,
  type RoteiroSvo,
} from './roteiroSvo';

const SEDE = { endereco: 'Sede do SVO', coordenadas: { latitude: -10.91, longitude: -37.06 } };
const local = (endereco: string) => ({ endereco, coordenadas: { latitude: -10.9, longitude: -37 } });

const duasOrdens = (): RoteiroSvo =>
  roteiroSvoInicial(
    [
      { ordemId: 1, localOcorrencia: local('Hospital A'), destino: local('SVO') },
      { ordemId: 2, localOcorrencia: local('Residência B'), destino: local('IML') },
    ],
    SEDE,
  );

const sequencia = (r: RoteiroSvo) => r.etapas.map((e) => `${e.tipo[0]}${e.ordemId}`).join(' ');

describe('roteiroSvo', () => {
  it('começa e termina na sede, com coleta e entrega de cada ordem', () => {
    const r = duasOrdens();
    expect(r.origem).toEqual(SEDE);
    expect(r.destinoFinal).toEqual(SEDE);
    expect(sequencia(r)).toBe('C1 E1 C2 E2');
    expect(r.origem).not.toBe(r.destinoFinal);
  });

  it('entrega sem destino usa cópia da sede disponível', () => {
    const r = roteiroSvoInicial([{ ordemId: 5, localOcorrencia: local('X') }], SEDE);
    expect(r.etapas[1]).toMatchObject({ tipo: 'ENTREGA', ...SEDE });
    expect(r.etapas[1]?.coordenadas).not.toBe(r.destinoFinal.coordenadas);
  });

  it('permite compartilhar o deslocamento: duas coletas antes das entregas', () => {
    const r = moverEtapa(duasOrdens(), 2, -1);
    expect(sequencia(r)).toBe('C1 C2 E1 E2');
    expect(sequencia(moverEtapa(r, 3, -1))).toBe('C1 C2 E2 E1');
  });

  it('não deixa a entrega passar à frente da própria coleta', () => {
    const r = duasOrdens();
    expect(moverEtapa(r, 1, -1)).toBe(r);
    expect(moverEtapa(r, 0, 1)).toBe(r);
  });

  it('não move etapa realizada nem passa por cima dela', () => {
    const r = duasOrdens();
    r.etapas = r.etapas.map((e, i) => ({ ...e, id: 100 + i }));
    const realizadas = new Set([101]);
    expect(moverEtapa(r, 1, 1, realizadas)).toBe(r);
    expect(moverEtapa(r, 2, -1, realizadas)).toBe(r);
  });

  it('valida endereços, pares de coleta e entrega e a sequência', () => {
    expect(validarRoteiroSvo(duasOrdens())).toEqual([]);
    const r = duasOrdens();
    r.etapas[3] = { ...r.etapas[3]!, endereco: ' ' };
    r.destinoFinal = { endereco: '', coordenadas: null };
    expect(validarRoteiroSvo(r).map((p) => p.mensagem)).toEqual([
      'Informe o endereço da entrega da ordem #2.',
      'Informe o endereço do destino final.',
    ]);
    const invertido = duasOrdens();
    invertido.etapas = [invertido.etapas[1]!, invertido.etapas[0]!, ...invertido.etapas.slice(2)];
    expect(sequenciaValida(invertido.etapas)).toBe(false);
    expect(validarRoteiroSvo(invertido).map((p) => p.mensagem)).toContain(
      'Cada entrega precisa vir depois da coleta da mesma ordem.',
    );
    const semEntrega = duasOrdens();
    semEntrega.etapas = semEntrega.etapas.slice(0, 3);
    expect(validarRoteiroSvo(semEntrega).map((p) => p.mensagem)).toContain('A ordem #2 precisa de uma coleta e uma entrega.');
  });

  it('lista os pontos do percurso com null onde falta coordenada', () => {
    const r = roteiroSvoInicial([{ ordemId: 5, localOcorrencia: local('X') }], SEDE);
    r.etapas[1]!.coordenadas = null;
    expect(pontosDoRoteiroSvo(r)).toEqual([SEDE.coordenadas, local('X').coordenadas, null, SEDE.coordenadas]);
  });

  it('verifica o conjunto autorizado e a identidade das etapas', () => {
    const r = duasOrdens();
    const ordens = new Set([1, 2]);
    expect(validarRoteiroSvo(r, ordens)).toEqual([]);
    expect(validarRoteiroSvo({ ...r, etapas: [] }, ordens)).toHaveLength(3);
    expect(validarRoteiroSvo(r, new Set([1, 3])).map((p) => p.mensagem)).toEqual(expect.arrayContaining([
      'Há uma ordem fora do deslocamento.', 'A ordem #3 precisa de uma coleta e uma entrega.',
    ]));
    expect(validarRoteiroSvo({ ...r, etapas: [...r.etapas, r.etapas[0]!] }, ordens).map((p) => p.mensagem))
      .toContain('As etapas precisam ter identificadores únicos.');
    for (const indice of [-1, 4, 0.5, Number.NaN]) expect(moverEtapa(r, indice, 1)).toBe(r);
  });
});
