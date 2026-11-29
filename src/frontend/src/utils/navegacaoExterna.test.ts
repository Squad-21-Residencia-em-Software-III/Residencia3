import { describe, expect, it } from 'vitest';
import {
  linkGoogleMaps,
  linkWaze,
  roteiroCompletoGoogleMaps,
  temDestino,
} from './navegacaoExterna';

// SCRUM-286: links seguros, só com o local; roteiro completo só quando cabe inteiro.

describe('links de navegação', () => {
  it('Google Maps com o endereço codificado, em modo dirigir', () => {
    const url = new URL(linkGoogleMaps({ endereco: 'Rua A, 10 & Cia - Aracaju/SE' })!);
    expect(url.protocol).toBe('https:');
    expect(url.host).toBe('www.google.com');
    expect(url.searchParams.get('destination')).toBe('Rua A, 10 & Cia - Aracaju/SE');
    expect(url.searchParams.get('travelmode')).toBe('driving');
    expect([...url.searchParams.keys()].sort()).toEqual(['api', 'destination', 'travelmode']);
  });

  it('com coordenadas válidas, elas têm preferência sobre o texto', () => {
    const destino = { endereco: 'Sede', coordenadas: { latitude: -10.9472, longitude: -37.0731 } };
    expect(new URL(linkGoogleMaps(destino)!).searchParams.get('destination')).toBe('-10.947200,-37.073100');
    expect(new URL(linkWaze(destino)!).searchParams.get('ll')).toBe('-10.947200,-37.073100');
  });

  it('coordenada inválida é ignorada e vale o endereço', () => {
    const destino = { endereco: 'LACEN', coordenadas: { latitude: 120, longitude: Number.NaN } };
    expect(new URL(linkGoogleMaps(destino)!).searchParams.get('destination')).toBe('LACEN');
    expect(new URL(linkWaze(destino)!).searchParams.get('q')).toBe('LACEN');
  });

  it('Waze navega direto para um destino', () => {
    const url = new URL(linkWaze({ endereco: 'Av. Tancredo Neves' })!);
    expect(url.host).toBe('waze.com');
    expect(url.searchParams.get('navigate')).toBe('yes');
  });

  it('sem endereço nem coordenada, não há link', () => {
    expect(linkGoogleMaps({ endereco: '   ' })).toBeNull();
    expect(linkWaze({})).toBeNull();
    expect(temDestino({ endereco: null })).toBe(false);
  });
});

describe('roteiro completo', () => {
  const final = { endereco: 'Sede FSPH' };

  it('com as paradas na ordem definida e o destino final', () => {
    const roteiro = roteiroCompletoGoogleMaps([{ endereco: 'HEMOSE' }, { endereco: 'LACEN' }], final, 'navegador-movel');
    expect(roteiro.disponivel).toBe(true);
    const url = new URL((roteiro as { url: string }).url);
    expect(url.searchParams.get('waypoints')).toBe('HEMOSE|LACEN');
    expect(url.searchParams.get('destination')).toBe('Sede FSPH');
  });

  it('não oferece roteiro cortado: acima do limite, ou com parada sem local', () => {
    const muitas = Array.from({ length: 10 }, (_, i) => ({ endereco: `Parada ${i}` }));
    expect(roteiroCompletoGoogleMaps(muitas, final, 'produto-com-suporte-a-nove')).toEqual({ disponivel: false, motivo: 'ACIMA_DO_LIMITE' });
    expect(roteiroCompletoGoogleMaps([{ endereco: 'HEMOSE' }, { endereco: '' }], final, 'navegador-movel')).toEqual({
      disponivel: false,
      motivo: 'PARADA_SEM_LOCAL',
    });
    expect(roteiroCompletoGoogleMaps([], final)).toEqual({ disponivel: false, motivo: 'SEM_PARADAS' });
  });
});

it('preserva as oito paradas e o retorno apenas no produto compatível', () => {
  const paradas = Array.from({ length: 8 }, (_, i) => ({ endereco: `Parada ${i + 1}` }));
  const retorno = { endereco: 'Origem' };
  expect(roteiroCompletoGoogleMaps(paradas, retorno)).toEqual({ disponivel: false, motivo: 'SUPORTE_INDEFINIDO' });
  expect(roteiroCompletoGoogleMaps(paradas, retorno, 'navegador-movel')).toEqual({ disponivel: false, motivo: 'ACIMA_DO_LIMITE' });
  const roteiro = roteiroCompletoGoogleMaps(paradas, retorno, 'produto-com-suporte-a-nove');
  if (!roteiro.disponivel) throw new Error(roteiro.motivo);
  const url = new URL(roteiro.url);
  expect(url.searchParams.get('waypoints')?.split('|')).toEqual(paradas.map((p) => p.endereco));
  expect(url.searchParams.get('destination')).toBe('Origem');
});

it('rejeita URLs longas após codificação e separadores ambíguos', () => {
  const destino = { endereco: 'Sede' };
  expect(roteiroCompletoGoogleMaps([{ endereco: 'á'.repeat(400) }], destino, 'navegador-movel')).toEqual({ disponivel: false, motivo: 'URL_LONGA' });
  expect(roteiroCompletoGoogleMaps([{ endereco: 'Rua A | Rua B' }], destino, 'navegador-movel')).toEqual({ disponivel: false, motivo: 'PARADA_AMBIGUA' });
  expect(linkGoogleMaps({ endereco: 'á'.repeat(400) })).toBeNull();
});
