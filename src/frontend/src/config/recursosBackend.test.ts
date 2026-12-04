import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('Visibilidade dos recursos operacionais', () => {
  it('ativa recursos funcionais por padrão, mantém emergência desligada e respeita kill switch false', async () => {
    const { recursoAtivo } = await import('./recursosBackend');
    expect(recursoAtivo('mapasInternos')).toBe(true);
    expect(recursoAtivo('multiplasParadas')).toBe(true);
    expect(recursoAtivo('mapasSvo')).toBe(true);
    expect(recursoAtivo('portalSvo')).toBe(true);
    expect(recursoAtivo('acompanhamentoExterno')).toBe(true);
    expect(recursoAtivo('gpsObrigatorio')).toBe(true);
    expect(recursoAtivo('capturaPeriodica')).toBe(true);
    expect(recursoAtivo('confirmacaoAutomatica')).toBe(true);
    expect(recursoAtivo('escritaMotoristas')).toBe(true);
    expect(recursoAtivo('conferenciaCnh')).toBe(true);
    expect(recursoAtivo('webPush')).toBe(true);
    expect(recursoAtivo('filaOffline')).toBe(true);
    expect(recursoAtivo('emergenciaGps')).toBe(false);

    vi.resetModules();
    vi.stubEnv('VITE_MAPAS_INTERNOS_ATIVOS', 'false');
    vi.stubEnv('VITE_MULTIPLAS_PARADAS_ATIVAS', 'false');
    vi.stubEnv('VITE_MAPAS_SVO_ATIVOS', 'false');
    vi.stubEnv('VITE_PORTAL_SVO_ATIVO', 'false');
    vi.stubEnv('VITE_ACOMPANHAMENTO_EXTERNO_SVO_ATIVO', 'false');
    vi.stubEnv('VITE_GPS_OBRIGATORIO_ATIVO', 'false');
    vi.stubEnv('VITE_CAPTURA_PERIODICA_GPS_ATIVA', 'false');
    vi.stubEnv('VITE_CONFIRMACAO_AUTOMATICA_PARADAS_ATIVA', 'false');
    vi.stubEnv('VITE_MOTORISTAS_ESCRITA_ATIVA', 'false');
    vi.stubEnv('VITE_CONFERENCIA_CNH_ATIVA', 'false');
    vi.stubEnv('VITE_WEB_PUSH_ATIVO', 'false');
    vi.stubEnv('VITE_FILA_OFFLINE_ATIVA', 'false');
    const { recursoAtivo: recursoDesligado } = await import('./recursosBackend');
    expect(recursoDesligado('mapasInternos')).toBe(false);
    expect(recursoDesligado('multiplasParadas')).toBe(false);
    expect(recursoDesligado('mapasSvo')).toBe(false);
    expect(recursoDesligado('portalSvo')).toBe(false);
    expect(recursoDesligado('acompanhamentoExterno')).toBe(false);
    expect(recursoDesligado('gpsObrigatorio')).toBe(false);
    expect(recursoDesligado('capturaPeriodica')).toBe(false);
    expect(recursoDesligado('confirmacaoAutomatica')).toBe(false);
    expect(recursoDesligado('escritaMotoristas')).toBe(false);
    expect(recursoDesligado('conferenciaCnh')).toBe(false);
    expect(recursoDesligado('webPush')).toBe(false);
    expect(recursoDesligado('filaOffline')).toBe(false);
  });

  it('mantém o portal manual e acompanhamento independentes das flags de mapas', async () => {
    vi.stubEnv('VITE_PORTAL_SVO_ATIVO', 'true');
    vi.stubEnv('VITE_ACOMPANHAMENTO_EXTERNO_SVO_ATIVO', 'true');
    vi.stubEnv('VITE_MAPAS_INTERNOS_ATIVOS', 'sim');
    vi.stubEnv('VITE_MAPAS_SVO_ATIVOS', 'false');
    const { recursoAtivo } = await import('./recursosBackend');
    expect(recursoAtivo('portalSvo')).toBe(true);
    expect(recursoAtivo('acompanhamentoExterno')).toBe(true);
    expect(recursoAtivo('mapasInternos')).toBe(false);
    expect(recursoAtivo('mapasSvo')).toBe(false);
  });

  it('ignora aliases legados VITE_FASE3_* para que não desativem nem ativem recursos', async () => {
    vi.stubEnv('VITE_FASE3_MAPAS_INTERNOS', 'false');
    vi.stubEnv('VITE_FASE3_ACOMPANHAMENTO_EXTERNO', 'false');
    vi.stubEnv('VITE_FASE3_EMERGENCIA_GPS', 'true');
    const { recursoAtivo } = await import('./recursosBackend');
    expect(recursoAtivo('mapasInternos')).toBe(true);
    expect(recursoAtivo('acompanhamentoExterno')).toBe(true);
    expect(recursoAtivo('emergenciaGps')).toBe(false);
  });

  it('respeita dependências de emergência GPS e confirmação automática', async () => {
    vi.stubEnv('VITE_GPS_OBRIGATORIO_ATIVO', 'false');
    vi.stubEnv('VITE_EMERGENCIA_GPS_ATIVA', 'true');
    vi.stubEnv('VITE_CAPTURA_PERIODICA_GPS_ATIVA', 'false');
    vi.stubEnv('VITE_CONFIRMACAO_AUTOMATICA_PARADAS_ATIVA', 'true');
    const { recursoAtivo } = await import('./recursosBackend');
    expect(recursoAtivo('emergenciaGps')).toBe(false);
    expect(recursoAtivo('confirmacaoAutomatica')).toBe(false);
    vi.resetModules();
    vi.stubEnv('VITE_GPS_OBRIGATORIO_ATIVO', 'true');
    vi.stubEnv('VITE_EMERGENCIA_GPS_ATIVA', 'true');
    vi.stubEnv('VITE_MULTIPLAS_PARADAS_ATIVAS', 'true');
    vi.stubEnv('VITE_CAPTURA_PERIODICA_GPS_ATIVA', 'true');
    vi.stubEnv('VITE_CONFIRMACAO_AUTOMATICA_PARADAS_ATIVA', 'true');
    const { recursoAtivo: recursoDepois } = await import('./recursosBackend');
    expect(recursoDepois('emergenciaGps')).toBe(true);
    expect(recursoDepois('confirmacaoAutomatica')).toBe(true);
  });
});
