import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  aplicarTemaNoDocumento,
  ATRIBUTO_TEMA_ESCURO,
  carregarTema,
  carregarTemaSessao,
  chaveTemaDe,
  limparTemaSessao,
  normalizarTema,
  resolverTema,
  salvarTema,
  TEMA_FALLBACK_INVALIDO,
  TEMA_PADRAO,
  THEME_COLOR_CLARO,
  THEME_COLOR_ESCURO,
} from './preferenciasTema';

describe('preferenciasTema (SCRUM-299 / SCRUM-303)', () => {
  beforeEach(() => {
    localStorage.clear();
    delete document.documentElement.dataset.theme;
    document.documentElement.style.colorScheme = '';
    document.head.innerHTML = '<meta name="theme-color" content="#1554b8" />';
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('valida modos conhecidos e usa fallback sistema para valores inválidos', () => {
    expect(normalizarTema('claro')).toBe('claro');
    expect(normalizarTema('escuro')).toBe('escuro');
    expect(normalizarTema('sistema')).toBe('sistema');
    expect(normalizarTema('invalido')).toBe(TEMA_FALLBACK_INVALIDO);
    expect(normalizarTema(null)).toBe(TEMA_FALLBACK_INVALIDO);
    expect(normalizarTema(123)).toBe(TEMA_FALLBACK_INVALIDO);
  });

  it('mantém visitante/portal sempre no modo claro e salva preferência isolada por conta autenticada', () => {
    expect(carregarTema(null)).toBe('claro');
    salvarTema(null, 'escuro');
    expect(carregarTema(null)).toBe('claro');

    // Conta 1 ainda não escolheu: começa no claro
    expect(carregarTema(1)).toBe('claro');

    // Conta 1 salva escuro; conta 2 permanece no claro
    salvarTema(1, 'escuro');
    expect(carregarTema(1)).toBe('escuro');
    expect(carregarTemaSessao()).toBe('escuro');
    expect(carregarTema(2)).toBe('claro');

    // Conta 2 salva sistema; não afeta Conta 1
    salvarTema(2, 'sistema');
    expect(carregarTema(2)).toBe('sistema');
    expect(carregarTema(1)).toBe('escuro');

    // Logout limpa chave de sessão sem apagar a config salva da conta
    limparTemaSessao();
    expect(carregarTemaSessao()).toBe(TEMA_PADRAO);
    expect(carregarTema(1)).toBe('escuro');
  });

  it('recupera graciosamente quando localStorage está corrompido ou indisponível', () => {
    localStorage.setItem(chaveTemaDe(1), '{json-invalido');
    expect(carregarTema(1)).toBe(TEMA_PADRAO);

    localStorage.setItem(chaveTemaDe(1), JSON.stringify({ v: 999, modo: 'escuro' }));
    expect(carregarTema(1)).toBe(TEMA_FALLBACK_INVALIDO);

    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(carregarTema(10)).toBe(TEMA_PADRAO);
    expect(() => salvarTema(10, 'escuro')).not.toThrow();
  });

  it('resolve corretamente claro, escuro e sistema conforme preferência do SO', () => {
    expect(resolverTema('claro', true)).toBe('claro');
    expect(resolverTema('escuro', false)).toBe('escuro');
    expect(resolverTema('sistema', true)).toBe('escuro');
    expect(resolverTema('sistema', false)).toBe('claro');
  });

  it('aplica data-theme, color-scheme e meta theme-color no documento', () => {
    const meta = document.querySelector('meta[name="theme-color"]');

    expect(aplicarTemaNoDocumento('escuro', document.documentElement, false)).toBe('escuro');
    expect(document.documentElement.dataset.theme).toBe(ATRIBUTO_TEMA_ESCURO);
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(meta?.getAttribute('content')).toBe(THEME_COLOR_ESCURO);

    expect(aplicarTemaNoDocumento('claro', document.documentElement, true)).toBe('claro');
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(document.documentElement.style.colorScheme).toBe('light');
    expect(meta?.getAttribute('content')).toBe(THEME_COLOR_CLARO);
  });
});
